# Project Durga

**Durga** — a C++ UCI chess engine evolved from [Monstrosity VX++](https://github.com/RicKanjilal/MonstrosityVX-v2) —
and **Durga Studio**, a chess analysis application that drives it (or any UCI engine).

> **Status: in development.** No version is tagged yet and no strength figure is claimed.
> Session 2 (2026-12-12, cloud container): tuned hand-crafted evaluation, search additions, Syzygy probing and a
> Raspberry-Pi-ready NNUE trainer. What was measured and what was not: [`docs/SESSION2_CLOUD.md`](docs/SESSION2_CLOUD.md).
> Session 3 (same day, cloud container): radical evaluation ideas tested and mostly rejected, five correction
> tables, a second search bundle, and search and evaluation numbers tuned by self-play; the resulting build D1
> beat C1 148-210-71 (+63 [+40, +87], 429 games, 3+0.03): [`docs/SESSION3_CLOUD.md`](docs/SESSION3_CLOUD.md).
> What has actually been measured is in [`bench/HISTORY.md`](bench/HISTORY.md); where the engine stands against the
> 3500 objective is in [`docs/STRENGTH_ROADMAP.md`](docs/STRENGTH_ROADMAP.md).

## Layout

| Path | What | Owner |
|---|---|---|
| `engine/` | Durga engine sources, Makefile, engine tests, NNUE trainer | Juno |
| `studio/` | Durga Studio (Node server + browser UI, no dependencies) | Pax |
| `design/` | Studio design system, spec and review scripts | Iris |
| `tests/rook/` | Independent correctness suites (perft differential, UCI conformance, Studio QA) | Rook |
| `bench/` | Match harness, reference-engine aliases, permanent ledger and history | Wemmbu |
| `baseline/` | Pristine clone of Monstrosity VX++ at `5142cc4` (git-ignored, read-only) | – |
| `docs/` | Architecture, UCI contract, rating methodology, roadmap, technical report, audits | Wemmbu / Rook / Juno |
| `third_party/` | fastchess, opening books, reference engines (git-ignored, rebuilt by script) | – |

## Requirements

Linux x86-64, `g++` ≥ 12 (C++17), `make`, `git`, Python ≥ 3.10 (standard library only), Node ≥ 20, a modern browser.
No package manager is needed for any part of the project.

## Build and run the engine

```sh
make -C engine                 # -> engine/build/durga   (ARCH=native by default; ARCH=x86-64-v3 etc. for portable builds)
make -C engine test            # perft suite, bench signature, UCI smoke tests
./engine/build/durga           # speaks UCI on stdin/stdout
```

Useful commands inside the engine besides standard UCI: `bench` (deterministic node signature + speed),
`perft N`, `d` (print board), `eval`. Options: `Hash`, `Threads`, `MultiPV`, `Move Overhead`, `EvalFile`,
`SyzygyPath`, `SyzygyProbeDepth`.

Syzygy tablebases: download the 3-4-5 piece WDL and DTZ files (about 1 GB) into one directory and send
`setoption name SyzygyPath value /path/to/syzygy`. The engine answers with the largest table size it found.

Other build targets: `make -C engine tune` (evaluation tuner, `engine/tools/tune.cpp`),
`make -C engine tune-build` (every search constant and 20 evaluation scales as UCI options, for the self-play
tuner `bench/spsa.py`) and
`make -C engine nnue-train` (network trainer; runs on a Raspberry Pi 5, see [`docs/PI_TRAINING.md`](docs/PI_TRAINING.md)).
The exact protocol behaviour both products rely on is specified in [`docs/UCI_CONTRACT.md`](docs/UCI_CONTRACT.md).

Use Durga in any UCI GUI (Cute Chess, Arena, BanksiaGUI, …) by pointing it at `engine/build/durga`.

## Run Durga Studio

```sh
make -C engine                 # Studio finds engine/build/durga automatically
cd studio && node server/main.js
```

Open the printed address (default <http://127.0.0.1:8321>). Add other engines with
`--engine "Name=/path/to/engine"` or `studio/engines.json`. Usage, shortcuts and review thresholds:
[`studio/README.md`](studio/README.md), [`design/DESIGN.md`](design/DESIGN.md).

To play a game against the engine, open the **Play** tab, pick the engine, the strength and your
colour, and press **Start game**. The strength levels are search limits (depth or seconds per move),
not ratings.

## Reproduce the baseline and the benchmarks

```sh
tools/build_baseline.sh        # clones Monstrosity VX++ at the pinned commit, verifies a clean tree, builds it
# one-time harness setup (fastchess, opening books): see bench/README.md
bench/match.py --label my-test --rounds 100 durga vxpp          # 200 games, Elo ± 95 % CI, recorded in the ledger
bench/match.py --label scratch --no-ledger --tc 2+0.02 --rounds 10 durga vxpp
```

Rules of evidence — what may be called a rating, how many games, which opponents — are in
[`docs/RATING_METHODOLOGY.md`](docs/RATING_METHODOLOGY.md). Reference engines and how each binary was obtained:
[`bench/REFERENCE_ENGINES.md`](bench/REFERENCE_ENGINES.md).

## Tests

| Suite | Command |
|---|---|
| Engine (perft, bench signature, UCI) | `make -C engine test` |
| Independent perft differential / hash integrity | see `tests/rook/README.md` |
| UCI contract conformance, any engine | `python3 tests/rook/uci_conformance.py <engine binary>` |
| Studio unit + bridge tests | `cd studio && npm test` *(or the `node --test` line in `studio/package.json`)* |
| Studio browser tests (headless Firefox) | `cd studio && npm run e2e` |

On the shared development machine every CPU-heavy command goes through `tools/cpulock` (matches, data
generation) or `tools/lightlock` (builds, tests) — see [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) §3.

## Documents

* [`docs/TECHNICAL_REPORT.md`](docs/TECHNICAL_REPORT.md) — audit of the original engine, defects, bottlenecks, plan, results to date
* [`docs/SESSION2_CLOUD.md`](docs/SESSION2_CLOUD.md) — session 2: evaluation tuning, search additions, Syzygy, measurements and their limits
* [`docs/PI_TRAINING.md`](docs/PI_TRAINING.md) — the NNUE loop: games on the laptop, training on a Raspberry Pi 5
* [`docs/RELEASE_NOTES.md`](docs/RELEASE_NOTES.md) — what each build contains, what has been measured, known issues (nothing is tagged yet)
* [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — products, module ownership, working rules
* [`docs/UCI_CONTRACT.md`](docs/UCI_CONTRACT.md) — the engine ⇄ application interface
* [`docs/STRENGTH_ROADMAP.md`](docs/STRENGTH_ROADMAP.md) — gates G0–G6 towards 3500, each defined by ledger evidence
* [`docs/RATING_METHODOLOGY.md`](docs/RATING_METHODOLOGY.md) — how strength is measured and what may be claimed
* [`docs/audit/rook-audit.md`](docs/audit/rook-audit.md), [`docs/engine/AUDIT.md`](docs/engine/AUDIT.md) — the two independent audits
* [`docs/recovery/`](docs/recovery/) — incident reports

## Licence and provenance

Monstrosity VX++ is MIT-licensed; Durga and Durga Studio continue under MIT. No GPL code is linked into or shipped
with either product. Syzygy probing uses Fathom (MIT; `engine/src/syzygy/LICENSE`). GPL-licensed reference engines are used only as local test opponents and are not redistributed.
