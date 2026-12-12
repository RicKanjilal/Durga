// position.cpp - position implementation
#include "position.h"
#include "movegen.h"
#include "tt.h"
#include <random>
#include <sstream>
#include <cstring>
#include <cassert>
#include <cstddef>

U64 Position::z_psq[16][64];
U64 Position::z_castle[16];
U64 Position::z_ep[8];
U64 Position::z_stm;

U64 CASTLE_PATH[16];
U64 CASTLE_ATTACK[16];
int CASTLE_RIGHT_MASK[64];

void Position::init_zobrist() {
    std::mt19937_64 rng(0xC0DE51DE5ULL);
    for (int p = 0; p < 16; ++p)
        for (int s = 0; s < 64; ++s)
            z_psq[p][s] = rng();
    for (int c = 0; c < 16; ++c) z_castle[c] = rng();
    for (int f = 0; f < 8; ++f)  z_ep[f] = rng();
    z_stm = rng();
}

void init_castle_data() {
    // Initialize the right-mask: any move involving these squares removes the corresponding rights.
    for (int i = 0; i < 64; ++i) CASTLE_RIGHT_MASK[i] = ANY_CASTLE;
    CASTLE_RIGHT_MASK[E1] = ~(WHITE_OO | WHITE_OOO) & ANY_CASTLE;
    CASTLE_RIGHT_MASK[H1] = ~WHITE_OO  & ANY_CASTLE;
    CASTLE_RIGHT_MASK[A1] = ~WHITE_OOO & ANY_CASTLE;
    CASTLE_RIGHT_MASK[E8] = ~(BLACK_OO | BLACK_OOO) & ANY_CASTLE;
    CASTLE_RIGHT_MASK[H8] = ~BLACK_OO  & ANY_CASTLE;
    CASTLE_RIGHT_MASK[A8] = ~BLACK_OOO & ANY_CASTLE;

    // Empty-path squares between king and rook (excluding king square)
    CASTLE_PATH[WHITE_OO]  = BB::sq_bb(F1) | BB::sq_bb(G1);
    CASTLE_PATH[WHITE_OOO] = BB::sq_bb(B1) | BB::sq_bb(C1) | BB::sq_bb(D1);
    CASTLE_PATH[BLACK_OO]  = BB::sq_bb(F8) | BB::sq_bb(G8);
    CASTLE_PATH[BLACK_OOO] = BB::sq_bb(B8) | BB::sq_bb(C8) | BB::sq_bb(D8);

    // Squares king passes through (must not be attacked); includes start and end
    CASTLE_ATTACK[WHITE_OO]  = BB::sq_bb(E1) | BB::sq_bb(F1) | BB::sq_bb(G1);
    CASTLE_ATTACK[WHITE_OOO] = BB::sq_bb(E1) | BB::sq_bb(D1) | BB::sq_bb(C1);
    CASTLE_ATTACK[BLACK_OO]  = BB::sq_bb(E8) | BB::sq_bb(F8) | BB::sq_bb(G8);
    CASTLE_ATTACK[BLACK_OOO] = BB::sq_bb(E8) | BB::sq_bb(D8) | BB::sq_bb(C8);
}

Position::Position() : stm_(WHITE), game_ply_(0), st_(nullptr) {
    std::memset(bb_, 0, sizeof(bb_));
    std::memset(occ_, 0, sizeof(occ_));
    std::memset(board_, 0, sizeof(board_));
}

void Position::put_piece(Piece p, Square s) {
    board_[s] = p;
    U64 b = BB::sq_bb(s);
    bb_[type_of(p)] |= b;
    occ_[color_of(p)] |= b;
    occ_[2] |= b;
}

void Position::remove_piece(Square s) {
    Piece p = board_[s];
    U64 b = BB::sq_bb(s);
    bb_[type_of(p)] ^= b;
    occ_[color_of(p)] ^= b;
    occ_[2] ^= b;
    board_[s] = NO_PIECE;
}

void Position::move_piece(Square from, Square to) {
    Piece p = board_[from];
    U64 mask = BB::sq_bb(from) | BB::sq_bb(to);
    bb_[type_of(p)] ^= mask;
    occ_[color_of(p)] ^= mask;
    occ_[2] ^= mask;
    board_[from] = NO_PIECE;
    board_[to]   = p;
}

