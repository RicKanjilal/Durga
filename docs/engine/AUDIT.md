# Engine audit and development plan — Monstrosity VX++ → Durga

Author: Juno (engine). Scope: the C++ engine in `baseline/cpp/` at upstream `5142cc4`,
as read line by line, built, profiled and partly re-implemented in `engine/`.
Rook's independent correctness audit is `docs/audit/rook-audit.md`; where we overlap,
the finding carries his label (#n, En, Pn). This document feeds Wemmbu's technical
report and `docs/STRENGTH_ROADMAP.md`.

Everything stated as fact here was read in the source or measured on this machine.
Expected gains in §6 are **priors from general engine-development experience, not
measurements**; each becomes a number only when the harness produces one.

## 1. Architecture of the baseline (2,800 lines of C++17)

| File | Lines | Role |
|---|---|---|
| `types.h` | 127 | 16-bit move encoding (from, to, promo, flag), piece/square enums, mate scores, `ScorePair` (mg, eg) |
| `bitboard.{h,cpp}` | 329 | Attack tables; plain magic bitboards with magics **searched at startup**; `BETWEEN_BB`, `LINE_BB` |
| `position.{h,cpp}` | 701 | Bitboards by piece type + colour occupancy + mailbox; `StateInfo` chain (Stockfish style) holding castling, ep, 50-move clock, zobrist, pawn zobrist, checkers, pin data, repetition marker; `make_move`/`unmake_move`, null move, `is_legal`, `gives_check`, SEE |
| `movegen.{h,cpp}` | 184 | Pseudo-legal generation: all / captures(+queen & knight promotions) / quiets. `GEN_EVASIONS` is declared but generates everything |
| `eval.{h,cpp}` | 386 | Hand-crafted tapered eval: PeSTO material + PSTs, Stockfish-11-style mobility tables, bishop pair, rook files / 7th, outposts, doubled / isolated / passed pawns, a crude king-attack term, tempo |
| `tt.{h,cpp}` | 137 | 4-entry clusters of 10-byte entries, 16-bit key check, generation + depth replacement, shared by all threads without synchronisation |
| `search.{h,cpp}` | 711 | Iterative deepening, aspiration windows, PVS, TT cutoffs, null-move pruning, reverse futility, razoring, futility, LMP, SEE pruning, LMR (log table + history), check extension, IID, killers / history / countermoves, quiescence with SEE + delta pruning, Lazy SMP |
| `uci.cpp` | 222 | Command loop; search on a worker thread |

Python side (`engine.py`, `VX.py`, `uci.py`, …): the original python-chess engine and a
pygame GUI, plus `engine_cpp.py` (subprocess wrapper around the C++ binary) and match
scripts. Not part of the C++ engine's strength; left untouched in `baseline/`.

## 2. Strengths worth keeping

* **Move generation and make/unmake are correct.** 21 perft positions including the
  usual edge cases match published counts (`engine/tests/run_tests.py`); Rook's
  independent differential found 0 mismatches. This is the foundation; Durga keeps it.
* Clean, small, readable code with a sensible module split and no global search state
  outside one `Thread` struct per thread — Lazy SMP was added the right way round.
* The search already has the standard skeleton (PVS, NMP, LMR, TT, aspiration, qsearch
  with SEE), so strength work is refinement and addition, not a rewrite.
* Legality is checked lazily with pin data instead of make/unmake; `gives_check` avoids
  making moves. Both are the right design.

## 3. Defects found (and their status in Durga 0.1-rc2)

Correctness / protocol — all fixed in `engine/` (commits `d29b104`, `b4d8de1`):

| # | Defect in the baseline | Consequence | Fix |
|---|---|---|---|
| #2 | Search threads are initialised from a FEN (`search.cpp:643`) | Game history lost: no repetition detection against pre-root positions; walks into threefold when winning, misses it when losing | Start FEN + move list replayed into every thread |
| — | `is_draw` treats any earlier occurrence as a draw, including across null moves | Positions seen once before the root scored 0 | In-tree repetition = draw, pre-root needs a true threefold; walk stops at null moves and irreversible moves |
| #3 | Futility / SEE / LMP can prune every move of a node | Node returns `-VALUE_INF`, stored in the TT as a bound → bogus mate-range scores | No move-loop pruning until one move has a non-losing score |
| #4 | PV nodes that fail low stored as `TT_EXACT` | Wrong TT cutoffs | Exact only if alpha was raised |
| #1 | `stop_flag` cleared by the search thread | `go` + immediate `stop` hangs forever (30/30) | Cleared on the command thread before the worker exists |
| — | `go infinite` prints `bestmove` when depth 128 / mate is reached; `go`/`position`/`setoption` during an infinite search deadlock | Protocol violations a GUI hits daily | Infinite waits for `stop`; state-changing commands stop first |
| #5 | Hard time limit = 4 × budget, not capped by the clock; `wtime 0` = unlimited search | Time losses at short controls | Budgets capped below remaining time minus `Move Overhead`; exhausted clock → immediate move |
| P1 | No FEN validation; castling rights without the rook; `state_pool[1024]` | Crashes / UB on bad input or long games | `Position::set` validates and returns false; state storage grows |
| P7 | En-passant square hashed from the FEN even when no capture is possible, but not after `make_move` | Same position, two keys | One rule in both places |
| P2/P3 | `gives_check` misses castling checks and en-passant discovered checks | Wrong extensions / pruning exemptions | Handled; cross-checked by `verify` |
| P4 | `see_ge` returns true for every promotion, approximates en passant, lets the king recapture onto an attacked square | Mis-ordered and mis-pruned captures | Proper exchange for all three |
| E1 | `QUEEN_EG` PST: ranks 4, 5, 7 corrupted | Endgame eval penalises a centralised queen | Restored |
| — | No MultiPV, `searchmoves`, `Clear Hash`, multi-word option names, `bestmove 0000`; output from two threads can interleave | Studio cannot use it | Implemented per `docs/UCI_CONTRACT.md` |
| — | Magics searched at every start (0.74 s measured) | Slow engine spawn in matches and in Studio | PEXT indexing under BMI2 (0.07 s). Non-BMI2 fallback still searches — to be hardcoded |

Still open (design debt, not yet touched):

* **The TT is a formal data race under `Threads > 1`**: plain structs read and written
  from several threads, and `probe()` *writes* (generation refresh) on every hit. In
  practice the engine tolerates torn entries because a TT move is only compared against
  generated moves, never played blindly — but that property must be preserved
  deliberately, and the current layout blocks a staged move picker (which needs a
  pseudo-legality test for the TT move; `is_pseudo_legal` is declared but not defined).
* TT index is `key % cluster_count` (a 64-bit division per probe), no prefetch,
  16-bit verification key, ageing by "different generation ⇒ replace".
* Fail-low nodes store the move with the highest fail-soft score as the TT move,
  i.e. noise, and that overwrites a previously good TT move.
* All helper threads search the same depth sequence; the main thread's move is always
  chosen (no vote across threads).
* Soft time management is a single rule (`elapsed × 2 > budget` between iterations): no
  best-move stability, no score-drop extension, no node-fraction scaling.

## 4. Where the time goes (measured)

`gprof`, `-O2 -pg`, `bench 12`, single thread, machine under load (ratios are stable,
absolute speed is not):

| Function | Share |
|---|---|
| `Eval::evaluate` | 35 % |
| `pick_next` (selection sort over the whole move list) | 13 % |
| `TT::probe` (cache miss + 64-bit modulo) | 11 % |
| `attackers_to` + `see_ge` + `gives_check` | 13 % |
| move generation | 7 % |
| `make_move` / `unmake_move` / `update_check_info` | 4 % |

Observations:

* **77 % of nodes call the full evaluation**, which recomputes material, PSTs and phase
  from scratch, loops over squares to build passed-pawn masks, and has no pawn hash
  (the pawn key is maintained but never used). Rook measured −30 % eval time from
  precomputed pawn masks alone.
* Every node generates **all** pseudo-legal moves and runs SEE on every capture before
  the first move is tried, although most cut nodes need only the TT move.
* Search speed on this machine: ≈1.5 M nps idle, ≈0.7–0.9 M nps when the box is busy
  (Wemmbu's and my measurements). Comparable engines with a hand-crafted eval reach
  3–5 M nps on this class of CPU; a small NNUE typically lands around 1–1.5 M nps.

## 5. Testing and benchmarking gaps in the baseline

* Tests: one perft program with six positions. No regression suite, no UCI tests, no
  sanitizer builds, no determinism check (`bench` printed milliseconds, not nodes).
* Strength claims in the README ("~2900", "+147 Elo SMP") rest on 30- and 40-game
  matches at non-standard conditions (Rook #7). **The baseline's rating is unknown.**
* No opening book, no SPRT, no ledger.

Now in place: `engine/tests/run_tests.py` (40 tests: perft incl. edge cases, bench
signature, UCI conformance), `make debug` (ASan + UBSan) and `make tsan`, `verify N`
in the engine, Rook's suites in `tests/rook/`, and Wemmbu's fastchess harness with a
permanent ledger in `bench/`.

## 6. Development plan

Rule for every item: one change, bench signature in the commit, SPRT against the
previous accepted build, result in the ledger whether it passes or not.

### Stage A — search infrastructure (enables everything after it)

| Item | Why | Prior |
|---|---|---|
| A1. TT rewrite: lock-free packed entries (no torn reads acted upon), no write on probe, multiply-shift index, prefetch, depth/age replacement, `is_pseudo_legal` for TT moves | Removes the data race; prerequisite for A2 | small alone, large as an enabler |
| A2. Staged move picker (TT move → good captures by MVV + capture history → killers/counter → quiets by history → bad captures), partial insertion sort | Removes 13 % `pick_next` + most SEE/generation cost at cut nodes | speed, + ordering |
| A3. History family: butterfly + continuation history (1, 2, 4 plies) + capture history, with gravity; history-based pruning and LMR terms | Ordering quality is the single biggest lever in a PVS/LMR search | large |
| A4. TT move only from moves that raised alpha; static-eval reuse; "TT-PV" flag | Stops ordering noise | small–medium |

### Stage B — selectivity (each SPRT-tested separately)

Singular extensions (+ multi-cut, negative extensions); internal iterative reductions in
place of IID; ProbCut; improved NMP (verification at high depth, eval-based reduction);
LMR retune with continuation history, cut-node / TT-PV / improving terms; quiescence
checks at depth 0 and proper evasion generation; razoring and futility margins retuned;
correction history for the static eval; aspiration window and time management rework
(best-move stability, score trend, node fraction of the best move); Lazy SMP depth
skipping and thread voting. Parameters then tuned with SPSA under the harness.

### Stage C — evaluation: NNUE (the only realistic road to the target)

A hand-crafted eval of this kind tops out several hundred Elo below the engines at
3500 on CCRL Blitz; every engine in that range uses an efficiently updatable network.
Plan:

1. **Data generation mode in the engine** (`durga datagen`): self-play at fixed nodes
   with randomised openings, positions filtered (not in check, quiet best move), each
   stored with search score and game result in a compact binary format. Runs
   whenever the CPU lock is free. Early, because it is wall-clock-bound on 4 cores.
2. **Trainer in C++** (no Python packages are installable here): Adam, sparse
   accumulator updates, blended score/result target, multi-threaded.
3. **Inference**: `(768 → N)×2 → 1`, perspective accumulators updated incrementally in
   `make_move`, SCReLU, AVX2/AVX-512 with a scalar fallback, weights embedded in the
   binary. Start with N = 128–256 and no king buckets; grow as data allows.
4. Iterate: net v1 from HCE-labelled data → regenerate data with net v1 → net v2 …
   Each net is accepted only by match result against the previous one.

Hand-crafted eval work is limited to what the bootstrap needs (pawn-mask speedups,
the PST fix). Texel-tuning the old eval is deliberately **not** planned: the same
machine time buys more as NNUE training data. If the first network does not beat the
hand-crafted eval, that decision is revisited with the measurement in hand.

### Stage D — endgame and extras

Syzygy probing (if tablebases are available to the test setup), pondering,
`UCI_Chess960` only if a rating list needs it.

## 7. What limits us (stated plainly)

* **Compute.** Four cores shared by the whole team. A [0, 10] SPRT costs 10–60 minutes
  of exclusive machine time; small-gain patches (2–5 Elo) cannot be resolved
  individually here and will be tested in bundles. NNUE data volume is bounded by
  wall-clock. **The generation rate has not been measured yet**: the only run so far is
  a 20-game smoke test (1,916 positions, 186 positions/s, one process, 3,000 nodes per
  move, on a loaded machine). My working estimate of a few million positions per hour
  on three cores is an estimate until the first chunk under the CPU lock reports a
  number. Top engines train on billions.
* **Therefore:** the order of work is chosen by Elo per machine-hour — infrastructure
  and ordering first, the big selectivity items next, NNUE as soon as the datagen can
  run in the background. Where we actually stand is whatever the ledger says.

## 8. Implementation status at the end of the first session (2026-12-12, 13:45)

What exists in `engine/` on `main`, in commit order. "Bench" is the fixed-depth node
signature (`durga bench`, depth 11). "Checks" lists what was actually run on that
commit. **"Measured" is the only column that says anything about playing strength, and
it is empty for everything after 0.1-rc2**: every per-change match was queued and none
has played a game (power loss at 12:38, then the session stop at 13:45).

| Step | Commit | What | Bench | Checks run | Measured in games |
|---|---|---|---|---|---|
| 0.1-rc2 | `b4d8de1` | Foundation: identity, build, UCI contract incl. MultiPV/searchmoves, all audited defects of §3 fixed | 1139543 | own suite; Rook: conformance 64/64 required, perft-diff, pseudo-legal exhaustive, TSan 4T; code approved for correctness | vs VX++, 400 games, 8+0.08: **+13.0 Elo [−10.6, +36.7]**. Missed the pre-set pass mark (lower bound > −10) by 0.6. Not tagged |
| A1 | `89a9bed` | Lock-free TT, multiply-shift index, prefetch, `is_pseudo_legal` | 1141733 | own suite, TSan 4T clean; Rook review | none |
| A2 | `21ecb44` | Staged move picker, CAPTURES/QUIETS generators | 939887 | own suite, `verify` walks, ASan; Rook: 6.8 M picker trials | none |
| A3 | `e564487` | Continuation (1/2/4 plies) + capture history, null-move stack fix | 1144314 | own suite, ASan; Rook review | none |
| — | `e32baa5` `63bcf4a` `f3c6a4f` | `datagen` mode, soft node limit; NNUE inference `(768→H)×2→1` SCReLU with incremental accumulators; C++ trainer; cross-check script | 1144314 (no net → HCE unchanged) | inference == pure-Python reference on 213 positions × 2 colours with a toy net; trainer loss falls on a smoke set | no data generated, no network trained |
| B1 | `209446e` | IIR instead of IID, TT-corrected static eval, best move only when alpha is raised, no TT cutoff near the 50-move limit | 900832 | own suite; Rook review | none |
| B2 | `48a455d` | Singular extensions, multi-cut, negative extension | 1143525 | own suite, ASan; Rook deep review: no critical or major defect | 31 of 200 games vs VX++ when the session was stopped: voided, **not a result** |
| B4 | `0f22a12` | Time management: stability / score-drop / node-fraction scaling, new budget | 1143525 | own suite, Rook's probe, clock probe (never above 50 % of the clock); Rook: 24 k-combination limit sweep | none |
| R1 | `3293c5c` | Depth 1 always completes; tooling commands run as abortable jobs | 1143525 | own suite single-threaded (44 pass, 1 skipped), ASan; Rook code review: approved | not needed (identical search) |
| R2 | `7a59f23` | Root scores reset per iteration; continuation sentinel never written | 1124197 | as R1; Rook code review: approved | none |

Not done on R1/R2: the 4-thread test, TSan and the conformance suite
(`engine/scripts/mt_checks.sh`, needs the heavy lock). Until that passes,
`engine/build/durga` stays at B4.

Open items from Rook's search review that are strength questions, to be tested and
not assumed: multi-cut firing in PV nodes; continuation and capture history never
ageing between searches.

Plan items of §6 not started: A4 TT-PV flag, ProbCut, NMP verification, LMR retune,
correction history, pruning refresh, SMP depth skipping/voting, SPSA tuning, first
data generation run and first network, Stage D.

How each unmeasured step gets its number (`engine/scripts/`):
`queue_sprts.sh` (A2, A3, B1, B2, B4: SPRT [0, 10] against the predecessor's frozen
binary), `queue_checks.sh` (A1: 400 games for the record; R2: non-regression SPRT
[−5, 0], rules set by Rook before the runs), `run_vs_vxpp.sh` (any frozen build
against the baseline at gate conditions). A step whose test fails is reverted.

