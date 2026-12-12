# Durga Studio adversarial QA (Rook), build 3f352ea, 2026-12-12

All jobs ran under `tools/lightlock`. The real engine was frozen `bench/bin/durga-v0.1-rc2` (1T, 16 MB) behind a traffic-logging proxy (`spy.mjs`), plus 24 hostile fake-engine modes (`hostile.mjs`, `engines/`).
Logs are in `logs/run2/` and screenshots in `shots/run2/`. Logs from the pre-power-loss run, `logs/*.log`, are kept untouched (some are NUL-filled).

## Verdict: NOT signed off. B1, B2 and B3 must be fixed and retested.

## Confirmed bugs
| # | Sev | Summary | Repro / cause | Evidence |
|---|---|---|---|---|
| B1 | critical | Opening a PGN, loading a FEN or pressing New **during a review** throws `TypeError: state.reviewProgress is null` | `setGame()` nulls `reviewProgress` while `reviewRun` is still set. `renderReview()` (app.js:707) and `renderStatus()` (app.js:734) then dereference it, and `positionChanged()` aborts before `persist()`. Effects: the new game is not autosaved (a reload restores the old game), and the FEN dialog reports "That FEN isn't valid: state.reviewProgress is null" although the board already changed | logs/run2/t_ui_midreview.out, t_ui_review_B.out, shots/run2/midreview-*.png |
| B2 | major | Two windows that `select` the same engine at the same moment get **two engine processes**, both able to search (contract §6.8) | session.js `_select` (140-145) awaits between `owners.get(id)?.surrender()` and `owners.set(id, this)`. 4/4 trials | logs/run2/t_race2.out, t_ws.out |
| B3 | major | A malformed localStorage value bricks the app, and the UI offers no recovery | `{"pgn":"1. e4 *","ply":5}` gives "5 is not iterable" at app.js:114 and the status stays "Connecting…". `{"engineOptions":"x"}` throws at app.js:142 and the status stays "Starting the engine…" | logs/run2/t_ui_storage.out |
| B4 | minor | Space doesn't toggle analysis after a button click or a dialog close | focus stays on the button (dialogs.js:12 restores it), and app.js:939 skips Space on buttons | t_ui_late.out, t_ui_pov.out |
| B5 | minor | An option with one invalid value is half-applied | values before the bad one are sent, the `isready` barrier is skipped, and the UI shows a red "MultiPV needs a number" with no Restart button while analysis keeps running | t_ws.out, t_ui_storage.out |
| B6 | minor | DESIGN §6 "Engine not found at <path>" state is missing | missing or non-executable engine only produces a server console warning, and a stale saved engine id silently falls back | code + run |
| B7 | minor | A late, legal info line after `bestmove`+`readyok` leaks into the next search | fake engine sends `score mate 1 pv g1f3` 40 ms late: 5/5 delivered with the next search id. Not visible in the UI (0/70 snapshots, because of the repaint throttle) | t_ws.out, latelegal.log |
| B8 | nit | combo value named `min`/`max`/`default`/`var` breaks option parsing | | |
| B9 | nit | ±2e9 cp shown as "−20000000.00", eval-bar label overflows | clamp the display | |
| B10 | nit | an invalid "Stop analysis" value silently becomes `go infinite` | | |

Suspicions (not confirmed): no server-side throttling of info floods (about 14k msg/s forwarded, but the UI stayed responsive); a 5th window gets 503 and, going by the code, misleading "Lost the connection … Restart it" copy; `analyse` sent to a crashed engine before Restart gets no reply.

Re-verified: three of my earlier 4 FAILs were a `ps` truncation artefact and now pass with `ps -ww`; the fourth is B2. Pax's fixes are confirmed: " min " in string defaults, NaN info fields, the timed-search watchdog, and pre-`readyok` stale output. The late-legal-line case is still open (B7).

## Passed (coverage)
* Lifecycle watchdogs, with exact timings: no `uciok` → 5.0 s, no `readyok` → 10.2 s, no `bestmove` after stop → 5.0 s, ignored `quit` → ~1 s kill. All give the correct message plus Restart/Details. Crash (SIGSEGV) shows the stderr tail and Restart works, also mid-review. Engine switching leaves 1 process; server shutdown leaves 0.
* Contract §5/§6 under stress: 200 spammed messages, plus real Durga with rapid navigation and Space ×50 (23 searches, stop→bestmove ≤ 4 ms, 1 process). No position/go/setoption was ever sent mid-search, and options are applied only while idle.
* Stale output: 285 DOM snapshots during rapid navigation, with a fake engine encoding the position into the score. The display always matched the current position.
* Score POV (White's view): correct with Black to move, flipped board, and mate scores both ways, on fake engines and real Durga. Mate, stalemate and insufficient-material positions never send `go`.
* Review: every verdict was recomputed independently from raw engine traffic in python-chess (?!/?/?? thresholds, best/only-move exemptions, accuracy, graph values, NAGs and `[%eval]` in Save PGN). **0 mismatches** on 4 fake-engine games (final mate, Black-to-move FEN start, stalemate) and on real Durga. Node-budget reviews are reproducible. N/P navigation, Cancel and navigating during a review work.
* FEN/PGN: impossible castling and e.p. squares are sanitised before reaching the engine, and invalid FENs (including embedded newlines) never reach the engine. The DESIGN error copy is used and partial load works. Variations, comments and NAGs round-trip. A 1000-game file opens the picker in 3.4 s. Drag and drop works, files over 5 MB are refused, and header/comment markup renders as text.
* Security: no path traversal (all encodings 404). Foreign Host/Origin → 403, POST → 405, messages over 1 MB are dropped, the server binds 127.0.0.1 only, and CR/LF in option values is rejected.
* UI: all shortcuts work and none fire inside inputs. No layout faults at 1440/1280/1024/390 in both themes and both tabs. No console errors apart from B1 and B3.
