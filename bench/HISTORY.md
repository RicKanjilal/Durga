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
| 6 | 2026-12-12 12:59 | g1-rc2-vs-vxpp | durga-v0.1-rc2 (Durga 0.1, 296518300f8a) | vxpp (Monstrosity VX++ 1.0) | 8+0.08 | 1T/16MB | 400 | 117-181-102 | 51.9% | +13 [-11, +37] | d17.2 / 1.16M · d17.2 / 1.16M | – | – | `bench/results/20261212-125927_g1-rc2-vs-vxpp` |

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
