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
* **Rows whose note starts with "Cloud container" were not played on the project machine.** They come from a
  4-vCPU cloud container (sessions 2 and 3, 2026-12-12, `docs/SESSION2_CLOUD.md`, `docs/SESSION3_CLOUD.md`); their dates are that machine's clock
  (UTC). Elo differences inside such a row are valid for its conditions; depth and nps are not comparable with
  the laptop rows.
