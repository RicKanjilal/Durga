#!/usr/bin/env bash
# Generate NNUE training data with the current engine build, under the
# machine-wide CPU lock, in one bounded chunk.
#
#   engine/nnue/datagen.sh <seconds> [nodes=1500] [procs=4] [tag=gen1] [engine=engine/build/durga]
#
# Each process appends to engine/nnue/data/<tag>-<seed>.bin (seed = unix time
# + process index, so chunks never repeat games). Data files are git-ignored;
# engine/nnue/data/MANIFEST.txt records how every file was produced.
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
secs="${1:?usage: datagen.sh <seconds> [nodes] [procs] [tag] [engine]}"
nodes="${2:-1500}"; procs="${3:-4}"; tag="${4:-gen1}"; eng="${5:-$root/engine/build/durga}"
out="$root/engine/nnue/data"; mkdir -p "$out"
base="$(date +%s)"
run() {
  pids=()
  for i in $(seq 1 "$procs"); do
    seed=$((base + i))
    "$eng" datagen out "$out/$tag-$seed.bin" nodes "$nodes" seconds "$secs" seed "$seed" > "$out/$tag-$seed.log" 2>&1 &
    pids+=($!)
  done
  for p in "${pids[@]}"; do wait "$p"; done
  for i in $(seq 1 "$procs"); do
    seed=$((base + i))
    printf '%s  %s-%s.bin  engine=%s sha=%s nodes=%s secs=%s  %s\n' "$(date '+%F %T')" "$tag" "$seed" \
      "$(basename "$eng")" "$(sha256sum "$eng" | cut -c1-12)" "$nodes" "$secs" "$(tail -1 "$out/$tag-$seed.log")" >> "$out/MANIFEST.txt"
  done
}
export -f run 2>/dev/null || true
"$root/tools/cpulock" "juno:datagen-$tag" bash -c "$(declare -f run); base=$base procs=$procs eng='$eng' out='$out' tag='$tag' nodes=$nodes secs=$secs; run"
tail -n "$procs" "$out/MANIFEST.txt"
