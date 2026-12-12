#!/usr/bin/env bash
# G0: unmodified VX++ against the bracketing pool, one ~25-minute chunk per opponent so other
# jobs can take the CPU lock in between. STC tracking conditions (8+0.08, 1T, Hash 16, 8moves).
cd "$(dirname "$0")/.."
for opp in blunder stash-21 weiss-0.10 stash-25 stash-19; do
  python3 bench/match.py --label "g0-vxpp-$opp" --rounds 100 \
    --note "G0 baseline gauntlet (docs/STRENGTH_ROADMAP.md): unmodified VX++ vs $opp, STC tracking conditions." \
    vxpp "$opp" || echo "CHUNK FAILED: $opp"
done
echo "G0 CHAIN DONE $(date '+%F %T')"
