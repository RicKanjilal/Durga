// eval.h - hand-crafted evaluation
#pragma once
#include "position.h"

namespace Eval {
    void init();
    Score evaluate(const Position& pos);

    // Piece values (in centipawns) - used by SEE etc.
    extern const int MATERIAL_MG[7];
    extern const int MATERIAL_EG[7];
}
