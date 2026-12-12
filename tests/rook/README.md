# tests/rook — Rook's independent test suites (engine-agnostic)

Python with python-chess: `python3 -m venv .venv-rook && .venv-rook/bin/pip install chess` (workspace root).

| Suite | Run | What |
|---|---|---|
| UCI conformance | `.venv-rook/bin/python tests/rook/uci_conformance.py <engine> [--quick]` | every testable clause of docs/UCI_CONTRACT.md (76 tests, REQUIRED vs RECOMMENDED) |
| Perft differential | `cd tests/rook/perft && make ENGINE_DIR=../../../engine/src OUT=perft_durga && ../../../.venv-rook/bin/python perft_diff.py all -n 600 --cli ./perft_durga` | deep published perft, 28 edge FENs + 600 random positions vs python-chess, make/unmake + zobrist integrity |
| is_pseudo_legal exhaustive | see header of `engine_unit/pseudo_legal_test.cpp` (build against engine/src) | all 65536 encodings vs movegen on ~15k positions |
| Position/SEE/eval review | `scratch/rev/revtest.cpp` (build against engine/src with eval.cpp, tt.cpp) | eval mirror symmetry, is_legal, gives_check, see_ge vs brute force, FEN/zobrist round trip |
| Studio chess core diff | `.venv-rook/bin/python tests/rook/studio_chess/run_diff.py` | studio/web/js/chess vs python-chess: moves, perft, SAN, FEN, game end, PGN |
| Quick probes | `uci_probe.py <engine>`, `tm_probe.py <engine>` | stop race, MultiPV, low-time clock |
| CCRL snapshot | `ccrl/` | raw CCRL Blitz 1CPU list (2026-12-05) used for bench/engines.json list_rating |
