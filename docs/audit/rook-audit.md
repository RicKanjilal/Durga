# Independent audit of Monstrosity VX++ (baseline)

Auditor: Rook (QA / independent reviewer). Written independently of Juno's `docs/engine/AUDIT.md`.
Subject: `baseline/` = upstream `RicKanjilal/MonstrosityVX-v2` @ `5142cc45d5a89125f4899e32add88245c9af708f`, read-only.
Build: `cd baseline/cpp && make && make perft` with g++, `-O3 -march=native -flto`, i5-1135G7. Clean build, no warnings.

Labels: **CONFIRMED** means reproduced by a test or by instrumentation, and the command is given.
**CODE** means it follows directly from reading the cited lines and needs no further reproduction.
**SUSPECTED** means plausible but not demonstrated.

---

## 1. Architecture (as found)

| Layer | Files | Notes |
|---|---|---|
| Types / move encoding | `types.h` | 16-bit move (from, to, 2-bit promo, 2-bit flag), tapered `ScorePair`, `VALUE_MATE=32000`, `MAX_PLY=128` |
| Bitboards | `bitboard.cpp/h` | magic bitboards, magics found at start-up by a seeded runtime search |
| Position | `position.cpp/h` | mailbox + bitboards, `StateInfo` linked list, incremental Zobrist + pawn key, pins/checkers cache, SEE (`see_ge`), repetition counter |
| Move generation | `movegen.cpp/h` | templated pseudo-legal generation (`GEN_ALL`, `GEN_CAPTURES`). Legality is checked by `Position::is_legal` in the search loop |
| Evaluation | `eval.cpp` | tapered HCE: material, PST, mobility, pawn structure, passed pawns, outposts, rooks, bishop pair, king-zone attacks, tempo. No pawn hash, no eval cache |
| TT | `tt.cpp/h` | 4 × 16-byte entries per 64-byte cluster, `key % count` indexing, 16-bit key check, 6-bit generation |
| Search | `search.cpp` | ID + aspiration, PVS, NMP, RFP, razoring, futility, LMP, LMR, SEE pruning, IID, check extension, killers, history, countermoves, qsearch. Lazy SMP, with only the TT shared |
| UCI | `uci.cpp` | main loop on the stdin thread, search on a worker `std::thread`, options `Hash` and `Threads` only |
| Python | `engine.py`, `VX.py`, `uci.py`, ... | original pure-Python engine (VX+) plus pygame GUI. Historical baseline only |

## 2. Strengths (verified)

* **Move generation is correct.** On top of the 6 standard perfts, my independent harness `tests/rook/perft/` found 0 mismatches:
  * 42/42 curated cases. These are published counts at deeper depths (startpos d6, kiwipete d5, pos3 d7, pos4 and its colour mirror d5, pos5 d5, pos6 d5), plus 28 edge-case FENs (ep pins/discoveries, castling through check, rights loss, underpromotion captures, double check, mate, stalemate) checked against python-chess.
  * 600/600 random positions at depth 3 against python-chess.
  * 35/35 make/unmake + Zobrist integrity runs. At every node the incremental key, pawn key and checkers are recomputed from FEN and compared.
* Perft speed is high: 100–190 Mnps with bulk counting. Move generation is not a bottleneck.
* The search has the standard modern feature set, and the code is compact and readable (~2.3 kLOC C++).

## 3. Bugs and defects

### Search / TT

| # | Sev | Where | Finding | Evidence |
|---|---|---|---|---|
| S1 | **critical** | `search.cpp:643-645` | `go()` copies the root to each thread via `pos.fen()` → `Position::set`. This **drops the StateInfo history**, so repetition detection never sees pre-root positions. The engine will repeat into threefold draws from winning positions and fail to steer into them from losing ones. The 50-move counter survives only because it is in the FEN. | CODE |
| S2 | major | `search.cpp:390-405` | Futility, LMP and SEE pruning `continue` **after** `++legal_moves` and with no "at least one move searched" guard. If every move is pruned, the node returns `best_value = -VALUE_INF` (a mated-range score), and that gets stored in the TT. | CONFIRMED: instrumented build (`tests/rook/scratch/infprobe`) counted 1024 / 231 / 368 such returns in depth-13 searches of 3 positions |
| S3 | major | `search.cpp:488-489` | TT bound for PV nodes is `EXACT` whenever `best_move != NONE`. Because `best_move` is set for any `v > best_value`, PV **fail-lows are stored as EXACT** and later produce wrong TT cutoffs. Should be `best_value > alpha_orig ? EXACT : UPPER`. | CONFIRMED: same instrumentation, 392 / 271 / 163 cases per search |
| S4 | minor | `search.cpp:484`, `Stack::excluded` | Singular-extension scaffolding exists (`excluded`) but is never set. Dead code. | CODE |
| S5 | minor | `search.cpp:539` | An interrupted iteration is discarded entirely, even when a new best root move was already proven. That throws away information, but it isn't a correctness problem. | CODE |
| S6 | minor | `search.cpp:661` | Only thread 0's result is used. Helper threads' deeper completed iterations are ignored (simple Lazy SMP, no voting). | CODE |
| S7 | minor | `tt.cpp:38` | Index by `key % cluster_count` costs a 64-bit division per probe. Use a multiply-high (`(key * n) >> 64`). | CODE |
| S8 | minor | `tt.cpp`, Lazy SMP | TT entries are read and written non-atomically by several threads, and there's no key/data XOR check. A torn entry can yield a wrong score cutoff (not just a wrong move). The README calls this harmless. It is rare, but it is not "never correctness". | CODE / SUSPECTED impact |
| S9 | minor | `position.cpp:499` | `halfmove_clock >= 100` is a draw even when the side to move is checkmated. Mate must take precedence. | CODE |

