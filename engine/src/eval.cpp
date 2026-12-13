// eval.cpp - tapered hand-crafted evaluation
//
// The score is built from White's point of view as a (midgame, endgame) pair,
// interpolated by the remaining material, scaled down in drawish endgames and
// returned from the side to move's point of view.
//
// All weights are in Eval::P (eval_params.inc, written by the tuner). The
// evaluation is one template: the engine instantiates it without a trace; the
// tuner instantiates it with one and gets, for every weight, how often it was
// applied (White minus Black). The two can therefore never disagree.

#include "eval.h"
#include "nnue.h"
#include <algorithm>
#include <cstring>
#include <vector>

namespace Eval {

// Used by the search (delta pruning). Not tuned.
const int MATERIAL_MG[7] = {0, 82, 337, 365, 477, 1025, 0};
const int MATERIAL_EG[7] = {0, 94, 281, 297, 512, 936, 0};

ScorePair P[NPARAMS] = {
#include "eval_params.inc"
};

#ifdef DURGA_TUNE
// Changes whenever a weight is rescaled, so that cached pawn scores computed
// with the old weights are not reused.
static U64 g_pawn_salt = 0;
#define DURGA_PAWN_SALT g_pawn_salt
#else
#define DURGA_PAWN_SALT 0ULL
#endif

const TermInfo TERMS[] = {
#define X(name, n) { #name, name, n },
    DURGA_EVAL_TERMS(X)
#undef X
};
const int NTERMS = int(sizeof(TERMS) / sizeof(TERMS[0]));

namespace {

constexpr U64 LIGHT_SQUARES = 0x55AA55AA55AA55AAULL;

U64 FILE_BB[8];
U64 ADJ_FILES[8];
U64 PASSED_MASK[2][64];     // own file and both neighbours, strictly ahead
U64 FRONT_FILE[2][64];      // own file, strictly ahead
U64 SUPPORT_MASK[2][64];    // neighbour files, same rank or behind
U64 KING_AREA[2][64];

inline int rel_rank(Color c, Square s) { return c == WHITE ? rank_of(s) : 7 - rank_of(s); }
inline Square rel_sq(Color c, Square s) { return c == WHITE ? s : flip_sq(s); }
inline U64 shift_up(Color c, U64 b) { return c == WHITE ? b << 8 : b >> 8; }
inline Square msb(U64 b) { return Square(63 - __builtin_clzll(b)); }

// Pawn-structure cache: everything that depends on the pawns alone.
struct PawnEntry {
    U64       key;
    U64       passed;
    ScorePair score;
    bool      valid;
};
constexpr int PAWN_CACHE_SIZE = 1 << 14;
thread_local PawnEntry pawn_cache[PAWN_CACHE_SIZE];

template<bool TR>
struct Evaluator {
    const Position& pos;
    Trace* tr;
    ScorePair score{0, 0};

    U64 occ;
    U64 pawns[2];
    Square ksq[2];
    U64 pawn_att[2];
    U64 att_by[2][7];
    U64 att[2], att2[2];
    U64 mob_area[2];
    U64 king_area[2];
    int k_attackers[2] = {0, 0};        // enemy pieces attacking this king's area
    int k_att_pieces[2][4] = {};        // ... by type (knight, bishop, rook, queen)
    int k_att_count[2] = {0, 0};        // attacked area squares, summed over those pieces

    Evaluator(const Position& p, Trace* t) : pos(p), tr(t) {}

    inline void add(int idx, int n) {
        score.mg += P[idx].mg * n;
        score.eg += P[idx].eg * n;
        if (TR) tr->coef[idx] = int16_t(tr->coef[idx] + n);
    }

    // ---- pawns (cached) ----
    ScorePair eval_pawns(U64& passed) {
        ScorePair saved = score;
        score = ScorePair{0, 0};
        passed = 0;
        for (Color us = WHITE; us <= BLACK; us = Color(us + 1)) {
            const Color them = ~us;
            const int sign = us == WHITE ? 1 : -1;
            const U64 mine = pawns[us], theirs = pawns[them];
            U64 b = mine;
            while (b) {
                Square s = BB::pop_lsb(b);
                const int f = file_of(s), r = rel_rank(us, s);
                add(MATERIAL + 0, sign);
                add(PSQT + rel_sq(us, s), sign);

                const bool isolated  = !(mine & ADJ_FILES[f]);
                const bool doubled   = mine & FRONT_FILE[us][s];
                const bool supported = mine & BB::pawn_attacks(them, s);
                const bool phalanx   = mine & ADJ_FILES[f] & (BB::RANK_1 << (8 * rank_of(s)));
                const bool open      = !(theirs & FRONT_FILE[us][s]);
                const U64  stop      = shift_up(us, BB::sq_bb(s));
                const bool backward  = !isolated && !(mine & SUPPORT_MASK[us][s]) && (pawn_att[them] & stop);

                if (isolated) add(PAWN_ISOLATED, sign);
                if (doubled)  add(PAWN_DOUBLED, sign);
                if (backward) add(PAWN_BACKWARD + open, sign);
                if (supported || phalanx) add(PAWN_CONNECTED + r, sign);
                if (!(theirs & PASSED_MASK[us][s])) passed |= BB::sq_bb(s);
            }
        }
        ScorePair result = score;
        score = saved;
        return result;
    }