bool Position::set(const std::string& fen, StateInfo* si) {
    std::memset(bb_, 0, sizeof(bb_));
    std::memset(occ_, 0, sizeof(occ_));
    std::memset(board_, 0, sizeof(board_));
    std::memset(si, 0, sizeof(StateInfo));
    st_ = si;
    st_->ep_sq = NO_SQ;
    stm_ = WHITE;
    game_ply_ = 0;

    std::istringstream iss(fen);
    std::string board_str, stm_str, castle_str, ep_str;
    int halfmove = 0, fullmove = 1;
    iss >> board_str >> stm_str >> castle_str >> ep_str;
    if (!(iss >> halfmove)) halfmove = 0;
    if (!(iss >> fullmove)) fullmove = 1;
    if (halfmove < 0) halfmove = 0;
    if (halfmove > 10000) halfmove = 10000;
    if (fullmove < 1) fullmove = 1;
    if (fullmove > 100000) fullmove = 100000;

    // --- board field: exactly 8 ranks of exactly 8 squares ---
    int rank = 7, file = 0;
    for (char c : board_str) {
        if (c == '/') {
            if (file != 8 || rank == 0) return false;
            --rank; file = 0;
        } else if (c >= '1' && c <= '8') {
            file += c - '0';
            if (file > 8) return false;
        } else {
            Piece p = NO_PIECE;
            switch (c) {
                case 'P': p = W_PAWN; break;
                case 'N': p = W_KNIGHT; break;
                case 'B': p = W_BISHOP; break;
                case 'R': p = W_ROOK; break;
                case 'Q': p = W_QUEEN; break;
                case 'K': p = W_KING; break;
                case 'p': p = B_PAWN; break;
                case 'n': p = B_KNIGHT; break;
                case 'b': p = B_BISHOP; break;
                case 'r': p = B_ROOK; break;
                case 'q': p = B_QUEEN; break;
                case 'k': p = B_KING; break;
                default: return false;
            }
            if (file > 7) return false;
            put_piece(p, make_square(file, rank));
            ++file;
        }
    }
    if (rank != 0 || file != 8) return false;
    if (BB::popcount(pieces(WHITE, KING)) != 1 || BB::popcount(pieces(BLACK, KING)) != 1) return false;
    if (bb_[PAWN] & (BB::RANK_1 | BB::RANK_8)) return false;
    if (BB::popcount(occ_[WHITE]) > 16 || BB::popcount(occ_[BLACK]) > 16) return false;

    if (stm_str == "w") stm_ = WHITE;
    else if (stm_str == "b") stm_ = BLACK;
    else return false;

    // --- castling: keep only rights that the piece placement supports ---
    st_->castling_rights = 0;
    for (char c : castle_str) {
        switch (c) {
            case 'K': if (board_[E1] == W_KING && board_[H1] == W_ROOK) st_->castling_rights |= WHITE_OO;  break;
            case 'Q': if (board_[E1] == W_KING && board_[A1] == W_ROOK) st_->castling_rights |= WHITE_OOO; break;
            case 'k': if (board_[E8] == B_KING && board_[H8] == B_ROOK) st_->castling_rights |= BLACK_OO;  break;
            case 'q': if (board_[E8] == B_KING && board_[A8] == B_ROOK) st_->castling_rights |= BLACK_OOO; break;
            default: break;
        }
    }

    // --- en passant: keep only if a capture is actually pseudo-legal, so the
    // hash of a FEN-loaded position equals the hash reached by playing moves
    // (make_move applies the same rule). ---
    st_->ep_sq = NO_SQ;
    if (ep_str.size() == 2 && ep_str[0] >= 'a' && ep_str[0] <= 'h'
        && (ep_str[1] == '3' || ep_str[1] == '6')) {
        Square ep = make_square(ep_str[0] - 'a', ep_str[1] - '1');
        Color us = stm_, them = ~us;
        int ep_rank = (us == WHITE) ? 5 : 2;
        if (rank_of(ep) == ep_rank) {
            Square pushed = Square(int(ep) + (us == WHITE ? -8 : 8));   // the pawn that just double-pushed
            Square origin = Square(int(ep) + (us == WHITE ? 8 : -8));   // where it came from
            if (board_[pushed] == make_piece(them, PAWN)
                && board_[ep] == NO_PIECE && board_[origin] == NO_PIECE
                && (BB::pawn_attacks(them, ep) & pieces(us, PAWN)))
                st_->ep_sq = ep;
        }
    }

    st_->halfmove_clock = halfmove;
    game_ply_ = (fullmove - 1) * 2 + (stm_ == BLACK ? 1 : 0);
    st_->captured = NO_PIECE;
    st_->repetition = 0;
    st_->plies_from_null = 0;
    st_->previous = nullptr;

    // Compute zobrist
    U64 z = 0, pz = 0;
    for (int s = 0; s < 64; ++s) {
        if (board_[s] != NO_PIECE) {
            z ^= z_psq[board_[s]][s];
            if (type_of(board_[s]) == PAWN) pz ^= z_psq[board_[s]][s];
        }
    }
    z ^= z_castle[st_->castling_rights];
    if (st_->ep_sq != NO_SQ) z ^= z_ep[file_of(st_->ep_sq)];
    if (stm_ == BLACK) z ^= z_stm;
    st_->zobrist = z;
    st_->pawn_zobrist = pz;

    update_check_info();

    // The side that just moved must not have left its own king en prise.
    if (attackers_to(king_sq(~stm_)) & pieces(stm_)) return false;
    if (BB::popcount(st_->checkers) > 2) return false;
    return true;
}

