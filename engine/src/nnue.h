// nnue.h - efficiently updatable neural network evaluation
//
// Architecture: (768 -> H) x 2 -> 1 with squared clipped ReLU.
//   * 768 inputs per perspective: [own / opponent][piece type][square], the
//     board mirrored vertically for Black's perspective.
//   * One shared hidden layer of H neurons per perspective - the accumulator.
//     It is a sum of weight columns of the pieces on the board, so a move
//     changes it by two to four column additions/subtractions.
//   * Output: dot product of the two activated accumulators (side to move
//     first) with the output weights.
// Weights are int16, quantised by QA (hidden) and QB (output); the network
// file is written by engine/nnue/train.cpp.
#pragma once
#include "types.h"
#include <string>

class Position;
struct StateInfo;

namespace NNUE {

constexpr int MAX_HIDDEN = 768;
constexpr int QA = 255;
constexpr int QB = 64;

// Per-position accumulator, stored in StateInfo and filled lazily.
struct Accumulator {
    alignas(64) int16_t v[2][MAX_HIDDEN];   // [perspective]
};

// One piece leaving `from` and/or arriving at `to` (NO_SQ = not applicable).
struct DirtyPiece {
    Piece  piece;
    Square from, to;
};

bool load_file(const std::string& path);    // false: file missing or malformed (current net is kept)
bool load_embedded();                       // false: no network was compiled in
#ifdef DURGA_EVALFILE
constexpr bool load_embedded_available = true;
#else
constexpr bool load_embedded_available = false;
#endif
void unload();                              // back to the hand-crafted evaluation
bool available();
int  hidden_size();
std::string description();

// Evaluation in centipawns from the side to move's point of view.
// Requires available().
int evaluate(const Position& pos);

} // namespace NNUE