    // ---- knights, bishops, rooks, queens ----
    void eval_pieces(Color us) {
        const Color them = ~us;
        const int sign = us == WHITE ? 1 : -1;
        const U64 all_pawns = pawns[WHITE] | pawns[BLACK];

        for (PieceType pt = KNIGHT; pt <= QUEEN; pt = PieceType(pt + 1)) {
            U64 b = pos.pieces(us, pt);
            while (b) {
                Square s = BB::pop_lsb(b);
                add(MATERIAL + pt - 1, sign);
                add(PSQT + (pt - 1) * 64 + rel_sq(us, s), sign);

                U64 atk;
                if (pt == KNIGHT)      atk = BB::knight_attacks(s);
                else if (pt == BISHOP) atk = BB::bishop_attacks(s, occ ^ pos.pieces(us, BISHOP) ^ pos.pieces(us, QUEEN));
                else if (pt == ROOK)   atk = BB::rook_attacks(s, occ ^ pos.pieces(us, ROOK) ^ pos.pieces(us, QUEEN));
                else                   atk = BB::queen_attacks(s, occ);

                att2[us] |= att[us] & atk;
                att[us] |= atk;
                att_by[us][pt] |= atk;

                const int mob = BB::popcount(atk & mob_area[us]);
                add((pt == KNIGHT ? MOB_KNIGHT : pt == BISHOP ? MOB_BISHOP : pt == ROOK ? MOB_ROOK : MOB_QUEEN) + mob, sign);

                if (U64 ka = atk & king_area[them]) {
                    ++k_attackers[them];
                    ++k_att_pieces[them][pt - KNIGHT];
                    k_att_count[them] += BB::popcount(ka);
                }

                if (pt == KNIGHT || pt == BISHOP) {
                    const int r = rel_rank(us, s);
                    if (r >= 3 && r <= 5 && !(pawns[them] & PASSED_MASK[us][s] & ADJ_FILES[file_of(s)])) {
                        const int defended = (pawn_att[us] & BB::sq_bb(s)) ? 1 : 0;
                        add((pt == KNIGHT ? KNIGHT_OUTPOST : BISHOP_OUTPOST) + defended, sign);
                    }
                    if (shift_up(us, BB::sq_bb(s)) & all_pawns) add(MINOR_BEHIND_PAWN, sign);
                    if (pt == BISHOP) {
                        const U64 same = (BB::sq_bb(s) & LIGHT_SQUARES) ? LIGHT_SQUARES : ~LIGHT_SQUARES;
                        add(BISHOP_BAD_PAWNS, sign * BB::popcount(pawns[us] & same));
                    }
                } else if (pt == ROOK) {
                    const U64 file = FILE_BB[file_of(s)];
                    if (!(pawns[us] & file)) add((pawns[them] & file) ? ROOK_SEMIOPEN : ROOK_OPEN, sign);
                    if (rel_rank(us, s) == 6) add(ROOK_SEVENTH, sign);
                }
            }
        }
        if (BB::popcount(pos.pieces(us, BISHOP)) >= 2) add(BISHOP_PAIR, sign);
    }