std::string Position::fen() const {
    std::ostringstream os;
    for (int r = 7; r >= 0; --r) {
        int empty = 0;
        for (int f = 0; f < 8; ++f) {
            Piece p = board_[make_square(f, r)];
            if (p == NO_PIECE) ++empty;
            else {
                if (empty) { os << empty; empty = 0; }
                static const char* PCHARS = " PNBRQK  pnbrqk";
                os << PCHARS[p];
            }
        }
        if (empty) os << empty;
        if (r) os << '/';
    }
    os << ' ' << (stm_ == WHITE ? 'w' : 'b') << ' ';
    int cr = st_->castling_rights;
    if (cr == 0) os << '-';
    else {
        if (cr & WHITE_OO)  os << 'K';
        if (cr & WHITE_OOO) os << 'Q';
        if (cr & BLACK_OO)  os << 'k';
        if (cr & BLACK_OOO) os << 'q';
    }
    os << ' ';
    if (st_->ep_sq == NO_SQ) os << '-';
    else { os << char('a' + file_of(st_->ep_sq)) << char('1' + rank_of(st_->ep_sq)); }
    os << ' ' << st_->halfmove_clock << ' ' << (game_ply_ / 2 + 1);
    return os.str();
}

// All pieces of any color that attack square s, given occupancy occ.
U64 Position::attackers_to(Square s, U64 occ) const {
    return (BB::pawn_attacks(BLACK, s) & pieces(WHITE, PAWN))
         | (BB::pawn_attacks(WHITE, s) & pieces(BLACK, PAWN))
         | (BB::knight_attacks(s) & pieces(KNIGHT))
         | (BB::bishop_attacks(s, occ) & (pieces(BISHOP) | pieces(QUEEN)))
         | (BB::rook_attacks(s, occ)   & (pieces(ROOK)   | pieces(QUEEN)))
         | (BB::king_attacks(s) & pieces(KING));
}

void Position::update_check_info() {
    Square ksq[2] = { king_sq(WHITE), king_sq(BLACK) };
    st_->checkers = attackers_to(ksq[stm_]) & pieces(~stm_);

    // Pinners/blockers for each color
    for (int c = 0; c < 2; ++c) {
        Color us = Color(c), them = ~us;
        Square king = ksq[us];
        U64 blockers = 0, pinners = 0;
        // Enemy sliders that "see" the king through possibly one of our pieces
        U64 sliders = ((BB::rook_attacks(king, 0)   & (pieces(them, ROOK)   | pieces(them, QUEEN)))
                     | (BB::bishop_attacks(king, 0) & (pieces(them, BISHOP) | pieces(them, QUEEN))));
        while (sliders) {
            Square sq = BB::pop_lsb(sliders);
            U64 between = BB::BETWEEN_BB[king][sq] & pieces();
            if (BB::popcount(between) == 1) {
                blockers |= between;
                if (between & pieces(us)) pinners |= BB::sq_bb(sq);
            }
        }
        st_->blockers[us] = blockers;
        st_->pinners[us]  = pinners;
    }
}

