# Project Durga — technical report

Editor: Wemmbu. Sources: Rook's independent audit (`docs/audit/rook-audit.md`), Juno's engine audit and
plan (`docs/engine/AUDIT.md`), my own reading of the baseline, and the benchmark ledger (`bench/HISTORY.md`).
The two audits were written independently and agree on every defect they both cover; line-level evidence
lives there and is not repeated here. **Living document:** sections 9–10 are updated as gates are passed.

Subject of the audit: Monstrosity VX++ at upstream commit `5142cc4` (`docs/BASELINE.md`), kept pristine in
`baseline/` and never modified. Durga lives in `engine/`; its first commit is a verbatim copy of the baseline sources.

---

## 1. Current architecture (baseline)

About 2,800 lines of C++17 in eight translation units, plus a legacy pure-Python engine and pygame GUI that play
no part in the C++ engine's strength.

| Layer | Files | Design |
|---|---|---|
| Types | `types.h` | 16-bit moves, tapered `ScorePair`, `MAX_PLY` 128 |
| Bitboards | `bitboard.*` | magic bitboards, magics **searched at every start-up** |
| Position | `position.*` | bitboards + mailbox, Stockfish-style `StateInfo` chain, incremental Zobrist and pawn key, pin/checker cache, lazy legality, `gives_check`, SEE |
| Move generation | `movegen.*` | templated pseudo-legal generators (all / captures) |
| Evaluation | `eval.*` | tapered hand-crafted eval on PeSTO tables with hand-added mobility, pawn, outpost, rook and king-attack terms; no pawn hash, nothing incremental |
| Transposition table | `tt.*` | 4-entry clusters, 16-bit verification key, modulo indexing, shared unsynchronised between threads |
| Search | `search.*` | iterative deepening, aspiration windows, PVS, null move, reverse futility, razoring, futility, LMP, SEE pruning, LMR, check extension, IID, killers/history/countermoves, quiescence; Lazy SMP with per-thread state |
| UCI | `uci.cpp` | command loop on the input thread, search on a worker; options `Hash`, `Threads` |

It is a conventional, cleanly separated alpha-beta engine. Nothing in the structure has to be thrown away.

## 2. Existing strengths

* **Move generation, make/unmake and hashing are correct.** Rook's independent differential harness: 42/42 curated
  deep and edge-case perfts, 600/600 random positions against python-chess, 35/35 incremental-hash integrity runs,
  eval colour-symmetry clean over ~67k positions. Juno's suite adds 21 perft positions. Zero mismatches.
* Fast generator (100–190 Mnps bulk perft) — move generation is not a bottleneck.
* The right skeleton: lazy legality with pin data, `gives_check` without making the move, per-thread search state,
  and the standard pruning stack already wired. Strength work is refinement and addition, not a rewrite.
* Small and readable, which is why two auditors could cover all of it in an hour.

## 3. Weaknesses and bugs

Severity as assessed by Rook; all rows marked *fixed* are fixed in Durga 0.1-rc2 and covered by a regression test
that fails on the baseline.

| Area | Defect | Effect | Status |
|---|---|---|---|
| Search | Threads are initialised from a FEN, dropping game history (S1) | repetitions against pre-root positions invisible: draws winning positions, misses saving draws; fastchess flags it constantly in our own logs | fixed |
| Search | Every move of a node can be pruned (S2) | node returns −∞, stored in the TT: bogus mate-range scores (231–1024 per depth-13 search, instrumented) | fixed |
| Search | PV fail-lows stored as EXACT (S3) | wrong TT cutoffs (163–392 per search) | fixed |
| UCI | `stop` right after `go infinite` is lost (U1) | engine hangs forever, 30/30 — every GUI analysis toggle | fixed |
| UCI | Malformed FEN crashes the engine (U2/P1) | any GUI can kill it with one bad string | fixed |
| UCI | No MultiPV, `searchmoves`, `Move Overhead`, multi-word options, `bestmove 0000`; `go infinite` self-terminates; `go` during search deadlocks (U3–U7) | unusable as an analysis engine | fixed (contract 1.2) |
| Time | Hard limit 4× budget, not capped by the clock (T1) | 974 ms used of 1000 ms in a probe: no margin | fixed |
| Position | `see_ge` true for every promotion (P4); `gives_check` misses castling and en-passant discoveries (P2/P3); en-passant Zobrist differs between `set()` and `make_move` (P7) | mis-ordering/mis-pruning; missed repetitions from GUI FENs | fixed |
| Eval | `QUEEN_EG` piece-square table corrupted (E1) | endgame eval penalises a centralised queen | fixed |
| Eval | Untuned hand constants on top of PeSTO; thin king safety; no endgame scaling (KNN v K = +505); passed pawns double-counted (E2) | structural weakness of the evaluation | open — superseded by the NNUE track rather than patched |
| TT | Unsynchronised shared structs, writes on probe (S8) | formal data race with `Threads > 1`; rare wrong cutoffs possible, contrary to the README's "never correctness" | open — first Phase-2 item (lock-free TT, test `a1-lockfree-tt`) |
| Start-up | 0.57–0.74 s magic search per launch | every match spawn and Studio restart pays it | fixed for BMI2 CPUs (0.07 s); fallback still to be hard-coded |

