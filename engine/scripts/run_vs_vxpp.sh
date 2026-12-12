#!/usr/bin/env bash
# One frozen Durga binary against the unmodified VX++ baseline, at the same
# conditions as the 0.1 gate (8+0.08, 1 thread, 16 MB, 8moves book, paired
# openings, concurrency 3). bench/match.py takes the heavy lock itself.
#   engine/scripts/run_vs_vxpp.sh <snapshot tag> <pairs> <note>
cd "$(dirname "$0")/../.." || exit 1
tag="${1:?snapshot tag, e.g. b2-singular}"; pairs="${2:?opening pairs}"; note="${3:?note}"
echo "=== $(date '+%F %T') durga-$tag vs vxpp, $pairs pairs"
python3 bench/match.py --label "$tag-vs-vxpp" --rounds "$pairs" --note "$note" \
  "$tag=bench/bin/durga-$tag" vxpp || echo "RUN FAILED: $tag-vs-vxpp"
git add bench/results bench/ledger.jsonl bench/HISTORY.md >/dev/null 2>&1 \
  && git -c user.name=Juno -c user.email=juno@durga.local commit -q -m "bench: $tag-vs-vxpp" \
       -- bench/results bench/ledger.jsonl bench/HISTORY.md >/dev/null 2>&1 || true
echo "=== $(date '+%F %T') done"
