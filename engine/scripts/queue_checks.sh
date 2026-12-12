#!/usr/bin/env bash
# Non-regression checks for changes that are fixes, not gainers. The rules were
# set by Rook on 2026-12-12 (group chat, before any of these games existed) and
# amend docs/RATING_METHODOLOGY.md §4. Dev conditions: 4+0.04, 1 thread, 16 MB,
# UHO book, paired openings. Same mechanics as queue_sprts.sh: each run takes
# the heavy lock through bench/match.py and is committed when it finishes.
#
#   engine/scripts/queue_checks.sh a1 r2
cd "$(dirname "$0")/../.." || exit 1

commit_run() {
  git add bench/results bench/ledger.jsonl bench/HISTORY.md >/dev/null 2>&1 \
    && git -c user.name=Juno -c user.email=juno@durga.local commit -q -m "bench: $1" \
         -- bench/results bench/ledger.jsonl bench/HISTORY.md >/dev/null 2>&1 || true
}

# check <key> <label> <new tag> <old tag> <note incl. rule> [match.py options...]
check() {
  local key="$1" label="$2" new="$3" old="$4" note="$5"; shift 5
  if ! printf '%s\n' $ONLY | grep -qx "$key"; then return; fi
  echo "=== $(date '+%F %T') $label: durga-$new vs durga-$old"
  python3 bench/match.py --label "$label" --tc 4+0.04 --book uho "$@" --note "$note" \
    "$new=bench/bin/durga-$new" "$old=bench/bin/durga-$old" || echo "RUN FAILED: $label"
  commit_run "$label"
}

ONLY="${*:?usage: engine/scripts/queue_checks.sh <a1|r2>...}"

check a1 a1-lockfree-tt a1-tt v0.1-rc2 \
  "A1 lock-free TT (89a9bed) vs 0.1-rc2. Kept on correctness grounds (the old table is a data race under Lazy SMP); this run is for the record. Fixed 400 games, no SPRT. Rule (Rook, 2026-12-12, set before the run): investigate before anything builds on A1 only if the 95% CI upper bound is < 0, or if bench NPS drops more than 3% (median of 5, under the heavy lock)." \
  --rounds 200
check r2 r2-review-fixes r2-reviewfix r1-reviewfix \
  "R2 review fixes (7a59f23: root scores reset per iteration, continuation sentinel never written) vs R1 (3293c5c, same search as B4). Rule (Rook, 2026-12-12, set before the run): non-regression SPRT [-5, 0], cap 300 pairs. H0 -> revert. Inconclusive at the cap -> keep (it fixes a real defect) unless the point estimate is below -5." \
  --rounds 300 --sprt -5 0

echo "CHECKS DONE $(date '+%F %T')"