**Strength claims.** The README's "~2900" (30 games, one opponent, 4 threads, 0.5 s/move), "2750–2800 single-thread"
(one noisy number minus another) and "+147 Elo SMP" (40 self-play games) are not measurements of a rating
(audit §5). The baseline's strength was unknown before this project measured it — see §9.

## 4. Search improvements (planned; each gated by SPRT)

Ordered by expected Elo per machine-hour (Juno, stages A–B; roadmap gate G2):

1. **Infrastructure:** lock-free TT with wider key, multiply-shift index, prefetch, no write on probe;
   pseudo-legality test for TT moves; staged move picker (removes the 13 % selection-sort cost and most
   SEE/generation work at cut nodes).
2. **Move ordering:** continuation histories (1/2/4 ply), capture history, history-driven LMR and pruning.
3. **Selectivity:** singular extensions (the `excluded` plumbing exists, unused), internal iterative reductions
   in place of IID, ProbCut, NMP refinements, correction history, quiescence evasions/checks, margin retuning.
4. **Time and threads:** best-move-stability and node-fraction time management; Lazy SMP depth skipping and
   thread voting (measured separately at 2/4 threads).
5. **Parameter tuning** (SPSA) after the evaluation is settled, because search constants tuned for one
   evaluation are wrong for another.

None of these is adopted because it is on a list. A change that fails its SPRT is recorded and left out.

## 5. Evaluation improvements

Both audits reach the same conclusion from different directions: the hand-crafted evaluation is the largest
single weakness (untuned, thin, ~35–37 % of search time) and also the one where incremental repair pays least.

* **Kept minimal on the hand-crafted side:** defect fixes (done), pawn-mask precomputation and pawn hash for
  speed (bench-identical or SPRT-tested). These help the bootstrap data generator.
* **Main line: NNUE**, trained only on Durga's own self-play data (no third-party networks or data):
  `datagen` mode → CPU trainer → `(768 → N)×2 → 1` with incremental accumulators and SIMD inference → iterate
  (new net generates the next data set). Net size is set by measured data and training throughput, not ambition.
* **Decision by experiment (gate G3):** the pilot network must beat the hand-crafted build at equal time in an
  SPRT. Texel-tuning the old evaluation is held as the fallback if it does not; the machine time is otherwise
  better spent on training data.

## 6. Performance bottlenecks (measured)

| Cost centre | Share of search time | Remedy |
|---|---|---|
| `Eval::evaluate` (77 % of nodes call it; no pawn hash; masks rebuilt per call) | 35–37 % | precomputed masks (−30 % eval time measured by Rook), pawn hash, later NNUE with incremental update |
| `pick_next` selection sort over all moves | 13 % | staged move picker |
| `TT::probe` (cache miss + 64-bit modulo) | 11 % | multiply-shift index, prefetch |
| `attackers_to` / SEE / `gives_check` | 13 % | fewer SEE calls via staged generation |
| Move generation, make/unmake | 11 % | not a priority |

Speed: ≈ 1.5 M nps idle on this CPU, 0.9–1.2 M nps when the machine is busy (the same binary; `bench/results/*/result.json`
records load). Profile ratios are stable under load; absolute numbers are only quoted from quiet runs.

## 7. Testing and benchmarking gaps (baseline) and what replaced them

