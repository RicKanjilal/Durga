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

## Match ledger (auto-generated from `bench/ledger.jsonl` — do not edit by hand)

| # | Date | Label | Engine under test | Opponent | TC / limit | Thr/Hash | Games | W-D-L | Score | Elo diff (95% CI) | Depth / nps (test · opp) | SPRT | Issues | Run dir |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | 2026-12-12 12:05 | vxpp-scout | vxpp (Monstrosity VX++ 1.0, 754eff7bb31f) | blunder (Blunder 8.5.5) | 4+0.04 | 1T/16MB | 40 | 14-17-9 | 56.2% | +44 [-36, +128] | d14.9 / 1.19M · d10.4 / ? | – | – | `bench/results/20261212-120516_vxpp-scout` |
| 2 | 2026-12-12 12:05 | vxpp-scout | vxpp (Monstrosity VX++ 1.0, 754eff7bb31f) | stash-25 (Stash v25.0) | 4+0.04 | 1T/16MB | 40 | 8-8-24 | 30.0% | -147 [-306, -32] | d14.9 / 1.19M · d14.8 / 2.08M | – | – | `bench/results/20261212-120516_vxpp-scout` |
| 3 | 2026-12-12 12:05 | vxpp-scout | vxpp (Monstrosity VX++ 1.0, 754eff7bb31f) | stash-30 (Stash v30.0) | 4+0.04 | 1T/16MB | 40 | 2-7-31 | 13.8% | -319 [-465, -229] | d14.9 / 1.19M · d14.4 / 1.88M | – | – | `bench/results/20261212-120516_vxpp-scout` |
| 4 | 2026-12-12 12:05 | vxpp-scout | vxpp (Monstrosity VX++ 1.0, 754eff7bb31f) | weiss-2.0 (Weiss 2.0) | 4+0.04 | 1T/16MB | 40 | 2-0-38 | 5.0% | -512 [−∞, -353] | d14.9 / 1.19M · d15.5 / 1.65M | – | – | `bench/results/20261212-120516_vxpp-scout` |
| 5 | 2026-12-12 12:05 | vxpp-scout | vxpp (Monstrosity VX++ 1.0, 754eff7bb31f) | ethereal-12.75 (Ethereal 12.75 (POPCNT)) | 4+0.04 | 1T/16MB | 40 | 0-0-40 | 0.0% | −∞ [−∞, −∞] | d14.9 / 1.19M · d14.7 / 1.40M | – | – | `bench/results/20261212-120516_vxpp-scout` |
| 6 | 2026-12-12 12:59 | g1-rc2-vs-vxpp | durga-v0.1-rc2 (Durga 0.1, 296518300f8a) | vxpp (Monstrosity VX++ 1.0) | 8+0.08 | 1T/16MB | 400 | 117-181-102 | 51.9% | +13 [-11, +37] | d17.2 / 1.16M · d17.2 / 1.16M | – | – | `bench/results/20261212-125927_g1-rc2-vs-vxpp` |
| 7 | 2026-12-12 11:10 | search-bundle-on-tuned-eval | new (Durga 0.1, 60817ae090ff) | old (Durga 0.1) | 3+0.03 | 1T/16MB | 566 | 194-254-118 | 56.7% | +47 [+28, +66] | d18.6 / 2.38M · d18.0 / 2.42M | H1 accepted (LLR 2.99 ≥ 2.94) [0, 10] | – | `bench/results/20261212-111029_search-bundle-on-tuned-eval` |
| 8 | 2026-12-12 11:53 | c1-gauntlet-stc | c1 (Durga 0.1, edf7f60ac7f0) | stash-27 (Stash v27.0) | 4+0.04 | 1T/16MB | 100 | 65-26-9 | 78.0% | +220 [+163, +290] | d18.9 / 2.27M · d16.2 / 3.31M | – | – | `bench/results/20261212-115326_c1-gauntlet-stc` |
| 9 | 2026-12-12 11:53 | c1-gauntlet-stc | c1 (Durga 0.1, edf7f60ac7f0) | stash-30 (Stash v30.0) | 4+0.04 | 1T/16MB | 100 | 43-38-19 | 62.0% | +85 [+37, +136] | d18.9 / 2.27M · d15.5 / 2.99M | – | – | `bench/results/20261212-115326_c1-gauntlet-stc` |
| 10 | 2026-12-12 11:53 | c1-gauntlet-stc | c1 (Durga 0.1, edf7f60ac7f0) | stash-33 (Stash v33.0) | 4+0.04 | 1T/16MB | 100 | 24-39-37 | 43.5% | -45 [-98, +6] | d18.9 / 2.27M · d16.9 / 2.81M | – | – | `bench/results/20261212-115326_c1-gauntlet-stc` |
| 11 | 2026-12-12 11:53 | c1-gauntlet-stc | c1 (Durga 0.1, edf7f60ac7f0) | weiss-2.0 (Weiss 2.0) | 4+0.04 | 1T/16MB | 100 | 21-35-44 | 38.5% | -81 [-148, -20] | d18.9 / 2.27M · d16.9 / 3.05M | – | – | `bench/results/20261212-115326_c1-gauntlet-stc` |
| 12 | 2026-12-12 12:42 | c1-vs-r2 | c1 (Durga 0.1, edf7f60ac7f0) | r2 (Durga 0.1) | 4+0.04 | 1T/16MB | 200 | 148-36-16 | 83.0% | +276 [+229, +333] | d17.6 / 2.10M · d16.6 / 2.18M | – | – | `bench/results/20261212-124228_c1-vs-r2` |
| 13 | 2026-12-12 17:05 | pawn-axis-eval | x1 (Durga 0.1, b9c34bcc13f1) | c1 (Durga 0.1) | 3+0.03 | 1T/16MB | 800 | 204-359-237 | 47.9% | -14 [-31, +2] | d18.0 / 2.04M · d18.2 / 2.17M | inconclusive (LLR -1.73 in (-2.94, 2.94)) [0, 10] | – | `bench/results/20261212-170539_pawn-axis-eval` |
| 14 | 2026-12-12 21:04 | d1-vs-c1 | d1 (Durga 0.1, 4ebd756d1014) | c1 (Durga 0.1) | 3+0.03 | 1T/16MB | 429 | 148-210-71 | 59.0% | +63 [+40, +87] | d17.3 / 2.24M · d18.7 / 2.42M | H1 accepted (LLR 2.96 ≥ 2.94) [0, 10] | – | `bench/results/20261212-210421_d1-vs-c1` |
| 15 | 2026-12-12 21:26 | d1-gauntlet-stc | d1 (Durga 0.1, 4ebd756d1014) | stash-30 (Stash v30.0) | 4+0.04 | 1T/16MB | 100 | 51-31-18 | 66.5% | +119 [+68, +176] | d17.6 / 2.16M · d15.0 / 2.84M | – | – | `bench/results/20261212-212631_d1-gauntlet-stc` |
| 16 | 2026-12-12 21:26 | d1-gauntlet-stc | d1 (Durga 0.1, 4ebd756d1014) | stash-33 (Stash v33.0) | 4+0.04 | 1T/16MB | 100 | 24-49-27 | 48.5% | -10 [-59, +37] | d17.6 / 2.16M · d17.0 / 2.74M | – | – | `bench/results/20261212-212631_d1-gauntlet-stc` |
| 17 | 2026-12-12 21:26 | d1-gauntlet-stc | d1 (Durga 0.1, 4ebd756d1014) | stash-36 (Stash v36.0) | 4+0.04 | 1T/16MB | 100 | 11-36-53 | 29.0% | -156 [-208, -109] | d17.6 / 2.16M · d18.4 / 2.64M | – | – | `bench/results/20261212-212631_d1-gauntlet-stc` |
| 18 | 2026-12-12 21:26 | d1-gauntlet-stc | d1 (Durga 0.1, 4ebd756d1014) | weiss-2.0 (Weiss 2.0) | 4+0.04 | 1T/16MB | 100 | 19-48-33 | 43.0% | -49 [-104, +3] | d17.6 / 2.16M · d17.2 / 3.09M | – | – | `bench/results/20261212-212631_d1-gauntlet-stc` |

