// eval.h - hand-crafted evaluation
#pragma once
#include "position.h"

namespace Eval {
    void init();
    // Static evaluation from the side to move's point of view: the network
    // if one is loaded (NNUE::available()), else the hand-crafted evaluation.
    Score evaluate(const Position& pos);
    Score evaluate_hce(const Position& pos);

    // Piece values (in centipawns) - used by SEE etc.
    extern const int MATERIAL_MG[7];
    extern const int MATERIAL_EG[7];
}
