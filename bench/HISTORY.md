# Durga benchmark history

Permanent record of every recorded engine match on the project machine
(Intel i5-1135G7, 4 cores / 8 threads, 8 GB RAM, Linux; a shared desktop — see
`docs/RATING_METHODOLOGY.md` for what that does to the error bars).

* Runner: `bench/match.py` (fastchess, paired openings, CPU lock). Raw data for every row:
  `bench/results/<run>/` — `result.json` (full config, binary hashes, load average),
  `games.pgn.gz`, `fastchess.log`.
* `vxpp` = Monstrosity VX++ baseline, upstream commit `5142cc4`, never modified (`docs/BASELINE.md`).
* Elo figures here are **differences between two engines in one match**. They are not ratings on any list.
  Estimates anchored to a rating list are reported separately, under the rules of `docs/RATING_METHODOLOGY.md`.
* Failed and inconclusive experiments stay in the ledger. Rows are never deleted; a run later found to be
  flawed is marked INVALID with the reason in its `result.json`.

## Match ledger (auto-generated from `bench/ledger.jsonl` — do not edit by hand)

| # | Date | Label | Engine under test | Opponent | TC / limit | Thr/Hash | Games | W-D-L | Score | Elo diff (95% CI) | Depth / nps (test · opp) | SPRT | Issues | Run dir |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | 2026-12-12 12:05 | vxpp-scout | vxpp (Monstrosity VX++ 1.0, 754eff7bb31f) | blunder (Blunder 8.5.5) | 4+0.04 | 1T/16MB | 40 | 14-17-9 | 56.2% | +44 [-36, +128] | d14.9 / 1.19M · d10.4 / ? | – | – | `bench/results/20261212-120516_vxpp-scout` |
| 2 | 2026-12-12 12:05 | vxpp-scout | vxpp (Monstrosity VX++ 1.0, 754eff7bb31f) | stash-25 (Stash v25.0) | 4+0.04 | 1T/16MB | 40 | 8-8-24 | 30.0% | -147 [-306, -32] | d14.9 / 1.19M · d14.8 / 2.08M | – | – | `bench/results/20261212-120516_vxpp-scout` |
| 3 | 2026-12-12 12:05 | vxpp-scout | vxpp (Monstrosity VX++ 1.0, 754eff7bb31f) | stash-30 (Stash v30.0) | 4+0.04 | 1T/16MB | 40 | 2-7-31 | 13.8% | -319 [-465, -229] | d14.9 / 1.19M · d14.4 / 1.88M | – | – | `bench/results/20261212-120516_vxpp-scout` |
| 4 | 2026-12-12 12:05 | vxpp-scout | vxpp (Monstrosity VX++ 1.0, 754eff7bb31f) | weiss-2.0 (Weiss 2.0) | 4+0.04 | 1T/16MB | 40 | 2-0-38 | 5.0% | -512 [−∞, -353] | d14.9 / 1.19M · d15.5 / 1.65M | – | – | `bench/results/20261212-120516_vxpp-scout` |
| 5 | 2026-12-12 12:05 | vxpp-scout | vxpp (Monstrosity VX++ 1.0, 754eff7bb31f) | ethereal-12.75 (Ethereal 12.75 (POPCNT)) | 4+0.04 | 1T/16MB | 40 | 0-0-40 | 0.0% | −∞ [−∞, −∞] | d14.9 / 1.19M · d14.7 / 1.40M | – | – | `bench/results/20261212-120516_vxpp-scout` |

Elo diff is from the point of view of the engine under test. CI = 95%, pentanomial (paired openings) unless noted in result.json.
Notes for each run (purpose, conclusions) live in the run's `result.json` → `note`.
