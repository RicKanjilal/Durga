// tb.cpp - Syzygy endgame tablebase probing (see tb.h)
#include "tb.h"
#include "movegen.h"
#include "syzygy/tbprobe.h"

namespace TB {

namespace {
int g_largest = 0;

int to_wdl(unsigned v) {
    switch (v) {
        case TB_WIN:          return WDL_WIN;
        case TB_CURSED_WIN:   return WDL_CURSED_WIN;
        case TB_DRAW:         return WDL_DRAW;
        case TB_BLESSED_LOSS: return WDL_BLESSED_LOSS;
        case TB_LOSS:         return WDL_LOSS;
        default:              return WDL_FAIL;
    }
}

// Fathom wants 0 for "no en-passant square"; a1 can never be one.
unsigned ep_of(const Position& pos) { return pos.ep_sq() == NO_SQ ? 0u : unsigned(pos.ep_sq()); }

Move find_move(const MoveList& legal, unsigned from, unsigned to, unsigned promotes) {
    static const PieceType PROMO[5] = {NO_PIECE_TYPE, QUEEN, ROOK, BISHOP, KNIGHT};
    for (int i = 0; i < legal.size(); ++i) {
        Move m = legal[i];
        if (unsigned(from_sq(m)) != from || unsigned(to_sq(m)) != to) continue;
        if (is_promo(m) != (promotes != TB_PROMOTES_NONE)) continue;
        if (is_promo(m) && promo_type(m) != PROMO[promotes]) continue;
        return m;
    }
    return MOVE_NONE;
}
} // namespace

int init(const std::string& path) {
    g_largest = 0;
    if (path.empty() || path == "<empty>") { tb_free(); return 0; }
    if (!tb_init(path.c_str())) return 0;
    g_largest = int(TB_LARGEST);
    return g_largest;
}

int largest() { return g_largest; }

int probe_wdl(const Position& pos) {
    if (!g_largest || pos.castling() != 0 || pos.halfmove_clock() != 0) return WDL_FAIL;
    if (BB::popcount(pos.pieces()) > g_largest) return WDL_FAIL;
    unsigned r = tb_probe_wdl(pos.pieces(WHITE), pos.pieces(BLACK), pos.pieces(KING), pos.pieces(QUEEN),
                              pos.pieces(ROOK), pos.pieces(BISHOP), pos.pieces(KNIGHT), pos.pieces(PAWN),
                              0, 0, ep_of(pos), pos.side_to_move() == WHITE);
    return r == TB_RESULT_FAILED ? WDL_FAIL : to_wdl(r);
}

bool probe_root(const Position& pos, RootResult& out) {
    out = RootResult{};
    if (!g_largest || pos.castling() != 0) return false;
    if (BB::popcount(pos.pieces()) > g_largest) return false;
    unsigned results[TB_MAX_MOVES];
    unsigned r = tb_probe_root(pos.pieces(WHITE), pos.pieces(BLACK), pos.pieces(KING), pos.pieces(QUEEN),
                               pos.pieces(ROOK), pos.pieces(BISHOP), pos.pieces(KNIGHT), pos.pieces(PAWN),
                               unsigned(pos.halfmove_clock()), 0, ep_of(pos), pos.side_to_move() == WHITE, results);
    if (r == TB_RESULT_FAILED || r == TB_RESULT_CHECKMATE || r == TB_RESULT_STALEMATE) return false;

    MoveList legal;
    generate_legal(pos, legal);
    out.wdl = to_wdl(TB_GET_WDL(r));
    const Move best = find_move(legal, TB_GET_FROM(r), TB_GET_TO(r), TB_GET_PROMOTES(r));
    if (out.wdl == WDL_FAIL || best == MOVE_NONE) return false;
    // Moves with the root's result; for a win, first those whose distance to
    // the next capture or pawn move still fits inside the 50-move rule.
    std::vector<Move> same, in_time;
    const unsigned clock = unsigned(pos.halfmove_clock());
    for (int i = 0; i < TB_MAX_MOVES && results[i] != TB_RESULT_FAILED; ++i) {
        if (TB_GET_WDL(results[i]) != TB_GET_WDL(r)) continue;
        Move m = find_move(legal, TB_GET_FROM(results[i]), TB_GET_TO(results[i]), TB_GET_PROMOTES(results[i]));
        if (m == MOVE_NONE) continue;
        same.push_back(m);
        if (TB_GET_DTZ(results[i]) + clock + 1 <= 99) in_time.push_back(m);
    }
    out.keep = (out.wdl == WDL_WIN && !in_time.empty()) ? in_time : same;
    if (out.keep.empty()) out.keep.push_back(best);
    return true;
}

} // namespace TB
