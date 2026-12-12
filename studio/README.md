# Durga Studio

A local chess analysis application. It talks to engines over UCI only.

## Play against the engine

Open the **Play** tab, pick the engine, the strength and your colour, then press **Start game**. While you play there is no evaluation, arrows or suggested move. **Take back** undoes your last move, **End game** returns to analysis with the moves kept, and a finished game can be sent straight to **Game review**. Starting a game replaces the one on the board, so save it first if you want to keep it. The strength levels are search limits, not ratings.

## Requirements

Node 20 or later and a modern browser. No packages, no build step.

## Run

```sh
cd studio
node server/main.js
```

Open the printed address (default `http://127.0.0.1:8321`).

Options:

| Flag | Meaning |
|---|---|
| `--port N` | listen port |
| `--engine "Name=/path/to/engine"` | add a UCI engine; repeatable |

Engines found automatically: `engine/build/durga` and `baseline/cpp/monstrosity`.
You can also list engines in `studio/engines.json`:

```json
[{ "name": "My engine", "path": "/path/to/engine", "args": [] }]
```

The browser can choose among these but can never name a program to run. The
server listens on the loopback interface only and refuses other origins.

## Using it

- Move pieces by clicking or dragging. A different move from the middle of a game
  starts a variation; the loaded game is not overwritten.
- **Analyse** shows the live evaluation, up to three best-move arrows and the
  engine's lines. Click a line to expand it, then a move in it to play it out.
- **Game review** searches every position of the main line with a fixed node
  budget on one thread, so reviewing a game again with the same engine and
  settings gives the same result. It marks inaccuracies (`?!`), mistakes (`?`) and blunders (`??`). Thresholds are in
  `design/DESIGN.md` §5. **Save PGN** then includes the marks and evaluations.
- **Open PGN** accepts pasted text or a file (or drop a file on the window).
  The current game is also kept in the browser and restored on reload.
- **Settings**: engine, threads, hash, number of lines, when to stop, board theme,
  and every other option the engine reports.

| Key | Action |
|---|---|
| ← → | previous / next move |
| Home End, ↑ ↓ | first / last move |
| Space | start / stop analysis |
| F | flip board |
| A | arrows on / off |
| N P | next / previous critical moment |
| Ctrl+O, Ctrl+S | open / save PGN |
| T | light / dark |
| ? | shortcut list |

## Limits

- Standard chess only; variants such as Chess960 are rejected.
- Review judgements are only as good as the engine and node budget chosen.

## Tests

From `studio/`, with npm (`npm test`, `npm run e2e`) or directly:

```sh
# rules (perft), PGN, review logic, UCI bridge
node --experimental-websocket --test tests/*.test.js
# the real UI in headless Firefox (needs Firefox); ENGINE=/path picks the engine
node --experimental-websocket --test tests/e2e/app.e2e.js
```

In this repository prefix them with `../tools/lightlock <who:what>` (the npm
scripts already do), so they do not disturb engine matches.

## Layout

```
web/          browser app (ES modules); web/js/chess/ is the rules library
server/       static files, WebSocket protocol (session.js), UCI process (uci-engine.js)
tests/        node:test suites and the browser driver
```

Styles, tokens and the piece set are served from `../design/`.
