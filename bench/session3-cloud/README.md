# Session 3 experiments (cloud container, 2026-12-12 evening) — screening, NOT in the ledger

Results are written wins-draws-losses, as in `bench/HISTORY.md`. Account of the session: `docs/SESSION3_CLOUD.md`.

Everything in this folder except the two ledger runs named below is **screening** with fixed nodes per
move (`bench/screen.sh`): UHO book, each opening with both colours, 1 thread, 16 MB, resign and draw
adjudication as in `bench/match.py`. Screening is immune to machine load and takes minutes, and it is not
evidence: it hides speed differences and the searches are shallow. Each `*.txt` here is the last result block
of the fastchess log (the full logs and PGNs were not kept).

| Folder | What | Games, nodes | Result |
|---|---|---|---|
| `pawn-axis/s1-p0.txt` | control: C1 evaluation refitted with the experimental tuner, no axis, vs C1 | 1000, 5000 | 367-231-402, −12 ±19 |
| `pawn-axis/s1-x1.txt` | pawn-count axis on every linear weight vs C1 | 1000, 5000 | 362-220-418, −19 ±18 |
| `pawn-axis/s1-pm.txt` | pawn-count axis on the five material weights only vs C1 | 1000, 5000 | 365-216-419, −19 ±18 |
| `pawn-axis/s1-p9.txt` | pawn-count axis with ten times the weight decay vs C1 | 1000, 5000 | 402-213-385, +6 ±18 |
| `correction-tables/k-all.txt` | five correction tables vs one | 2000, 5000 | 788-474-738, +9 ±13 |
| `correction-tables/k-all20.txt` | the same | 1200, 20 000 | 423-375-402, +6 ±15 |
| `deep-labels/dl-b-a.txt` | evaluation fitted on 30 000-node labels vs on the original labels, same 200 000 positions, λ = 0.5 | 2000, 5000 | 746-437-817, −12 ±13 |
| `deep-labels/dl-b0-a0.txt` | the same with λ = 0 (search score only) | 2000, 5000 | 755-415-830, −13 ±13 |
| `spsa-midpoint/s2mid-k2.txt` | values of SPSA run `s2` at iteration 496 vs the same code with the starting values | 1200, 20 000 | 549-353-298, +74 ±16 |
| `spsa-midpoint/s2mid-k2-5k.txt` | the same | 1000, 5000 | 426-254-320, +37 ±18 |
| `search-bundle-2/k2-k1.txt` | search bundle 2 vs the build without it (both with five correction tables) | 1200, 20 000 | 444-357-399, +13 ±15 |

Also here:

* `pawn-axis/pawn-axis.patch`: the evaluation and tuner changes of the experiment (applies to `8cb1f4a`);
  `tune_x.cpp`, `tune_s.cpp`: tuners with selectable axes (symmetric and per side) that only report
  validation loss; `eval_params*.inc`: the fitted parameter sets that were played.
* `deep-labels/*.log`: tuner logs of the four fits (`a` = original labels, `b` = deep labels; `0` = λ 0).

In the ledger (played with `bench/match.py` at a real time control):

* `pawn-axis-eval`: `x1` vs `c1`, 800 games at 3+0.03, 204-359-237, −14 [−31, +2], SPRT [0, 10] undecided at the cap.
* `d1-vs-c1`: `d1` vs `c1`, 429 games at 3+0.03, 148-210-71, +63 [+40, +87], SPRT [0, 10] H1 accepted.
* `d1-gauntlet-stc` (tracking): `d1` at 4+0.04, 100 games each: Stash 30 51-31-18, Stash 33 24-49-27, Stash 36 11-36-53, Weiss 2.0 19-48-33.

The tuning run itself is `bench/spsa/s2.json` (state and history of `bench/spsa.py --name s2`); its log and
final table are `spsa-s2.log` and `spsa-s2-final.txt` here. `bench/spsa/s1.json` is an earlier run on the old
parameter set that was stopped at iteration 50 of 400 and never applied.
