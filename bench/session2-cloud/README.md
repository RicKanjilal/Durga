# Session 2 scouting runs (cloud container, 2026-12-12) — NOT in the ledger

Results are written wins-draws-losses, as in `bench/HISTORY.md`.

Raw fastchess runs made before `bench/match.py` was set up in the container. They are scouting: no CPU lock,
no `result.json`, other jobs (data generation, builds) shared the four cores. Each directory has the fastchess
config, its log and the PGN. All at 3+0.03, 1 thread, 16 MB. See `docs/SESSION2_CLOUD.md`.

| Dir | What | Book | Games | Result |
|---|---|---|---|---|
| `rr1` | round robin of the eight frozen builds rc2 … R2 | 8moves_v3 | 672 | R2 first (+132 ±44 vs field), rc2 last (−107 ±43) |
| `t1` | `e1-eval` (first tune, game result only, 5 600 games) vs `head` (R2) and `s1-search` | UHO | 40, stopped | e1 lost: 3-3-8 vs head, 2-0-10 vs s1-search. Over-fitted; discarded |
| `t2` | `e2` (tune v2 + search bundle) vs `head` and `s1-search` (R2 eval + search bundle) | UHO | 291, stopped | e2 75-12-10 vs head; e2 68-10-18 vs s1-search; s1-search 29-40-29 vs head |
| `t3` | `e3` (tune v3, 40 000 games) vs `e2`, SPRT [0, 10] | UHO | 800 (cap) | e3 255-342-203, +22.6 ±16.0; SPRT undecided at the cap (LLR 1.90 of 2.94) |
| `nn` | smoke test of the NNUE path: C1 with a (768→128)×2→1 network trained for 143 s on the 3.8 million tuning positions vs C1 with the hand-crafted evaluation | UHO | 30 | network 7-4-19 (30 %); no crash, no time loss, no illegal move |

Binary names: `head` = R2 sources (`aff601b`), `s1-search` = R2 evaluation + search bundle, `e2`/`e3` = tuned
evaluation v2/v3 + search bundle + Syzygy code, `e2-oldsearch` = tuned evaluation v2 + R2 search.
The "Crashed: 1" lines at the end of the `t2` log are the engines being killed when the run was stopped.
