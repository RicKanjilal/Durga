# bench/ — match harness and benchmark ledger

Owner: Wemmbu (harness). Juno and Rook run it. Rook audits the ledger.

## Setup (once; everything lands in git-ignored `third_party/`)

```bash
git clone --depth 1 https://github.com/Disservin/fastchess third_party/fastchess && make -C third_party/fastchess -j3
mkdir -p third_party/books && cd third_party/books
curl -sLO https://github.com/official-stockfish/books/raw/master/8moves_v3.pgn.zip && unzip -o 8moves_v3.pgn.zip
curl -sLO https://github.com/official-stockfish/books/raw/master/UHO_Lichess_4852_v1.epd.zip && unzip -o UHO_Lichess_4852_v1.epd.zip
tools/build_baseline.sh
```
Book checksums (sha256): `8moves_v3.pgn` 5835239f…17e, `UHO_Lichess_4852_v1.epd` 7a7f6470…644a.
Reference engines: `third_party/engines/MANIFEST.md` (how each was obtained) + aliases in `bench/engines.json`.

## Running a match

```bash
bench/match.py --label v0.1-vs-vxpp --rounds 200 --note "regression check for tag v0.1" durga vxpp
bench/match.py --label lmr-tweak --sprt 0 10 --rounds 1000 dev=engine/build/durga prev=bench/bin/durga-v0.1
bench/match.py --label gauntlet-v0.2 --rounds 100 durga blunder stash-25 weiss-2.0
bench/match.py --label scratch --no-ledger --tc 2+0.02 --rounds 10 durga vxpp     # not recorded
```

* First engine = engine under test. Others = opponents (gauntlet). Alias from `engines.json` or `NAME=path`.
* Defaults: `tc 8+0.08`, 1 thread, Hash 16 MB, concurrency 3, book `8moves`, seed fixed, each opening
  played with both colours, draw/resign adjudication on (`--no-adjudication` to disable).
* `--nodes N` / `--depth N` give load-independent matches (good for search-logic A/B; blind to speed changes).
* `--sprt ELO0 ELO1` stops early (alpha = beta = 0.05, normalized Elo); `--rounds` is then the cap.
* The script takes the machine-wide CPU lock itself — do **not** wrap it in `tools/cpulock`.
* Every recorded run appends to `bench/ledger.jsonl` and regenerates `bench/HISTORY.md`. Commit both plus
  the run directory (`git add bench/ && git commit -m "bench: <label>"`).

## Rules

1. One change per test. Give `--note` a sentence saying what is being tested.
2. Test against a **frozen binary**, not a moving target: `bench/snapshot.sh <tag>` copies the current
   `engine/build/durga` to `bench/bin/durga-<tag>` (git-ignored; rebuildable from the git tag).
3. Never delete a ledger line. A flawed run gets `"valid": false` + a reason, then `bench/match.py --regen-history`.
4. `result.json` records load average at start/end. If someone was compiling through your run, say so in the note or rerun.
5. Elo here = difference between two binaries. Anything phrased as a rating follows `docs/RATING_METHODOLOGY.md`.

## Throughput on this machine (plan with it)

`8+0.08`, concurrency 3: roughly 6–8 games/minute. A [0, 10] SPRT typically needs a few hundred to ~1500 games.
Keep one run ≤ ~30 min so others can use the lock; chain runs for more games (same label suffix `-b`, `-c`).
