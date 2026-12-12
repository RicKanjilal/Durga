# Baseline: Monstrosity VX++ (frozen)

The original engine, preserved untouched as the permanent reference point.

- Upstream: https://github.com/RicKanjilal/MonstrosityVX-v2
- Pinned commit: `5142cc45d5a89125f4899e32add88245c9af708f`
- Location: `baseline/` — a pristine clone. **Read-only for everyone.** It is ignored by
  the workspace repository; provenance is the pinned SHA above.
- Binaries: `baseline/cpp/monstrosity` (UCI engine), `baseline/cpp/perft_test`, built by the
  upstream Makefile (`-std=c++17 -O3 -DNDEBUG -march=native -flto -pthread`).
- Reproduce from nothing: `tools/build_baseline.sh` (clones if missing, verifies the SHA
  and a clean tree, builds).

Durga's first commit in `engine/` is a verbatim copy of `baseline/cpp/`; every Durga
version is measured against `baseline/cpp/monstrosity`. See `bench/HISTORY.md`.