void Position::make_move(Move m, StateInfo& new_st) {
    // Copy the small "inherited" part only; the accumulator is recomputed lazily.
    std::memcpy(static_cast<void*>(&new_st), static_cast<const void*>(st_), offsetof(StateInfo, dirty_count));
    new_st.dirty_count = 0;
    new_st.acc_valid = false;
    new_st.previous = st_;
    new_st.move = m;
    st_ = &new_st;
    ++game_ply_;
    ++st_->halfmove_clock;

    Square from = from_sq(m), to = to_sq(m);
    int flag = move_flag(m);
    Color us = stm_, them = ~us;
    Piece moving = board_[from];
    PieceType pt = type_of(moving);
    Piece captured = NO_PIECE;
    U64 z = st_->previous->zobrist;
    U64 pz = st_->previous->pawn_zobrist;

    // Clear old ep from zobrist
    if (st_->previous->ep_sq != NO_SQ) z ^= z_ep[file_of(st_->previous->ep_sq)];
    st_->ep_sq = NO_SQ;
    z ^= z_stm;
    // Clear old castling, will XOR new at end
    z ^= z_castle[st_->castling_rights];

    if (flag == 3) {  // castling
        // Move king and rook
        Square rook_from, rook_to;
        if (to == G1) { rook_from = H1; rook_to = F1; }
        else if (to == C1) { rook_from = A1; rook_to = D1; }
        else if (to == G8) { rook_from = H8; rook_to = F8; }
        else { rook_from = A8; rook_to = D8; }
        move_piece(from, to);
        move_piece(rook_from, rook_to);
        z ^= z_psq[moving][from] ^ z_psq[moving][to];
        Piece rook = make_piece(us, ROOK);
        st_->dirty[st_->dirty_count++] = {moving, from, to};
        st_->dirty[st_->dirty_count++] = {rook, rook_from, rook_to};
        z ^= z_psq[rook][rook_from] ^ z_psq[rook][rook_to];
        st_->captured = NO_PIECE;
    } else {
        // Determine captured (en passant: captured pawn is on a different square)
        if (flag == 2) {  // en passant
            Square cap_sq = make_square(file_of(to), rank_of(from));
            captured = board_[cap_sq];
            remove_piece(cap_sq);
            z  ^= z_psq[captured][cap_sq];
            pz ^= z_psq[captured][cap_sq];
            st_->dirty[st_->dirty_count++] = {captured, cap_sq, NO_SQ};
        } else if (board_[to] != NO_PIECE) {
            captured = board_[to];
            remove_piece(to);
            z ^= z_psq[captured][to];
            if (type_of(captured) == PAWN) pz ^= z_psq[captured][to];
            st_->halfmove_clock = 0;
            st_->dirty[st_->dirty_count++] = {captured, to, NO_SQ};
        }

        // Move the piece
        if (flag == 1) {  // promotion
            remove_piece(from);
            z ^= z_psq[moving][from];
            pz ^= z_psq[moving][from];  // pawn leaves
            Piece promoted = make_piece(us, promo_type(m));
            put_piece(promoted, to);
            z ^= z_psq[promoted][to];
            st_->dirty[st_->dirty_count++] = {moving, from, NO_SQ};
            st_->dirty[st_->dirty_count++] = {promoted, NO_SQ, to};
        } else {
            move_piece(from, to);
            z ^= z_psq[moving][from] ^ z_psq[moving][to];
            if (pt == PAWN) pz ^= z_psq[moving][from] ^ z_psq[moving][to];
            st_->dirty[st_->dirty_count++] = {moving, from, to};
        }

        // Reset clock on pawn move
        if (pt == PAWN) {
            st_->halfmove_clock = 0;
            // Double push -> set ep square
            if (std::abs(int(to) - int(from)) == 16) {
                Square epsq = Square((from + to) / 2);
                // Only set ep if an enemy pawn could actually capture
                if (BB::pawn_attacks(us, epsq) & pieces(them, PAWN)) {
                    st_->ep_sq = epsq;
                    z ^= z_ep[file_of(epsq)];
                }
            }
        }
        st_->captured = captured;
    }

    // Update castling rights
    int new_cr = st_->castling_rights & CASTLE_RIGHT_MASK[from] & CASTLE_RIGHT_MASK[to];
    st_->castling_rights = new_cr;
    z ^= z_castle[new_cr];

    st_->zobrist = z;
    st_->pawn_zobrist = pz;
    TT::prefetch(z);

    stm_ = them;
    update_check_info();

    // Repetition detection. Walk back two plies at a time, but never across a
    // null move or an irreversible move.
    ++st_->plies_from_null;
    st_->repetition = 0;
    int dist = std::min(st_->halfmove_clock, st_->plies_from_null);
    if (dist >= 4) {
        StateInfo* p = st_->previous->previous;
        for (int i = 4; i <= dist; i += 2) {
            p = p->previous->previous;
            if (p->zobrist == st_->zobrist) {
                st_->repetition = p->repetition ? -i : i;
                break;
            }
        }
    }
}

