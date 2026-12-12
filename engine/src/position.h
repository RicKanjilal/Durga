// position.h - chess position representation
#pragma once
#include "types.h"
#include "bitboard.h"
#include "nnue.h"
#include <string>
#include <vector>

// State info pushed on each make_move and popped on unmake.
// Contains values that can't be derived from the position alone.
struct StateInfo {
    int       castling_rights;
    Square    ep_sq;            // NO_SQ if none
    int       halfmove_clock;   // 50-move rule counter
    Piece     captured;
    U64       zobrist;
    U64       pawn_zobrist;
    U64       checkers;         // attackers giving check to side-to-move
    U64       blockers[2];      // [color] pieces blocking an attack on own king
    U64       pinners[2];       // [color] enemy sliders pinning a friendly blocker
    Move      move;             // move that produced this state (for debug)
    int       repetition;       // 0 = none; +d = same position d plies ago; -d = and that one was itself a repeat
    int       plies_from_null;  // plies since the last null move / root of the state chain
    StateInfo* previous;

    // ---- everything below is NOT copied from the previous state by make_move ----
    // NNUE: which pieces this move moved, and the (lazily computed) accumulator.
    int              dirty_count;
    NNUE::DirtyPiece dirty[3];
    bool             acc_valid;
    NNUE::Accumulator acc;
};

class Position {
public:
    Position();
    // Parses and validates a FEN. Returns false (and leaves *this in an
    // unspecified but safe-to-overwrite state) when the FEN does not describe
    // a position the engine can search: wrong board shape, not exactly one
    // king per side, pawns on the back ranks, side not to move in check.
    // Inconsistent castling rights / en-passant squares are dropped silently.
    bool set(const std::string& fen, StateInfo* si);
    std::string fen() const;

    // Accessors
    Color side_to_move() const { return stm_; }
    int   ply() const          { return game_ply_; }
    U64   zobrist() const      { return st_->zobrist; }
    U64   pawn_zobrist() const { return st_->pawn_zobrist; }
    Piece piece_at(Square s) const { return board_[s]; }
    U64   pieces() const       { return occ_[2]; }
    U64   pieces(Color c) const { return occ_[c]; }
    U64   pieces(PieceType pt) const { return bb_[pt]; }
    U64   pieces(Color c, PieceType pt) const { return bb_[pt] & occ_[c]; }
    U64   pieces(PieceType p1, PieceType p2) const { return bb_[p1] | bb_[p2]; }
    Square king_sq(Color c) const { return BB::lsb(pieces(c, KING)); }
    int   castling() const     { return st_->castling_rights; }
    Square ep_sq() const       { return st_->ep_sq; }
    int   halfmove_clock() const { return st_->halfmove_clock; }
    U64   checkers() const     { return st_->checkers; }
    bool  in_check() const     { return st_->checkers != 0; }
    StateInfo* state() const   { return st_; }

    int piece_count(Color c, PieceType pt) const { return BB::popcount(pieces(c, pt)); }
    int piece_count(PieceType pt) const { return BB::popcount(pieces(pt)); }

    // Move execution
    void make_move(Move m, StateInfo& new_st);
    void unmake_move(Move m);
    void make_null(StateInfo& new_st);
    void unmake_null();

    // Query
    U64  attackers_to(Square s, U64 occ) const;
    U64  attackers_to(Square s) const { return attackers_to(s, occ_[2]); }
    bool gives_check(Move m) const;
    bool is_legal(Move m) const;       // assumes pseudo-legal
    bool is_pseudo_legal(Move m) const;
    bool is_capture(Move m) const;
    bool is_capture_or_promo(Move m) const;
    Piece moved_piece(Move m) const { return board_[from_sq(m)]; }

    // Insufficient material draw detection
    bool insufficient_material() const;

    // Repetition / 50-move / insufficient-material draw. `ply` is the distance
    // from the search root: a single repetition counts when it happened inside
    // the search tree, a position from the game history must repeat twice.
    bool is_draw(int ply) const;
    bool has_legal_move() const;

    // Non-pawn material on side c (for null-move zugzwang gate)
    int non_pawn_material(Color c) const {
        return BB::popcount(pieces(c) & ~bb_[PAWN] & ~bb_[KING]);
    }

    // SEE - static exchange evaluation
    int see(Move m) const;
    bool see_ge(Move m, int threshold) const;

    // Compute pinners/blockers for both sides
    void update_check_info();

    // Debug
    std::string ascii() const;
    bool sanity_check() const;

    // Zobrist tables (filled by init_zobrist)
    static U64 z_psq[16][64];     // [piece][sq]
    static U64 z_castle[16];      // [castling_rights]
    static U64 z_ep[8];           // [file]
    static U64 z_stm;             // side to move
    static void init_zobrist();

private:
    // Place / remove / move piece (bitboards + mailbox only)
    void put_piece(Piece p, Square s);
    void remove_piece(Square s);
    void move_piece(Square from, Square to);

    // Bitboards
    U64    bb_[PIECE_TYPE_NB];   // by piece type (color-agnostic)
    U64    occ_[3];              // [0]=white, [1]=black, [2]=both
    Piece  board_[64];           // mailbox

    Color  stm_;
    int    game_ply_;
    StateInfo* st_;
};

// Castle paths and helper masks
extern U64 CASTLE_PATH[16];       // squares that must be empty for each castle right
extern U64 CASTLE_ATTACK[16];     // squares king passes through (must not be attacked)
extern int CASTLE_RIGHT_MASK[64]; // mask to AND with castling_rights when a square is involved

void init_castle_data();
