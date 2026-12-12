// Exhaustive check: Position::is_pseudo_legal(m) == (m is produced by generate<GEN_ALL>)
// for every 16-bit move encoding, over random-walk positions. Guards TT/killer/counter
// move validation (a false positive here corrupts the board).
#include "position.h"
#include "movegen.h"
#include "bitboard.h"
#include <cstdio>
#include <random>
#include <vector>
#include <string>
#include <set>
int main(int argc, char** argv) {
    BB::init(); Position::init_zobrist(); init_castle_data();
    int games = argc > 1 ? atoi(argv[1]) : 200;
    const char* starts[] = {
        "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1",
        "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1",
        "r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1",
        "rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8",
        "8/P1k5/8/8/8/8/1p3K2/8 w - - 0 1",
        "4k3/8/8/2pP4/8/8/8/4K3 w - c6 0 2",
    };
    std::mt19937_64 rng(4242);
    long positions = 0, fp = 0, fn = 0;
    std::vector<StateInfo> st(400);
    for (int g = 0; g < games; ++g) {
        Position pos; pos.set(starts[g % 7], &st[0]);
        int plies = rng() % 200;
        for (int p = 0; p < plies; ++p) {
            MoveList all; generate<GEN_ALL>(pos, all);
            std::set<int> gen; for (int i = 0; i < all.size(); ++i) gen.insert(int(all[i]));
            for (int m = 0; m < 65536; ++m) {
                bool pl = pos.is_pseudo_legal(Move(m));
                bool in = gen.count(m);
                if (pl && !in) { if (fp++ < 10) printf("FALSE+ %s move %d (%c%d->%c%d flag %d)\n", pos.fen().c_str(), m, 'a'+(m&63)%8, (m&63)/8+1, 'a'+((m>>6)&63)%8, ((m>>6)&63)/8+1, (m>>14)&3); }
                if (!pl && in) { if (fn++ < 10) printf("FALSE- %s move %d\n", pos.fen().c_str(), m); }
            }
            ++positions;
            std::vector<Move> legal;
            for (int i = 0; i < all.size(); ++i) if (pos.is_legal(all[i])) legal.push_back(all[i]);
            if (legal.empty()) break;
            pos.make_move(legal[rng() % legal.size()], st[p + 1]);
        }
    }
    printf("is_pseudo_legal exhaustive: %ld positions x 65536 encodings: %ld false positives, %ld false negatives\n", positions, fp, fn);
    return (fp || fn) ? 1 : 0;
}
