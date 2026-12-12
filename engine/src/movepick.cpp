// movepick.cpp - staged move ordering (see movepick.h)
#include "movepick.h"
#include <cstring>
#include <utility>

void History::clear() {
    std::memset(butterfly, 0, sizeof(butterfly));
    std::memset(capture, 0, sizeof(capture));
    std::memset(continuation, 0, sizeof(continuation));
    std::memset(countermoves, 0, sizeof(countermoves));
}

namespace {
constexpr int SCORE_CAPTURE_BASE = 1 << 26;     // evasions: any capture before any quiet
constexpr int SCORE_UNDERPROMO   = -(1 << 28);  // push under-promotions go last
}

MovePicker::MovePicker(const Position& pos, const History& hist, const PieceTo* const cont[3],
                       Move tt_move, Move killer1, Move killer2, Move counter)
    : pos_(pos), hist_(hist), cont_{cont[0], cont[1], cont[2]}, tt_move_(tt_move),
      killer1_(killer1), killer2_(killer2), counter_(counter) {
    if (tt_move_ != MOVE_NONE && !pos_.is_pseudo_legal(tt_move_)) tt_move_ = MOVE_NONE;
    stage_ = pos_.in_check() ? ST_EVASION_TT : ST_TT;
}

MovePicker::MovePicker(const Position& pos, const History& hist, Move tt_move)
    : pos_(pos), hist_(hist), cont_{nullptr, nullptr, nullptr}, tt_move_(tt_move),
      killer1_(MOVE_NONE), killer2_(MOVE_NONE), counter_(MOVE_NONE) {
    if (pos_.in_check()) {
        if (tt_move_ != MOVE_NONE && !pos_.is_pseudo_legal(tt_move_)) tt_move_ = MOVE_NONE;
        stage_ = ST_EVASION_TT;
    } else {
        // Only captures and promotions are searched in quiescence.
        if (tt_move_ != MOVE_NONE
            && !(pos_.is_pseudo_legal(tt_move_) && pos_.is_capture_or_promo(tt_move_)))
            tt_move_ = MOVE_NONE;
        stage_ = ST_Q_TT;
    }
}

// Captures: most valuable victim first, refined by how well this kind of
// capture (piece, square, victim) has done in the search so far.
int MovePicker::capture_score(Move m) const {
    static const int VICTIM[7] = {0, 1600, 5120, 5280, 8000, 14400, 0};
    PieceType victim = is_ep(m) ? PAWN : type_of(pos_.piece_at(to_sq(m)));
    int sc = VICTIM[victim] + hist_.capture[pos_.piece_at(from_sq(m))][to_sq(m)][victim];
    if (is_promo(m)) sc += promo_type(m) == QUEEN ? 14400 : -40000;
    return sc;
}

// Quiets: butterfly history plus continuation histories (when available).
int MovePicker::quiet_score(Move m) const {
    Square from = from_sq(m), to = to_sq(m);
    int sc = 2 * hist_.butterfly[pos_.side_to_move()][from][to];
    if (cont_[0]) {
        Piece pc = pos_.piece_at(from);
        sc += (*cont_[0])[pc][to] + (*cont_[1])[pc][to] + (*cont_[2])[pc][to];
    }
    return sc;
}

void MovePicker::score_captures(int from, int to) {
    for (int i = from; i < to; ++i) scores_[i] = capture_score(list_[i]);
}

void MovePicker::score_quiets(int from, int to) {
    for (int i = from; i < to; ++i) {
        Move m = list_[i];
        scores_[i] = is_promo(m) ? SCORE_UNDERPROMO : quiet_score(m);
    }
}

Move MovePicker::pick_best(int& cur, int end) {
    int best = cur;
    for (int i = cur + 1; i < end; ++i)
        if (scores_[i] > scores_[best]) best = i;
    std::swap(list_[cur], list_[best]);
    std::swap(scores_[cur], scores_[best]);
    return list_[cur++];
}

