#!/usr/bin/env bash
# Juno's dev-test queue: every engine change since 0.1-rc2, each against its
# predecessor's frozen binary (bench/bin/, see bench/bin/SNAPSHOTS.txt).
# Conditions per docs/RATING_METHODOLOGY.md §4: 4+0.04, 1 thread, 16 MB, UHO
# book, paired openings, at most 200 pairs (400 games) per run.
#
# Each bench/match.py call takes and releases the heavy CPU lock, so other
# queued runs (the G0 gauntlet chunks) interleave. A finished run is committed
# at once (power-loss lesson). Output: engine/build/sprt-queue.log
#
#   engine/scripts/queue_sprts.sh            # run the whole list
#   engine/scripts/queue_sprts.sh b1 b4      # only these steps
cd "$(dirname "$0")/../.." || exit 1

commit_run() {
  git add bench/results bench/ledger.jsonl bench/HISTORY.md >/dev/null 2>&1 \
    && git -c user.name=Juno -c user.email=juno@durga.local commit -q -m "bench: $1" \
         -- bench/results bench/ledger.jsonl bench/HISTORY.md >/dev/null 2>&1 || true
}

# step <key> <label> <new tag> <old tag> <note> [match.py options...]
step() {
  local key="$1" label="$2" new="$3" old="$4" note="$5"; shift 5
  if [ -n "$ONLY" ] && ! printf '%s\n' $ONLY | grep -qx "$key"; then return; fi
  echo "=== $(date '+%F %T') $label: durga-$new vs durga-$old"
  python3 bench/match.py --label "$label" --tc 4+0.04 --rounds 200 "$@" --note "$note" \
    "$new=bench/bin/durga-$new" "$old=bench/bin/durga-$old" || echo "RUN FAILED: $label"
  commit_run "$label"
}

ONLY="$*"

# A1 is a correctness change (the old table was a data race under Lazy SMP), not
# a gainer: fixed 400 games, no SPRT, read as "no measurable regression at 1 thread".
step a1 a1-lockfree-tt a1-tt v0.1-rc2 \
  "A1 lock-free TT (89a9bed) vs 0.1-rc2. Correctness change justified by TSan; this run only checks for a 1-thread regression. Fixed 400 games, no SPRT." \
  --book uho
step a2 a2-staged-movepicker a2-movepick a1-tt \
  "A2 staged move picker (21ecb44) vs A1. Gainer bounds." --sprt 0 10
step a3 a3-cont-capture-history a3-history a2-movepick \
  "A3 continuation + capture history, null-move stack fix (e564487) vs A2. Gainer bounds." --sprt 0 10
step b1 b1-search-hygiene b1-hygiene a3-history \
  "B1 search hygiene bundle: IIR, TT-corrected eval, best-move rule, 50-move TT guard (209446e) vs A3. Gainer bounds." --sprt 0 10
step b2 b2-singular-extensions b2-singular b1-hygiene \
  "B2 singular extensions with multi-cut and negative extension (48a455d) vs B1. Gainer bounds. Scaling-sensitive: needs LTC before a tag." --sprt 0 10
step b4 b4-time-management b4-timeman b2-singular \
  "B4 time management (0f22a12) vs B2. Gainer bounds. Scaling-sensitive: needs LTC before a tag." --sprt 0 10

echo "QUEUE DONE $(date '+%F %T')"
