#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/tools.sh"
[[ "${1:-}" =~ ^[a-z0-9-]+$ ]] || fail 'usage: add-patch.sh short-name'
need git
[[ -d "$work/project/.git" ]] || fail 'run scripts/recover.sh first'
project_git add -A
if project_git diff --cached --quiet; then fail 'nothing changed in work/project'; fi
mkdir -p "$root/patches"
number=$(printf '%04d' $(($(find "$root/patches" -name '*.patch' | wc -l) + 1)))
project_git diff --cached --binary > "$root/patches/$number-$1.patch"
project_git commit -qm "$1"
echo "wrote patches/$number-$1.patch"