void Position::unmake_move(Move m) {
    stm_ = ~stm_;
    Square from = from_sq(m), to = to_sq(m);
    int flag = move_flag(m);
    Color us = stm_;

    if (flag == 3) {  // castling
        Square rook_from, rook_to;
        if (to == G1) { rook_from = H1; rook_to = F1; }
        else if (to == C1) { rook_from = A1; rook_to = D1; }
        else if (to == G8) { rook_from = H8; rook_to = F8; }
        else { rook_from = A8; rook_to = D8; }
        move_piece(to, from);
        move_piece(rook_to, rook_from);
    } else if (flag == 1) {  // promotion
        remove_piece(to);
        put_piece(make_piece(us, PAWN), from);
        if (st_->captured != NO_PIECE) put_piece(st_->captured, to);
    } else if (flag == 2) {  // en passant
        move_piece(to, from);
        Square cap_sq = make_square(file_of(to), rank_of(from));
        put_piece(st_->captured, cap_sq);
    } else {
        move_piece(to, from);
        if (st_->captured != NO_PIECE) put_piece(st_->captured, to);
    }

    st_ = st_->previous;
    --game_ply_;
}

void Position::make_null(StateInfo& new_st) {
    std::memcpy(static_cast<void*>(&new_st), static_cast<const void*>(st_), offsetof(StateInfo, dirty_count));
    new_st.dirty_count = 0;       // no piece moved: the accumulator is the parent's
    new_st.acc_valid = false;
    new_st.previous = st_;
    new_st.move = MOVE_NULL;
    st_ = &new_st;
    ++game_ply_;
    ++st_->halfmove_clock;

    U64 z = st_->previous->zobrist;
    if (st_->previous->ep_sq != NO_SQ) z ^= z_ep[file_of(st_->previous->ep_sq)];
    z ^= z_stm;
    st_->zobrist = z;
    st_->ep_sq = NO_SQ;
    st_->captured = NO_PIECE;
    st_->repetition = 0;
    st_->plies_from_null = 0;

    stm_ = ~stm_;
    update_check_info();
}

void Position::unmake_null() {
    st_ = st_->previous;
    --game_ply_;
    stm_ = ~stm_;
}

