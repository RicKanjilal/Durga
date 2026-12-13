# Release notes

**No release has been tagged.** Durga 0.1-rc2 missed its release gate by 0.6 Elo (see below), so there is no
`durga-v0.1` tag. This file records what each build contains and what has been shown about it. Strength
figures come from `bench/HISTORY.md` only.

## Unreleased — session 3 (2026-12-12 evening, cloud container, owner's assistant; not reviewed by the team)

Full account, including every idea that failed: `docs/SESSION3_CLOUD.md`.

| Build | Commit | Contents | Measured |
|---|---|---|---|
| D1 | `39de678` | C1 + five correction-history tables (pawns, each side's pieces, minor pieces, major pieces, last two moves) + search bundle 2 (reductions in 1/1024 ply, less reduction where the evaluation was corrected, deeper/shallower re-search, history bonus on TT cutoffs) + 31 search constants and 20 evaluation group scales tuned by SPSA over 16 000 self-play games | `d1-vs-c1`: SPRT [0, 10] H1, 148-210-71 over 429 games at 3+0.03, +63 [+40, +87]. Tracking gauntlet `d1-gauntlet-stc`, 400 games at 4+0.04: Stash 30 51-31-18, Stash 33 24-49-27, Stash 36 11-36-53, Weiss 2.0 19-48-33 (tracking only, no estimate may be quoted); 32 to 35 Elo better than C1 against the three opponents both met |

* `bench` signature of D1: 836707 (`engine/tests/bench_signature.txt`).
* No new UCI option in the normal build. `make -C engine tune-build` builds `durga-tune`, which exposes the
  tunable numbers as options for `bench/spsa.py`.
* `durga datagen`: `book <file.epd>`, tablebase adjudication when `SyzygyPath` is set, `relabel <in.bin>`.
* New tools: `bench/spsa.py` (SPSA tuner, `--apply` writes the result into the source), `bench/screen.sh`
  (fixed-node screening, not evidence), `engine/tools/pairfit.cpp`.
* Engine test suite on D1: 45 of 45 pass; UCI conformance 66 of 66 required and 10 of 10 recommended (run by the assistant, not by Rook).

**Tested and not adopted** (all recorded): pair tables (0.1 % better prediction); an evaluation whose weights
depend on the pawn count (3.8 % better prediction, `pawn-axis-eval` 204-359-237, −14 [−31, +2]); evaluation
fitted on 15 times deeper search labels (−13 ±9 in screening).

**Known issues.**

* Everything in this section was measured in a cloud container at 3+0.03 or 4+0.04, or by fixed-node
  screening. Nothing was rerun on the laptop or at 8+0.08; no gate of the roadmap is claimed.
* The three parts of D1 were accepted by one match, not one test each.
* The tuning ran at a fixed 20 000 nodes per move, not at a time control.
* TSan and the perft differential were not rerun (move generation is unchanged).

## Unreleased — session 2 (2026-12-12, cloud container, owner's assistant; not reviewed by the team)

Full account, including what was not done: `docs/SESSION2_CLOUD.md`.

| Build | Commit | Contents | Measured |
|---|---|---|---|
| C1 | `74c54b4` | R2 + tunable hand-crafted evaluation tuned on 40 000 of Durga's own games + search bundle (correction history, ProbCut, history pruning, double extension, aspiration, qsearch stand pat) + Syzygy probing (Fathom) | search bundle: SPRT [0, 10] H1, +46.9 [28.3, 65.8], 566 games, 3+0.03 (`search-bundle-on-tuned-eval`). Tracking gauntlet `c1-gauntlet-stc`: 400 games at 4+0.04: Stash 27 65-26-9, Stash 30 43-38-19, Stash 33 24-39-37, Weiss 2.0 21-35-44 (tracking only, no estimate may be quoted). `c1-vs-r2`: 148-36-16 over 200 games at 4+0.04, +275.5 [228.6, 332.6]. Scouting only (not in the ledger): 75-12-10 vs R2 for the previous parameter set |

* `bench` signature of C1: 620555 (`engine/tests/bench_signature.txt`).
* New UCI options `SyzygyPath`, `SyzygyProbeDepth`; optional `tbhits` in `info` (UCI contract 1.4, not signed off).
* New tools: `make -C engine tune` (evaluation tuner), streaming NNUE trainer with checkpoints for a Raspberry Pi 5
  (`docs/PI_TRAINING.md`).
* Engine test suite on C1: 45 of 45 pass; UCI conformance 66 of 66 required and 10 of 10 recommended (run by the assistant, not by Rook).

**Known issues.**

* Everything in this section was measured in a cloud container at 3+0.03 or 4+0.04. Nothing was rerun on the
  laptop, at 8+0.08, or against VX++; no gate of the roadmap is claimed.
* Search changes were accepted as one bundle. On the old evaluation the same bundle measured no gain.
* Syzygy: tested with 3 and 4 piece tables only; no match played with tables.
* TSan, UCI conformance and the perft differential were not rerun (move generation is unchanged).
* The NNUE trainer has not been run on a Pi.

## Unreleased — state at the end of session 1 (2026-12-12)

### Durga engine

Ten frozen builds exist in `bench/bin/` (git-ignored; each rebuilds from the commit in
`bench/bin/SNAPSHOTS.txt`). All are selectable in Durga Studio.

| Build | Commit | Contents | Measured against VX++ |
|---|---|---|---|
| 0.1-rc1 | `d29b104` | First foundation build | none |
| 0.1-rc2 | `b4d8de1` | Foundation: all audited VX++ defects fixed, full UCI contract, MultiPV | 400 games, 8+0.08, 1 thread, 16 MB: 117-181-102, **+13.0 Elo [−10.6, +36.7]** |
| A1 | `89a9bed` | Lock-free transposition table | none |
| A2 | `21ecb44` | Staged move picker | none |
| A3 | `e564487` | Continuation and capture history | none |
| B1 | `209446e` | IIR, TT-corrected static eval, search hygiene | none |
| B2 | `48a455d` | Singular extensions, multi-cut | none (a run was stopped at 31 of 200 games and voided) |
| B4 | `0f22a12` | Time management | none |
| R1 | `3293c5c` | Review fixes: depth 1 always completes; tooling commands abortable | none (search unchanged) |
| R2 | `7a59f23` | Review fixes: root scores reset per iteration; continuation sentinel | none |

**Fixed relative to Monstrosity VX++ (in 0.1-rc2 and every later build):**

* Hang when `stop` raced the end of a search; crash on a malformed FEN.
* Game history lost at the root, so repetitions were missed.
* Two transposition-table storage errors (all moves pruned; PV fail-low stored as exact).
* Hard time limit of four times the budget, which lost games on time.
* Static exchange evaluation wrong for promotions; check detection gaps; en-passant hash mismatch; a corrupted
  queen endgame table.
* UCI: MultiPV, `searchmoves`, `Move Overhead`, `go` during a search, `go infinite`, `bestmove 0000`.

Evidence, by the build each check was run on (`tests/rook/`, `docs/audit/`):

* UCI conformance: 64 of 64 required tests pass on 0.1-rc2 (VX++ fails 23).
* Perft differential and exhaustive pseudo-legal test: pass on A3 and on R2 sources. Move generation and
  position code have not changed since `63bcf4a`, so this covers B1 to R2.
* TSan at 4 threads: clean on A-series builds. ASan/UBSan: clean on B2.
* Not yet run on R1/R2: TSan, the 4-thread test, conformance.

**Gate result.** The rule set before the match was a 95 % lower bound above −10 Elo over at least 400 games.
The lower bound was −10.6, so the gate failed. One further 400-game block under the same conditions is
pre-registered; the combined 800 games will be evaluated once.

**Known issues.**

* 0.1-rc1 to B4: a `stop` sent immediately after `go` can return a move that was not searched. Fixed in R1.
* R1 and R2 have not had the 4-thread, TSan or conformance runs.
* No build after 0.1-rc2 has a completed match, so none may be described as stronger than VX++ or than rc2.
* No NNUE network exists; every build uses the hand-crafted evaluation.

### Durga Studio (`0c251e7`)

* Board with legal-move highlighting, FEN and PGN import/export, save and restore, themes, shortcuts.
* Live analysis with multiple lines, arrows and an evaluation bar; engine settings; external UCI engines.
* Full-game review with thresholds, summary, graph and jump to critical positions.
* Play against the selected engine: colour, depth or time per move, take back, resign, PGN with result.

Tests: 55 unit and 22 browser tests pass (headless Firefox only). Rook's adversarial findings B1–B3 and P1 are
fixed and retested.

**Known issues (minor).** B4–B10 in `tests/rook/studio_qa/REPORT.md`; P2–P5 in `REPORT_PLAY.md`: a page reload
during a played game cannot resume it, the depth levels have no watchdog for a frozen engine, a take-back nit
as Black, and no `Termination` tag in saved PGN. Browsers other than Firefox are untested.

### Benchmarks and rating

* Ledger: `vxpp-scout` (scouting, 40 games per opponent) and `g1-rc2-vs-vxpp`. Voided runs are listed
  separately in `bench/HISTORY.md` and are not evidence.
* The VX++ baseline gauntlet has not run, so there is no CCRL-anchored estimate for VX++ or for Durga.
* No strength-roadmap gate has been passed (`docs/STRENGTH_ROADMAP.md`).
