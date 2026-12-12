# UCI contract between Durga and Durga Studio

Owner: Wemmbu. This is the only interface between the engine and the application.
Juno implements the engine side; Pax implements the client side; Rook tests both.
Standard UCI semantics apply wherever this document is silent.

**Contract version 1.4 (2026-12-12).** Changes go through Wemmbu and are announced in the group chat.
Sign-off (each party confirms that they build to this version, not to assumptions):
engine side — Juno: **OK** (1.2 wording is Juno's amendment; implemented in 0.1-rc2) · client side — Pax: **OK** for 1.2 (confirmed in chat; Studio built to it) · verification — Rook: conformance suite passes on 0.1-rc2, 64/64 required and 9/9 recommended (`tests/rook/uci_conformance.py`).

1.3 adds one clause to §1 about tooling commands (bench, perft, verify, datagen). It changes nothing for Studio, which never sends them. The engine implements it from review fix R1 (`3293c5c`); Rook approved that change by code review (`docs/audit/review-r1-r2.md`), and the conformance suite has not yet been rerun on a build that contains it.

1.4 (cloud session, 2026-12-12; proposed by the owner's assistant, **not yet signed off by Juno, Pax or Rook**) adds the two Syzygy options of §3 and the optional `tbhits` field of §4. Nothing changes for a client that does not set `SyzygyPath`: the options are reported in the `uci` list like any other, and `tbhits` is printed only when tables are loaded. The conformance suite has not been rerun on a build that contains this.

## 1. Process model

* The engine is a console program: commands on stdin, responses on stdout, one per line, `\n` terminated, flushed immediately.
* stderr is for diagnostics only; the client must not parse it.
* The engine must stay responsive to `stop`, `isready` and `quit` **while searching** (search on a worker thread).
* `quit` must terminate the process within 1 s in every state. EOF on stdin is treated as `quit`.
* Tooling commands (`bench`, `perft`, `verify`, `datagen`) are not part of the Studio interface. From 1.3: `stop` and `quit` end a running tooling command at once. At EOF a running tooling command is allowed to finish before the process exits, so `echo bench | durga` works. `isready` is answered immediately while one runs, so `readyok` does not mean the command has finished; scripts wait for its own last line. Known limit, accepted by Rook: a state-changing command sent while a tooling command runs waits for it, and a `quit` behind that command waits too.
* Unknown commands and malformed input are ignored (optionally `info string`), never a crash.

## 2. Required commands (engine side)

| Command | Requirement |
|---|---|
| `uci` | `id name Durga <version>`, `id author …`, all `option` lines, then `uciok` |
| `isready` | `readyok`, also during search |
| `setoption name <N> value <V>` | case-insensitive names, names may contain spaces (`Move Overhead`); out-of-range values clamped. Only valid while idle; if received during a search the engine may ignore it but must not crash or corrupt the search |
| `ucinewgame` | clears TT and history; no output |
| `position startpos \| fen <FEN> [moves …]` | illegal move in the list: stop applying, `info string`, keep the position reached so far |
| `go` | `depth N`, `movetime MS`, `nodes N`, `infinite`, `wtime/btime/winc/binc/movestogo`, `searchmoves …` (optional), combinations allowed. A `go` or `position` received while a search is running must never deadlock the engine: it behaves as if `stop` had been sent first (the old search still emits its `bestmove`) |
| `stop` | ends search promptly (< 50 ms), always followed by exactly one `bestmove` — **including when `stop` arrives immediately after `go`**, before the search thread has started (the baseline loses this race and hangs; see audit). `stop` while idle is a no-op: no output |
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

Optional, implemented from 1.4:

| Option | Type | Default | Range | Notes |
|---|---|---|---|---|
| `EvalFile` | string | `<embedded>` or `<none>` | path | NNUE network file; without one the hand-crafted evaluation is used |
| `SyzygyPath` | string | `<empty>` | directory list (`:` separated on Linux) | Syzygy WDL and DTZ tables. Empty = no probing. Loading prints `info string` with the largest table size found |
| `SyzygyProbeDepth` | spin | 1 | 1 … 100 | minimum remaining depth for a WDL probe inside the search |

Optional later: `UCI_Chess960`, `Ponder`. The client must
render whatever options the engine reports rather than hard-coding this list.

## 4. Search output

During search, at least once per completed iteration (and per PV line when MultiPV > 1):

```
info depth <d> seldepth <sd> multipv <k> score cp <x> | mate <y> [lowerbound|upperbound] nodes <n> nps <n> hashfull <permille> [tbhits <n>] time <ms> pv <m1> <m2> …
```

* `score` is from the **side to move's** point of view. The client converts to White's view for display.
* `mate y`: mate in `y` moves (not plies); negative when the side to move is being mated.
* `multipv k` is present on every PV line (k = 1 when MultiPV = 1). Lines for one depth are emitted k = 1..N, best first.
* `pv` contains only legal moves, in long algebraic (`e2e4`, `e7e8q`, castling as king move `e1g1`). It has at least one move.
* `nodes` is the total across all threads. `time` is ms since `go`.
* From 1.4: when Syzygy tables are loaded the line also carries `tbhits <n>` after `hashfull`. If the root position is
  in the tables, only moves that keep the table result are searched, and the score of a table win or loss is
  reported as a large `cp` value below the mate range, not as `mate`.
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

## 6. Engine lifecycle and analysis flow (agreed sequence)

States as seen by the client: `spawning → handshaking → idle ⇄ searching → (exited | crashed)`.

```
spawn process
  → "uci"                      ← id/option lines, "uciok"            (timeout 5 s → report "engine did not respond", kill)
  → setoption …  → "isready"   ← "readyok"                           (timeout 10 s: Hash allocation may be slow)
idle
  → "ucinewgame" → "isready"   ← "readyok"                           (on loading a different game)
  → "position …" → "go …"                                            state = searching, search id = n
                               ← info … (multipv 1..k per depth)     shown only if they belong to search n
  → "stop"                     ← "bestmove …"                        state = idle   (timeout 5 s → kill, report, offer restart)
  → "quit"                     process exits within 1 s              (else SIGKILL)
```

Rules both sides rely on:

1. **One search at a time.** The client sends `position`/`go`/`setoption` only in `idle`. To change position or
   options during analysis: `stop` → wait for `bestmove` → (`setoption …` → `isready` → `readyok`) → `position` → `go`.
2. **Every `go` yields exactly one `bestmove`**, which is the only thing that moves the client back to `idle`.
   For `go infinite` it arrives only after `stop`.
3. **Stale output.** `info` lines and the `bestmove` of a superseded search are discarded by the client using its own
   search counter; the engine guarantees no `info` line of search n is printed after the `bestmove` of search n.
4. **Watchdogs (client).** No `uciok` in 5 s, no `readyok` in 10 s, no `bestmove` 5 s after `stop`, or no exit 1 s after
   `quit` → the client kills the process and reports which step failed. The engine side's obligation is to make these
   never fire: `stop` → `bestmove` in < 50 ms at any thread count and any hash size.
5. **MultiPV.** Set via `setoption name MultiPV value k` while idle. For each completed depth the engine prints lines
   `multipv 1..min(k, legal moves)`, best first, all with the same `depth`. Lines printed for a completed depth carry
   exact scores (no `lowerbound`/`upperbound`).
   **`bestmove` equals the first move of the last `multipv 1` line printed for that search.** If a MultiPV = 1 search is
   interrupted mid-iteration after its best move or score changed, the engine prints one final `multipv 1` line
   (bound-flagged if not exact) immediately before `bestmove`. With MultiPV > 1 an interrupted iteration is discarded
   and the engine falls back to the last complete depth. Consequences for the client: never drop bound-flagged
   `multipv 1` lines when tracking the best move (display may mark them ≥/≤); for reproducible review results use
   `go depth N` or `go nodes N`, which end on a complete iteration.
6. **Game review** uses bounded searches (`go depth N` or `go movetime T` or `go nodes N`), one position at a time, same
   rules as above; the engine's `bestmove` ends each one. No engine-side "analyse game" command exists or is needed.
7. **Crash/exit.** If the process exits without `quit`, the client reports it with the last stderr lines and offers a
   restart; a restart re-runs the full handshake and re-applies the user's options.
8. **Resource hygiene.** The client kills its engine processes on shutdown and never leaves more than one process per
   configured engine. Changing `Hash` or `Threads` during analysis follows rule 1.

## 7. Conformance tests

`tests/rook/` (Rook) holds an engine-agnostic conformance script that drives any UCI
binary through this contract. Durga must pass it before each tag; Studio's bridge tests
run against both Durga and at least one external engine.
