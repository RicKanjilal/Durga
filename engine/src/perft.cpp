// perft.cpp - movegen correctness test against known node counts
#include "position.h"
#include "movegen.h"
#include <iostream>
#include <chrono>

U64 perft(Position& pos, int depth) {
    if (depth == 0) return 1;
    MoveList list;
    generate<GEN_ALL>(pos, list);
    U64 nodes = 0;
    StateInfo st;
    for (int i = 0; i < list.size(); ++i) {
        if (!pos.is_legal(list[i])) continue;
        if (depth == 1) { nodes += 1; continue; }
        pos.make_move(list[i], st);
        nodes += perft(pos, depth - 1);
        pos.unmake_move(list[i]);
    }
    return nodes;
}

struct PerftCase {
    const char* fen;
    int depth;
    U64 expected;
    const char* name;
};

int main() {
    BB::init();
    Position::init_zobrist();
    init_castle_data();

    PerftCase tests[] = {
        {"rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", 5, 4865609, "startpos d5"},
        {"r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1", 4, 4085603, "kiwipete d4"},
        {"8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1", 5, 674624, "position3 d5"},
        {"r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1", 4, 422333, "position4 d4"},
        {"rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8", 4, 2103487, "position5 d4"},
        {"r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10", 4, 3894594, "position6 d4"},
    };

    int total_fail = 0;
    for (auto& t : tests) {
        Position pos;
        StateInfo si;
        pos.set(t.fen, &si);
        auto t0 = std::chrono::steady_clock::now();
        U64 n = perft(pos, t.depth);
        auto t1 = std::chrono::steady_clock::now();
        double ms = std::chrono::duration<double, std::milli>(t1 - t0).count();
        bool ok = (n == t.expected);
        std::cout << (ok ? "PASS  " : "FAIL  ")
                  << t.name << " depth " << t.depth
                  << "  got " << n << "  expected " << t.expected
                  << "  " << int(ms) << "ms"
                  << "  " << int(n / (ms / 1000.0) / 1e6) << " Mnps\n";
        if (!ok) ++total_fail;
    }
    return total_fail ? 1 : 0;
}
