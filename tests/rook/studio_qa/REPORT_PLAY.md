# Studio Play mode + B1–B3 retest (Rook), commit f4153fe, 2026-12-12

Method: every job under `tools/lightlock`, own server on port 8472 (the user's 8321 was never touched). Real engine: frozen `bench/bin/durga-v0.1-rc2` (1T, 16 MB) behind `spy.mjs`, plus fake engines (scripted moves, crash on its move, never answers, illegal reply).
Logs are in `logs/run3/`, screenshots in `shots/run3/`. Tests: `t_play_*.mjs`, `lib/play.mjs`. Snapshot of the tested commit: `git archive f4153fe studio design`.

## Part A: earlier blockers
| # | Result | Evidence |
|---|---|---|
| B1 | **FIXED**. PGN/FEN/New during a review: no exception, and the new game survives a reload | logs/run3/t_ui_midreview.out |
| B2 | **FIXED**. Concurrent select: 4/4 trials gave one process, one searcher | logs/run3/t_race2.out |
| B3 | **FIXED**. 18 damaged-storage cases all boot cleanly | logs/run3/t_ui_storage.out |
| B4–B10 | Unchanged (code untouched since 3f352ea). B5 seen again | — |

## Part B: Play mode bugs
| # | Sev | Bug | Repro / cause | Evidence |
|---|---|---|---|---|
| P1 | **major** | Changing Lines (MultiPV) in Settings during a game makes game moves search with MultiPV 3. The setting persists into later games until you leave the tab | Start a game, open Settings, set Lines 3, Apply. The engine gets `setoption MultiPV 3` and then `go movetime 1000`. Cause: `applyOptions` merges `{...values, ...single, ...overrides}` (app.js ~182), so the user's value beats the forced 1. Fix: apply `single` last | t_play_flow_c.out, ok.log 1960-1970 |
| P2 | minor | Reloading mid-game reopens in Analyse with live analysis running, and the game can't be resumed | start, 1.e4, reload | t_play_crash_b.out |
| P3 | minor | Depth levels have no watchdog: a never-answering engine shows "is thinking…" forever. Take back/Resign/New recovers after ~5.2 s | fake hang engine, Depth 1 | t_play_crash_c.out |
| P4 | nit | Playing Black, Take back is enabled before your first move and re-rolls the engine's opening move | | t_play_flow_b.out |
| P5 | nit | Saved PGN has no `Termination` tag | | logs/run3/play-*.pgn |

No crash, hang, illegal or stray move, data loss or console error in any Play run.

## Passed
Colour and orientation (White/Black/Random ×8). `movetime` honoured with real Durga (1000 → 990–991 ms; 3 s → 2990 ms), depth levels send `go depth N`. MultiPV 1 is set before game searches (when the user hasn't touched Settings, see P1). `ucinewgame` is sent per game, and the full move list goes with every search. Never `go infinite`, never position/go/setoption mid-search. Illegal drags, the engine's pieces, moving during the engine's turn, at earlier positions or after the end are all refused. Promotion incl. underpromotion works. **Game end in played games** by checkmate (both sides), stalemate (both), insufficient material (both), **50-move rule (both sides' 100th half-move)**, **threefold (completed by user and by engine)**: correct text, and no further `go`. No hints while playing. Browse-while-thinking: the reply is added without moving the view, and 40 rapid ←/→ gives exactly one reply. Take back/Resign/End game/New game/PGN load during a search: no stray reply. **Engine switch mid-game** works with a single process. Spam (20× New, 20× Take back, 30 mixed) stays consistent. PGN: 4 saved games parse cleanly in python-chess with correct Result and SetUp/FEN. Failing engines: crash → message + Restart resumes, an illegal reply is rejected, a hang at 1 s/move is closed after 11.4 s. 0 console errors.

Not tested: Play layout at narrow widths, Play against r2-reviewfix, keyboard-only moves in Play.

## Retest of P1 at 0c251e7 (2026-12-12 14:3x)
Diff: one line in `applyOptions`. The forced `{MultiPV:1}` is now spread last, so neither the Settings values nor the `overrides` (Threads, or the Settings dialog's options) can beat it in Play. Outside Play, `single` is `{}`, so analysis Lines still apply (Pax's new e2e test checks that 3 lines come back).
Rerun of `t_play_flow.mjs` a–d on a `git archive 0c251e7` snapshot (port 8472, lightlock, `node --experimental-websocket`), logs in `logs/run4/`:
- a 11/0, b 9/0, d 7/0 (same as run3)
- c 12/0 (was 11/1): `setoption name MultiPV value 1` → `go movetime 1000`

**P1 FIXED.** Play mode has no open critical or major issues. P2–P5 stay open as minors.
