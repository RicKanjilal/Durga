# Reference engine pool

All paths relative to workspace root. Built/obtained on Linux x86_64 (i5-1135G7, AVX2/BMI2). No Elo ratings here by design.
Source checkouts: `third_party/src/<name>` (shallow clones at the tag).

| name | version / tag | commit SHA or release asset | build command | binary | `id name` | UCI options |
|---|---|---|---|---|---|---|
| stockfish | sf_19 (latest non-dev release; "Stockfish 19") | prebuilt: https://github.com/official-stockfish/Stockfish/releases/download/sf_19/stockfish-linux-x86-64-universal.tar.gz (tarball sha256 9defc0d4e55d49c65a6d042f3e571a39fcea499ade6dbe741b53b8c65e03611f) | none (prebuilt, runtime CPU dispatch, NNUE embedded) | third_party/engines/stockfish/stockfish | Stockfish 19 | Debug Log File, NumaPolicy, Threads, Hash, Clear Hash, Ponder, MultiPV, Skill Level, Move Overhead, nodestime, UCI_Chess960, UCI_LimitStrength, UCI_Elo, UCI_ShowWDL, SyzygyPath, SyzygyProbeDepth, Syzygy50MoveRule, SyzygyProbeLimit, EvalFile |
| blunder-8.5.5 | v8.5.5 | prebuilt: https://github.com/deanmchris/blunder/releases/download/v8.5.5/blunder-8.5.5.zip (zip sha256 138931552c49693b9460c6a9914c67aa980d72998e571ea26c4a3812b81a294d), member linux/blunder-8.5.5-avx2 (source tag commit 89230a74a966b3400610271eca49c4be241e94cd, not built) | none (prebuilt) | third_party/engines/blunder-8.5.5/blunder | Blunder 8.5.5 | Hash, Clear Hash, Clear History, Clear Killers, Clear Counters, UseBook, BookPath, BookMoveDelay |
| stash-25.0 | v25.0 | 664849453d3fa0b5b60869325a3764921c902512 | `cd third_party/src/stash-25.0/src && make -j2` (Makefile uses -march=native) | third_party/engines/stash-25.0/stash | Stash v25.0 | Clear Hash, Hash, Move Overhead, MultiPV, Threads, UCI_Chess960 |
| stash-30.0 | v30.0 | 2c588cdb1fef59affaafe16a1b983156635cdf78 | `cd third_party/src/stash-30.0/src && make -j2` (auto arch: popcnt build, -msse3 -mpopcnt) | third_party/engines/stash-30.0/stash | Stash v30.0 | Clear Hash, Hash, Move Overhead, MultiPV, Threads, UCI_Chess960 |
| stash-36.0 | v36.0 (v37.0 also exists; 36.0 used as specified) | 380294b089af3faab48c08c3aa46b47282bdacd2 | `cd third_party/src/stash-36.0/src && make -j2` (auto arch: x86-64-bmi2, -DUSE_PEXT) | third_party/engines/stash-36.0/stash | Stash v36.0 | Clear Hash, Hash, Move Overhead, MultiPV, NormalizeScore, Ponder, Threads, UCI_Chess960, UCI_ShowWDL |
| weiss-2.0 | v2.0 | 0db49c7270f5c6286a983390a5ea2780e1e0c9f4 | `cd third_party/src/weiss-2.0/src && make basic WARN="-Wall -Wextra -Wshadow"` (default `make` = pgo target fails under g++14 due to -Werror sign-compare in pyrrhic/tbprobe.c; -Werror dropped, -O3 -flto -march=native -DUSE_PEXT, no PGO) | third_party/engines/weiss-2.0/weiss | Weiss 2.0 | Hash, Threads, SyzygyPath, MultiPV, UCI_Chess960, NoobBook, NoobBookLimit, OnlineSyzygy |
| ethereal-12.75 | v12.75 | b55ed96881f163940569145fbcc4e222d7272338 | `cd third_party/src/ethereal-12.75/src && make -j2` (default target, POPCNT build; only sign-compare warnings) | third_party/engines/ethereal-12.75/ethereal | Ethereal 12.75 (POPCNT) | Hash, Threads, MultiPV, ContemptDrawPenalty, ContemptComplexity, MoveOverhead, SyzygyPath, SyzygyProbeDepth, Ponder, AnalysisMode, UCI_Chess960 |

Notes
- Blunder: after the first `uci` it switches into its UCI loop and drops any input already buffered in the same read. Piping `uci\nisready\n...` all at once yields no `readyok`; wait for `uciok` before sending further commands (GUIs/fastchess do). It also prints an ASCII banner and "Finding rook and bishop magics" progress text to stdout before `id name`.
- Blunder has no Threads option (single-threaded). Stash has no `Ponder` before v36.
- Stockfish universal binary is ~103 MB, ~0.7 s startup; NNUE is embedded (EvalFile option present but default is empty/embedded).
- LICENSE/COPYING files are copied beside each binary where upstream provides one (not for blunder: none in release zip).
