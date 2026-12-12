// tt.h - transposition table
//
// Shared by all search threads without locks. Each entry is two 64-bit words,
// `key ^ data` and `data`, read and written with relaxed atomics. A reader
// accepts an entry only if word0 ^ word1 equals the position key, so an entry
// torn by a concurrent writer simply fails to match (Hyatt's lockless
// hashing): there is no data race in the language sense and no half-written
// entry is ever acted upon. Four entries share one 64-byte cache line.
#pragma once
#include "types.h"
#include <atomic>

enum TTBound : U8 { TT_NONE = 0, TT_UPPER = 1, TT_LOWER = 2, TT_EXACT = 3 };

// A decoded entry, returned by value.
struct TTData {
    Move    move = MOVE_NONE;
    int     score = VALUE_NONE;
    int     static_eval = VALUE_NONE;
    int     depth = 0;
    TTBound bound = TT_NONE;
};

namespace TT {
    void resize_mb(int mb);      // (re)allocates and clears; may throw std::bad_alloc
    void clear();
    void new_search();           // advance the age used by the replacement scheme

    // Returns true and fills `out` if the position is in the table.
    bool probe(U64 key, TTData& out);
    void store(U64 key, Move move, int score, int static_eval, int depth, TTBound bound);
    void prefetch(U64 key);

    // Convert score to/from TT-safe form (mate scores must be adjusted by ply)
    int  score_to_tt(int score, int ply);
    int  score_from_tt(int score, int ply);

    // Per mille of the table written during the current search (sampled).
    int hashfull();
}
