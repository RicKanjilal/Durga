// bitboard.h - bitboard utilities, attack tables, magic init
#pragma once
#include "types.h"
#if defined(__BMI2__) && !defined(DURGA_NO_PEXT)
#include <immintrin.h>
#define DURGA_USE_PEXT 1
#endif

namespace BB {

// Files and ranks as bitboards
constexpr U64 FILE_A = 0x0101010101010101ULL;
constexpr U64 FILE_B = FILE_A << 1;
constexpr U64 FILE_C = FILE_A << 2;
constexpr U64 FILE_D = FILE_A << 3;
constexpr U64 FILE_E = FILE_A << 4;
constexpr U64 FILE_F = FILE_A << 5;
constexpr U64 FILE_G = FILE_A << 6;
constexpr U64 FILE_H = FILE_A << 7;

constexpr U64 RANK_1 = 0xFFULL;
constexpr U64 RANK_2 = RANK_1 << 8;
constexpr U64 RANK_3 = RANK_1 << 16;
constexpr U64 RANK_4 = RANK_1 << 24;
constexpr U64 RANK_5 = RANK_1 << 32;
constexpr U64 RANK_6 = RANK_1 << 40;
constexpr U64 RANK_7 = RANK_1 << 48;
constexpr U64 RANK_8 = RANK_1 << 56;

constexpr U64 NOT_FILE_A = ~FILE_A;
constexpr U64 NOT_FILE_H = ~FILE_H;
constexpr U64 NOT_FILE_AB = ~(FILE_A | FILE_B);
constexpr U64 NOT_FILE_GH = ~(FILE_G | FILE_H);

constexpr U64 sq_bb(Square s) { return 1ULL << s; }

// Population count (number of set bits)
inline int popcount(U64 b) { return __builtin_popcountll(b); }

// Least significant bit index (lsb). Undefined for 0.
inline Square lsb(U64 b) { return Square(__builtin_ctzll(b)); }

// Pop and return lsb
inline Square pop_lsb(U64& b) {
    Square s = lsb(b);
    b &= b - 1;
    return s;
}

// Shift bitboard in a given direction (without wrap)
template<Direction D>
constexpr U64 shift(U64 b) {
    return D == NORTH ?  b << 8
         : D == SOUTH ?  b >> 8
         : D == EAST  ? (b & NOT_FILE_H) << 1
         : D == WEST  ? (b & NOT_FILE_A) >> 1
         : D == NE    ? (b & NOT_FILE_H) << 9
         : D == NW    ? (b & NOT_FILE_A) << 7
         : D == SE    ? (b & NOT_FILE_H) >> 7
         : D == SW    ? (b & NOT_FILE_A) >> 9
         : 0ULL;
}

// Precomputed tables (filled by init())
extern U64 KING_ATTACKS[64];
extern U64 KNIGHT_ATTACKS[64];
extern U64 PAWN_ATTACKS[2][64];        // [color][sq]
extern U64 BETWEEN_BB[64][64];         // squares strictly between a and b on same line
extern U64 LINE_BB[64][64];            // full line through a and b (0 if not on a line)
extern int DISTANCE[64][64];

// Magic bitboard data
struct Magic {
    U64* attacks;
    U64  mask;
    U64  magic;
    int  shift;
};
extern Magic ROOK_MAGIC[64];
extern Magic BISHOP_MAGIC[64];

void init();  // call once at engine startup

// Attack accessors
inline U64 king_attacks(Square s)             { return KING_ATTACKS[s]; }
inline U64 knight_attacks(Square s)           { return KNIGHT_ATTACKS[s]; }
inline U64 pawn_attacks(Color c, Square s)    { return PAWN_ATTACKS[c][s]; }

// Slider attacks: a perfect hash from (square, relevant occupancy) to the
// attack set. With BMI2 the index is simply PEXT(occ, mask); otherwise magic
// multiplication. Both index the same tables.
#ifdef DURGA_USE_PEXT
inline U64 rook_attacks(Square s, U64 occ) {
    const Magic& m = ROOK_MAGIC[s];
    return m.attacks[_pext_u64(occ, m.mask)];
}
inline U64 bishop_attacks(Square s, U64 occ) {
    const Magic& m = BISHOP_MAGIC[s];
    return m.attacks[_pext_u64(occ, m.mask)];
}
#else
inline U64 rook_attacks(Square s, U64 occ) {
    const Magic& m = ROOK_MAGIC[s];
    return m.attacks[((occ & m.mask) * m.magic) >> m.shift];
}
inline U64 bishop_attacks(Square s, U64 occ) {
    const Magic& m = BISHOP_MAGIC[s];
    return m.attacks[((occ & m.mask) * m.magic) >> m.shift];
}
#endif
inline U64 queen_attacks(Square s, U64 occ) {
    return rook_attacks(s, occ) | bishop_attacks(s, occ);
}

// Generic attack from piece type
inline U64 attacks_of(PieceType pt, Square s, U64 occ) {
    switch (pt) {
        case KNIGHT: return knight_attacks(s);
        case BISHOP: return bishop_attacks(s, occ);
        case ROOK:   return rook_attacks(s, occ);
        case QUEEN:  return queen_attacks(s, occ);
        case KING:   return king_attacks(s);
        default:     return 0;
    }
}

// Debug
std::string pretty(U64 b);

} // namespace BB
