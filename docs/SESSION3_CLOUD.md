# Session 3 (cloud container, 2026-12-12 evening): radical evaluation ideas, wider correction history, play-tuned constants

Requested by the owner: "is there a way to jump from 3200 to 3700 before NNUE … something radical", then
"go crazy on the ideas … feed it millions of positions which actually make sense … and how to completely
solve each one … then tune the search too". Done by the owner's assistant in a cloud container (4 vCPU,
x86-64, Linux), **not on the project laptop**. Juno, Rook, Pax and Wemmbu have not reviewed any of it.
Times are the container's clock (UTC). Results are written wins-draws-losses.

The honest frame, said to the owner before starting: no hand-crafted evaluation has ever been rated near 3700
on CCRL Blitz (the strongest, Stockfish 11, is at 3563 with a decade of tuning on a testing fleet). The aim of
the session was therefore to try ideas that are cheap to falsify, keep what wins games, and record what does
not. The radical evaluation ideas did not win games. What did was the least glamorous item: letting the engine
tune its own search and evaluation numbers by playing. The resulting build, D1, beat C1 by +63 [+40, +87] and
does about 33 Elo better than C1 against other engines.

## 1. Result in one table

"Screening" means `bench/screen.sh`: fixed nodes per move, UHO book, each opening with both colours. It is
fast and immune to machine load, and it is **not evidence** (no ledger row): it hides speed differences and
the searches are shallow. Only the rows marked *ledger* were played at a real time control with
`bench/match.py`.

