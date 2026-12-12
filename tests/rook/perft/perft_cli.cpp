// perft_cli - perft / divide / hashcheck driver for differential testing.
//   perft_cli <depth> "<fen>"            total node count (also checks make/unmake integrity at root)
//   perft_cli divide <depth> "<fen>"     "e2e4: 20" per root move, then "total: N"
//   perft_cli hashcheck <depth> "<fen>"  at every node: incremental zobrist/pawn zobrist == recomputed
//                                        from Position::set(fen()); after unmake FEN+zobrist restored.
// Exit status 1 and "FAIL ..." on stdout on any integrity failure.
#include "position.h"
#include "movegen.h"
#include <iostream>
#include <string>
#include <cstdlib>

static std::string uci(Move m) {
    std::string s;
    Square f = from_sq(m), t = to_sq(m);
    s += char('a' + file_of(f)); s += char('1' + rank_of(f));
    s += char('a' + file_of(t)); s += char('1' + rank_of(t));
    if (is_promo(m)) s += " nbrqk"[promo_type(m) - KNIGHT + 1];
    return s;
}

static U64 perft(Position& pos, int depth) {
    if (depth == 0) return 1;
    MoveList list;
    generate<GEN_ALL>(pos, list);
    U64 nodes = 0;
    StateInfo st;
    for (int i = 0; i < list.size(); ++i) {
        if (!pos.is_legal(list[i])) continue;
        if (depth == 1) { nodes++; continue; }
        pos.make_move(list[i], st);
        nodes += perft(pos, depth - 1);
        pos.unmake_move(list[i]);
    }
    return nodes;
}

static long g_fail = 0;
static void report(const char* what, const std::string& fen, Move m, const std::string& detail) {
    if (++g_fail <= 20)
        std::cout << "FAIL " << what << " fen=\"" << fen << "\" move=" << (m ? uci(m) : "-") << " " << detail << "\n";
}

static U64 hperft(Position& pos, int depth) {
    // node-level check: recomputed-from-FEN hashes equal incremental ones
    {
        std::string f = pos.fen();
        Position p2; StateInfo s2;
        p2.set(f, &s2);
        if (p2.zobrist() != pos.zobrist())
            report("zobrist-mismatch", f, MOVE_NONE, "incremental=" + std::to_string(pos.zobrist()) + " recomputed=" + std::to_string(p2.zobrist()));
        if (p2.pawn_zobrist() != pos.pawn_zobrist())
            report("pawn-zobrist-mismatch", f, MOVE_NONE, "");
        if (p2.checkers() != pos.checkers())
            report("checkers-mismatch", f, MOVE_NONE, "");
    }
    if (depth == 0) return 1;
    MoveList list;
    generate<GEN_ALL>(pos, list);
    U64 nodes = 0;
    StateInfo st;
    for (int i = 0; i < list.size(); ++i) {
        if (!pos.is_legal(list[i])) continue;
        std::string before = pos.fen(); U64 zb = pos.zobrist(), pb = pos.pawn_zobrist();
        pos.make_move(list[i], st);
        nodes += hperft(pos, depth - 1);
        pos.unmake_move(list[i]);
        if (pos.fen() != before || pos.zobrist() != zb || pos.pawn_zobrist() != pb)
            report("unmake-restore", before, list[i], "after=" + pos.fen());
    }
    return nodes;
}

int main(int argc, char** argv) {
    BB::init();
    Position::init_zobrist();
    init_castle_data();

    std::string mode = "perft";
    int ai = 1;
    if (argc >= 2 && (std::string(argv[1]) == "divide" || std::string(argv[1]) == "hashcheck")) { mode = argv[1]; ai = 2; }
    if (argc != ai + 2) { std::cerr << "usage: perft_cli [divide|hashcheck] <depth> \"<fen>\"\n"; return 2; }
    int depth = std::atoi(argv[ai]);
    std::string fen = argv[ai + 1];

    Position pos; StateInfo si;
    pos.set(fen, &si);
    std::string f0 = pos.fen(); U64 z0 = pos.zobrist();

    if (mode == "divide") {
        MoveList list; generate<GEN_ALL>(pos, list);
        U64 total = 0; StateInfo st;
        for (int i = 0; i < list.size(); ++i) {
            if (!pos.is_legal(list[i])) continue;
            U64 n = 1;
            if (depth > 1) { pos.make_move(list[i], st); n = perft(pos, depth - 1); pos.unmake_move(list[i]); }
            if (depth == 0) n = 1;
            std::cout << uci(list[i]) << ": " << n << "\n";
            total += n;
        }
        std::cout << "total: " << total << "\n";
    } else if (mode == "hashcheck") {
        U64 n = hperft(pos, depth);
        std::cout << n << "\n";
        if (g_fail) { std::cout << "FAIL hashcheck failures=" << g_fail << "\n"; return 1; }
        std::cout << "OK hashcheck\n";
        return 0;
    } else {
        std::cout << perft(pos, depth) << "\n";
    }
    if (pos.fen() != f0 || pos.zobrist() != z0) {
        std::cout << "FAIL integrity: before=" << f0 << " after=" << pos.fen() << "\n";
        return 1;
    }
    return 0;
}
