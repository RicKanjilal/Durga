# Recovery report — power loss of 2026-12-12

Author: Wemmbu, from my own inspection of the disk plus written statements from Juno, Rook, Pax and Iris.
Audit performed 12:50–13:00 before any development or benchmark was resumed. Nothing was deleted, reset or
restarted during the audit; damaged artefacts are preserved in `bench/recovery/2026-12-12-power-loss/`.

## Timeline (file and commit timestamps, local time)

| Time | Event |
|---|---|
| 12:36:48 | last commit before the cut: `48a455d` (engine, B2) |
| 12:37:37 | last source edit: `engine/src/search.cpp` (uncommitted) |
| 12:38:18 | match `durga-0.1rc2-vs-vxpp-a` finishes and writes its results |
| 12:38:29 | last file written anywhere in the workspace → **power lost within seconds of this** |
| ~12:49 | machine boots (uptime 2 min at 12:50:59); agents restart |

Everything written in the last ~20 seconds (12:38:10–12:38:29) came back zero-length or NUL-filled: the data had
not been flushed to disk. Everything older is intact.

## 1. Last completed commit per directory

`git fsck` is clean. Branch `main`, no stashes, no tags yet.

| Directory | Owner | Last commit before the cut | Commits since the reboot |
|---|---|---|---|
| `engine/` | Juno | `48a455d` 12:36:48 — singular extensions (B2) | none |
| `studio/` | Pax | `e6f393c` 12:18:37 | `34937c3` 12:55:08 (the work that was uncommitted at the cut, see §2) |
| `design/` | Iris | `5ff8c3a` 12:22:21 | `371c626` 12:52:17 (three screenshots) |
| `tests/` | Rook | `02d60ca` 12:30:54 | none |
| `bench/` | Wemmbu | `02d60ca` 12:30:54 (mine: `7476ff5` 12:22:42) | recovery commit (this report) |
| `docs/` | Wemmbu | `63b5663` 12:31:16 | recovery commit |
| `tools/` | Wemmbu | `79d47d6` 11:54:26 | none |
| `baseline/` | nobody | pristine at upstream `5142cc4`, clean tree, binary hash `754eff7bb31f` unchanged | – |

## 2. Uncommitted changes — was anything lost?

| Where | What was uncommitted at the cut | State |
|---|---|---|
| `engine/src/search.cpp` | Juno's time-management rework ("B4": per-root-move node counts, stability/score/node-fraction scaling, new clock budget), +37/−10 lines | **Intact and complete** (no NUL bytes, compiles). **Untested**: its test run was cut off. Still uncommitted, deliberately not touched. |
| `studio/` (9 files) | Pax's design-round-1 fixes and contract-1.2 behaviour | **Intact**; all nine files free of NULs; committed after the reboot as `34937c3` with 51 unit/bridge tests and 13 browser tests passing. |
| `tests/rook/studio_qa/` | Rook's adversarial Studio harness (untracked, in progress) | Scripts intact. **21 log files and one scratch output are zero-length** (the run in progress at the cut); regenerable by re-running. |
| `bench/` | 4 lines in `bin/SNAPSHOTS.txt`; the rc2 match's ledger line, `result.json`, PGN | Snapshot list intact. **Match results lost** — see §3. |
| `design/` | nothing | Intact (Iris validated every PNG). |
| `/tmp` | wiped by the reboot | Juno: match stdout logs, gprof data, a toy 32-hidden test net, a 1,916-position datagen smoke file. Iris: one live-review output dir. All scratch; none was evidence. |

No committed file is damaged. No source file anywhere contains NUL bytes or is truncated. The only work that
cannot be recovered is the output of jobs that were running or had just finished (below).

## 3. The 200-game Durga 0.1-rc2 vs VX++ match

**It completed (200 games, 12:12:42–12:38:18), but its evidence did not survive, and it is not in the ledger.**

