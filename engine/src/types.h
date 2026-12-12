// types.h - core type definitions for Monstrosity engine
#pragma once
#include <cstdint>
#include <string>
#include <array>

using U64 = uint64_t;
using U32 = uint32_t;
using U16 = uint16_t;
using U8  = uint8_t;

// Colors
enum Color : int { WHITE = 0, BLACK = 1, NO_COLOR = 2 };
constexpr Color operator~(Color c) { return Color(c ^ 1); }

// Piece types
enum PieceType : int {
    NO_PIECE_TYPE = 0,
    PAWN = 1, KNIGHT = 2, BISHOP = 3, ROOK = 4, QUEEN = 5, KING = 6,
    PIECE_TYPE_NB = 7
};

// Pieces: (color << 3) | piece_type. NO_PIECE = 0.
enum Piece : int {
    NO_PIECE = 0,
    W_PAWN = 1, W_KNIGHT, W_BISHOP, W_ROOK, W_QUEEN, W_KING,
    B_PAWN = 9, B_KNIGHT, B_BISHOP, B_ROOK, B_QUEEN, B_KING,
    PIECE_NB = 16
};

constexpr Piece make_piece(Color c, PieceType pt) { return Piece((c << 3) | pt); }
constexpr PieceType type_of(Piece p) { return PieceType(p & 7); }
constexpr Color color_of(Piece p) { return Color(p >> 3); }

// Squares: A1=0, H1=7, A8=56, H8=63
enum Square : int {
    A1=0, B1, C1, D1, E1, F1, G1, H1,
    A2, B2, C2, D2, E2, F2, G2, H2,
    A3, B3, C3, D3, E3, F3, G3, H3,
    A4, B4, C4, D4, E4, F4, G4, H4,
    A5, B5, C5, D5, E5, F5, G5, H5,
    A6, B6, C6, D6, E6, F6, G6, H6,
    A7, B7, C7, D7, E7, F7, G7, H7,
    A8, B8, C8, D8, E8, F8, G8, H8,
    NO_SQ = 64, SQ_NB = 64
};

constexpr int file_of(Square s) { return s & 7; }
constexpr int rank_of(Square s) { return s >> 3; }
constexpr Square make_square(int f, int r) { return Square((r << 3) | f); }
constexpr Square flip_sq(Square s) { return Square(s ^ 56); }  // vertical flip

enum Direction : int {
    NORTH = 8, SOUTH = -8, EAST = 1, WEST = -1,
    NE = 9, NW = 7, SE = -7, SW = -9
};

// Castling rights as bitmask
enum CastlingRights : int {
    NO_CASTLE = 0,
    WHITE_OO  = 1, WHITE_OOO = 2,
    BLACK_OO  = 4, BLACK_OOO = 8,
    ANY_CASTLE = 15
};

// Move encoding (16 bits):
//   bits 0-5:  from square
//   bits 6-11: to square
//   bits 12-13: promotion piece type (0=knight, 1=bishop, 2=rook, 3=queen) when flag is promo
//   bits 14-15: flag (0=normal, 1=promo, 2=ep, 3=castle)
using Move = U16;

constexpr Move MOVE_NONE = 0;
constexpr Move MOVE_NULL = 65;  // a1->a1 is impossible -> use as null marker

constexpr Move make_move(Square from, Square to) {
    return Move((from & 0x3F) | ((to & 0x3F) << 6));
}
constexpr Move make_promo(Square from, Square to, PieceType pt) {
    // pt: KNIGHT(2)->0, BISHOP(3)->1, ROOK(4)->2, QUEEN(5)->3
    return Move((from & 0x3F) | ((to & 0x3F) << 6) | (((pt - KNIGHT) & 3) << 12) | (1 << 14));
}
constexpr Move make_ep(Square from, Square to) {
    return Move((from & 0x3F) | ((to & 0x3F) << 6) | (2 << 14));
}
constexpr Move make_castle(Square from, Square to) {
    return Move((from & 0x3F) | ((to & 0x3F) << 6) | (3 << 14));
}

constexpr Square from_sq(Move m)   { return Square(m & 0x3F); }
constexpr Square to_sq(Move m)     { return Square((m >> 6) & 0x3F); }
constexpr int    move_flag(Move m) { return (m >> 14) & 3; }
constexpr PieceType promo_type(Move m) { return PieceType(KNIGHT + ((m >> 12) & 3)); }
constexpr bool is_promo(Move m)    { return move_flag(m) == 1; }
constexpr bool is_ep(Move m)       { return move_flag(m) == 2; }
constexpr bool is_castle(Move m)   { return move_flag(m) == 3; }

// Score type. We use centipawns + special mate values.
using Score = int32_t;
constexpr Score VALUE_DRAW    = 0;
constexpr Score VALUE_INF     = 32001;
constexpr Score VALUE_MATE    = 32000;
constexpr Score VALUE_MATE_IN_MAX = VALUE_MATE - 256;  // anything >= this is a mate score
constexpr Score VALUE_NONE    = 32002;

constexpr Score mate_in(int ply)    { return VALUE_MATE - ply; }
constexpr Score mated_in(int ply)   { return -VALUE_MATE + ply; }
inline bool is_mate_score(Score s)  { return s >= VALUE_MATE_IN_MAX || s <= -VALUE_MATE_IN_MAX; }

// Tapered eval scores: pack midgame and endgame value into one int.
struct ScorePair {
    int32_t mg;
    int32_t eg;
    constexpr ScorePair() : mg(0), eg(0) {}
    constexpr ScorePair(int32_t m, int32_t e) : mg(m), eg(e) {}
    constexpr ScorePair operator+(const ScorePair& o) const { return {mg + o.mg, eg + o.eg}; }
    constexpr ScorePair operator-(const ScorePair& o) const { return {mg - o.mg, eg - o.eg}; }
    constexpr ScorePair operator-() const { return {-mg, -eg}; }
    constexpr ScorePair operator*(int x) const { return {mg * x, eg * x}; }
    ScorePair& operator+=(const ScorePair& o) { mg += o.mg; eg += o.eg; return *this; }
    ScorePair& operator-=(const ScorePair& o) { mg -= o.mg; eg -= o.eg; return *this; }
};
#define S(mg, eg) ScorePair(mg, eg)

// Search constants
constexpr int MAX_PLY = 128;
constexpr int MAX_MOVES = 256;