Elo diff is from the point of view of the engine under test. CI = 95%, pentanomial (paired openings) unless noted in result.json.
Notes for each run (purpose, conclusions) live in the run's `result.json` → `note`.

## Voided runs — NOT evidence, not in the ledger, never to be quoted

Runs that finished or started but whose evidence is incomplete or whose conditions were invalid. Kept for the record only.

| Date | Label | What happened | What survives | Unverifiable summary | Superseded by |
|---|---|---|---|---|---|
| 2026-12-12 12:12–12:38 | durga-0.1rc2-vs-vxpp-a | Match finished at 12:38:18; power was lost ~11 s later, before anything was flushed: result.json and games.pgn.gz came back as 0 bytes and the ledger line as NUL bytes. Independently of the crash, the timing conditions were invalid (engine builds, sanitizer runs and app tests ran on the machine during the match). | bench/recovery/2026-12-12-power-loss/: fastchess.log (197 of 200 game results, tail lost), a 37-game partial PGN that happened to be in git, HISTORY.md as found | 200 games, 8+0.08, 1T/16MB, durga-v0.1-rc2 (296518300f8a) vs vxpp: 59-99-42 per the pre-crash HISTORY row; 58-98-41 over the 197 results in the surviving log. No PGN for 163 games, so not auditable. | fresh rerun of the G1 gate (>= 400 games) |
| 2026-12-12 12:38 | g0-vxpp-blunder | Took the CPU lock at ~12:38:29 and was killed by the power loss within seconds. No game completed. | empty run dir in bench/recovery/2026-12-12-power-loss/run-dirs-as-found/ | none | G0 chain restart |
| 2026-12-12 12:21–12:37 | a2-staged-movepicker, a3-cont-capture-history, b1-search-hygiene, b2-singular-extensions | Queued on the CPU lock behind the rc2 match; never started. (a1-lockfree-tt and durga-0.1rc1-vs-vxpp were cancelled by Juno before the crash and also never played a game.) | empty run dirs in bench/recovery/2026-12-12-power-loss/run-dirs-as-found/; the five frozen binaries in bench/bin/ are intact and reproduce byte-for-byte from their commits | none — no game was played | re-queue after recovery |
| 2026-12-12 13:41–13:44 | b2-singular-vs-vxpp | Started by Juno at 13:41:27 for the user's 13:26 request; stopped by Wemmbu at 13:44:45 because the user ordered the session to end at 13:45. 31 of 200 games had finished. | bench/recovery/2026-12-12-session-stop/20261212-132827_b2-singular-vs-vxpp/ (partial log and raw PGN) | frozen durga-b2-singular (48a455d) vs vxpp, 8+0.08: 21-6-4 after 31 games. An interrupted fragment a sixth of the planned length — early scores swing widely; this is not a result and must not be quoted as one. | full run next session |
| 2026-12-12 13:09–13:44 | a2-staged-movepicker (second placeholder), g0-vxpp-blunder (second placeholder) | Queued on the CPU lock and cancelled before starting (Juno's SPRT queue at 13:28; Wemmbu's G0 queue at 13:42 for the 13:45 stop). No game was played. | placeholder dirs with STATUS=QUEUED in bench/recovery/2026-12-12-session-stop/ | none | re-queue next session |
| 2026-12-12 11:00–11:10 (cloud container clock, UTC) | search-bundle-on-tuned-eval (first attempt) | Cloud session 2: the assistant's shell command had a 580 s timeout, which killed bench/match.py and fastchess at about 130 of 800 games. Nothing was wrong with the conditions, but the run is incomplete and STATUS was left at RUNNING. | bench/recovery/2026-12-12-cloud-session/20261212-110027_search-bundle-on-tuned-eval/ (config, partial log, raw PGN) | durga-e2 (new search) vs durga-e2-oldsearch, 3+0.03, UHO: 43-66-21 (wins-draws-losses) for new over the 130 game results in the log. A fragment, not a result. | search-bundle-on-tuned-eval (ledger, 566 games, H1) |