Move MovePicker::next() {
    while (true) {
        switch (stage_) {
        case ST_TT:
            stage_ = ST_GEN_CAPTURES;
            if (tt_move_ != MOVE_NONE) return tt_move_;
            break;

        case ST_GEN_CAPTURES:
            list_.count = 0;
            generate<GEN_CAPTURES>(pos_, list_);
            cur_ = 0; end_ = list_.size(); bad_end_ = 0;
            score_captures(cur_, end_);
            stage_ = ST_GOOD_CAPTURES;
            break;

        case ST_GOOD_CAPTURES:
            while (cur_ < end_) {
                Move m = pick_best(cur_, end_);
                if (m == tt_move_) continue;
                if (pos_.see_ge(m, 0)) return m;
                // Losing capture: park it at the front (slots below cur_ are free).
                list_[bad_end_++] = m;
            }
            stage_ = ST_KILLER1;
            break;

        case ST_KILLER1:
            stage_ = ST_KILLER2;
            if (killer1_ != MOVE_NONE && killer1_ != tt_move_
                && pos_.is_pseudo_legal(killer1_) && !pos_.is_capture_or_promo(killer1_))
                return killer1_;
            killer1_ = MOVE_NONE;
            break;

        case ST_KILLER2:
            stage_ = ST_COUNTER;
            if (killer2_ != MOVE_NONE && killer2_ != tt_move_ && killer2_ != killer1_
                && pos_.is_pseudo_legal(killer2_) && !pos_.is_capture_or_promo(killer2_))
                return killer2_;
            killer2_ = MOVE_NONE;
            break;

        case ST_COUNTER:
            stage_ = ST_GEN_QUIETS;
            if (counter_ != MOVE_NONE && counter_ != tt_move_
                && counter_ != killer1_ && counter_ != killer2_
                && pos_.is_pseudo_legal(counter_) && !pos_.is_capture_or_promo(counter_))
                return counter_;
            counter_ = MOVE_NONE;
            break;

        case ST_GEN_QUIETS:
            // Quiets are appended after the parked losing captures.
            list_.count = bad_end_;
            generate<GEN_QUIETS>(pos_, list_);
            cur_ = bad_end_; end_ = list_.size();
            score_quiets(cur_, end_);
            stage_ = ST_QUIETS;
            break;

        case ST_QUIETS:
            while (cur_ < end_) {
                Move m = pick_best(cur_, end_);
                if (m == tt_move_ || is_refutation(m)) continue;
                return m;
            }
            bad_cur_ = 0;
            stage_ = ST_BAD_CAPTURES;
            break;

        case ST_BAD_CAPTURES:
            if (bad_cur_ < bad_end_) return list_[bad_cur_++];
            stage_ = ST_DONE;
            break;

        case ST_EVASION_TT:
            stage_ = ST_GEN_EVASIONS;
            if (tt_move_ != MOVE_NONE) return tt_move_;
            break;

        case ST_GEN_EVASIONS: {
            list_.count = 0;
            generate<GEN_ALL>(pos_, list_);
            cur_ = 0; end_ = list_.size();
            for (int i = 0; i < end_; ++i) {
                Move m = list_[i];
                if (pos_.is_capture_or_promo(m))
                    scores_[i] = (is_promo(m) && promo_type(m) != QUEEN && !pos_.is_capture(m))
                               ? SCORE_UNDERPROMO : SCORE_CAPTURE_BASE + capture_score(m);
                else if (m == killer1_)
                    scores_[i] = SCORE_CAPTURE_BASE - 1;
                else if (m == killer2_)
                    scores_[i] = SCORE_CAPTURE_BASE - 2;
                else
                    scores_[i] = quiet_score(m);
            }
            stage_ = ST_EVASIONS;
            break;
        }

        case ST_EVASIONS:
            while (cur_ < end_) {
                Move m = pick_best(cur_, end_);
                if (m == tt_move_) continue;
                return m;
            }
            stage_ = ST_DONE;
            break;

        case ST_Q_TT:
            stage_ = ST_Q_GEN;
            if (tt_move_ != MOVE_NONE) return tt_move_;
            break;

        case ST_Q_GEN:
            list_.count = 0;
            generate<GEN_CAPTURES>(pos_, list_);
            cur_ = 0; end_ = list_.size();
            score_captures(cur_, end_);
            stage_ = ST_Q_CAPTURES;
            break;

        case ST_Q_CAPTURES:
            while (cur_ < end_) {
                Move m = pick_best(cur_, end_);
                if (m == tt_move_) continue;
                return m;
            }
            stage_ = ST_DONE;
            break;

        case ST_DONE:
            return MOVE_NONE;
        }
    }
}