| Idea | Test | Result | Kept? |
|---|---|---|---|
| Pair tables: one learned weight for every pair of (piece, square) on top of the evaluation | fit on 3.0 M positions, validation loss | 0.022927 → 0.022896 (0.1 %); king pairs only: the same; half the data: worse than no table | no (`engine/tools/pairfit.cpp` stays as a tool) |
| "Team of evaluations": every weight gets a second weight that scales with the number of pawns | fit, validation on unseen games | 0.023429 → 0.022530 (−3.8 %) | – |
| … the same in play | `pawn-axis-eval`, SPRT [0, 10], 3+0.03, UHO, **ledger** | 800 games (cap), 204-359-237, **−14 [−31, +2]**, SPRT undecided (LLR −1.73) | **no** |
| … three safer variants and a control | screening, 1000 games each at 5000 nodes, vs C1 | full axis −19 ±18 · material only −19 ±18 · strong decay +6 ±18 · control refit without axis −12 ±19 | no |
| Deeper labels (owner's idea): 200 000 positions searched again with 30 000 nodes instead of 2000 | screening, 2 × 2000 games at 5000 nodes, deep-label fit vs same-position original-label fit | −12 ±13 (labels mixed with results) and −13 ±13 (labels alone) | no, for the hand-crafted evaluation (§4) |
| Five correction tables instead of one | screening vs one table: 2000 games at 5000 nodes, 1200 at 20 000 | +9 ±13 and +6 ±15 | yes, pending the final match |
| Search bundle 2 (fractional reductions, less reduction where the evaluation was corrected, deeper/shallower re-search, history bonus on TT cutoffs) | screening, 1200 games at 20 000 nodes, vs the build without it | +13 ±15 | yes, pending the final match |
| Tuning 31 search and 20 evaluation numbers by playing games (SPSA run `s2`, 16 000 games at 20 000 nodes) | screening of the halfway values vs the untuned build: 1200 games at 20 000 nodes, 1000 at 5000 | +74 ±16 and +37 ±18 | yes, by the final match |
| **Final build `durga-d1` vs C1** (correction tables + bundle 2 + tuned numbers, one test for all three) | `d1-vs-c1`, SPRT [0, 10], 3+0.03, UHO, **ledger** | 429 games, **148-210-71, +63 [+40, +87], H1 accepted** | **yes** |
| `durga-d1` vs rated engines | `d1-gauntlet-stc`, 4+0.04, 8moves, **ledger** (tracking) | 400 games: Stash 30 51-31-18 · Stash 33 24-49-27 · Stash 36 11-36-53 · Weiss 2.0 19-48-33 (§6a) | – |

## 2. Pair tables

`engine/tools/pairfit.cpp` (`make -C engine pairfit`) fits a residual on top of the evaluation: one weight for
every pair of piece-squares (144 960 weights, antisymmetric under colour flip), on the same self-play data as
the evaluation tune. Validation loss went from 0.022927 to 0.022896. A table restricted to pairs that contain
a king did the same; with half the data the table made the validation loss worse than no table.

Caveat recorded for honesty: the baseline 0.022927 is the loss of the C1 parameters on a file that was part of
their own training data. The fair baseline on that file, with parameters fitted without it, is 0.023429. The
pair-table fit was not repeated against the fair baseline. It would have had to gain several percent to matter
in play (§3 shows that even 3.8 % did not), so it was not pursued.

## 3. Team of evaluations (pawn-count axis)

Idea: instead of one set of weights blended by game phase, let every weight depend on a second axis as well.
Eight candidate axes were measured on games the fit had not seen (baseline 0.023429):

| Axis | Validation loss |
|---|---|
| number of pawns | 0.022530 |
| king placement (same side / opposite sides) | 0.023413 |
| closed centre | 0.023361 |
| queens on / off | 0.023392 |
| pawns + phase midpoint | 0.022458 |
| all eight together | 0.022400 |

The pawn count carries almost all of it, so it was built into the engine (`weight = base + extra × pawns / 16`,
both sets fitted together) as build `x1`. It predicted results 3.8 % better and **did not play better**:

* `pawn-axis-eval` (ledger): 800 games at 3+0.03, 204-359-237, −14 [−31, +2].
* Screening at 5000 nodes, 1000 games each against C1: full axis −19 ±18, axis on material only −19 ±18,
  axis with ten times the weight decay +6 ±18, and the control (same tuner, no axis) −12 ±19.

Speed was equal (bench about 2.0 M nps for both), the average size of the score was equal (slope 0.99 against
C1 over 4000 positions). The reading that fits all of it: the axis improves **calibration across pawn counts**
(a pawn-rich position is less decided than a pawn-poor one with the same material), and calibration across
positions that never compete in one search tree does not change which move is chosen. Worse, the fitted
trend is partly confounded (pawn-poor self-play positions are mostly drawn endings), which distorts trade
decisions. The lesson taken from it is the reason for §6: **prediction loss is not playing strength**, so the
evaluation is now also tuned by playing.

The engine code was reverted to the C1 evaluation. The experiment is kept in
`bench/session3-cloud/pawn-axis/`: the patch (`pawn-axis.patch`, applies to `8cb1f4a`), the two experimental
tuners with selectable axes (`tune_x.cpp`, `tune_s.cpp`), the fitted parameter files and the screening results.

## 4. The owner's idea: sensible positions, deeper answers

"Feed it millions of positions which actually make sense, moves actual engines will give, and how to
completely solve each one." Three things were built into `durga datagen` for it (§7): games that start from an
opening book instead of random moves, exact tablebase results as soon as a game reaches a tablebase position,
and a relabel mode that searches every stored position again, deeper.

Test: 200 000 positions (four chunks of 50 000 from `g1-2.bin`) were searched again with 30 000 nodes each
(the originals were written by 2000-node searches). 1132 s per chunk, one core each. The deeper scores are better
labels: they predict the game result 1.2 % better (loss 0.068139 against 0.068986). Then the evaluation was
fitted twice from the same start, once on the original labels and once on the deep ones, and the two builds
played each other:

| Fit | Screening, 2000 games at 5000 nodes | Result for the deep-label build |
|---|---|---|
| labels mixed half and half with the game result | `dl-b` vs `dl-a` | 746-437-817, −12 ±13 |
| labels alone | `dl-b0` vs `dl-a0` | 755-415-830, −13 ±13 |

Together about −13 ±9: no gain, probably a small loss. The fit logs show why: a hand-crafted evaluation with
615 weights cannot represent what the deeper search found (it fits the deep scores about 15 % worse than the
shallow ones), so the extra truth in the labels arrives as noise. This is a statement about **this**
evaluation, on a small sample, at a shallow search. For the network of phase 2 the same idea is the standard
recipe and the reason the tools stay: a network has the capacity that the 615 weights lack.

Records: `bench/session3-cloud/deep-labels/`.

## 5. Correction history: five tables instead of one

The engine already learned, during a search, how wrong its evaluation had been for the current pawn structure,
and corrected for it. It now keeps the same kind of memory for each side's pieces, for the minor pieces, for
the major pieces and for the last two moves, and adds a weighted sum (`CORR_W_*` in `engine/src/search.cpp`).
The keys are hashes of the piece bitboards, computed on the fly. Screening against the single table:
788-474-738 (+9 ±13) at 5000 nodes and 423-375-402 (+6 ±15) at 20 000 nodes. Positive, not significant on its
own. Records: `bench/session3-cloud/correction-tables/`.

## 6. Search bundle 2 and tuning by play

**Bundle 2** (`engine/src/search.cpp`):

* late-move reductions are computed in 1/1024 of a ply, so that each adjustment has its own tunable weight;
* less reduction where the correction history disagrees with the evaluation (the evaluation is unreliable there);
* when a reduced search beats alpha, the verification search goes one ply deeper if it beat the best score
  clearly and one ply shallower if barely;
* a quiet TT move that produces a cutoff gets its history bonus.

Screening against the build without it: 444-357-399, +13 ±15 (1200 games, 20 000 nodes).

**Tuning by play.** `make -C engine tune-build` builds `engine/build/durga-tune`, in which every `TUNE(...)`
constant of the search is a UCI option, together with 20 scales (in percent) on groups of evaluation weights
(`EV_*`: four piece values, piece-square tables, mobility, pawn structure, passed pawns, piece terms, king
shelter and storm, threats, king safety, tempo). `bench/spsa.py` tunes all of them with SPSA by self-play and
`bench/spsa.py --name <run> --apply` writes the result into `search.cpp` and `eval_params.inc` (checked: the
applied build has the same bench signature as the tuning build with the options set). The normal build has
none of these options.

**Run `s2`.** `bench/spsa.py --name s2 --nodes 20000 --iterations 1000 --pairs 8 --concurrency 4 --r-end 0.004`:
1000 iterations of 16 games, 16 000 games in 153 minutes on four cores, 31 search numbers and 20 evaluation
scales at once. State and history: `bench/spsa/s2.json`; log and final table: `bench/session3-cloud/spsa-s2.log`,
`spsa-s2-final.txt`. The largest moves:

| Number | Start | End | Meaning |
|---|---|---|---|
| `EV_TEMPO` | 100 | 132 | bonus for the side to move, percent |
| `EV_SAFETY` | 100 | 113 | king-safety weights |
| `EV_QUEEN` | 100 | 89 | queen value |
| `EV_THREATS_EG` | 100 | 111 | threats in the endgame |
| `EV_PIECES_MG` | 100 | 93 | outposts, bishop pair, rook files in the middlegame |
| `EV_PASSED_MG` / `EV_PASSED_EG` | 100 | 94 / 105 | passed pawns |
| `CORR_W_NONPAWN` | 64 | 94 | weight of the per-side piece correction tables |
| `CORR_W_MINOR` | 48 | 66 | weight of the minor-piece correction table |
| `FUTILITY_MARGIN` | 100 | 85 | futility pruning margin per depth |
| `SEE_CAPTURE` | 30 | 41 | SEE pruning threshold for captures |
| `NMP_BASE` / `NMP_DEPTH` | 192 / 16 | 213 / 18 | null-move reduction |
| `LMR_NON_PV` | 1024 | 1154 | extra reduction off the principal variation |
| `LMR_NOT_IMPROVING` | 1024 | 925 | extra reduction when the evaluation is not improving |

Halfway check (values of iteration 496, build `s2mid`, against the same code with the starting values):
549-353-298, **+74 ±16** over 1200 games at 20 000 nodes; 426-254-320, **+37 ±18** over 1000 games at 5000
nodes. The second number matters: the gain is not only an artefact of the node count the tuning ran at.

**Final match.** The values of iteration 1000 were applied (`durga-d1`, commit `39de678`, bench 836707) and
played against C1 at a real time control: `d1-vs-c1`, SPRT [0, 10], 3+0.03, UHO, `bench/match.py`:
**148-210-71 over 429 games, +63 [+40, +87], H1 accepted.** D1 searched about 7 % fewer nodes per second
(median 2.24 M against 2.42 M: the extra correction tables) and one and a half plies less deep on average
(17.3 against 18.7), and still won: the tuned search prunes less blindly. This one match covers the
correction tables, bundle 2 and the tuned numbers together; how much each contributes was only screened.

Engine tests on D1: 45 of 45 pass. UCI conformance: 66 of 66 required, 10 of 10 recommended (run by the
assistant, not by Rook).

### 6a. Tracking gauntlet of `durga-d1`

`d1-gauntlet-stc`: 4+0.04, 8moves book, 1 thread, 16 MB, 100 games per opponent, the same conditions as
`c1-gauntlet-stc` in session 2 (which had Stash 27 where this one has Stash 36).

| Opponent | CCRL Blitz 1CPU (list of 2026-12-05) | D1: W-D-L | D1: Elo diff [95 %] | C1 in session 2: W-D-L | C1: Elo diff |
|---|---|---|---|---|---|
| Stash 30 | 3153 | 51-31-18 | +119 [+68, +176] | 43-38-19 | +85 |
| Stash 33 | 3273 | 24-49-27 | −10 [−59, +37] | 24-39-37 | −45 |
| Weiss 2.0 | 3318 | 19-48-33 | −49 [−104, +3] | 21-35-44 | −81 |
| Stash 36 | 3374 | 11-36-53 | −156 [−208, −109] | not played | – |

Against the three opponents both builds met, D1 does 32 to 35 Elo better than C1 did. That is about half of
the +63 it scores against C1 directly, which is the usual relation between self-play and play against other
engines. `bench/anchored_fit.py --hero d1 --labels 'd1-gauntlet-*' --name d1-track` gives 3256 [3231, 3282]
on the CCRL Blitz scale at 4+0.04 (C1: 3241 [3212, 3269] with its pool). **Tracking numbers, not estimates
that may be quoted**: 400 games instead of 1000, 100 per opponent instead of 200, a time control far from
CCRL's, not the laptop. The result against Stash 36 (performance 3218) is the weakest of the four: the gap to
a 3370 engine has not closed.

## 7. What changed in the tools

| Tool | Change |
|---|---|
| `durga datagen` | `book <file.epd>`: start every game from a book position (2 random plies after it by default) instead of random moves. With `SyzygyPath` set, a game ends with the exact tablebase result as soon as it reaches a tablebase position. `relabel <in.bin> out <out.bin> nodes N`: search every stored position again and write the new score (resumable; mate scores keep the old value) |
| `bench/screen.sh` | new: fixed-node screening match (not evidence, see §1) |
| `bench/spsa.py` | new: SPSA tuner for the tuning build; `--nodes` for fixed nodes, `--apply` to write the values into the source |
| `engine/Makefile` | new targets `tune-build`, `pairfit` |
| `engine/tools/pairfit.cpp` | new: pair-table fitter (experiment) |

## 8. Continue on the laptop

The tuning run is the one thing that keeps paying with more games. On the laptop, from the repository folder:

```sh
cd ~/wemmbu/data/projects/Durga/repo
make -C engine tune-build
bench/spsa.py --name laptop1 --nodes 20000 --concurrency 3 --iterations 2000
```

That is about 32 000 games and should take one night (it took 9 s per iteration on four cloud cores). It
works at a fixed number of nodes per move, so a busy or hot laptop does not disturb it. It can be stopped with
Ctrl+C and continued with the same command. When it has finished (or whenever you want
to try the current values):

```sh
cd ~/wemmbu/data/projects/Durga/repo
cp engine/build/durga bench/bin/durga-before-laptop1
bench/spsa.py --name laptop1 --apply
make -C engine
bench/match.py --label spsa-laptop1 --sprt 0 10 --rounds 500 --tc 8+0.08 new=engine/build/durga old=bench/bin/durga-before-laptop1
```

Keep the new values only if that match ends with H1. If it does, write the new bench signature
(`echo bench | engine/build/durga`) into `engine/tests/bench_signature.txt`. If it does not:
`git checkout engine/src/search.cpp engine/src/eval_params.inc`.

## 9. Not done, and limits

* Nothing here was run on the laptop or the Pi.
* The screening numbers are not evidence. The kept changes (correction tables, bundle 2, tuned numbers) were
  accepted together by one match, `d1-vs-c1`, at 3+0.03 in the cloud container. Not one change per test, no
  8+0.08, no laptop run.
* The tuning ran at a fixed 20 000 nodes per move. Numbers tuned at a real time control on the laptop (§8)
  should do better still.
* The pair-table fit was not repeated against the fair baseline (§2).
* The deep-label test used 200 000 positions and a 5000-node search. A larger test (millions of positions,
  a real time control) could come out differently; the tools for it are in place.
* Per-side axes (`tune_s.cpp`) and learned feature interactions were not tested: after §3 showed that a 3.8 %
  better predictor does not play better, more predictors of the same kind were not worth the machine time.
* No Syzygy tables were available here, so tablebase adjudication in `datagen` was tested only with 3–4 piece
  tables.
