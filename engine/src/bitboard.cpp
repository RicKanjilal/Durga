// bitboard.cpp - attack tables and magic bitboard initialization
//
// Magic bitboards use a perfect hash from (square, occupancy) -> attack set.
// We use "plain magic": precomputed magic constants per square. To keep this
// self-contained and original we search for magics at startup using a small
// random walk. Total init: a few hundred ms once at engine start.
#include "bitboard.h"
#include <random>
#include <vector>
#include <cstring>
#include <sstream>

namespace BB {

U64 KING_ATTACKS[64];
U64 KNIGHT_ATTACKS[64];
U64 PAWN_ATTACKS[2][64];
U64 BETWEEN_BB[64][64];
U64 LINE_BB[64][64];
int DISTANCE[64][64];

Magic ROOK_MAGIC[64];
Magic BISHOP_MAGIC[64];

// Backing storage for sliding attack tables. Sized generously.
static U64 ROOK_TABLE[0x19000];     // 102400 entries
static U64 BISHOP_TABLE[0x1480];    // 5248 entries

static int sq_dist(Square a, Square b) {
    int df = std::abs(file_of(a) - file_of(b));
    int dr = std::abs(rank_of(a) - rank_of(b));
    return std::max(df, dr);
}

// Compute attacks "the slow way" by walking from a square along directions.
static U64 sliding_attacks(Square s, U64 occ, const int* dirs, int ndirs) {
    U64 attacks = 0;
    int sf = file_of(s), sr = rank_of(s);
    for (int i = 0; i < ndirs; ++i) {
        int df = dirs[2*i], dr = dirs[2*i+1];
        int f = sf + df, r = sr + dr;
        while (f >= 0 && f < 8 && r >= 0 && r < 8) {
            Square t = make_square(f, r);
            attacks |= sq_bb(t);
            if (occ & sq_bb(t)) break;
            f += df; r += dr;
        }
    }
    return attacks;
}

static U64 rook_slow(Square s, U64 occ) {
    static const int D[] = {0,1, 0,-1, 1,0, -1,0};
    return sliding_attacks(s, occ, D, 4);
}
static U64 bishop_slow(Square s, U64 occ) {
    static const int D[] = {1,1, 1,-1, -1,1, -1,-1};
    return sliding_attacks(s, occ, D, 4);
}

// Mask: squares whose occupancy affects the attack set. Excludes edges in the
// relevant direction (because pieces on the edge always block-or-not the same way).
static U64 rook_mask(Square s) {
    U64 mask = 0;
    int sf = file_of(s), sr = rank_of(s);
    for (int r = sr + 1; r < 7; ++r) mask |= sq_bb(make_square(sf, r));
    for (int r = sr - 1; r > 0; --r) mask |= sq_bb(make_square(sf, r));
    for (int f = sf + 1; f < 7; ++f) mask |= sq_bb(make_square(f, sr));
    for (int f = sf - 1; f > 0; --f) mask |= sq_bb(make_square(f, sr));
    return mask;
}
static U64 bishop_mask(Square s) {
    U64 mask = 0;
    int sf = file_of(s), sr = rank_of(s);
    for (int f = sf + 1, r = sr + 1; f < 7 && r < 7; ++f, ++r) mask |= sq_bb(make_square(f, r));
    for (int f = sf + 1, r = sr - 1; f < 7 && r > 0; ++f, --r) mask |= sq_bb(make_square(f, r));
    for (int f = sf - 1, r = sr + 1; f > 0 && r < 7; --f, ++r) mask |= sq_bb(make_square(f, r));
    for (int f = sf - 1, r = sr - 1; f > 0 && r > 0; --f, --r) mask |= sq_bb(make_square(f, r));
    return mask;
}

// Iterate all subsets of `mask` using the Carry-Rippler trick.
static U64 idx_to_occ(int idx, U64 mask) {
    U64 result = 0;
    int bits = popcount(mask);
    for (int i = 0; i < bits; ++i) {
        Square s = pop_lsb(mask);
        if (idx & (1 << i)) result |= sq_bb(s);
    }
    return result;
}

// Find a magic number for one square via random trial.
[[maybe_unused]] static U64 find_magic(Square s, int bits, bool is_rook, std::mt19937_64& rng) {
    U64 mask = is_rook ? rook_mask(s) : bishop_mask(s);
    int n = popcount(mask);
    int size = 1 << n;
    std::vector<U64> occ(size), ref(size);
    for (int i = 0; i < size; ++i) {
        occ[i] = idx_to_occ(i, mask);
        ref[i] = is_rook ? rook_slow(s, occ[i]) : bishop_slow(s, occ[i]);
    }
    std::vector<U64> used(size);
    for (int tries = 0; tries < 100000000; ++tries) {
        U64 magic = rng() & rng() & rng();    // sparse magics work best
        // Heuristic prune: top byte should have enough bits.
        if (popcount((mask * magic) & 0xFF00000000000000ULL) < 6) continue;
        std::fill(used.begin(), used.end(), 0ULL);
        bool ok = true;
        for (int i = 0; i < size; ++i) {
            int idx = int((occ[i] * magic) >> (64 - bits));
            if (used[idx] == 0)         used[idx] = ref[i];
            else if (used[idx] != ref[i]) { ok = false; break; }
        }
        if (ok) return magic;
    }
    return 0;
}

static void init_magics(bool is_rook, U64* table) {
    std::mt19937_64 rng(0xC0FFEEULL);
    Magic* magics = is_rook ? ROOK_MAGIC : BISHOP_MAGIC;
    U64* ptr = table;
    for (Square s = A1; s <= H8; s = Square(s + 1)) {
        U64 mask = is_rook ? rook_mask(s) : bishop_mask(s);
        int n = popcount(mask);
        int bits = n;  // shift = 64 - bits
        magics[s].mask = mask;
        magics[s].shift = 64 - bits;
        magics[s].attacks = ptr;
        int size = 1 << n;
#ifdef DURGA_USE_PEXT
        // PEXT indexing: subset number i of the mask *is* the table index.
        (void)rng;
        magics[s].magic = 0;
        for (int i = 0; i < size; ++i) {
            U64 occ = idx_to_occ(i, mask);
            ptr[i] = is_rook ? rook_slow(s, occ) : bishop_slow(s, occ);
        }
#else
        U64 magic = find_magic(s, bits, is_rook, rng);
        magics[s].magic = magic;
        for (int i = 0; i < size; ++i) {
            U64 occ = idx_to_occ(i, mask);
            U64 atk = is_rook ? rook_slow(s, occ) : bishop_slow(s, occ);
            int idx = int((occ * magic) >> (64 - bits));
            ptr[idx] = atk;
        }
#endif
        ptr += size;
    }
}

void init() {
    // King attacks
    for (Square s = A1; s <= H8; s = Square(s + 1)) {
        U64 b = sq_bb(s);
        U64 atk = shift<NORTH>(b) | shift<SOUTH>(b) | shift<EAST>(b) | shift<WEST>(b)
                | shift<NE>(b) | shift<NW>(b) | shift<SE>(b) | shift<SW>(b);
        KING_ATTACKS[s] = atk;
    }

    // Knight attacks (L-shapes)
    for (Square s = A1; s <= H8; s = Square(s + 1)) {
        U64 b = sq_bb(s);
        U64 atk = 0;
        atk |= (b & NOT_FILE_H) << 17;
        atk |= (b & NOT_FILE_GH) << 10;
        atk |= (b & NOT_FILE_GH) >> 6;
        atk |= (b & NOT_FILE_H)  >> 15;
        atk |= (b & NOT_FILE_A) << 15;
        atk |= (b & NOT_FILE_AB) << 6;
        atk |= (b & NOT_FILE_AB) >> 10;
        atk |= (b & NOT_FILE_A) >> 17;
        KNIGHT_ATTACKS[s] = atk;
    }

    // Pawn attacks: white attacks NE/NW; black attacks SE/SW.
    for (Square s = A1; s <= H8; s = Square(s + 1)) {
        U64 b = sq_bb(s);
        PAWN_ATTACKS[WHITE][s] = shift<NE>(b) | shift<NW>(b);
        PAWN_ATTACKS[BLACK][s] = shift<SE>(b) | shift<SW>(b);
    }

    // Distance
    for (int a = 0; a < 64; ++a)
        for (int b = 0; b < 64; ++b)
            DISTANCE[a][b] = sq_dist(Square(a), Square(b));

    // Magic init (must come before LINE/BETWEEN which use queen_attacks)
    init_magics(true,  ROOK_TABLE);
    init_magics(false, BISHOP_TABLE);

    // LINE_BB and BETWEEN_BB
    std::memset(LINE_BB, 0, sizeof(LINE_BB));
    std::memset(BETWEEN_BB, 0, sizeof(BETWEEN_BB));
    for (int a = 0; a < 64; ++a) {
        for (int b = 0; b < 64; ++b) {
            if (a == b) continue;
            Square sa = Square(a), sb = Square(b);
            // Check rook line
            if (rook_attacks(sa, 0) & sq_bb(sb)) {
                LINE_BB[a][b] = (rook_attacks(sa, 0) & rook_attacks(sb, 0)) | sq_bb(sa) | sq_bb(sb);
                BETWEEN_BB[a][b] = rook_attacks(sa, sq_bb(sb)) & rook_attacks(sb, sq_bb(sa));
            }
            // Check bishop line
            else if (bishop_attacks(sa, 0) & sq_bb(sb)) {
                LINE_BB[a][b] = (bishop_attacks(sa, 0) & bishop_attacks(sb, 0)) | sq_bb(sa) | sq_bb(sb);
                BETWEEN_BB[a][b] = bishop_attacks(sa, sq_bb(sb)) & bishop_attacks(sb, sq_bb(sa));
            }
        }
    }
}

std::string pretty(U64 b) {
    std::ostringstream os;
    for (int r = 7; r >= 0; --r) {
        os << (r + 1) << "  ";
        for (int f = 0; f < 8; ++f) {
            os << ((b >> make_square(f, r)) & 1 ? "X " : ". ");
        }
        os << "\n";
    }
    os << "   a b c d e f g h\n";
    return os.str();
}

} // namespace BB
