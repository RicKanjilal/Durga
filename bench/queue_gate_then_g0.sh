#!/usr/bin/env bash
# Post-recovery queue (Wemmbu): G1 gate first, then the G0 baseline gauntlet in ~25-min chunks.
# Each match.py call takes and releases the heavy CPU lock, so other queued runs interleave.
cd "$(dirname "$0")/.."
commit_run() {   # commit a finished run immediately (power-loss lesson)
  git add bench/results bench/ledger.jsonl bench/HISTORY.md >/dev/null 2>&1 && git commit -q -m "bench: $1" -- bench/results bench/ledger.jsonl bench/HISTORY.md >/dev/null 2>&1 || true
}
python3 bench/match.py --label g1-rc2-vs-vxpp --rounds 200 \
  --note "G1 gate, fresh after the 12:38 power loss voided run durga-0.1rc2-vs-vxpp-a: frozen durga-v0.1-rc2 (commit b4d8de1) vs unmodified VX++, 400 games, quiet machine (light lock only)." \
  durga-v0.1-rc2=bench/bin/durga-v0.1-rc2 vxpp || echo "RUN FAILED: g1-rc2-vs-vxpp"
commit_run g1-rc2-vs-vxpp
echo "GATE DONE $(date '+%F %T')"
for opp in blunder stash-21 weiss-0.10 stash-25 stash-19; do
  python3 bench/match.py --label "g0-vxpp-$opp" --rounds 100 \
    --note "G0 baseline gauntlet (docs/STRENGTH_ROADMAP.md): unmodified VX++ vs $opp, STC tracking conditions." \
    vxpp "$opp" || echo "RUN FAILED: g0-vxpp-$opp"
  commit_run "g0-vxpp-$opp"
done
echo "QUEUE DONE $(date '+%F %T')"
