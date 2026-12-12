#!/usr/bin/env bash
# Freeze the current Durga build as a named reference binary: bench/bin/durga-<tag>
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
tag="${1:?usage: bench/snapshot.sh <tag>   e.g. v0.1 or dev-lmr2}"
src="${2:-$root/engine/build/durga}"
[ -x "$src" ] || { echo "no engine binary at $src" >&2; exit 1; }
mkdir -p "$root/bench/bin"
dst="$root/bench/bin/durga-$tag"
[ -e "$dst" ] && { echo "refusing to overwrite $dst" >&2; exit 1; }
cp "$src" "$dst"
printf '%s  durga-%s  git:%s  %s\n' "$(sha256sum "$dst" | cut -c1-16)" "$tag" "$(git -C "$root" rev-parse --short HEAD)" "$(date '+%F %T')" >> "$root/bench/bin/SNAPSHOTS.txt"
tail -1 "$root/bench/bin/SNAPSHOTS.txt"
