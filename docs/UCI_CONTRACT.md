# UCI contract between Durga and Durga Studio

Owner: Wemmbu. This is the only interface between the engine and the application.
Juno implements the engine side; Pax implements the client side; Rook tests both.
Standard UCI semantics apply wherever this document is silent.

## 1. Process model

* The engine is a console program: commands on stdin, responses on stdout, one per line, `\n` terminated, flushed immediately.
* stderr is for diagnostics only; the client must not parse it.
* The engine must stay responsive to `stop`, `isready` and `quit` **while searching** (search on a worker thread).
* `quit` must terminate the process within 1 s in every state. EOF on stdin is treated as `quit`.
* Unknown commands and malformed input are ignored (optionally `info string`), never a crash.

## 2. Required commands (engine side)

| Command | Requirement |
|---|---|
| `uci` | `id name Durga <version>`, `id author …`, all `option` lines, then `uciok` |
| `isready` | `readyok`, also during search |
| `setoption name <N> value <V>` | case-insensitive names; out-of-range values clamped |
| `ucinewgame` | clears TT and history; no output |
| `position startpos \| fen <FEN> [moves …]` | illegal move in the list: stop applying, `info string`, keep the position reached so far |
| `go` | `depth N`, `movetime MS`, `nodes N`, `infinite`, `wtime/btime/winc/binc/movestogo`, `searchmoves …` (optional), combinations allowed |
| `stop` | ends search promptly (< 50 ms), always followed by exactly one `bestmove` |
| `quit` | exit |

Non-standard but required for our tooling: `bench` (fixed-depth search over a fixed
position set; last line `<nodes> nodes <nps> nps`), `perft N` (after `position`),
`d` (print board + FEN, debugging aid) and `eval` (static eval of current position).

## 3. Required options

| Option | Type | Default | Range | Notes |
|---|---|---|---|---|
| `Hash` | spin | 64 | 1 … 4096 (MB) | resize outside search |
| `Threads` | spin | 1 | 1 … 256 | |
| `MultiPV` | spin | 1 | 1 … 256 | effective value = min(MultiPV, legal moves) |
| `Move Overhead` | spin | 10 | 0 … 5000 (ms) | time-management safety margin |

Optional later: `EvalFile`, `SyzygyPath`, `UCI_Chess960`, `Ponder`. The client must
render whatever options the engine reports rather than hard-coding this list.

## 4. Search output

During search, at least once per completed iteration (and per PV line when MultiPV > 1):

```
info depth <d> seldepth <sd> multipv <k> score cp <x> | mate <y> [lowerbound|upperbound] nodes <n> nps <n> hashfull <permille> time <ms> pv <m1> <m2> …
```

* `score` is from the **side to move's** point of view. The client converts to White's view for display.
* `mate y`: mate in `y` moves (not plies); negative when the side to move is being mated.
* `multipv k` is present on every PV line (k = 1 when MultiPV = 1). Lines for one depth are emitted k = 1..N, best first.
* `pv` contains only legal moves, in long algebraic (`e2e4`, `e7e8q`, castling as king move `e1g1`). It has at least one move.
* `nodes` is the total across all threads. `time` is ms since `go`.
* Fail-high/fail-low updates may be sent with `lowerbound`/`upperbound`; the client may ignore them.
* Exactly one `bestmove <move> [ponder <move>]` per `go`. In a position with no legal moves: `bestmove 0000`
  after an `info depth 0 score mate 0` or `info depth 0 score cp 0` line.
* `go infinite` never emits `bestmove` before `stop`, even if the search finishes (mate found / max depth).

## 5. Client obligations (Studio)

* Handshake: `uci` → wait `uciok` (timeout 5 s, surface an error) → `setoption …` → `isready` → `readyok`.
* Never send `position`/`go` while a search is running: send `stop`, wait for `bestmove`, then proceed.
  Discard `info` lines belonging to a superseded search (tag each search with a local id).
* Send `ucinewgame` + `isready` when a different game is loaded.
* Tolerate engines that omit optional fields (`seldepth`, `hashfull`, `multipv`, `nps`) and engines without MultiPV.
* Detect engine exit/crash, report it to the user, and allow restart. Kill the process on app shutdown.
* All engine paths/options come from user configuration; nothing Durga-specific is hard-coded beyond the default path.

## 6. Conformance tests

`testing/uci/` (Rook) holds an engine-agnostic conformance script that drives any UCI
binary through this contract. Durga must pass it before each tag; Studio's bridge tests
run against both Durga and at least one external engine.
