# Durga strength roadmap — measurable, gate by gate

Owner: Wemmbu. Engine work: Juno. Verification of every gate: Rook.
Rules of evidence: `docs/RATING_METHODOLOGY.md`. Data: `bench/HISTORY.md` (+ `bench/ledger.jsonl`, `bench/results/`).

**Objective:** 3500+ on the CCRL Blitz single-CPU scale, demonstrated under methodology §7
(anchored estimate with 95 % lower bound ≥ 3500 over ≥ 3000 games, then confirmed by the list itself).

This document does not predict when that happens. It defines the stages, what is measured at each gate,
and what would make us change course. A stage is *open*, *passed* (ledger evidence, Rook sign-off) or
*failed/abandoned* (ledger evidence, reason recorded). Nothing is "done" because code was written.

## 0. Where we actually are

| Fact | Evidence | Status |
|---|---|---|
| VX++ README claims "~2900 (4T) / 2750–2800 (1T)" | 30 games vs one opponent, 0.5 s/move | **unsupported** (audit §strength) |
| VX++ vs reference pool, scouting | `vxpp-scout`: 4+0.04, 1T, 40 games each: Blunder 8.5.5 +44 [−36, +128]; Stash 25 −147 [−306, −32]; Stash 30 −319 [−465, −229]; Weiss 2.0 5 %; Ethereal 12.75 0/40 | recorded, **scouting only — no rating derived** |
| VX++ on scale B (anchored estimate) | — | **not yet measured → gate G0** |

Two kinds of number appear below and are never mixed: **A** = Elo difference between two of our binaries
(SPRT / fixed-length self-play), **B** = CCRL-Blitz-anchored estimate from a gauntlet against rated engines.
Self-play gains (A) usually shrink against foreign engines; only B moves the objective.

## 1. Standing measurement obligations (every stage)

1. **Per change:** one change per test, SPRT vs the previous accepted frozen binary (`bench/snapshot.sh`),
   bounds per methodology §4. H1 → accepted; H0 or game cap → not accepted. All outcomes logged.
2. **Per tagged version** (`durga-vX.Y`), all in the ledger with W/D/L, 95 % CI, depth, nps, hardware, load:
   * vs **frozen VX++** — ≥ 400 games, 8+0.08, 1T (the permanent historical comparison);
   * vs **previous tag** — ≥ 1000 games;
   * **STC tracking gauntlet** vs the current pool — ≥ 200 games per opponent;
   * `durga bench` node signature + median-of-5 NPS under the CPU lock.
3. **Per +100 milestone on scale B:** routine gauntlet at 20+0.2 (≥ 1000 games, ≥ 4 opponents re-centred to ±150 Elo),
   and a CCRL-equivalent-TC confirmation run before the milestone is declared.
4. **Before any tag:** Rook's suites (perft differential, make/unmake + hash integrity, UCI conformance,
   audit regression cases) green, and Rook's ledger audit (methodology §8).

Once Durga scores > ~90 % against VX++ the head-to-head saturates; it is still played for the record, and the
comparison is then carried by both engines' results against the common pool.

## 2. Stages and gates

### G0 — Baseline on scale B  *(open; owner Wemmbu)*
Gauntlet for unmodified VX++: pool bracketing the scout result (Blunder 8.5.5, Stash 21, Stash 23, Weiss 0.10,
Stash 25 — final pool fixed with Rook, ratings read from the CCRL page with date), ≥ 200 games each, ≥ 1000 total.
**Gate:** ledger entries + anchored estimate with 95 % CI. This number replaces every README figure and is the
zero point of all later "+N" milestones.

### G1 — Durga 0.1, the correctness release  *(open; owner Juno)*
Identity, build, `bench` signature, UCI contract 1.1 incl. MultiPV, and the audited defects fixed:
root game history lost (repetitions), all-moves-pruned `-INF` returns, PV fail-low stored as EXACT, stop race,
corrupted `QUEEN_EG` table, SEE on promotions, `gives_check` gaps, en-passant Zobrist mismatch, hard time limit
not capped by remaining time, launch-time magic search.
**Gate:** Rook's suites green on the Durga binary; ≥ 400 games vs VX++ with the CI's lower bound above −10 Elo
(a bug-fix release must not lose strength; any gain is reported as measured, not assumed); tag `durga-v0.1`.
*Each fix that changes the `bench` signature gets its own SPRT where practical, so we learn which defects cost Elo.*

