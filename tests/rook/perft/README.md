# Perft differential-testing harness

Compares the C++ engine's perft against published counts and python-chess.

## Build
    make                                   # baseline: ENGINE_DIR=../../../baseline/cpp
    make ENGINE_DIR=/path/to/new/engine/cpp OUT=perft_new   # point at another engine
Compiles `perft_cli.cpp` with `bitboard.cpp position.cpp movegen.cpp` from ENGINE_DIR
(needs the same API: `BB::init`, `Position::init_zobrist`, `init_castle_data`, `generate<GEN_ALL>`,
`Position::is_legal/make_move/unmake_move/fen/set/zobrist/pawn_zobrist/checkers`).

## CLI
    ./perft_cli <depth> "<fen>"             # total nodes; also FAIL if root FEN/zobrist changed
    ./perft_cli divide <depth> "<fen>"      # "e2e4: 20" per root move + "total: N"
    ./perft_cli hashcheck <depth> "<fen>"   # at every node: incremental zobrist, pawn zobrist, checkers
                                            # == values recomputed by Position::set(pos.fen());
                                            # after every unmake FEN + zobrist must equal pre-move values.
                                            # prints FAIL lines (max 20) and exits 1 on any problem.

## Differential driver (use the venv python)
    PY=../../../.venv-rook/bin/python
    $PY perft_diff.py curated [--no-deep]   # published counts (startpos d6, kiwipete d5, pos3 d6/d7, pos4 d5 (+mirror), pos5 d5, pos6 d5)
                                            # + 28 edge-case FENs vs python-chess at depth 3-4
    $PY perft_diff.py hashcheck             # hashcheck mode on curated + edge FENs
    $PY perft_diff.py random -n 500 --seed 1 --depth 3   # random positions from startpos/kiwipete
    $PY perft_diff.py all -n 500            # everything
Options: `--cli PATH` (use another built binary), `-j N` worker processes.
On a mismatch the driver prints the FEN and the differing divide entries, descending into the
first differing root move to localize the bad move. Exit status 0 only if everything passed.
Published numbers are from chessprogramming.org (not computed); python-chess is the oracle only for
edge cases (d3-4) and random positions (d3).
