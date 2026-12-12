// movegen.cpp - pseudo-legal move generation
#include "movegen.h"

namespace {

// Add all moves implied by a "from square + bitboard of destinations".
inline void add_moves_from(MoveList& l, Square from, U64 targets) {
    while (targets) {
        Square to = BB::pop_lsb(targets);
        l.add(make_move(from, to));
    }
}

template<Color US>
void gen_pawn_moves(const Position& pos, MoveList& l, GenType gt) {
    constexpr Color THEM = Color(US ^ 1);
    constexpr Direction UP  = US == WHITE ? NORTH : SOUTH;
    constexpr Direction UPL = US == WHITE ? NW    : SE;
    constexpr Direction UPR = US == WHITE ? NE    : SW;
    constexpr U64 RANK_3_REL = US == WHITE ? BB::RANK_3 : BB::RANK_6;
    constexpr U64 RANK_7_REL = US == WHITE ? BB::RANK_7 : BB::RANK_2;

    U64 pawns = pos.pieces(US, PAWN);
    U64 enemies = pos.pieces(THEM);
    U64 empty = ~pos.pieces();

    U64 pawns_on7 = pawns & RANK_7_REL;
    U64 pawns_not7 = pawns ^ pawns_on7;

    if (gt != GEN_CAPTURES) {
        // Single + double pushes (non-promo)
        U64 push1 = BB::shift<UP>(pawns_not7) & empty;
        U64 push2 = BB::shift<UP>(push1 & RANK_3_REL) & empty;
        U64 b = push1;
        while (b) {
            Square to = BB::pop_lsb(b);
            l.add(make_move(Square(to - UP), to));
        }
        b = push2;
        while (b) {
            Square to = BB::pop_lsb(b);
            l.add(make_move(Square(to - UP - UP), to));
        }
    }

    if (gt != GEN_QUIETS) {
        // Captures (non-promo)
        U64 capL = BB::shift<UPL>(pawns_not7) & enemies;
        U64 capR = BB::shift<UPR>(pawns_not7) & enemies;
        while (capL) { Square to = BB::pop_lsb(capL); l.add(make_move(Square(to - UPL), to)); }
        while (capR) { Square to = BB::pop_lsb(capR); l.add(make_move(Square(to - UPR), to)); }

        // En passant
        Square epsq = pos.ep_sq();
        if (epsq != NO_SQ) {
            U64 attackers = BB::pawn_attacks(THEM, epsq) & pawns_not7;
            while (attackers) {
                Square from = BB::pop_lsb(attackers);
                l.add(make_ep(from, epsq));
            }
        }
    }

    // Promotions. The "captures" set holds every capturing promotion and the
    // queen push-promotion; the "quiets" set holds the push under-promotions.
    // Together they are exactly the GEN_ALL set, with no move in both.
    if (pawns_on7) {
        U64 pp = BB::shift<UP>(pawns_on7) & empty;
        U64 cl = BB::shift<UPL>(pawns_on7) & enemies;
        U64 cr = BB::shift<UPR>(pawns_on7) & enemies;
        while (pp) {
            Square to = BB::pop_lsb(pp);
            Square from = Square(to - UP);
            if (gt != GEN_QUIETS) l.add(make_promo(from, to, QUEEN));
            if (gt != GEN_CAPTURES) {
                l.add(make_promo(from, to, ROOK));
                l.add(make_promo(from, to, BISHOP));
                l.add(make_promo(from, to, KNIGHT));
            }
        }
        if (gt != GEN_QUIETS) {
            auto capture_promos = [&](U64 b, int delta) {
                while (b) {
                    Square to = BB::pop_lsb(b);
                    Square from = Square(to - delta);
                    l.add(make_promo(from, to, QUEEN));
                    l.add(make_promo(from, to, KNIGHT));
                    l.add(make_promo(from, to, ROOK));
                    l.add(make_promo(from, to, BISHOP));
                }
            };
            capture_promos(cl, UPL);
            capture_promos(cr, UPR);
        }
    }
}

template<Color US>
void gen_piece_moves(const Position& pos, MoveList& l, U64 target) {
    U64 occ = pos.pieces();
    U64 knights = pos.pieces(US, KNIGHT);
    while (knights) {
        Square s = BB::pop_lsb(knights);
        add_moves_from(l, s, BB::knight_attacks(s) & target);
    }
    U64 bishops = pos.pieces(US, BISHOP) | pos.pieces(US, QUEEN);
    while (bishops) {
        Square s = BB::pop_lsb(bishops);
        add_moves_from(l, s, BB::bishop_attacks(s, occ) & target);
    }
    U64 rooks = pos.pieces(US, ROOK) | pos.pieces(US, QUEEN);
    while (rooks) {
        Square s = BB::pop_lsb(rooks);
        add_moves_from(l, s, BB::rook_attacks(s, occ) & target);
    }
}

template<Color US>
void gen_king_moves(const Position& pos, MoveList& l, U64 target, bool castles) {
    Square ksq = pos.king_sq(US);
    add_moves_from(l, ksq, BB::king_attacks(ksq) & target);
    if (!castles || pos.in_check()) return;
    int cr = pos.castling();
    if (US == WHITE) {
        if ((cr & WHITE_OO)  && !(pos.pieces() & CASTLE_PATH[WHITE_OO]))
            l.add(make_castle(E1, G1));
        if ((cr & WHITE_OOO) && !(pos.pieces() & CASTLE_PATH[WHITE_OOO]))
            l.add(make_castle(E1, C1));
    } else {
        if ((cr & BLACK_OO)  && !(pos.pieces() & CASTLE_PATH[BLACK_OO]))
            l.add(make_castle(E8, G8));
        if ((cr & BLACK_OOO) && !(pos.pieces() & CASTLE_PATH[BLACK_OOO]))
            l.add(make_castle(E8, C8));
    }
}

template<Color US>
void gen_all_impl(const Position& pos, MoveList& l, GenType gt) {
    U64 enemies = pos.pieces(Color(US ^ 1));
    U64 empty   = ~pos.pieces();
    U64 target;
    if (gt == GEN_CAPTURES)      target = enemies;
    else if (gt == GEN_QUIETS)   target = empty;
    else                          target = enemies | empty;   // GEN_ALL

    gen_pawn_moves<US>(pos, l, gt);
    gen_piece_moves<US>(pos, l, target);
    gen_king_moves<US>(pos, l, target, gt != GEN_CAPTURES);
    (void)empty;
}

} // namespace

template<GenType GT>
void generate(const Position& pos, MoveList& list) {
    if (pos.side_to_move() == WHITE) gen_all_impl<WHITE>(pos, list, GT);
    else                              gen_all_impl<BLACK>(pos, list, GT);
}

template void generate<GEN_ALL>(const Position&, MoveList&);
template void generate<GEN_CAPTURES>(const Position&, MoveList&);
template void generate<GEN_QUIETS>(const Position&, MoveList&);

void generate_legal(const Position& pos, MoveList& list) {
    MoveList pseudo;
    generate<GEN_ALL>(pos, pseudo);
    for (int i = 0; i < pseudo.size(); ++i) {
        if (pos.is_legal(pseudo[i])) list.add(pseudo[i]);
    }
}
