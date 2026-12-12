#!/usr/bin/env bash
# Multi-threaded and timing-sensitive engine checks. These are NOT light jobs:
# run under the heavy lock, e.g.
#   tools/cpulock juno:mt-checks engine/scripts/mt_checks.sh [binary]
# Needs build/durga-tsan (make tsan) for the ThreadSanitizer part.
cd "$(dirname "$0")/../.." || exit 1
bin="${1:-engine/build/durga-dev}"
echo "=== $(date '+%F %T') mt checks on $bin ($(sha256sum "$bin" | cut -c1-16)), HEAD $(git rev-parse --short HEAD)"
echo "--- full developer suite (includes the 4-thread test)"
python3 engine/tests/run_tests.py "$bin" --quick | grep -v '^PASS  perft'
echo "--- Rook's contract conformance suite"
python3 tests/rook/uci_conformance.py "$bin" 2>&1 | tail -15
if [ -x engine/build/durga-tsan ]; then
  echo "--- ThreadSanitizer, 4 threads: go/stop, MultiPV, Threads resize, ucinewgame, jobs"
  rm -f engine/build/tsan-report.*
  export TSAN_OPTIONS="log_path=$PWD/engine/build/tsan-report halt_on_error=0"
  for f in threads-and-hash go-stop-race stop-latency multipv stop-right quit-during stop-aborts tiny-budget quit-and-eof; do
    python3 engine/tests/run_tests.py engine/build/durga-tsan --quick --filter "$f" | grep '^PASS\|^FAIL' | cut -c1-200
  done
  printf 'setoption name Threads value 4\nsetoption name MultiPV value 3\nposition startpos moves e2e4 e7e5\ngo movetime 1500\n' > engine/build/tsan-in.txt
  ( cat engine/build/tsan-in.txt; sleep 2.5; printf 'ucinewgame\nsetoption name Threads value 2\ngo depth 9\n'; sleep 4; printf 'bench 5\n'; sleep 6; echo quit ) \
    | engine/build/durga-tsan | grep -c '^bestmove' | sed 's/^/bestmove lines: /'
  n=$(ls engine/build/tsan-report.* 2>/dev/null | wc -l)
  echo "TSan report files: $n"
  [ "$n" -gt 0 ] && head -30 engine/build/tsan-report.* | cut -c1-200
fi
echo "=== $(date '+%F %T') done"