    // ---- king: placement, pawn shelter, attack ----
    void eval_king(Color us) {
        const Color them = ~us;
        const int sign = us == WHITE ? 1 : -1;
        const Square k = ksq[us];
        add(PSQT + 5 * 64 + rel_sq(us, k), sign);

        const int center = std::max(1, std::min(6, file_of(k)));
        const U64 ahead = us == WHITE ? ~0ULL << (8 * rank_of(k)) : ~0ULL >> (8 * (7 - rank_of(k)));
        for (int f = center - 1; f <= center + 1; ++f) {
            const U64 own = pawns[us] & FILE_BB[f] & ahead;
            const U64 en  = pawns[them] & FILE_BB[f] & ahead;
            const int own_rank = own ? rel_rank(us, us == WHITE ? BB::lsb(own) : msb(own)) : 0;
            const int en_rank  = en  ? rel_rank(us, us == WHITE ? BB::lsb(en)  : msb(en))  : 0;
            const int d = std::min(f, 7 - f);
            add(SHELTER + d * 8 + own_rank, sign);
            add(STORM + d * 8 + en_rank, sign);
        }

        // King danger. Only when the attack is real: two attackers, or one
        // if the opponent still has a queen.
        const U64 enemy_queens = pos.pieces(them, QUEEN);
        if (k_attackers[us] > 1 - BB::popcount(enemy_queens)) {
            const U64 weak = att[them] & ~att2[us] & (~att[us] | att_by[us][QUEEN] | att_by[us][KING]);
            const U64 safe = ~pos.pieces(them) & (~att[us] | (weak & att2[them]));
            const U64 n_threats = BB::knight_attacks(k);
            const U64 b_threats = BB::bishop_attacks(k, occ);
            const U64 r_threats = BB::rook_attacks(k, occ);

            int f[NSAFETY];
            f[SAFETY_ATTACKER - NLINEAR + 0] = k_att_pieces[us][0];
            f[SAFETY_ATTACKER - NLINEAR + 1] = k_att_pieces[us][1];
            f[SAFETY_ATTACKER - NLINEAR + 2] = k_att_pieces[us][2];
            f[SAFETY_ATTACKER - NLINEAR + 3] = k_att_pieces[us][3];
            f[SAFETY_ATTACKS - NLINEAR] = 9 * k_att_count[us] / BB::popcount(king_area[us]);
            f[SAFETY_WEAK - NLINEAR] = BB::popcount(weak & king_area[us]);
            f[SAFETY_NO_QUEEN - NLINEAR] = enemy_queens ? 0 : 1;
            f[SAFETY_CHECK - NLINEAR + 0] = BB::popcount(n_threats & safe & att_by[them][KNIGHT]);
            f[SAFETY_CHECK - NLINEAR + 1] = BB::popcount(b_threats & safe & att_by[them][BISHOP]);
            f[SAFETY_CHECK - NLINEAR + 2] = BB::popcount(r_threats & safe & att_by[them][ROOK]);
            f[SAFETY_CHECK - NLINEAR + 3] = BB::popcount((b_threats | r_threats) & safe & att_by[them][QUEEN]);
            f[SAFETY_ADJUST - NLINEAR] = 1;

            int mg = 0, eg = 0;
            for (int i = 0; i < NSAFETY; ++i) {
                mg += P[NLINEAR + i].mg * f[i];
                eg += P[NLINEAR + i].eg * f[i];
                if (TR) tr->safety[us][i] = int16_t(f[i]);
            }
            score.mg -= sign * (mg * std::max(0, mg) / 720);
            score.eg -= sign * (std::max(0, eg) / 20);
        }
    }

    // ---- threats against enemy pieces ----
    void eval_threats(Color us) {
        const Color them = ~us;
        const int sign = us == WHITE ? 1 : -1;
        const U64 enemies = pos.pieces(them) & ~pos.pieces(them, KING);
        const U64 non_pawn = enemies & ~pawns[them];

        U64 b = non_pawn & pawn_att[us];
        while (b) add(THREAT_BY_PAWN + type_of(pos.piece_at(BB::pop_lsb(b))) - 1, sign);

        const U64 strongly_protected = pawn_att[them] | (att2[them] & ~att2[us]);
        const U64 defended = non_pawn & strongly_protected;
        const U64 weak = enemies & ~strongly_protected & att[us];

        b = (defended | weak) & (att_by[us][KNIGHT] | att_by[us][BISHOP]);
        while (b) add(THREAT_BY_MINOR + type_of(pos.piece_at(BB::pop_lsb(b))) - 1, sign);

        b = weak & att_by[us][ROOK];
        while (b) add(THREAT_BY_ROOK + type_of(pos.piece_at(BB::pop_lsb(b))) - 1, sign);

        const int hanging = BB::popcount(weak & (~att[them] | (non_pawn & att2[us])));
        if (hanging) add(HANGING, sign * hanging);

        // Safe pawn pushes that would attack a piece.
        const U64 rank3 = us == WHITE ? BB::RANK_3 : BB::RANK_6;
        U64 pushes = shift_up(us, pawns[us]) & ~occ;
        pushes |= shift_up(us, pushes & rank3) & ~occ;
        pushes &= ~pawn_att[them] & (att[us] | ~att[them]);
        const U64 push_att = us == WHITE ? (BB::shift<NE>(pushes) | BB::shift<NW>(pushes))
                                         : (BB::shift<SE>(pushes) | BB::shift<SW>(pushes));
        const int n = BB::popcount(push_att & non_pawn);
        if (n) add(PAWN_PUSH_THREAT, sign * n);
    }