bool Position::is_legal(Move m) const {
    Color us = stm_, them = ~us;
    Square from = from_sq(m), to = to_sq(m);
    int flag = move_flag(m);
    Square ksq = king_sq(us);

    if (flag == 3) {
        // Castling: verify squares king passes through aren't attacked.
        // (Empty-path and not-in-check were already gated by movegen.)
        int right = (us == WHITE) ? (to == G1 ? WHITE_OO : WHITE_OOO)
                                  : (to == G8 ? BLACK_OO : BLACK_OOO);
        U64 path = CASTLE_ATTACK[right];
        while (path) {
            Square s = BB::pop_lsb(path);
            if (attackers_to(s) & pieces(them)) return false;
        }
        return true;
    }

    if (flag == 2) {  // en passant: needs full check (the captured pawn vacates a square)
        Square cap_sq = make_square(file_of(to), rank_of(from));
        U64 occ = (pieces() ^ BB::sq_bb(from) ^ BB::sq_bb(cap_sq)) | BB::sq_bb(to);
        return !(BB::rook_attacks(ksq, occ)   & (pieces(them, ROOK)   | pieces(them, QUEEN)))
            && !(BB::bishop_attacks(ksq, occ) & (pieces(them, BISHOP) | pieces(them, QUEEN)));
    }

    if (type_of(board_[from]) == KING) {
        // King move: dest must not be attacked, ignoring the moving king itself
        U64 occ = pieces() ^ BB::sq_bb(from);
        return !(attackers_to(to, occ) & pieces(them));
    }

    // Non-king move: handle check first
    U64 checkers = st_->checkers;
    if (checkers) {
        // Double check -> only king moves are legal
        if (BB::popcount(checkers) >= 2) return false;
        // Single check: must capture checker or block (if slider)
        Square csq = BB::lsb(checkers);
        U64 target = BB::sq_bb(csq) | BB::BETWEEN_BB[ksq][csq];
        if (!(target & BB::sq_bb(to))) return false;
    }

    // Pin check
    if (!(st_->blockers[us] & BB::sq_bb(from))) return true;
    return BB::LINE_BB[from][ksq] & BB::sq_bb(to);
}

// True iff m is one of the moves generate<GEN_ALL> would produce here. Used to
// validate moves that come from outside the generator (transposition table,
// killers, countermoves) before they are tried without generating anything.
// Any 16-bit pattern is a valid argument.
bool Position::is_pseudo_legal(Move m) const {
    Color us = stm_, them = ~us;
    Square from = from_sq(m), to = to_sq(m);
    int flag = move_flag(m);
    Piece pc = board_[from];
    if (pc == NO_PIECE || color_of(pc) != us) return false;
    U64 to_bb = BB::sq_bb(to);
    if (occ_[us] & to_bb) return false;
    PieceType pt = type_of(pc);
    // Promotion-piece bits are only meaningful (and only ever set) for promotions.
    if (flag != 1 && ((m >> 12) & 3) != 0) return false;

    if (flag == 3) {
        if (pt != KING || in_check()) return false;
        int right;
        if (us == WHITE) {
            if (from != E1) return false;
            if (to == G1) right = WHITE_OO; else if (to == C1) right = WHITE_OOO; else return false;
        } else {
            if (from != E8) return false;
            if (to == G8) right = BLACK_OO; else if (to == C8) right = BLACK_OOO; else return false;
        }
        return (st_->castling_rights & right) && !(pieces() & CASTLE_PATH[right]);
    }

    if (pt == PAWN) {
        int up = (us == WHITE) ? 8 : -8;
        int rel_rank_from = (us == WHITE) ? rank_of(from) : 7 - rank_of(from);
        bool to_last = (us == WHITE) ? rank_of(to) == 7 : rank_of(to) == 0;
        if (flag == 2)
            return to == st_->ep_sq && (BB::pawn_attacks(us, from) & to_bb);
        if ((flag == 1) != to_last) return false;
        if (BB::pawn_attacks(us, from) & to_bb)
            return (occ_[them] & to_bb) != 0;                    // capture
        if (int(to) == int(from) + up)
            return !(pieces() & to_bb);                           // single push
        if (int(to) == int(from) + 2 * up && rel_rank_from == 1)
            return !(pieces() & (to_bb | BB::sq_bb(Square(int(from) + up))));   // double push
        return false;
    }

    if (flag != 0) return false;
    if (pt == KING) return (BB::king_attacks(from) & to_bb) != 0;
    return (BB::attacks_of(pt, from, pieces()) & to_bb) != 0;
}

bool Position::is_capture(Move m) const {
    return is_ep(m) || (board_[to_sq(m)] != NO_PIECE);
}
bool Position::is_capture_or_promo(Move m) const {
    return is_capture(m) || is_promo(m);
}

