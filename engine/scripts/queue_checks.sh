#!/usr/bin/env bash
# Fixed-size non-regression checks for changes that are fixes, not gainers.
# A gainer SPRT is the wrong test for them and [-5, 0] cannot conclude within
# our 400-game budget, so: fixed 400 games at the dev conditions (4+0.04, 1T,
# 16 MB, UHO, paired), read against the acceptance rule agreed in the team chat
# BEFORE the run (see each run's note). Same mechanics as queue_sprts.sh.
#
#   engine/scripts/queue_checks.sh a1 r2
cd "$(dirname "$0")/../.." || exit 1

commit_run() {
  git add bench/results bench/ledger.jsonl bench/HISTORY.md >/dev/null 2>&1 \
    && git -c user.name=Juno -c user.email=juno@durga.local commit -q -m "bench: $1" \
         -- bench/results bench/ledger.jsonl bench/HISTORY.md >/dev/null 2>&1 || true
}

RULE="${RULE:?set RULE to the acceptance rule agreed in chat, e.g. RULE='accept if 95% CI lower bound > -10 (Wemmbu/Rook, 2026-12-12)'}"

check() {
  local key="$1" label="$2" new="$3" old="$4" note="$5"
  if ! printf '%s\n' $ONLY | grep -qx "$key"; then return; fi
  echo "=== $(date '+%F %T') $label: durga-$new vs durga-$old"
  python3 bench/match.py --label "$label" --tc 4+0.04 --rounds 200 --book uho \
    --note "$note Fixed 400 games, no SPRT. Rule set before the run: $RULE" \
    "$new=bench/bin/durga-$new" "$old=bench/bin/durga-$old" || echo "RUN FAILED: $label"
  commit_run "$label"
}

ONLY="${*:?usage: RULE='...' engine/scripts/queue_checks.sh <a1|r2>...}"

check a1 a1-lockfree-tt a1-tt v0.1-rc2 \
  "A1 lock-free TT (89a9bed) vs 0.1-rc2. Correctness change (the old table is a data race under Lazy SMP); this run checks for a 1-thread regression."
check r2 r2-review-fixes r2-reviewfix r1-reviewfix \
  "R2 review fixes (7a59f23: root scores reset per iteration, continuation sentinel never written) vs R1 (3293c5c, same search as B4)."

echo "CHECKS DONE $(date '+%F %T')"