### Time management

| # | Sev | Where | Finding | Evidence |
|---|---|---|---|---|
| T1 | major | `search.cpp:612-635` | The hard limit is `4 × budget` and **is not capped by the remaining clock**. `budget = min(time/(mtg+2) + inc/2, time-50)`, so with a small clock and a large increment the hard limit exceeds the time left. The only protection is the soft stop (`elapsed*2 > budget`) at iteration boundaries. No `Move Overhead`. | CONFIRMED near-miss: `tests/rook/tm_probe.py`, wtime 1000 winc 5000 → 974 ms used. No flag seen in 16 trials, but there is no margin left for GUI/IPC latency |
| T2 | weakness | same | No stability / score-drop / best-move-change scaling. Sudden death assumes 30 moves to go forever. | CODE |

### UCI

| # | Sev | Where | Finding | Evidence |
|---|---|---|---|---|
| U1 | **critical** | `uci.cpp start_search` + `search.cpp:627` | **Stop race.** `stop` sent right after `go infinite` is lost: `Search::go` sets `stop_flag=false` after the UCI thread has already set it to true. The UCI thread then blocks in `join()` forever. Every GUI analysis toggle hits this. | CONFIRMED: `tests/rook/uci_probe.py` → 30/30 hangs |
| U2 | major | `uci.cpp` | Illegal / inconsistent FEN (side not to move in check) **segfaults** the engine. The contract requires malformed input never to crash. | CONFIRMED by perft-harness author (rc = -11). To be re-checked in the conformance suite |
| U3 | major | `uci.cpp` | Missing `MultiPV`, `Move Overhead`, `searchmoves`, `perft`, `d`, `eval`, `bench` signature, `bestmove 0000` for no-legal-move roots, `lowerbound/upperbound`, `currmove`. | CODE / conformance suite |
| U4 | minor | `uci.cpp setoption` | Only single-word option names are parsed, matching is case-sensitive, and values aren't clamped. | CODE |
| U5 | minor | `uci.cpp bench` | Leaves global `pos` pointing at a dead stack `StateInfo`. Any `go` after `bench` without a new `position` is UB. | CODE |
| U6 | minor | `uci.cpp state_pool[1024]` | A move list longer than ~1022 plies overflows a static array. | CODE |
| U7 | minor | `uci.cpp` | `go` or `position` while a `go infinite` is running blocks the input loop forever. That's spec-legal (the client must `stop` first), but the engine should still stop the old search itself. | CODE |

(Evaluation, SEE and `gives_check` review: see §4, pending helper results.)

## 4. Evaluation review

_Pending. The eval symmetry test and the SEE / `gives_check` exhaustive checks are running._

## 5. Strength claims in the upstream README: assessment

| Claim | Basis | Assessment |
|---|---|---|
| "~2900 Elo" (badge) | 30 games vs Blunder 8.5.5, 0.5 s/move, **4 threads**, 16 openings | **Not credible as a rating.** A 78.3 % score over 30 games is +223 Elo, but the 95 % CI on that difference runs from about +97…+451 (no draws) to +143…+333 (all 13 non-wins being draws), so roughly ±100–175 Elo either way. The README's "±77" is too narrow whatever the W/D/L split was. Fixed-time-per-move with 4 threads matches no rating list's conditions, and the CCRL figure for Blunder comes from a different TC and hardware. |
| "single-thread ~2750–2800" | 2900 minus a "+147 SMP" self-match | Derived by subtracting one noisy number (40 games, ±60 by its own account) from another. Not a measurement. |
| Stockfish `UCI_LimitStrength` ladder | 30 games each | The README itself admits this scale is unreliable. |
| "+147 Elo for Lazy SMP" | 40 games, 8 threads vs 1 on 4 physical cores | Small sample, and self-play inflates gains. Treat as "SMP helps", not a number. |

**Conclusion:** the baseline's strength is **unknown** until the harness (T6) runs a gauntlet under `docs/RATING_METHODOLOGY.md`. None of the README figures may be quoted as Durga's or VX++'s rating.

## 6. Testing gaps found

* No automated tests apart from 6 perft positions at shallow depth. No CI.
* No search regression signature (`bench` prints time only, not nodes), so functional changes are invisible.
* No UCI conformance tests, no time-management tests, no tactical (mate/WAC-style) suite, no eval symmetry test.
* Match scripts (`cpp/match.py`, `smp_match.py`) use small game counts and no SPRT.

Delivered by Rook so far (`tests/rook/`):
* `perft/`: differential perft vs python-chess, curated deep perft, hash/make-unmake integrity. Engine-agnostic via `ENGINE_DIR`.
* `uci_probe.py`, `tm_probe.py`: quick adversarial probes.
* `uci_conformance.py`: full `docs/UCI_CONTRACT.md` conformance suite (in progress).
* `scratch/infprobe`: instrumented search used for S2/S3.

## 7. Sign-off requirements for Durga versions (Rook)

A `durga-vX.Y` tag gets my sign-off only if:
1. `tests/rook/perft` curated + hashcheck + random(≥500) all pass against the new engine.
2. `uci_conformance.py` has 0 REQUIRED failures, including the 30× stop race, the clock tests and MultiPV.
3. S1, S2, S3, U1 and U2 are fixed, each with a regression test that failed on the baseline.
4. `bench` is deterministic and its node signature is in the commit message.
5. Any strength claim in the release notes points at a `bench/HISTORY.md` entry with W/D/L, Elo ± 95 % CI (or SPRT LLR and bounds), TC, hardware, threads, hash and opening set.
