# Code review: Juno's R1 (3293c5c) and R2 (7a59f23)

Rook, 2026-12-12. This was a read-only review of the diffs plus the surrounding code at 7a59f23. Nothing was executed.

## Verdict
**R1 and R2 are approved on correctness. No defects found.** Two items are NOT covered by this review and still gate any promotion of either build (for example to `engine/build/durga` or into a tag):
1. `engine/tests/mt_checks.sh` (4-thread test, TSan, Rook's conformance suite) has not been run on either commit, because it needs the heavy lock. Juno's commit messages say so too.
2. R2 changes search (bench 1143525 → 1124197). It needs the pre-registered non-regression check vs R1 (METHODOLOGY correctness-fix rule: SPRT [-5,0], cap 300 pairs; H0 → revert; inconclusive → keep unless the point estimate is below -5). `queue_checks.sh` 23e448c encodes it. Not run yet.

## R1: depth 1 always completes; tooling commands run as jobs
- `time_up()` returns false while `completed_depth == 0`, and `stopped()` in `thread_loop` has the same guard. Helpers also start at depth 1 (no skip-depth scheme), so the extra latency for a `stop` is one depth-1 iteration per thread. That is microseconds, and it is bounded by qsearch depth, not by time. OK.
- Depth 1 uses a full window (aspiration only from depth 4), so it ends with `completed_depth = 1`, an info line from the main thread, and `bestmove` equal to its first move. This closes my review items 1/§6.5. Mate and stalemate at the root are still handled before `thread_loop` (`root_moves.empty()`).
- Side effect, accepted: `go nodes 1` now reports the node count of a full depth 1 (a few dozen), not 1. That is fine under UCI.
- `stop_search()` raises `job_abort` and then `stop_flag`; `rearm_search()` clears `stop_flag` and re-checks `job_abort`. This ordering does close the lost-`quit` race between bench/datagen iterations. Perft checks the abort flag at depth ≥ 3 nodes, verify on every node, and bench and datagen before every search. An aborted bench prints no signature line. OK.
- `settle()` joins a running job before any command that touches state; `pos`/`states`/`root` are only touched by the worker while it runs. `say()` holds `out_mutex`, so job output and `readyok`/`id` lines can't interleave inside a line.
- **Nit (document, don't fix):** `isready` answers immediately while a tooling job runs, so a piped script can't use `isready` as a barrier after `perft`/`bench`. It has to wait for the result line, which is what `bench.py` does. This is UCI-correct for searches, and no GUI sends tooling commands.
- Known limit, already accepted: job → state command → `quit` waits for the job. EOF waits for a running job by design (`echo bench | durga`).

## R2: root scores reset per iteration; continuation sentinel never written
- **Item 3.** `rm.score = -VALUE_INF` at the start of each iteration, keeping `prev_score`. Everything that reads it falls back correctly:
  - the aspiration window uses `prev_score`
  - `report()` shows an unresolved slot at depth-1 with its `prev_score`, or skips it if `-INF`
  - the interrupted-iteration report needs `score != -INF`
  - `res.score` falls back to `prev_score`, and is never `-INF` because depth 1 always completes (R1)
  - the stable sort keeps unresolved moves in last-iteration order, so an interruption before anything resolves returns the last reported move

  The bound is labelled correctly when an interrupted iteration reports a first-move fail-low (`legal_moves == 1` → UPPER). OK.
- **Item 5.** `update_continuation` skips slots with `moved_piece == NO_PIECE`. Those are the init sentinels below the root (set in `thread_loop`) and null moves (line 368, which sets both `moved_piece` and `cont`). Every real move sets the pair together (lines 418/442, and SE restores both after the verification search). The ancestors (ss-1/-2/-4) of a main-search node are always slots on the current path, so a stale `moved_piece` cannot point a write at the sentinel. Reads of the sentinel still happen in `quiet_history` and the move picker, but they now always read zero. OK.

## Next
- Run `mt_checks.sh` on r1 and r2 (heavy lock) before either build becomes `engine/build/durga`.
- Run the R2 non-regression check per the rule above.
- Both are for next session; the session is closed for heavy jobs.

## Addendum: move generation rechecked on R2 (run under lightlock, 2026-12-12 ~14:50)
Since A3 (e564487), where my perft-diff and pseudo-legal runs were done, `position.cpp`/`movegen` changed in 63bcf4a (NNUE infrastructure). `make_move`/`make_null` now copy only the inherited prefix of `StateInfo` (up to `dirty_count`). I checked the layout: every inherited field (castling, ep, halfmove, captured, zobrist, pawn_zobrist, checkers, blockers, pinners, repetition, plies_from_null) sits before `dirty_count`, and `previous`/`move` are set afterwards. The build of `git archive 7a59f23` sources:
- `perft_diff.py all -n 600` vs python-chess: curated, hashcheck 35/35, random 600/600, **ALL PASS**
- `pseudo_legal_test`: 19,386 positions × 65,536 encodings, **0 false positives, 0 false negatives**

Movegen correctness evidence therefore now covers R2, and by extension B1–R1, because position/movegen are unchanged since 63bcf4a.
