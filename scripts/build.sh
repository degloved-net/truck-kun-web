#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/tools.sh"
need curl node git
[[ -d "$work/project/Assets" && -d "$work/project/.git" ]] || fail 'run scripts/recover.sh first'
find_unity
game="$(setting game '')"

new="$root/build/new"
out="$new/web"
rm -rf "$new"
snapshot() { project_git add -A; project_git write-tree; project_git reset -q; }
before="$(snapshot)"
keep_unity_changes() {
    local after
    after="$(snapshot)"
    if project_git diff --binary "$before" "$after" | project_git apply --cached --allow-empty --whitespace=nowarn; then
        project_git commit -q --allow-empty -m 'changed by unity'
    fi
}
trap keep_unity_changes EXIT

echo "building, which takes 10 to 30 minutes the first time; progress is in $work/unity.log"
"$unity" -batchmode -quit -buildTarget WebGL -projectPath "$work/project" -executeMethod WebBuild.Build \
    -webOutput "$out" -logFile "$work/unity.log" "$@" \
    || { grep -E 'error CS|Shader error|No valid Unity|Error building|BuildFailed|Segmentation' "$work/unity.log" | sort -u | head -30 >&2 || true
         fail "the build failed; see $work/unity.log"; }

steam_art="$game/../../../appcache/librarycache/3642010"
mkdir -p "$out/loading"
for pair in library_hero.jpg:art.jpg logo.png:logo.png; do
    found="$(find "$steam_art" -name "${pair%:*}" -print -quit 2>/dev/null || true)"
    if [[ -n "$found" ]]; then cp "$found" "$out/loading/${pair#*:}"; else echo "note: Steam has no ${pair%:*} for the loading screen"; fi
done

echo 'packing the game and its lite version'
node "$root/scripts/pack-data.mjs" "$out" "$new/web-lite"
node "$root/scripts/single-file.mjs" "$out" "$new/truck-kun.html"
node "$root/scripts/single-file.mjs" "$new/web-lite" "$new/truck-kun-lite.html"

for name in web web-lite truck-kun.html truck-kun-lite.html; do
    rm -rf "${root:?}/build/$name"
    mv "$new/$name" "$root/build/$name"
done
rmdir "$new"
du -sh "$root/build"/*
echo "try it: npx http-server -a 127.0.0.1 -p 8001 '$root/build/web'"
