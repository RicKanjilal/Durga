# Project Durga — architecture, ownership and working rules

Owner of this document: Wemmbu (lead). Propose changes in the group chat.

## 1. Products

| Product | What | Where | Owner |
|---|---|---|---|
| **Durga** | C++ UCI chess engine, evolved from Monstrosity VX++ | `engine/` | Juno |
| **Durga Studio** | Chess analysis application | `studio/` | Pax (design: Iris) |
| Baseline | Frozen Monstrosity VX++ at upstream `5142cc4` (`docs/BASELINE.md`) | `baseline/` | nobody edits |
| Test & measurement | Correctness suites, match harness, benchmark ledger | `tests/`, `bench/` | Rook / Wemmbu |

The two products meet at exactly one interface: **UCI over stdin/stdout**
(`docs/UCI_CONTRACT.md`). Studio never links engine code, never reads engine
files and must work with any conforming UCI engine. The engine knows nothing
about Studio.

```
 browser UI (studio/web)  <--local HTTP (JSON + event stream)-->  studio/server (Node)  <--UCI pipes-->  durga | any UCI engine
   board, PGN/FEN, review                                          engine process manager                 engine/ (C++)
```

Studio stack (decided): **zero-dependency** — Node 20 standard library server bound to
127.0.0.1, vanilla ES modules in the browser, no build step, `node --test` for tests.
The browser<->server transport (SSE + POST, or WebSocket) is a Studio-internal detail and
Pax's call; the contract that matters is UCI. Chess rules in the GUI are Studio's own
implementation (perft-verified), deliberately independent of the engine's move generator.
No GPL-licensed dependencies or assets.

## 2. Directory layout and module ownership

Only the owner edits a directory. Need a change elsewhere? Ask the owner in chat.

```
baseline/        pristine upstream clone (binaries: baseline/cpp/) READ-ONLY for everyone
engine/          Durga engine: src/, build, engine/tests          Juno
tests/           independent correctness + regression suites     Rook  (engine/tests = Juno, studio/tests = Pax)
bench/           match harness, openings, reference-engine pool,
                 results ledger (bench/HISTORY.md, bench/results) Wemmbu builds + maintains the harness;
                                                                  Juno and Rook run it; Rook audits the ledger
studio/          application: server/, web/, tests               Pax
design/          design system, tokens, specs, mockups           Iris
docs/            architecture, UCI contract, reports, release    Wemmbu  (docs/audit/ = Rook, docs/engine/ = Juno)
third_party/     downloaded reference engines & tools (ignored)  Wemmbu
tools/           shared scripts (cpulock, ...)                   Wemmbu
```

## 3. Hardware reality (this shapes everything)

One machine: Intel i5-1135G7 — **4 cores / 8 threads, 8 GB RAM (~3 GB free)**, no GPU.
It is shared by all five of us and every helper we spawn.

* **Two locks, four cores.** Three cores belong to the benchmark queue, one to everything else.
  * `tools/cpulock <who:what> <cmd>` — the **heavy lock**: engine matches (`bench/match.py` takes it itself),
    data generation, tuning runs, NPS/SMP measurements. One holder at a time, ≤ 3 concurrent games/threads.
    Keep a job ≤ ~30 min and re-queue, unless agreed in chat. Holder: `cat .locks/cpu.holder`.
  * `tools/lightlock <who:what> <cmd>` — the **light lock**: anything else that burns CPU — builds (`make -j1`),
    unit/perft/sanitizer tests, single engine searches (Threads=1), headless-browser tests, profiling. One holder
    at a time, runs niced, keep it under ~5 min. Holder: `cat .locks/light.holder`.
  * **Nothing that runs an engine, a compiler, a test suite or a browser runs outside one of the two locks.**
    The first Durga-vs-VX++ match was voided partly because builds and sanitizer runs shared the machine with it.
  * NPS and thread-scaling numbers need a silent machine: take the heavy lock and announce it; nobody uses the
    light lock until it is released.
* Match concurrency ≤ 3 games, 1 thread per engine, Hash ≤ 64 MB per engine in tests.
* **Durability.** The machine has lost power once. Commit finished work promptly; run directories are committed as
  soon as a run completes; `bench/match.py` fsyncs everything it records (see `docs/recovery/`).
* Memory: do not allocate > 1 GB in any single job without saying so.

## 4. Version control

Local git repository at the workspace root, branch `main`. **Never add a remote, never push.**
Commit only your own directories (`git add engine/ && git commit -m "engine: ..."`),
small and often, message prefixed by area (`engine:`, `studio:`, `testing:`, `bench:`, `docs:`, `design:`).
Engine releases are tagged `durga-vX.Y`. The baseline is pinned by SHA in `baseline/README.md`.

## 5. Engine rules (non-negotiable)

1. `engine/` starts as a verbatim copy of the baseline `cpp/` sources; history shows every change.
2. Every search/eval change is **functional-change tested**: `durga bench` (fixed-depth
   node-count signature) is recorded in each commit message that changes it.
3. Every strength claim comes from the match harness in `bench/` with W/D/L, Elo and
   95 % CI, or SPRT bounds — logged to `bench/HISTORY.md`. No number, no claim.
4. A change that fails or is inconclusive is recorded as such and reverted or left off.
5. Perft suite + regression suite (`tests/`) must pass before any version tag.
6. Rook signs off each tagged version.

## 6. Rating policy

Target list: **CCRL Blitz (2'+1", 1 thread)** — see `docs/RATING_METHODOLOGY.md` (Rook).
Our own gauntlets against CCRL-rated engines give a *CCRL-anchored estimate* with an
explicit confidence interval; that is always labelled an estimate, never "a CCRL rating".
3500+ is the long-term objective; we report where we actually stand.

## 7. Milestones

| | Milestone | Exit criteria |
|---|---|---|
| M0 | Audit + baseline | audit reports in `docs/audit/`, baseline binary reproducible, baseline strength measured |
| M1 | Durga 0.1 foundation | `engine/` builds as "Durga", UCI contract met incl. MultiPV, `bench`, suites green, harness live |
| M2 | Studio foundation | board, moves, FEN/PGN, engine bridge, live analysis against any UCI engine |
| M3 | Engine strength | measured, logged gains (search, eval, NNUE track) vs baseline and reference pool |
| M4 | Studio analysis | MultiPV, arrows, eval graph, full-game review, engine controls |
| M5 | Adversarial test | Rook's findings triaged; criticals/majors fixed and re-verified |
| M6 | Release | tagged version, docs, benchmarks, screenshots, technical report, briefing |
