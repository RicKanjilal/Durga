// movepick.h - staged move ordering
//
// Hands out pseudo-legal moves one at a time, most promising first, and only
// generates what is needed: most cut nodes are refuted by the transposition
// move or a capture, so their quiet moves are never generated or scored.
//
// Main search order:
//   TT move -> winning/equal captures (MVV-LVA, SEE >= 0) -> killer 1 ->
//   killer 2 -> countermove -> remaining quiets by history -> losing captures
// In check: TT move, then all evasions (captures first, quiets by history).
// Quiescence: TT move (if a capture/promotion), then captures by MVV-LVA.
#pragma once
#include "position.h"
#include "movegen.h"

// [piece][destination] -> statistic. One such table per (previous piece,
// previous destination) pair forms the continuation history.
using PieceTo = int16_t[16][64];

// Move-ordering statistics owned by one search thread. All counters use the
// same "gravity" update, which keeps them inside +-HISTORY_MAX.
struct History {
    static constexpr int HISTORY_MAX = 16384;

    int16_t butterfly[2][64][64];     // quiet moves: [side to move][from][to]
    int16_t capture[16][64][8];       // captures: [moving piece][to][captured piece type]
    PieceTo continuation[16][64];     // quiet moves in the context of an earlier move
    Move    countermoves[16][64];     // [piece that just moved][its destination]

    void clear();
    static void update(int16_t& h, int bonus) {
        h = int16_t(h + bonus - h * (bonus < 0 ? -bonus : bonus) / HISTORY_MAX);
    }
};

class MovePicker {
public:
    // Main search. `cont` = continuation-history tables of the moves made
    // 1, 2 and 4 plies ago (never null; a zero sentinel table when absent).
    MovePicker(const Position& pos, const History& hist, const PieceTo* const cont[3],
               Move tt_move, Move killer1, Move killer2, Move counter);
    // Quiescence search.
    MovePicker(const Position& pos, const History& hist, Move tt_move);

    // Next move, or MOVE_NONE when exhausted. Moves are pseudo-legal; the
    // caller still has to test legality.
    Move next();

private:
    enum Stage {
        ST_TT, ST_GEN_CAPTURES, ST_GOOD_CAPTURES, ST_KILLER1, ST_KILLER2, ST_COUNTER,
        ST_GEN_QUIETS, ST_QUIETS, ST_BAD_CAPTURES,
        ST_EVASION_TT, ST_GEN_EVASIONS, ST_EVASIONS,
        ST_Q_TT, ST_Q_GEN, ST_Q_CAPTURES,
        ST_DONE
    };

    int  capture_score(Move m) const;
    int  quiet_score(Move m) const;
    void score_captures(int from, int to);
    void score_quiets(int from, int to);
    Move pick_best(int& cur, int end);        // selection: best of [cur, end) moved to cur
    bool is_refutation(Move m) const { return m == killer1_ || m == killer2_ || m == counter_; }

    const Position& pos_;
    const History&  hist_;
    const PieceTo*  cont_[3];
    Move tt_move_, killer1_, killer2_, counter_;
    Stage stage_;

    MoveList list_;                   // [0, bad_end_) losing captures, then the active segment
    int scores_[MAX_MOVES];
    int cur_ = 0, end_ = 0;           // active segment
    int bad_end_ = 0, bad_cur_ = 0;
};
