#!/usr/bin/env bash
# Fetch (if missing) the pinned Monstrosity VX++ baseline into baseline/ and build
# it with the upstream Makefile. Outputs: baseline/cpp/monstrosity, baseline/cpp/perft_test
# (both ignored by upstream's own .gitignore, so the clone stays clean).
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
sha=5142cc45d5a89125f4899e32add88245c9af708f
if [ ! -d "$root/baseline/.git" ]; then
  git clone --quiet https://github.com/RicKanjilal/MonstrosityVX-v2 "$root/baseline"
fi
have="$(git -C "$root/baseline" rev-parse HEAD)"
[ "$have" = "$sha" ] || git -C "$root/baseline" checkout --quiet "$sha"
if [ -n "$(git -C "$root/baseline" status --porcelain)" ]; then
  echo "ERROR: baseline/ has local modifications; it must stay pristine" >&2; exit 1
fi
make -C "$root/baseline/cpp" all perft
echo "baseline @ $sha built: baseline/cpp/monstrosity"