    // ---- passed pawns ----
    void eval_passed(Color us, U64 passed) {
        const Color them = ~us;
        const int sign = us == WHITE ? 1 : -1;
        U64 b = passed & pawns[us];
        while (b) {
            Square s = BB::pop_lsb(b);
            const int r = rel_rank(us, s);
            const Square stop = Square(us == WHITE ? s + 8 : s - 8);
            const U64 stop_bb = BB::sq_bb(stop);
            add(PASSED_RANK + r, sign);
            if (pos.pieces(them) & stop_bb) add(PASSED_BLOCKED + r, sign);
            else if (!(occ & stop_bb) && !(att[them] & stop_bb)) add(PASSED_FREE + r, sign);
            add(PASSED_OWN_KING + r, sign * BB::DISTANCE[ksq[us]][stop]);
            add(PASSED_ENEMY_KING + r, sign * BB::DISTANCE[ksq[them]][stop]);
            if (pos.pieces(us, ROOK) & FRONT_FILE[them][s]) add(PASSED_ROOK_BEHIND, sign);
        }
    }

    // Endgame scale factor out of 128 for the side that is ahead.
    int scale_factor() const {
        const Color strong = score.eg > 0 ? WHITE : BLACK;
        const Color weak = ~strong;
        auto npm = [&](Color c) {
            return 3 * BB::popcount(pos.pieces(c, KNIGHT) | pos.pieces(c, BISHOP))
                 + 5 * BB::popcount(pos.pieces(c, ROOK)) + 9 * BB::popcount(pos.pieces(c, QUEEN));
        };
        const int strong_pawns = BB::popcount(pawns[strong]);
        const int ns = npm(strong), nw = npm(weak);

        if (strong_pawns == 0) {
            if (ns <= 3) return 0;                                      // a lone minor cannot win
            if (ns == 6 && BB::popcount(pos.pieces(strong, KNIGHT)) == 2) return 8;   // two knights
            if (ns - nw <= 3) return 24;                                // e.g. rook v minor, rook+minor v rook
        }

        const U64 wb = pos.pieces(WHITE, BISHOP), bb = pos.pieces(BLACK, BISHOP);
        if (BB::popcount(wb) == 1 && BB::popcount(bb) == 1
            && ((wb & LIGHT_SQUARES) != 0) != ((bb & LIGHT_SQUARES) != 0)) {
            const U64 knights = pos.pieces(KNIGHT), rooks = pos.pieces(ROOK), queens = pos.pieces(QUEEN);
            if (!(knights | rooks | queens)) return 64;
            if (!(rooks | queens) && BB::popcount(pos.pieces(WHITE, KNIGHT)) == 1
                && BB::popcount(pos.pieces(BLACK, KNIGHT)) == 1) return 106;
            if (!(knights | queens) && BB::popcount(pos.pieces(WHITE, ROOK)) == 1
                && BB::popcount(pos.pieces(BLACK, ROOK)) == 1) return 96;
        }
        return std::min(128, 96 + 8 * strong_pawns);
    }