bool Position::gives_check(Move m) const {
    // Cheaper than make/unmake. Used for ordering, extensions and pruning gates.
    Color us = stm_, them = ~us;
    Square ksq = king_sq(them);
    U64 king_bb = BB::sq_bb(ksq);
    Square from = from_sq(m), to = to_sq(m);
    U64 to_bb = BB::sq_bb(to);

    if (is_castle(m)) {
        // Only the rook can give check; it lands next to the king's destination.
        Square rook_from = to > from ? Square(from + 3) : Square(from - 4);
        Square rook_to   = to > from ? Square(from + 1) : Square(from - 1);
        U64 occ = (pieces() ^ BB::sq_bb(from) ^ BB::sq_bb(rook_from)) | to_bb | BB::sq_bb(rook_to);
        return (BB::rook_attacks(rook_to, occ) & king_bb) != 0;
    }

    PieceType pt = type_of(board_[from]);
    if (is_promo(m)) pt = promo_type(m);

    // Direct check
    if (pt == PAWN   && (BB::pawn_attacks(us, to) & king_bb)) return true;
    if (pt == KNIGHT && (BB::knight_attacks(to) & king_bb)) return true;
    if (pt == BISHOP || pt == QUEEN) {
        U64 occ = (pieces() ^ BB::sq_bb(from)) | to_bb;
        if (BB::bishop_attacks(to, occ) & king_bb) return true;
    }
    if (pt == ROOK || pt == QUEEN) {
        U64 occ = (pieces() ^ BB::sq_bb(from)) | to_bb;
        if (BB::rook_attacks(to, occ) & king_bb) return true;
    }

    // Discovered check: from-square blocks an attack on enemy king
    if ((st_->blockers[them] & BB::sq_bb(from)) && !(BB::LINE_BB[from][ksq] & to_bb))
        return true;

    if (is_ep(m)) {
        // The captured pawn leaves the board too, which can open a rank or a
        // diagonal onto the enemy king that neither test above sees.
        Square cap_sq = make_square(file_of(to), rank_of(from));
        U64 occ = (pieces() ^ BB::sq_bb(from) ^ BB::sq_bb(cap_sq)) | to_bb;
        return (BB::rook_attacks(ksq, occ)   & (pieces(us, ROOK)   | pieces(us, QUEEN)))
            || (BB::bishop_attacks(ksq, occ) & (pieces(us, BISHOP) | pieces(us, QUEEN)));
    }

    return false;
}

bool Position::insufficient_material() const {
    // KvK, KBvK, KNvK, KBvKB (same color bishops). Anything with pawn/rook/queen = sufficient.
    if (bb_[PAWN] || bb_[ROOK] || bb_[QUEEN]) return false;
    int wn = piece_count(WHITE, KNIGHT), bn = piece_count(BLACK, KNIGHT);
    int wb = piece_count(WHITE, BISHOP), bb = piece_count(BLACK, BISHOP);
    int w_minor = wn + wb, b_minor = bn + bb;
    if (w_minor == 0 && b_minor == 0) return true;       // KvK
    if (w_minor == 1 && b_minor == 0) return true;       // KBvK or KNvK
    if (w_minor == 0 && b_minor == 1) return true;
    if (w_minor == 1 && b_minor == 1 && wb == 1 && bb == 1) {
        // Same-color bishops
        U64 wb_bb = pieces(WHITE, BISHOP);
        U64 bb_bb = pieces(BLACK, BISHOP);
        bool w_light = (BB::lsb(wb_bb) + rank_of(BB::lsb(wb_bb))) & 1;
        bool b_light = (BB::lsb(bb_bb) + rank_of(BB::lsb(bb_bb))) & 1;
        return w_light == b_light;
    }
    return false;
}

bool Position::has_legal_move() const {
    MoveList list;
    generate<GEN_ALL>(*this, list);
    for (int i = 0; i < list.size(); ++i)
        if (is_legal(list[i])) return true;
    return false;
}

