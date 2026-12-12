// tt.h - transposition table
#pragma once
#include "types.h"

enum TTBound : U8 { TT_NONE = 0, TT_UPPER = 1, TT_LOWER = 2, TT_EXACT = 3 };

struct TTEntry {
    U16     key16;     // upper 16 bits of zobrist
    Move    move;      // 16-bit
    int16_t score;
    int16_t static_eval;
    U8      depth;
    U8      gen_bound; // top 6 bits = generation, bottom 2 = bound type

    TTBound bound() const { return TTBound(gen_bound & 3); }
    U8      gen()   const { return gen_bound >> 2; }
};

namespace TT {
    void resize_mb(int mb);
    void clear();
    void new_search();   // increment generation

    bool probe(U64 key, TTEntry*& tte, bool& hit);
    void store(U64 key, Move move, int score, int static_eval, int depth, TTBound bound);

    // Convert score to/from TT-safe form (mate scores must be adjusted by ply)
    int  score_to_tt(int score, int ply);
    int  score_from_tt(int score, int ply);

    // Hashfull (per mille used)
    int hashfull();
}
