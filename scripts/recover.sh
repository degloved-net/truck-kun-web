#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/tools.sh"
need curl tar xz unzip node jq git
game="$(setting game "$HOME/.steam/steam/steamapps/common/Truck-kun is Supporting Me from Another World" "${1:-}")"
data="$game/Truck-kun_Data"
[[ -f "$data/globalgamemanagers" ]] || fail "no Truck-kun in $game"
grep -aq "${unity_version%.*}\\.[0-9]*f" "$data/globalgamemanagers" \
    || fail "this version of the game was not made with Unity ${unity_version%.*}; change unity_version in scripts/tools.sh"
find_unity
remember game "$game"
if [[ -d "$work/project/.git" && -n "$(project_git status --porcelain)" ]]; then
    fail 'work/project has changes that would be lost; save them with scripts/add-patch.sh, or delete work/project/.git to drop them'
fi
editor="$(dirname "$unity")/Data"

fetch https://github.com/AssetRipper/AssetRipper/releases/download/2.1.0/AssetRipper_linux_x64.tar.xz \
    e16805bfc0161f5dd5387c2e8575c8ba3de871b7cb14c2410a9f74df3fa55e6f "$tools/dl/ar.tar.xz"
fetch https://github.com/StArraySharp/ShaderRipper/releases/download/v1.2.6/ShaderRipper-cli-1.2.6-linux-x64.zip \
    4501d785feccbe4daaff6b0c5efa4db6ef99e8ff3d0ebf1a5ec56b8fa8a9c123 "$tools/dl/sr.zip"
unpack "$tools/dl/ar.tar.xz" "$tools/assetripper"
unpack "$tools/dl/sr.zip" "$tools/shaderripper"
chmod +x "$tools/assetripper/AssetRipper.GUI.Free" "$tools/shaderripper/ShaderRipper.Application"

echo 'recovering the project'
rm -rf "$work/ripped" "$work/shaders" "$work/textures" "$work/programs"
mkdir "$work/ripped"
port=$(node -e 'const s = require("net").createServer().listen(0, "127.0.0.1", () => { console.log(s.address().port); s.close(); })')
"$tools/assetripper/AssetRipper.GUI.Free" --headless --port "$port" --log-path "$work/assetripper.log" >/dev/null 2>&1 &
ripper=$!
trap 'kill $ripper 2>/dev/null || true' EXIT
curl -s --retry 30 --retry-delay 1 --retry-connrefused -o /dev/null "http://127.0.0.1:$port/"
curl -fs -o /dev/null --data-urlencode "path=$game" "http://127.0.0.1:$port/LoadFolder"
curl -fs -o /dev/null --data-urlencode "path=$work/ripped" "http://127.0.0.1:$port/Export/UnityProject"
kill $ripper
[[ -d "$work/ripped/ExportedProject/Assets/Scenes" ]] || fail "AssetRipper failed; see $work/assetripper.log"

echo 'repairing the input library'
mono="$editor/MonoBleedingEdge"
cecil="$editor/Tools/Compilation/ApiUpdater"
"$mono/bin/mono" "$mono/lib/mono/4.5/csc.exe" -nologo -r:"$cecil/Mono.Cecil.dll" -r:"$mono/lib/mono/4.5/Facades/netstandard.dll" \
    -out:"$tools/fix_rewired.exe" "$root/scripts/fix_rewired.cs"
MONO_PATH="$cecil" "$mono/bin/mono" "$tools/fix_rewired.exe" "$work/ripped/ExportedProject/Assets/Plugins/Rewired_Core.dll" "$data/Managed"

echo 'recovering the shaders'
"$tools/shaderripper/ShaderRipper.Application" --game "$game" --shaderlab "$work/shaders" --orig-asm --lang en --jobs 1 \
    > "$work/shaderripper.log" 2>&1 || grep -q ' failed=1 ' "$work/shaderripper.log" || fail "ShaderRipper failed; see $work/shaderripper.log"
node "$root/scripts/extract-programs.mjs" "$data" "$work/programs"

echo 'recovering the textures'
node "$root/scripts/extract-textures.mjs" "$data" "$work/textures"

echo 'fetching the packages the game uses'
packages="$work/pkgs"
mkdir -p "$packages"
for name in ugui render-pipelines.core render-pipelines.universal shadergraph visualeffectgraph; do
    ln -sfn "$editor/Resources/PackageManager/BuiltInPackages/com.unity.$name" "$packages/com.unity.$name"
done
name=com.unity.inputsystem
version="$(jq -r --arg name "$name" '.[$name]' "$root/scripts/packages.json")"
if [[ "$(jq -r .version "$packages/$name/package.json" 2>/dev/null)" != "$version" ]]; then
    rm -rf "${packages:?}/$name"
    mkdir "$packages/$name"
    curl -fsSL "$(curl -fsSL "https://packages.unity.com/$name" | jq -r --arg v "$version" '.versions[$v].dist.tarball')" \
        | tar -xz -C "$packages/$name" --strip-components=1
fi

fetch https://github.com/facebook/zstd/releases/download/v1.5.7/zstd-1.5.7.tar.gz \
    eb33e51f49a15e023950cd7825ca74a4a2b43db8354825ac24fc1b7ee09e6fa3 "$tools/dl/zstd.tar.gz"
if [[ ! -f "$packages/zstddeclib.inc" ]]; then
    rm -rf "$tools/zstd"
    mkdir "$tools/zstd"
    tar -xzf "$tools/dl/zstd.tar.gz" -C "$tools/zstd" --strip-components=1
    (cd "$tools/zstd/build/single_file_libs" && ./create_single_file_decoder.sh >/dev/null)
    mv "$tools/zstd/build/single_file_libs/zstddeclib.c" "$packages/zstddeclib.inc"
fi

echo 'converting for the web'
node "$root/scripts/prepare.mjs" "$work/ripped/ExportedProject" "$work/shaders" "$work/textures" \
    "$packages" "$root/overlay" "$work/project"

echo 'converting the vfx graphs'
node "$root/scripts/port-vfx.mjs" "$work/project"

project_git init -q
printf '/Library/\n/Temp/\n/Logs/\n/obj/\n/UserSettings/\n' > "$work/project/.git/info/exclude"
shopt -s nullglob
for patch in "$root"/patches/*.patch; do
    echo "applying $(basename "$patch")"
    project_git apply "$patch" || fail "$(basename "$patch") does not fit this version of the game"
done
project_git add -A
project_git commit -qm 'recovered and converted'
echo 'ready: now run scripts/build.sh'