| Artefact | State |
|---|---|
| `result.json` | **0 bytes — lost** |
| `games.pgn.gz` | **0 bytes — lost** (the raw PGN had already been removed after compression) |
| ledger line | **2,485 NUL bytes — lost** |
| `fastchess.log` | survives except the last 2,138 bytes: **197 of 200 game results** (games 197, 199, 200 missing) |
| partial PGN | **37 games** survive because an in-progress copy happened to be in git (my own over-broad `git add bench` at 12:21) |
| `HISTORY.md` | the generated row survived: 200 games, **59-99-42**, 54.2 %, +29.6 [−1.7, +61.4] |

Cross-check: the surviving log gives **58-98-41 over 197 games**, consistent with the 59-99-42 row. Rook reached
the same figures independently.

**Ruling: void.** Two independent reasons: (a) 163 games have no PGN, so the result cannot be audited under
methodology §8; (b) Juno reports that roughly eight LTO builds, sanitizer runs and test suites ran on the machine
during the match, and Pax ran application tests — the timing conditions were invalid regardless of the crash.
The numbers above are recorded as an unverifiable summary under "Voided runs" in `bench/HISTORY.md` and must not
be quoted. The G1 gate (≥ 400 games, CI lower bound > −10) will be played fresh.

## 4. The queued SPRTs

| Run | Binary under test | Ran? | Result |
|---|---|---|---|
| A1 `a1-lockfree-tt` | `durga-a1-tt` (`89a9bed`) | **No** — cancelled by Juno before the cut, never started | none |
| A2 `a2-staged-movepicker` | `durga-a2-movepick` (`21ecb44`) | **No** — waiting on the CPU lock | none |
| A3 `a3-cont-capture-history` | `durga-a3-history` (`e564487`) | **No** — waiting | none |
| B1 `b1-search-hygiene` | `durga-b1-hygiene` (`209446e`) | **No** — waiting | none |
| B2 `b2-singular-extensions` | `durga-b2-singular` (`48a455d`) | **No** — waiting | none |

Not one game of any SPRT was played. Their run directories were empty placeholders created at queue time. All
five are pending. **No strength result exists for any Durga change after 0.1-rc2**, and none for rc2 itself (§3).

## 5. Engine binaries versus their source commits

Each snapshot's recorded commit was exported from git into a scratch directory, rebuilt, and compared.

| Binary | Commit | Rebuild | `bench` signature (binary = commit message) |
|---|---|---|---|
| `bench/bin/durga-v0.1-rc1` | `d29b104` | byte-identical | 1156890 ✔ |
| `bench/bin/durga-v0.1-rc2` | `b4d8de1` | byte-identical | 1139543 ✔ |
| `bench/bin/durga-a1-tt` | `89a9bed` | byte-identical | 1141733 ✔ |
| `bench/bin/durga-a2-movepick` | `21ecb44` | byte-identical | 939887 ✔ |
| `bench/bin/durga-a3-history` | `e564487` | byte-identical | 1144314 ✔ |
| `bench/bin/durga-b1-hygiene` | `209446e` | byte-identical | 900832 ✔ |
| `bench/bin/durga-b2-singular` | `48a455d` | byte-identical | 1143525 ✔ |
| `baseline/cpp/monstrosity` | upstream `5142cc4` | hash unchanged (`754eff7bb31f`), tree clean | – |
| 15 reference engines | `third_party/engines/` | built 11:5x–12:2x, long before the cut; `id name` re-verified by Rook | – |