    Score run() {
        occ = pos.pieces();
        pawns[WHITE] = pos.pieces(WHITE, PAWN);
        pawns[BLACK] = pos.pieces(BLACK, PAWN);
        ksq[WHITE] = pos.king_sq(WHITE);
        ksq[BLACK] = pos.king_sq(BLACK);
        const U64 wl = BB::shift<NW>(pawns[WHITE]), wr = BB::shift<NE>(pawns[WHITE]);
        const U64 bl = BB::shift<SW>(pawns[BLACK]), br = BB::shift<SE>(pawns[BLACK]);
        pawn_att[WHITE] = wl | wr;
        pawn_att[BLACK] = bl | br;
        std::memset(att_by, 0, sizeof(att_by));
        for (Color c = WHITE; c <= BLACK; c = Color(c + 1)) {
            const U64 k_att = BB::king_attacks(ksq[c]);
            att_by[c][PAWN] = pawn_att[c];
            att_by[c][KING] = k_att;
            att[c] = pawn_att[c] | k_att;
            att2[c] = (pawn_att[c] & k_att) | (c == WHITE ? (wl & wr) : (bl & br));
            king_area[c] = KING_AREA[c][ksq[c]];
            const U64 low = c == WHITE ? (BB::RANK_2 | BB::RANK_3) : (BB::RANK_7 | BB::RANK_6);
            const U64 blocked = pawns[c] & (c == WHITE ? occ >> 8 : occ << 8);
            mob_area[c] = ~(pawn_att[~c] | (pawns[c] & low) | blocked | BB::sq_bb(ksq[c]));
        }

        // Pawn structure, from the cache when possible.
        U64 passed;
        if (TR) {
            score += eval_pawns(passed);
        } else {
            const U64 key = pos.pawn_zobrist() ^ DURGA_PAWN_SALT;
            PawnEntry& e = pawn_cache[key & (PAWN_CACHE_SIZE - 1)];
            if (!e.valid || e.key != key) {
                e.score = eval_pawns(e.passed);
                e.key = key;
                e.valid = true;
            }
            score += e.score;
            passed = e.passed;
        }

        eval_pieces(WHITE);
        eval_pieces(BLACK);
        for (Color c = WHITE; c <= BLACK; c = Color(c + 1)) {
            eval_king(c);
            eval_threats(c);
            eval_passed(c, passed);
        }
        add(TEMPO, pos.side_to_move() == WHITE ? 1 : -1);

        static const int PHASE_W[7] = {0, 0, 1, 1, 2, 4, 0};
        int phase = 0;
        for (PieceType pt = KNIGHT; pt <= QUEEN; pt = PieceType(pt + 1))
            phase += BB::popcount(pos.pieces(pt)) * PHASE_W[pt];
        if (phase > 24) phase = 24;

        const int scale = scale_factor();
        const int v = (score.mg * phase + score.eg * (24 - phase) * scale / 128) / 24;
        if (TR) { tr->phase = phase; tr->scale = scale; tr->eval = v; }
        return pos.side_to_move() == WHITE ? v : -v;
    }
};

} // namespace

#ifdef DURGA_TUNE
void tune_scale(int first, int count, int mg_pct, int eg_pct) {
    static const std::vector<ScorePair> original(P, P + NPARAMS);   // first call: P is still as compiled
    for (int i = first; i < first + count && i < NPARAMS; ++i)
        P[i] = ScorePair(original[i].mg * mg_pct / 100, original[i].eg * eg_pct / 100);
    g_pawn_salt += 0x9E3779B97F4A7C15ULL;
}
#endif

void init() {
    for (int f = 0; f < 8; ++f) FILE_BB[f] = BB::FILE_A << f;
    for (int f = 0; f < 8; ++f)
        ADJ_FILES[f] = (f > 0 ? FILE_BB[f - 1] : 0) | (f < 7 ? FILE_BB[f + 1] : 0);
    for (int s = 0; s < 64; ++s) {
        const int f = s & 7, r = s >> 3;
        U64 ahead_w = 0, ahead_b = 0, behind_w = 0, behind_b = 0;
        for (int rr = 0; rr < 8; ++rr) {
            const U64 rank = BB::RANK_1 << (8 * rr);
            if (rr > r) ahead_w |= rank;
            if (rr < r) ahead_b |= rank;
            if (rr <= r) behind_w |= rank;
            if (rr >= r) behind_b |= rank;
        }
        FRONT_FILE[WHITE][s] = FILE_BB[f] & ahead_w;
        FRONT_FILE[BLACK][s] = FILE_BB[f] & ahead_b;
        PASSED_MASK[WHITE][s] = (FILE_BB[f] | ADJ_FILES[f]) & ahead_w;
        PASSED_MASK[BLACK][s] = (FILE_BB[f] | ADJ_FILES[f]) & ahead_b;
        SUPPORT_MASK[WHITE][s] = ADJ_FILES[f] & behind_w;
        SUPPORT_MASK[BLACK][s] = ADJ_FILES[f] & behind_b;
        const U64 ring = BB::king_attacks(Square(s)) | BB::sq_bb(Square(s));
        KING_AREA[WHITE][s] = ring | (ring << 8);
        KING_AREA[BLACK][s] = ring | (ring >> 8);
    }
}

Score evaluate(const Position& pos) {
    return NNUE::available() ? NNUE::evaluate(pos) : evaluate_hce(pos);
}

Score evaluate_hce(const Position& pos) {
    return Evaluator<false>(pos, nullptr).run();
}

Score evaluate_trace(const Position& pos, Trace& trace) {
    std::memset(&trace, 0, sizeof(trace));
    return Evaluator<true>(pos, &trace).run();
}

} // namespace Eval