### G2 — Search modernisation on the existing evaluation  *(owner Juno)*
Candidates, each an independent SPRT (order by Juno's audit, cheapest/most established first):
transposition table (key width, bucket/aging policy, prefetch) · staged move picker · continuation histories
(1/2/4 ply) · capture history · singular extensions (the `excluded` plumbing exists, unused) · internal iterative
reductions replacing IID · LMR/LMP/futility/RFP/NMP re-derivation · ProbCut · static-eval correction history ·
qsearch (checks, TT use, SEE margins) · aspiration/time management (best-move stability, node-fraction scaling) ·
Lazy SMP details (measured separately at 2/4 threads).
**Gate:** stage is passed when cumulative accepted gains are confirmed by a fixed-length match vs `durga-v0.1`
(≥ 1000 games) *and* the STC tracking gauntlet shows the gain on scale B. **Stop rule:** when three consecutive
candidates fail SPRT at [0, 10], tighten bounds to [0, 5] once; if the next three also fail, the stage closes and
remaining effort moves to evaluation.

### G3 — Evaluation decision: hand-crafted eval vs NNUE  *(owner Juno; decided by experiment, called by Wemmbu)*
The baseline's evaluation is untuned and costs ~35–37 % of search time (both audits). Data generation is
wall-clock-bound on this machine, so the NNUE pilot starts early and runs whenever the CPU lock is idle.
* **G3a hand-crafted eval, minimal:** defect fixes (done in 0.1), pawn hash and precomputed masks for speed
  (bench-identical, or SPRT if not). No Texel tuning for now — the same machine-hours buy more as training data
  (Juno's call in `docs/engine/AUDIT.md` §6C, accepted).
* **G3b NNUE pilot:** `datagen` mode in the engine (fixed-node self-play, randomised openings, quiet-position
  filter, score + result labels); a CPU trainer; smallest sensible net (768 → N×2 → 1).
  Measured first: positions/hour of datagen and trainer throughput on this box — that number, not ambition,
  sets the net size. **Gate:** pilot net vs best hand-crafted build, SPRT at equal *time* (NNUE must pay for its
  own nps loss).
**Decision rule:** pilot wins → hand-crafted eval is frozen and all eval effort goes to G4. Pilot loses → record why
(data volume, trainer, speed), then choose on evidence between more data and Texel-tuning the old eval as fallback.
Durga's networks are trained only on Durga's own games; no third-party network or evaluation data.

### G4 — NNUE iteration loop  *(conditional on G3b)*
Loop: generate data with the current best net → train → SPRT vs current best → accept/reject → repeat.
Levers, each measured separately: data volume, net width, king-bucketed inputs, output buckets, quantisation and
SIMD inference speed (nps is part of the result), lazy/incremental accumulator updates.
**Gate per iteration:** SPRT H1 vs previous net. **Per tag:** full obligations of §1.

### G5 — Parameter tuning and scaling
SPSA-style tuning of search constants against the final evaluation (search constants tuned for HCE are wrong for
NNUE), LTC verification (40+0.4) of accepted STC changes, SMP scaling matches (2T/4T vs 1T, ≥ 400 games).

### G6 — The 3500 gate
Methodology §7, unchanged: anchored 95 % lower bound ≥ 3500 vs a pool with ≥ 2 engines ≥ 3450, ≥ 3000 games,
then confirmation by the list. Until then every statement reads "CCRL-anchored estimate N ± CI".

## 3. Known constraints (reported, not hidden)

* **Owner's decision, 2026-12-12.** No rented GPU and no cloud cores. Hardware is the laptop plus one
  Raspberry Pi 5 (8 GB, 1 TB disk) that runs all the time; the network trainer runs only on the Pi. With that
  budget the realistic range for the next year is a small NNUE somewhere around 3200–3400 on scale B; 3500
  stays the objective and is a stretch. Order of work: hand-crafted evaluation and search first
  (`docs/SESSION2_CLOUD.md`), then the NNUE loop of `docs/PI_TRAINING.md`.

* **Compute.** One 4-core laptop shared with a desktop session and five agents. Measured throughput at 8+0.08,
  3 concurrent games: ~6–8 games/min. A [0, 10] SPRT therefore costs roughly 0.5–3 h; a 1000-game 20+0.2 gauntlet
  ~5.5 h. Engines in the 3500 class were built with thousands of core-hours per accepted patch and billions of
  training positions. Our resolution is ~10 Elo per test, so small gains (< 5 Elo) are invisible to us and will
  not be claimed.
* **Measurement noise.** Load from other work changes absolute nps (1.5 M idle vs ~0.9–1.2 M under load for VX++).
  A/B results stay fair (both sides suffer equally); absolute speed numbers are only taken in a quiet window.
* **Scale-B validity.** Anchors are CCRL ratings measured at 2'+1" on other hardware; our reduced-TC gauntlets are
  tracking numbers. Milestones need the confirmation run.

## 4. Stage tracker (updated by Wemmbu; every cell cites the ledger)

| Gate | Status | Evidence (ledger label) | Signed off by Rook |
|---|---|---|---|
| G0 baseline on scale B | open — scout done; gauntlet queued twice, never ran (power loss, then session stop) | `vxpp-scout` | – |
| G1 Durga 0.1 | **open — first gate block FAILED by 0.6 Elo**: rc2 vs VX++ 400 games, 117-181-102, +13.0 [−10.6, +36.7], rule was lower bound > −10. Pre-registered follow-up: one more 400-game block, combined 800 evaluated once | `g1-rc2-vs-vxpp` | not signed off |
| G2 search | **open — work exists, gate not met.** Session 1 builds A1–R2 ranked in commit order in a 672-game round robin (R2 +132 ±44 vs the field, scouting, not in the ledger). Session 2 bundle (correction history, ProbCut, history pruning, double extension, aspiration, qsearch stand pat) passed SPRT [0, 10] on the tuned evaluation: +46.9 [28.3, 65.8], 566 games, 3+0.03, cloud container. Not one change per test; no 1000-game match vs a tag; no laptop run | `search-bundle-on-tuned-eval`; `docs/SESSION2_CLOUD.md` | not reviewed |
| G3 eval decision | **open — G3a changed by the owner (2026-12-12):** the hand-crafted evaluation was rebuilt and Texel-tuned on Durga's own games, because no GPU or cloud will be rented and the network trainer runs on a Raspberry Pi. Final build C1 vs R2: 148-36-16 over 200 games, +275.5 [228.6, 332.6] (4+0.04, cloud container). Tracking gauntlet of C1: level with the 3150–3320 engines of the pool within about ±90 Elo each, 400 games; no estimate may be quoted (§5 minimums not met). G3b (NNUE pilot) not started; trainer prepared for the Pi (`docs/PI_TRAINING.md`) | `c1-vs-r2`; `c1-gauntlet-stc` (tracking); `docs/SESSION2_CLOUD.md` | not reviewed |
| G4 NNUE loop | conditional | – | – |
| G5 tuning/scaling | **open — started early, on the hand-crafted evaluation (session 3).** SPSA tuner `bench/spsa.py` over 31 search constants and 20 evaluation group scales; run `s2` (16 000 games at 20 000 nodes per move, cloud container) together with five correction tables and search bundle 2 gave build D1: SPRT [0, 10] H1 against C1, 148-210-71 over 429 games at 3+0.03, +63 [+40, +87]. One bundle test, fixed-node tuning, no laptop run, no 8+0.08. To be repeated on the laptop at a time control, and again after the network replaces the evaluation | `d1-vs-c1`; `d1-gauntlet-stc` (tracking); `docs/SESSION3_CLOUD.md` | not reviewed |
| G6 3500 | not started | – | – |