bool Position::is_draw(int ply) const {
    // 50-move rule: checkmate delivered by the 100th half-move takes precedence.
    if (st_->halfmove_clock >= 100 && (!st_->checkers || has_legal_move())) return true;
    // Repetition: a repeat of a position inside the search tree (distance < ply)
    // is scored as a draw immediately; a position that occurred before the root
    // has to repeat twice (true threefold).
    if (st_->repetition && st_->repetition < ply) return true;
    if (insufficient_material()) return true;
    return false;
}

// SEE: returns true iff the static exchange on to_sq(m), started by m, nets the
// side to move at least `threshold` centipawns. Handles en passant (the pawn
// is captured off the destination square) and promotions (the pawn gains the
// promoted piece's value and is then worth that much to recapture).
bool Position::see_ge(Move m, int threshold) const {
    if (is_castle(m)) return 0 >= threshold;

    Square from = from_sq(m), to = to_sq(m);
    static const int SEE_VAL[7] = {0, 100, 320, 330, 500, 900, 10000};

    // Occupancy after the move, with the destination square itself left out
    // (attacks *to* a square do not depend on what stands on it).
    U64 occ = pieces() ^ BB::sq_bb(from) ^ BB::sq_bb(to);
    PieceType moving = type_of(board_[from]);
    int gain = SEE_VAL[type_of(board_[to])];
    if (is_ep(m)) {
        gain = SEE_VAL[PAWN];
        occ = pieces() ^ BB::sq_bb(from) ^ BB::sq_bb(make_square(file_of(to), rank_of(from)));
    } else if (is_promo(m)) {
        moving = promo_type(m);
        gain += SEE_VAL[moving] - SEE_VAL[PAWN];
    }

    int swap = gain - threshold;
    if (swap < 0) return false;
    swap = SEE_VAL[moving] - swap;
    if (swap <= 0) return true;

    U64 attackers = attackers_to(to, occ) & occ;
    Color stm = ~color_of(board_[from]);
    int res = 1;

    while (true) {
        U64 our = attackers & pieces(stm);
        if (!our) break;

        // Pick least valuable attacker
        Square attacker_sq = NO_SQ;
        PieceType pt = PAWN;
        for (; pt <= KING; pt = PieceType(pt + 1)) {
            U64 b = our & pieces(stm, pt);
            if (b) { attacker_sq = BB::lsb(b); break; }
        }

        res ^= 1;
        // The king may only recapture if nothing attacks the square afterwards.
        if (pt == KING) return ((attackers & pieces(~stm)) ? res ^ 1 : res) != 0;

        occ ^= BB::sq_bb(attacker_sq);
        // Update attackers (x-ray reveals)
        if (pt == PAWN || pt == BISHOP || pt == QUEEN)
            attackers |= BB::bishop_attacks(to, occ) & (pieces(BISHOP) | pieces(QUEEN));
        if (pt == ROOK || pt == QUEEN)
            attackers |= BB::rook_attacks(to, occ) & (pieces(ROOK) | pieces(QUEEN));
        attackers &= occ;

        swap = SEE_VAL[pt] - swap;
        if (swap < res) break;
        stm = ~stm;
    }
    return res != 0;
}

int Position::see(Move m) const {
    // Bisection search over thresholds
    int lo = -10000, hi = 10000;
    while (lo < hi) {
        int mid = (lo + hi + 1) / 2;
        if (see_ge(m, mid)) lo = mid;
        else hi = mid - 1;
    }
    return lo;
}

std::string Position::ascii() const {
    std::ostringstream os;
    static const char* PCHARS = ".PNBRQK..pnbrqk.";
    for (int r = 7; r >= 0; --r) {
        os << (r + 1) << "  ";
        for (int f = 0; f < 8; ++f) {
            Piece p = board_[make_square(f, r)];
            os << PCHARS[p] << ' ';
        }
        os << "\n";
    }
    os << "   a b c d e f g h\n";
    os << "stm=" << (stm_ == WHITE ? 'w' : 'b') << " ep=" << int(st_->ep_sq)
       << " cr=" << st_->castling_rights << " hm=" << st_->halfmove_clock
       << " zob=" << std::hex << st_->zobrist << std::dec << "\n";
    return os.str();
}