| Gap in the baseline | Now |
|---|---|
| 6 shallow perft positions, nothing else | `tests/rook/perft` (differential vs python-chess, deep curated set, hash integrity), `engine/tests/run_tests.py` (40 tests), in-engine `verify N` |
| `bench` printed time, not nodes → functional changes invisible | deterministic `bench` node signature, recorded in every engine commit that changes it |
| No UCI tests | `tests/rook/uci_conformance.py` against `docs/UCI_CONTRACT.md` v1.2, `uci_probe.py`, `tm_probe.py` |
| No sanitizer builds | `make debug` (ASan+UBSan), `make tsan` |
| Strength from 30–40 game matches, no SPRT, no record | `bench/match.py` (fastchess, paired openings, CPU lock, pentanomial 95 % CI, SPRT), permanent `bench/ledger.jsonl` → `bench/HISTORY.md`, 15 reference engines pinned by commit, `bench/anchored_fit.py`, rules in `docs/RATING_METHODOLOGY.md` |

## 8. Development roadmap

`docs/STRENGTH_ROADMAP.md` is the authoritative version: gates G0 (baseline on the CCRL-Blitz-anchored scale) →
G1 (Durga 0.1, correctness release) → G2 (search) → G3 (evaluation decision by experiment) → G4 (NNUE loop) →
G5 (tuning, scaling) → G6 (the 3500 gate, methodology §7). Each gate is defined by ledger evidence and Rook's
sign-off, with stop rules. The application track (Durga Studio) runs in parallel and meets the engine only at
`docs/UCI_CONTRACT.md`.

**The limiting factor is compute, and we say so:** one shared 4-core laptop resolves about 10 Elo per test and
generates a few million training positions per hour; engines at 3500 were built with orders of magnitude more of
both. The project therefore reports where Durga stands on the ledger and what blocks the next step — not projections.

## 9. Measured results to date  *(living section — every figure cites the ledger)*

| What | Result | Ledger |
|---|---|---|
| Baseline scouting vs reference pool (4+0.04, 40 games each; scouting only) | Blunder 8.5.5 +44 [−36, +128]; Stash 25 −147 [−306, −32]; Stash 30 −319 [−465, −229]; Weiss 2.0 5 %; Ethereal 12.75 0/40 | `vxpp-scout` |
| G0 baseline gauntlet | not yet run (queued twice; lost to a power cut, then to the 13:45 session stop) | – |
| Durga 0.1-rc2 vs VX++ (8+0.08, 1T, 16 MB, 400 games) | 117-181-102, 51.9 %, **+13.0 [−10.6, +36.7]** — about equal, probably slightly ahead; **fails the G1 pass mark** (lower bound > −10) by 0.6. Verified from the PGN by Rook | `g1-rc2-vs-vxpp` |
| Builds A1–B4, R1, R2 | no completed match; a B2-vs-VX++ run was stopped at 31 of 200 games and is void | `bench/voided.jsonl` |

**State of the two products at the end of session 1 (2026-12-12).** None of this is a strength claim.

* **Engine.** `main` is at review fix R2 (`7a59f23`). The per-step table of what is committed, which checks ran
  on each step and what was measured in games is `docs/engine/AUDIT.md` §8. Only 0.1-rc2 has a completed match.
  The 4-thread, TSan and conformance runs on R1/R2 are outstanding, so `engine/build/durga` stays at B4.
  Nothing is tagged.
* **NNUE.** Data generation, inference and the trainer are committed and cross-checked on toy data. No data has
  been generated and no network exists.
* **Studio.** `0c251e7`: analysis, game review and play against the engine (Play tab, added after the session
  stop at the user's request). 55 unit and 22 browser tests pass in headless Firefox. Rook's adversarial tests
  found B1–B3 (one critical, two major) and P1 (major); all four are fixed and retested
  (`tests/rook/studio_qa/REPORT.md`, `REPORT_PLAY.md`). Open minors: B4–B10 and P2–P5. Only Firefox was tested.
* **UCI contract.** Version 1.3 (tooling-command clause). Conformance was last run on 0.1-rc2.

## 10. Open risks

* Lock-queue contention between development SPRTs, the baseline/tracking gauntlets and NNUE data generation.
* Scale-B estimates at reduced time control are tracking numbers; pool binaries are our own builds, not the
  binaries CCRL tested (older Stash/Weiss makefiles build without native flags).
* The machine is a live desktop: runs record load average, and Rook's ledger audit can invalidate noisy ones.