No rebuild was necessary. One caveat: **`engine/build/durga` (12:37:53) is not a committed build** — it is
`48a455d` plus the uncommitted, untested time-management edit (byte-identical to a rebuild of the working tree;
its fixed-depth `bench` equals B2's because the edit only affects clock-based searches). Iris's post-reboot live
design pass and Pax's post-reboot browser tests ran against that binary. It must be rebuilt from a tested commit
before it is used for any match or sign-off.

## 6. Interrupted benchmark processes and the ledger

* Interrupted by the cut: `g0-vxpp-blunder` (first chunk of the baseline gauntlet; had held the lock for seconds,
  no game finished) and the whole G0 chain behind it; the five waiting SPRTs; Pax's browser-test run and Iris's
  live check (both since re-run); Rook's adversarial Studio run.
* **The official ledger (`bench/ledger.jsonl`) now contains exactly one run: `vxpp-scout`** — the only run whose
  result, PGN and log are complete (and it is labelled scouting-only). It was restored to its last committed
  content, which is bit-identical to the valid prefix of the damaged file.
* Voided runs are listed separately in `bench/voided.jsonl` → "Voided runs" in `bench/HISTORY.md`. They are not
  ledger entries and are skipped by the rating-estimate tooling.
* Evidence kept in `bench/recovery/2026-12-12-power-loss/`: the ledger and HISTORY exactly as found, the surviving
  log, the 37-game partial PGN, and all six run directories as found.

## 7. NNUE data generation and Studio QA

* **NNUE:** code is committed (`e32baa5` datagen mode, `63bcf4a` inference + trainer + cross-check, `f3c6a4f`
  driver script). **No data-generation chunk ever ran; there are zero training positions on disk and no network.**
  The only data that ever existed was a 1,916-position smoke file in `/tmp`, now gone. Nothing to recover; nothing
  was lost that mattered.
* **Studio:** application committed at `34937c3` (51 unit/bridge tests; 13 browser tests on VX++ and Durga, re-run
  after the reboot). Iris's design sign-off was given on the pre-`34937c3` tree and does **not** yet cover the
  changed review-setup row. **Rook's functional/adversarial pass is incomplete**: it was mid-run at the cut, its
  logs are empty, and Pax reports a flaw in its process-count check; it has to be re-run. Studio is therefore
  built and passing its own tests, but **not independently signed off**.
* **Rook's engine review:** conformance (64/64 required), perft differential, pseudo-legality, `gives_check` and
  TSan results for rc2/HEAD were committed before the cut and stand. The deep search-diff review was in progress
  and has been resumed; rc2 is **not signed off**.

## 8. Exact state of the project

| Item | State |
|---|---|
| Repository | intact; all committed work present |
| Baseline strength (gate G0) | **not measured** — one 40-game-per-opponent scouting run only |
| Durga 0.1-rc2 | built, passes all suites; **no valid strength measurement; not signed off; not tagged** |
| Engine changes A1–B2 | committed, frozen as binaries, correctness-checked; **zero games played** |
| Time-management edit (B4) | uncommitted, untested |
| NNUE | code only; no data, no network |
| Studio | committed and self-tested; design pass partly stale; independent QA incomplete |
| Roadmap gates passed | **none** |
| Benchmark machine-time lost | about 26 minutes of match play, plus queue time |

## Root cause of the data loss, and what changed

The harness wrote its results with ordinary buffered writes and deleted the raw PGN immediately after compressing
it; the operating system had not flushed any of it when power failed 11 seconds later. Fixed in `bench/match.py`:

* results, compressed PGN and `HISTORY.md` are written to a temp file, `fsync`ed, atomically renamed, and the
  directory is `fsync`ed; the ledger append is flushed and `fsync`ed;
* the raw PGN is deleted only after the compressed copy is on disk and verified against it;
* the fastchess log is flushed after every finished game;
* every run directory carries a `STATUS` file (`QUEUED` → `RUNNING` → `COMPLETE`), so an interrupted run can never
  be mistaken for a result;
* ledger readers skip and report a damaged line instead of crashing;
* the repository is set to `core.fsync=all`.

Verified with a 12-game scratch run after the change. Process changes: run directories are committed as soon as a
run completes; gate, gauntlet and speed runs are "quiet runs" during which nobody runs engines, tests or browsers
(the voided match also failed this on its own); the engine binary used for matches and sign-offs is always built
from a committed, tested revision.

## Restart order

1. Fresh G1 gate: `durga-v0.1-rc2` vs VX++, 400 games, quiet machine.
2. Juno verifies the time-management edit, then commits or shelves it and rebuilds `engine/build/durga` from a commit.
3. SPRTs A1 → B2, each against its predecessor's frozen binary.
4. G0 baseline gauntlet (five opponents, 200 games each), interleaved in ~25-minute chunks.
5. Rook re-runs the Studio adversarial pass and finishes the search review; Iris re-checks the review-setup row.
6. First data-generation chunk, measured (positions per hour), once 1–3 are through the queue.
