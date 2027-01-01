root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
work="$root/work"
tools="$work/tools"
unity_version='6000.0.67f1'
mkdir -p "$tools/dl"

fail() { echo "error: $*" >&2; exit 1; }

need() { local tool; for tool in "$@"; do command -v "$tool" >/dev/null || fail "$tool is needed"; done; }

setting() {
    local saved="$work/$1.path" value="${3:-}"
    if [[ -z "$value" && -f "$saved" ]]; then value="$(<"$saved")"; fi
    realpath -ms "${value:-$2}"
}

remember() { printf '%s' "$2" > "$work/$1.path"; }

project_git() { git -C "$work/project" -c user.name=local -c user.email=local@localhost -c commit.gpgsign=false -c core.autocrlf=false "$@"; }

find_unity() {
    unity="$(setting unity "$HOME/Unity/Hub/Editor/$unity_version/Editor/Unity" "${UNITY:-}")"
    [[ -x "$unity" ]] || fail "install Unity $unity_version, or run with UNITY=/path/to/Editor/Unity"
    [[ -d "$(dirname "$unity")/Data/PlaybackEngines/WebGLSupport" ]] || fail 'add WebGL Build Support to that Unity version'
    remember unity "$unity"
}

unpack() {
    if [[ -d "$2" ]]; then return; fi
    rm -rf "$2.part"
    mkdir "$2.part"
    if [[ "$1" == *.zip ]]; then unzip -q "$1" -d "$2.part"; else tar -xf "$1" -C "$2.part"; fi
    mv "$2.part" "$2"
}

fetch() {
    if [[ -f "$3" ]] && echo "$2  $3" | sha256sum -c --status; then return; fi
    echo "downloading $(basename "$3")"
    curl -fL --progress-bar -o "$3.part" "$1"
    echo "$2  $3.part" | sha256sum -c --status || fail "wrong checksum for $1"
    mv "$3.part" "$3"
}
