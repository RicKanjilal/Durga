#!/bin/bash
# bench/screen.sh - fixed-node screening match between two builds (fast, not evidence).
#
#   bench/screen.sh <tag> <engine A> <engine B> [rounds=500] [nodes=5000] [concurrency=4]
#   AOPT="option.X=1" BOPT="option.X=2" bench/screen.sh ...     # UCI options for A / for B
#
# Each round is one opening played with both colours, so games = 2 x rounds. Every move is searched
# to a fixed number of nodes, so the result does not depend on machine load or on the clock, and
# 1000 games at 5000 nodes take a couple of minutes on four cores. That makes it a cheap first look
# at an evaluation or search idea before spending a real-time-control SPRT on it.
#
# What it is not: a result. Nothing here goes to the ledger. A fixed node count hides speed
# differences (a slower evaluation is not punished) and the searches are shallow. Anything that
# looks good here still has to pass  bench/match.py --sprt 0 10  at a real time control.
#
# Output: bench/screen/<tag>/log.txt (fastchess output) and one summary line.
set -e
tag=$1; A=$2; B=$3; rounds=${4:-500}; nodes=${5:-5000}; conc=${6:-4}
if [ -z "$B" ]; then sed -n '2,6p' "$0"; exit 1; fi
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
A="$(realpath "$A")"; B="$(realpath "$B")"
out="$ROOT/bench/screen/$tag"
mkdir -p "$out"; cd "$out"
"$ROOT/third_party/fastchess/fastchess" \
  -engine cmd="$A" name=A-$(basename "$A") $AOPT -engine cmd="$B" name=B-$(basename "$B") $BOPT \
  -each tc=inf nodes=$nodes option.Hash=16 option.Threads=1 proto=uci \
  -openings file="$ROOT/third_party/books/UHO_Lichess_4852_v1.epd" format=epd order=random -srand ${SEED:-7} \
  -rounds $rounds -games 2 -repeat -concurrency $conc \
  -resign movecount=3 score=600 twosided=true -draw movenumber=40 movecount=8 score=10 \
  -ratinginterval 0 > log.txt 2>&1
echo "$tag: A=$(basename "$A") vs B=$(basename "$B"), $nodes nodes/move: $(grep -E '^Elo|^Games' log.txt | tail -2 | tr '\n' ' ')"
