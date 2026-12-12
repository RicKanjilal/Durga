// tb.h - Syzygy endgame tablebase probing
//
// A thin wrapper around Fathom (src/syzygy/, MIT licence, by Ronald de Man,
// basil00 and Jon Dart - see src/syzygy/LICENSE). Without a `SyzygyPath`
// nothing here is used and the search is unchanged.
#pragma once
#include "position.h"
#include <string>
#include <vector>

namespace TB {

enum Wdl : int { WDL_LOSS = -2, WDL_BLESSED_LOSS = -1, WDL_DRAW = 0, WDL_CURSED_WIN = 1, WDL_WIN = 2, WDL_FAIL = 99 };

// Loads the tables found in `path` (several directories separated by ':' or
// ';'). Returns the largest piece count covered; 0 = none found / disabled.
int  init(const std::string& path);
int  largest();          // piece count up to which positions can be probed (0 = off)

// Win/draw/loss for the side to move. Thread safe. WDL_FAIL when the
// position cannot be probed (too many pieces, castling rights, a move
// counter that is not zero, or a missing table).
int  probe_wdl(const Position& pos);

// Root probe (needs the DTZ tables). On success: the position's WDL value
// and the legal moves that keep it. In a won position `keep` holds only the
// moves that still win inside the 50-move rule whenever such moves exist.
// Not thread safe: call once per search.
struct RootResult {
    int  wdl = WDL_FAIL;
    std::vector<Move> keep;
};
bool probe_root(const Position& pos, RootResult& out);

} // namespace TB
