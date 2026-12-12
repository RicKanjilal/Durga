// eval.cpp - tapered hand-crafted evaluation
//
// Score is from White's POV internally; returned from side-to-move POV.
// Tapered between midgame and endgame based on remaining non-pawn material.

#include "eval.h"
static U64 PASSED_MASK[2][64]; static bool pm_init=false;
static void init_pm(){ for(int c=0;c<2;++c) for(int s=0;s<64;++s){U64 m=0;int f=s&7,r=s>>3;int d=c==0?1:-1; for(int rr=r+d;rr>=0&&rr<8;rr+=d) for(int df=-1;df<=1;++df){int nf=f+df; if(nf>=0&&nf<8) m|=1ULL<<(rr*8+nf);} PASSED_MASK[c][s]=m;} pm_init=true; }

namespace Eval {

const int MATERIAL_MG[7] = {0, 82, 337, 365, 477, 1025, 0};
const int MATERIAL_EG[7] = {0, 94, 281, 297, 512, 936, 0};

// PSTs from white's perspective (a1 = index 0, h8 = index 63).
// Written rank-1 first to match python-chess indexing.
// Values chosen to encode standard principles: centralization, pawn advancement,
// king safety in MG, king activity in EG, knights hate the rim, etc.

// Pawn PST
static const int PAWN_MG[64] = {
     0,   0,   0,   0,   0,   0,   0,   0,
   -35,  -1, -20, -23, -15,  24,  38, -22,
   -26,  -4,  -4, -10,   3,   3,  33, -12,
   -27,  -2,  -5,  12,  17,   6,  10, -25,
   -14,  13,   6,  21,  23,  12,  17, -23,
    -6,   7,  26,  31,  65,  56,  25, -20,
    98, 134,  61,  95,  68, 126,  34, -11,
     0,   0,   0,   0,   0,   0,   0,   0
};
static const int PAWN_EG[64] = {
     0,   0,   0,   0,   0,   0,   0,   0,
    13,   8,   8,  10,  13,   0,   2,  -7,
     4,   7,  -6,   1,   0,  -5,  -1,  -8,
    13,   9,  -3,  -7,  -7,  -8,   3,  -1,
    32,  24,  13,   5,  -2,   4,  17,  17,
    94, 100,  85,  67,  56,  53,  82,  84,
   178, 173, 158, 134, 147, 132, 165, 187,
     0,   0,   0,   0,   0,   0,   0,   0
};

static const int KNIGHT_MG[64] = {
  -105, -21, -58, -33, -17, -28, -19, -23,
   -29, -53, -12,  -3,  -1,  18, -14, -19,
   -23,  -9,  12,  10,  19,  17,  25, -16,
   -13,   4,  16,  13,  28,  19,  21,  -8,
    -9,  17,  19,  53,  37,  69,  18,  22,
   -47,  60,  37,  65,  84, 129,  73,  44,
   -73, -41,  72,  36,  23,  62,   7, -17,
  -167, -89, -34, -49,  61, -97, -15, -107
};
static const int KNIGHT_EG[64] = {
   -29, -51, -23, -15, -22, -18, -50, -64,
   -42, -20, -10,  -5,  -2, -20, -23, -44,
   -23,  -3,  -1,  15,  10,  -3, -20, -22,
   -18,  -6,  16,  25,  16,  17,   4, -18,
   -17,   3,  22,  22,  22,  11,   8, -18,
   -24, -20,  10,   9,  -1,  -9, -19, -41,
   -25,  -8, -25,  -2,  -9, -25, -24, -52,
   -58, -38, -13, -28, -31, -27, -63, -99
};

static const int BISHOP_MG[64] = {
   -33,  -3, -14, -21, -13, -12, -39, -21,
     4,  15,  16,   0,   7,  21,  33,   1,
     0,  15,  15,  15,  14,  27,  18,  10,
    -6,  13,  13,  26,  34,  12,  10,   4,
    -4,   5,  19,  50,  37,  37,   7,  -2,
   -16,  37,  43,  40,  35,  50,  37,  -2,
   -26,  16, -18, -13,  30,  59,  18, -47,
   -29,   4, -82, -37, -25, -42,   7,  -8
};
static const int BISHOP_EG[64] = {
   -23,  -9, -23,  -5,  -9, -16,  -5, -17,
   -14, -18,  -7,  -1,   4,  -9, -15, -27,
   -12,  -3,   8,  10,  13,   3,  -7, -15,
    -6,   3,  13,  19,   7,  10,  -3,  -9,
    -3,   9,  12,   9,  14,  10,   3,   2,
     2,  -8,   0,  -1,  -2,   6,   0,   4,
    -8,  -4,   7, -12,  -3, -13,  -4, -14,
   -14, -21, -11,  -8,  -7,  -9, -17, -24
};

static const int ROOK_MG[64] = {
   -19, -13,   1,  17,  16,   7, -37, -26,
   -44, -16, -20,  -9,  -1,  11,  -6, -71,
   -45, -25, -16, -17,   3,   0,  -5, -33,
   -36, -26, -12,  -1,   9,  -7,   6, -23,
   -24, -11,   7,  26,  24,  35,  -8, -20,
    -5,  19,  26,  36,  17,  45,  61,  16,
    27,  32,  58,  62,  80,  67,  26,  44,
    32,  42,  32,  51,  63,   9,  31,  43
};
static const int ROOK_EG[64] = {
    -9,   2,   3,  -1,  -5, -13,   4, -20,
    -6,  -6,   0,   2,  -9,  -9, -11,  -3,
    -4,   0,  -5,  -1,  -7, -12,  -8, -16,
     3,   5,   8,   4,  -5,  -6,  -8, -11,
     4,   3,  13,   1,   2,   1,  -1,   2,
     7,   7,   7,   5,   4,  -3,  -5,  -3,
    11,  13,  13,  11,  -3,   3,   8,   3,
    13,  10,  18,  15,  12,  12,   8,   5
};

static const int QUEEN_MG[64] = {
    -1, -18,  -9,  10, -15, -25, -31, -50,
   -35,  -8,  11,   2,   8,  15,  -3,   1,
   -14,   2, -11,  -2,  -5,   2,  14,   5,
    -9, -26,  -9, -10,  -2,  -4,   3,  -3,
   -27, -27, -16, -16,  -1,  17,  -2,   1,
   -13, -17,   7,   8,  29,  56,  47,  57,
   -24, -39,  -5,   1, -16,  57,  28,  54,
   -28,   0,  29,  12,  59,  44,  43,  45
};
static const int QUEEN_EG[64] = {
   -33, -28, -22, -43,  -5, -32, -20, -41,
   -22, -23, -30, -16, -16, -23, -36, -32,
   -16, -27,  15,   6,   9,  17,  10,   5,
    -1, -18,  -9,  10, -15, -25, -31, -50,
   -17,  20,  32,  41,  58,  25,  30,   0,
   -20,   6,   9,  49,  47,  35,  19,   9,
   -16,  10,  -8,  13,  16,  17,  -4,  43,
    -9,  22,  22,  27,  27,  19,  10,  20
};

static const int KING_MG[64] = {
   -15,  36,  12, -54,   8, -28,  24,  14,
     1,   7,  -8, -64, -43, -16,   9,   8,
   -14, -14, -22, -46, -44, -30, -15, -27,
   -49,  -1, -27, -39, -46, -44, -33, -51,
   -17, -20, -12, -27, -30, -25, -14, -36,
    -9,  24,   2, -16, -20,   6,  22, -22,
    29,  -1, -20,  -7,  -8,  -4, -38, -29,
   -65,  23,  16, -15, -56, -34,   2,  13
};
static const int KING_EG[64] = {
   -53, -34, -21, -11, -28, -14, -24, -43,
   -27, -11,   4,  13,  14,   4,  -5, -17,
   -19,  -3,  11,  21,  23,  16,   7,  -9,
   -18,  -4,  21,  24,  27,  23,   9, -11,
    -8,  22,  24,  27,  26,  33,  26,   3,
    10,  17,  23,  15,  20,  45,  44,  13,
   -12,  17,  14,  17,  17,  38,  23,  11,
   -74, -35, -18, -18, -11,  15,   4, -17
};

// Lookup tables: [piece_type][square] -> mg/eg
static int PSQT_MG[7][64];
static int PSQT_EG[7][64];

// Mobility tables: extra bonus per attacked square (excluding own pieces)
// Indexed by piece type and count.
static const ScorePair MOBILITY[7][28] = {
    {}, {},  // NONE, PAWN unused
    // KNIGHT (max ~8)
    {S(-62,-79),S(-53,-57),S(-12,-31),S(-3,-17),S(3,7),S(12,13),S(21,16),S(28,21),S(37,26)},
    // BISHOP (max ~14)
    {S(-47,-59),S(-20,-25),S(14,-8),S(29,12),S(39,21),S(53,40),S(53,56),S(60,58),
     S(62,65),S(69,72),S(78,78),S(83,87),S(91,88),S(96,98)},
    // ROOK (max ~14)
    {S(-60,-82),S(-24,-15),S(0,17),S(3,43),S(4,72),S(14,100),S(20,102),S(30,122),
     S(41,133),S(41,139),S(41,153),S(45,160),S(57,165),S(58,170),S(67,175)},
    // QUEEN (max ~27)
    {S(-29,-49),S(-16,-29),S(-8,-8),S(-8,17),S(18,39),S(25,54),S(23,59),S(37,73),
     S(41,76),S(54,95),S(65,95),S(68,101),S(69,124),S(70,128),S(70,132),S(70,133),
     S(71,136),S(72,140),S(74,147),S(76,149),S(90,153),S(104,169),S(105,171),S(106,171),
     S(112,178),S(114,185),S(114,187),S(119,221)},
    // KING (excluded from mobility)
    {}
};

// Bonuses
constexpr ScorePair BISHOP_PAIR    = S(30, 50);
constexpr ScorePair ROOK_OPEN      = S(28, 12);
constexpr ScorePair ROOK_SEMIOPEN  = S(14,  6);
constexpr ScorePair ROOK_7TH       = S(15, 30);
constexpr ScorePair DOUBLED_PAWN   = S(-10, -25);
constexpr ScorePair ISOLATED_PAWN  = S(-15, -15);
constexpr ScorePair BACKWARD_PAWN  = S(-10, -10);
constexpr ScorePair CONNECTED_PASSED = S(15, 25);
constexpr ScorePair KNIGHT_OUTPOST = S(25, 10);
constexpr ScorePair BISHOP_OUTPOST = S(15,  5);
constexpr ScorePair TEMPO          = S(10,  5);

// Passed pawn bonuses by rank (from owner's perspective: rank 2..7)
static const ScorePair PASSED_PAWN_RANK[8] = {
    S(0,0), S(0,0), S(10,18), S(15,25), S(20,40), S(35,70), S(60,120), S(90,180)
};

// King safety: weight per attacker on king's zone
static const int KING_ATTACK_WEIGHT[7] = {0, 0, 20, 20, 40, 80, 0};

void init() {
    for (int sq = 0; sq < 64; ++sq) {
        PSQT_MG[PAWN][sq]   = PAWN_MG[sq];
        PSQT_EG[PAWN][sq]   = PAWN_EG[sq];
        PSQT_MG[KNIGHT][sq] = KNIGHT_MG[sq];
        PSQT_EG[KNIGHT][sq] = KNIGHT_EG[sq];
        PSQT_MG[BISHOP][sq] = BISHOP_MG[sq];
        PSQT_EG[BISHOP][sq] = BISHOP_EG[sq];
        PSQT_MG[ROOK][sq]   = ROOK_MG[sq];
        PSQT_EG[ROOK][sq]   = ROOK_EG[sq];
        PSQT_MG[QUEEN][sq]  = QUEEN_MG[sq];
        PSQT_EG[QUEEN][sq]  = QUEEN_EG[sq];
        PSQT_MG[KING][sq]   = KING_MG[sq];
        PSQT_EG[KING][sq]   = KING_EG[sq];
    }
}

// Returns true if this pawn is passed.
static bool is_passed_pawn(const Position& pos, Color c, Square s) {
    if (!pm_init) init_pm();
    return !(pos.pieces(~c, PAWN) & PASSED_MASK[c][s]);
    Color them = ~c;
    int f = file_of(s);
    U64 enemy_pawns = pos.pieces(them, PAWN);
    // Build a forward span: 3 files (own, left, right), all ranks ahead.
    U64 front = 0;
    int dir = (c == WHITE) ? 1 : -1;
    int rs = rank_of(s);
    for (int r = rs + dir; r >= 0 && r < 8; r += dir) {
        for (int df = -1; df <= 1; ++df) {
            int nf = f + df;
            if (nf >= 0 && nf < 8) front |= BB::sq_bb(make_square(nf, r));
        }
    }
    return !(enemy_pawns & front);
}

static bool is_isolated_pawn(const Position& pos, Color c, Square s) {
    int f = file_of(s);
    U64 own_pawns = pos.pieces(c, PAWN);
    U64 adj_files = 0;
    if (f > 0) adj_files |= BB::FILE_A << (f - 1);
    if (f < 7) adj_files |= BB::FILE_A << (f + 1);
    return !(own_pawns & adj_files);
}

Score evaluate(const Position& pos) {
    // Tapered phase: 24 = midgame, 0 = endgame
    int phase = 0;
    static const int PHASE_W[7] = {0, 0, 1, 1, 2, 4, 0};
    for (PieceType pt = KNIGHT; pt <= QUEEN; pt = PieceType(pt + 1))
        phase += BB::popcount(pos.pieces(pt)) * PHASE_W[pt];
    if (phase > 24) phase = 24;

    ScorePair score{0, 0};
    U64 occ = pos.pieces();

    // King zones
    Square ksq[2] = { pos.king_sq(WHITE), pos.king_sq(BLACK) };
    U64 king_zone[2] = { BB::king_attacks(ksq[0]) | BB::sq_bb(ksq[0]),
                         BB::king_attacks(ksq[1]) | BB::sq_bb(ksq[1]) };
    int king_attack_count[2] = {0, 0};
    int king_attack_weight[2] = {0, 0};

    U64 pawn_attacks_w = BB::shift<NE>(pos.pieces(WHITE, PAWN)) | BB::shift<NW>(pos.pieces(WHITE, PAWN));
    U64 pawn_attacks_b = BB::shift<SE>(pos.pieces(BLACK, PAWN)) | BB::shift<SW>(pos.pieces(BLACK, PAWN));
    U64 pawn_attacks[2] = {pawn_attacks_w, pawn_attacks_b};

    // Pieces: material + PST + mobility + king attack tracking + outposts + rook bonuses
    for (Color c = WHITE; c <= BLACK; c = Color(c + 1)) {
        int sign = (c == WHITE) ? 1 : -1;
        U64 own = pos.pieces(c);
        U64 mobility_area = ~own & ~pawn_attacks[~c];  // can't move into squares own pieces or attacked by enemy pawn

        for (PieceType pt = PAWN; pt <= KING; pt = PieceType(pt + 1)) {
            U64 pieces = pos.pieces(c, pt);
            while (pieces) {
                Square s = BB::pop_lsb(pieces);
                Square ps = (c == WHITE) ? s : flip_sq(s);  // for PST: black mirrors

                // Material + PST
                int mg = MATERIAL_MG[pt] + PSQT_MG[pt][ps];
                int eg = MATERIAL_EG[pt] + PSQT_EG[pt][ps];
                score.mg += sign * mg;
                score.eg += sign * eg;

                // Mobility and king attacks (knight/bishop/rook/queen)
                if (pt >= KNIGHT && pt <= QUEEN) {
                    U64 atk = 0;
                    if (pt == KNIGHT) atk = BB::knight_attacks(s);
                    else if (pt == BISHOP) atk = BB::bishop_attacks(s, occ ^ pos.pieces(c, BISHOP) ^ pos.pieces(c, QUEEN));
                    else if (pt == ROOK)   atk = BB::rook_attacks(s, occ ^ pos.pieces(c, ROOK) ^ pos.pieces(c, QUEEN));
                    else if (pt == QUEEN)  atk = BB::queen_attacks(s, occ);

                    U64 mob_sq = atk & mobility_area;
                    int mcount = BB::popcount(mob_sq);
                    if (mcount > 27) mcount = 27;
                    score += MOBILITY[pt][mcount] * sign;

                    // King zone attacks
                    U64 ka = atk & king_zone[~c];
                    if (ka) {
                        king_attack_count[c]++;
                        king_attack_weight[c] += KING_ATTACK_WEIGHT[pt] * BB::popcount(ka);
                    }

                    // Knight outpost: on rank 4-6 (for white), supported by own pawn, not attackable by enemy pawn
                    if (pt == KNIGHT) {
                        int r = rank_of(s);
                        int rank_zone = (c == WHITE) ? (r >= 3 && r <= 5) : (r >= 2 && r <= 4);
                        if (rank_zone && (pawn_attacks[c] & BB::sq_bb(s)) && !(pawn_attacks[~c] & BB::sq_bb(s))) {
                            score += KNIGHT_OUTPOST * sign;
                        }
                    }
                    if (pt == BISHOP) {
                        int r = rank_of(s);
                        int rank_zone = (c == WHITE) ? (r >= 3 && r <= 5) : (r >= 2 && r <= 4);
                        if (rank_zone && (pawn_attacks[c] & BB::sq_bb(s)) && !(pawn_attacks[~c] & BB::sq_bb(s))) {
                            score += BISHOP_OUTPOST * sign;
                        }
                    }
                }

                // Rook open / semi-open / 7th
                if (pt == ROOK) {
                    int f = file_of(s);
                    U64 file_bb = BB::FILE_A << f;
                    bool own_on_file = (pos.pieces(c, PAWN) & file_bb);
                    bool enemy_on_file = (pos.pieces(~c, PAWN) & file_bb);
                    if (!own_on_file && !enemy_on_file) score += ROOK_OPEN * sign;
                    else if (!own_on_file)              score += ROOK_SEMIOPEN * sign;
                    int seventh = (c == WHITE) ? 6 : 1;
                    if (rank_of(s) == seventh) score += ROOK_7TH * sign;
                }
            }
        }

        // Bishop pair
        if (BB::popcount(pos.pieces(c, BISHOP)) >= 2) score += BISHOP_PAIR * sign;
    }

    // Pawn structure: doubled, isolated, passed
    for (Color c = WHITE; c <= BLACK; c = Color(c + 1)) {
        int sign = (c == WHITE) ? 1 : -1;
        U64 my_pawns = pos.pieces(c, PAWN);

        // Doubled: any file with 2+ own pawns
        for (int f = 0; f < 8; ++f) {
            int n = BB::popcount(my_pawns & (BB::FILE_A << f));
            if (n > 1) score += DOUBLED_PAWN * (n - 1) * sign;
        }

        U64 tmp = my_pawns;
        while (tmp) {
            Square s = BB::pop_lsb(tmp);
            if (is_isolated_pawn(pos, c, s)) score += ISOLATED_PAWN * sign;
            if (is_passed_pawn(pos, c, s)) {
                int rank_from_own = (c == WHITE) ? rank_of(s) : 7 - rank_of(s);
                score += PASSED_PAWN_RANK[rank_from_own] * sign;
            }
        }
    }

    // King safety from accumulated attacks
    for (Color c = WHITE; c <= BLACK; c = Color(c + 1)) {
        int sign = (c == WHITE) ? 1 : -1;
        // Penalty grows quadratically with attacker count
        int n = king_attack_count[c];
        if (n >= 2) {
            int penalty = (king_attack_weight[c] * (n - 1)) / 8;
            // The attack penalty applies AGAINST the king being attacked, i.e. enemy of `c` is being attacked
            // `c` is the attacker -> penalize ~c -> subtract from enemy's score = add to ours.
            score.mg += sign * penalty;
            score.eg += sign * (penalty / 4);  // less relevant in endgame
        }
    }

    // Tempo
    score += TEMPO * (pos.side_to_move() == WHITE ? 1 : -1);

    // Interpolate
    int taper = (score.mg * phase + score.eg * (24 - phase)) / 24;
    return (pos.side_to_move() == WHITE) ? taper : -taper;
}

} // namespace Eval
