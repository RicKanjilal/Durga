// Review harness: eval symmetry, gives_check, is_legal, see_ge, zobrist, fen round trip.
#include "position.h"
#include "movegen.h"
#include "eval.h"
#include <iostream>
#include <sstream>
#include <vector>
#include <random>
#include <set>
#include <map>
#include <algorithm>
#include <cstdlib>

static const char* FENS[] = {
 "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
 "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1",
 "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1",
 "r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1",
 "rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8",
 "r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10",
 "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3",
 "r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQ1RK1 b kq - 5 5",
 "rnbqkb1r/pp2pppp/3p1n2/8/3NP3/8/PPP2PPP/RNBQKB1R w KQkq - 1 5",
 "r2q1rk1/ppp2ppp/2np1n2/2b1p1B1/2B1P1b1/2NP1N2/PPP2PPP/R2Q1RK1 w - - 0 8",
 "2r3k1/pp3ppp/2n5/3p4/3P4/2N5/PP3PPP/2R3K1 w - - 0 25",
 "8/8/4k3/8/2p5/8/B2K4/8 w - - 0 1",
 "8/5k2/8/3P4/8/8/5K2/8 w - - 0 1",
 "8/8/8/4k3/8/8/4K3/4Q3 w - - 0 1",
 "6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1",
 "r1b2rk1/2q1bppp/p2p1n2/np2p3/3PP3/5N1P/PPBN1PP1/R1BQR1K1 w - - 0 13",
 "8/1p3pk1/p1p3p1/3P4/2P2P2/1P4P1/P6K/8 b - - 0 35",
 "4r1k1/1pq2ppp/p7/2p5/2P1n3/1P2B2P/P1Q2PP1/3R2K1 w - - 0 24",
 "rnbqkbnr/ppp1pppp/8/3pP3/8/8/PPPP1PPP/RNBQKBNR b KQkq - 0 2",
 "rnbqkbnr/pp1ppppp/8/2pP4/8/8/PPP1PPPP/RNBQKBNR w KQkq c6 0 3",
 "8/8/3k4/3p4/4P3/3K4/8/8 w - - 0 1",
 "8/P7/8/8/8/8/k6K/8 w - - 0 1",
 "1k6/8/8/8/8/8/p7/7K b - - 0 1",
 "3r2k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1",
 "r1bq1rk1/pp2ppbp/2np1np1/8/3NP3/2N1BP2/PPPQ2PP/R3KB1R w KQ - 3 9",
 "2kr3r/ppp2ppp/2n5/2b1p3/4P1b1/2NP1N2/PPP2PPP/R1B1K2R w KQ - 0 10",
 "8/8/1k6/8/8/8/6K1/2b2B2 w - - 0 1",
 "8/8/1k6/8/8/8/6K1/1b3B2 w - - 0 1",
 "4k3/8/8/8/8/8/8/4K2R w K - 0 1",
 "4k3/8/8/8/8/8/8/R3K3 w Q - 0 1",
 "r3k3/8/8/8/8/8/8/4K3 b q - 0 1",
 "5k2/8/8/8/8/8/8/4K2R w K - 0 1",
 "3k4/8/8/8/8/8/8/R3K3 w Q - 0 1",
 "8/8/8/1k1pP2R/8/8/8/4K3 w - d6 0 1",
 "8/8/8/K2pP2r/8/8/8/4k3 w - d6 0 1",
 "8/8/2k5/3pP3/8/8/8/B3K3 w - d6 0 1",
 "1n2k3/P7/8/8/8/8/8/4K3 w - - 0 1",
 "4k3/P7/8/8/8/8/8/4K3 w - - 0 1",
 "4k3/1P6/8/8/8/8/8/4K3 w - - 0 1",
 "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1",
 "8/2k5/8/8/3Pp3/8/8/4K2B b - d3 0 1",
 "6k1/8/8/8/8/8/1q6/K7 w - - 0 1",
 "rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3",
 "8/8/8/8/8/5k2/6q1/7K w - - 0 1",
 "2rq1rk1/pb1nbppp/1p2pn2/2pp4/2PP4/1P2PN2/PB1NBPPP/2RQ1RK1 w - - 0 11",
 "r1bqkb1r/pppp1Qpp/2n2n2/4p3/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 0 4",
 "8/3k4/3p4/p1pPp1p1/P1P1P1P1/8/3K4/8 w - - 0 1",
 "8/8/8/8/5R2/2pk4/5K2/8 b - - 0 1",
 "rnbqk2r/pppp1ppp/5n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4",
 "6k1/pp4pp/8/2Q5/8/8/PP4PP/6K1 w - - 0 1",
 "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1",
};

static std::string mirror_fen(const std::string& fen) {
    std::istringstream iss(fen);
    std::string b, s, c, e, h = "0", f = "1";
    iss >> b >> s >> c >> e >> h >> f;
    std::vector<std::string> ranks; std::string cur;
    for (char ch : b) { if (ch == '/') { ranks.push_back(cur); cur.clear(); } else cur += ch; }
    ranks.push_back(cur);
    std::reverse(ranks.begin(), ranks.end());
    std::string nb;
    for (size_t i = 0; i < ranks.size(); ++i) {
        for (char ch : ranks[i]) nb += isalpha(ch) ? (isupper(ch) ? tolower(ch) : toupper(ch)) : ch;
        if (i + 1 < ranks.size()) nb += '/';
    }
    std::string ns = (s == "w") ? "b" : "w";
    std::string nc;
    if (c == "-") nc = "-";
    else {
        std::string up, lo;
        for (char ch : c) { if (isupper(ch)) lo += tolower(ch); else up += toupper(ch); }
        nc = up + lo; if (nc.empty()) nc = "-";
    }
    std::string ne = e;
    if (e != "-") { ne[1] = char('1' + ('8' - e[1])); }
    return nb + " " + ns + " " + nc + " " + ne + " " + h + " " + f;
}

static const int SV[7] = {0, 100, 320, 330, 500, 900, 10000};

// Reference SEE: recapture sequence restricted to `sq`, least valuable LEGAL attacker, each side may stop.
static int see_after(Position& pos, Square sq, int depth) {
    if (depth > 40) return 0;
    MoveList l; generate<GEN_ALL>(pos, l);
    Move best = MOVE_NONE; int bestv = 1 << 30;
    for (Move m : l) {
        if (to_sq(m) != sq || is_ep(m) || is_castle(m)) continue;
        if (getenv("PSEUDO")) {
            if (type_of(pos.piece_at(from_sq(m))) == KING) {
                U64 occ2 = pos.pieces() ^ BB::sq_bb(from_sq(m));
                if (pos.attackers_to(sq, occ2) & pos.pieces(~pos.side_to_move()) & ~BB::sq_bb(sq)) continue;
            }
        } else if (!pos.is_legal(m)) continue;
        if (is_promo(m) && promo_type(m) != QUEEN) continue;
        int v = SV[type_of(pos.piece_at(from_sq(m)))];
        if (v < bestv) { bestv = v; best = m; }
    }
    if (best == MOVE_NONE) return 0;
    int gain = SV[type_of(pos.piece_at(sq))];
    if (is_promo(best) && !getenv("PSEUDO")) gain += SV[QUEEN] - SV[PAWN];
    StateInfo st; pos.make_move(best, st);
    int r = std::max(0, gain - see_after(pos, sq, depth + 1));
    pos.unmake_move(best);
    return r;
}
static int ref_see(Position& pos, Move m) {
    int gain = is_ep(m) ? SV[PAWN] : SV[type_of(pos.piece_at(to_sq(m)))];
    if (is_promo(m)) gain += SV[promo_type(m)] - SV[PAWN];
    StateInfo st; pos.make_move(m, st);
    int r = gain - see_after(pos, to_sq(m), 0);
    pos.unmake_move(m);
    return r;
}

static U64 full_zobrist(const Position& pos) {
    Position p2; StateInfo s2; p2.set(pos.fen(), &s2); return p2.zobrist();
}

struct Stats { long gc_checked=0, gc_fail=0, legal_checked=0, legal_fail=0, see_checked=0, see_fail=0, zob_fail=0, pz_fail=0, fen_fail=0; };
static std::map<std::string,int> gccat, gccount, seecat, seecount;
static std::map<std::string, int> gc_examples, legal_examples, see_examples;

static std::string mstr(Move m) {
    std::string s; s += char('a'+file_of(from_sq(m))); s += char('1'+rank_of(from_sq(m)));
    s += char('a'+file_of(to_sq(m))); s += char('1'+rank_of(to_sq(m)));
    if (is_promo(m)) s += "nbrq"[promo_type(m)-KNIGHT];
    if (is_ep(m)) s += "(ep)"; if (is_castle(m)) s += "(castle)";
    return s;
}

static bool king_attacked(const Position& pos, Color c) {
    return pos.attackers_to(pos.king_sq(c)) & pos.pieces(~c);
}

static void check_position(Position& pos, Stats& S, bool do_see) {
    // fen round trip
    {
        Position p2; StateInfo s2; p2.set(pos.fen(), &s2);
        if (p2.fen() != pos.fen()) { if (S.fen_fail++ < 3) std::cout << "FEN RT FAIL " << pos.fen() << " -> " << p2.fen() << "\n"; }
        if (p2.zobrist() != pos.zobrist()) { if (S.zob_fail++ < 5) std::cout << "ZOBRIST mismatch incremental vs fen-set: " << pos.fen() << "\n"; }
        if (p2.pawn_zobrist() != pos.pawn_zobrist()) { if (S.pz_fail++ < 5) std::cout << "PAWN ZOBRIST mismatch: " << pos.fen() << "\n"; }
    }
    MoveList l; generate<GEN_ALL>(pos, l);
    Color us = pos.side_to_move();
    for (Move m : l) {
        // legality brute force
        bool legal_ref;
        if (type_of(pos.piece_at(to_sq(m))) == KING) { std::cout << "KING-CAPTURE pseudo move in " << pos.fen() << " " << mstr(m) << "\n"; continue; }
        {
            StateInfo st; pos.make_move(m, st);
            legal_ref = !king_attacked(pos, us);
            if (is_castle(m) && legal_ref) {
                // also must not be in check / pass through check: reference via attackers before move
            }
            pos.unmake_move(m);
            if (is_castle(m)) {
                Square f = from_sq(m), t = to_sq(m);
                Square mid = Square((f + t) / 2);
                if (king_attacked(pos, us) || (pos.attackers_to(mid) & pos.pieces(~us))) legal_ref = false;
            }
        }
        bool legal = pos.is_legal(m);
        S.legal_checked++;
        if (legal != legal_ref) { S.legal_fail++; std::string k = pos.fen() + " " + mstr(m); if (legal_examples.size() < 10) legal_examples[k] = legal; }
        if (!legal_ref) continue;
        // gives_check
        bool gc = pos.gives_check(m);
        StateInfo st; pos.make_move(m, st);
        bool gc_ref = pos.in_check();
        pos.unmake_move(m);
        S.gc_checked++;
        if (gc != gc_ref) { S.gc_fail++; std::string cat = is_castle(m)?"castle":is_ep(m)?"ep":is_promo(m)?"promo":"other"; gccat[cat]++; std::string k = cat + " " + pos.fen() + " " + mstr(m); if (gccount[cat]++ < 4) gc_examples[k] = gc; }
        // see
        if (do_see && pos.is_capture_or_promo(m)) {
            int r = ref_see(pos, m);
            for (int t : {-500, -200, -100, -1, 0, 1, 100, 200, 300, 500}) {
                S.see_checked++;
                bool a = pos.see_ge(m, t), b = r >= t;
                if (a != b) { S.see_fail++; std::string cat = is_promo(m)?"promo":is_ep(m)?"ep":"other"; seecat[cat]++; std::string k = cat + " " + pos.fen() + " " + mstr(m) + " t=" + std::to_string(t) + " see_ge=" + std::to_string(a); if (seecount[cat]++ < (cat=="other"?15:3)) see_examples[k] = r; break; }
            }
        }
    }
}

int main(int argc, char** argv) {
    BB::init(); Position::init_zobrist(); init_castle_data(); Eval::init();
    // 1) eval symmetry over fixed list
    int asym = 0, n = 0;
    std::vector<std::string> pool(std::begin(FENS), std::end(FENS));
    for (auto& f : FENS) {
        Position a, b; StateInfo sa, sb;
        a.set(f, &sa); std::string mf = mirror_fen(f); b.set(mf, &sb);
        int ea = Eval::evaluate(a), eb = Eval::evaluate(b);
        ++n;
        if (ea != eb) { ++asym; std::cout << "ASYM " << f << " eval=" << ea << " | mirror " << mf << " eval=" << eb << "\n"; }
    }
    std::cout << "eval symmetry (fixed): " << asym << "/" << n << " asymmetric\n";
    // random walks
    std::mt19937 rng(12345);
    Stats S;
    int rasym = 0, rn = 0;
    int walks = argc > 1 ? atoi(argv[1]) : 300;
    for (int w = 0; w < walks; ++w) {
        Position pos; std::vector<StateInfo> sts(400);
        StateInfo root; pos.set(pool[w % pool.size()], &root);
        for (int ply = 0; ply < 120; ++ply) {
            check_position(pos, S, ply % 3 == 0);
            // eval symmetry
            {
                Position b; StateInfo sb; std::string mf = mirror_fen(pos.fen()); b.set(mf, &sb);
                int ea = Eval::evaluate(pos), eb = Eval::evaluate(b); ++rn;
                if (ea != eb) { if (rasym++ < 5) std::cout << "ASYM(rand) " << pos.fen() << " " << ea << " vs " << eb << "\n"; }
            }
            MoveList l, legal; generate<GEN_ALL>(pos, l);
            for (Move m : l) if (pos.is_legal(m)) legal.add(m);
            if (!legal.size()) break;
            // bias toward captures/checks for interesting positions
            Move m = legal[rng() % legal.size()];
            for (int k = 0; k < 2; ++k) { Move c = legal[rng() % legal.size()]; if (pos.is_capture_or_promo(c) || is_castle(c) || is_ep(c)) m = c; }
            pos.make_move(m, sts[ply]);
        }
    }
    // fixed positions too
    for (auto& f : FENS) { Position pos; StateInfo st; pos.set(f, &st); check_position(pos, S, true); }
    std::cout << "eval symmetry (random walk): " << rasym << "/" << rn << " asymmetric\n";
    std::cout << "is_legal: " << S.legal_fail << "/" << S.legal_checked << " mismatches\n";
    for (auto& kv : legal_examples) std::cout << "  LEGAL " << kv.first << " is_legal=" << kv.second << "\n";
    std::cout << "gives_check: " << S.gc_fail << "/" << S.gc_checked << " mismatches\n";
    for (auto& kv : gc_examples) std::cout << "  GC " << kv.first << " gives_check=" << kv.second << "\n";
    std::cout << "see_ge: " << S.see_fail << " moves mismatching (of " << S.see_checked << " threshold checks)\n";
    for (auto& kv : see_examples) std::cout << "  SEE " << kv.first << " ref=" << kv.second << "\n";
    for (auto& kv: gccat) std::cout << "gc cat " << kv.first << " " << kv.second << "\n";
    for (auto& kv: seecat) std::cout << "see cat " << kv.first << " " << kv.second << "\n";
    std::cout << "fen rt fails " << S.fen_fail << ", zobrist(incr vs set) fails " << S.zob_fail << ", pawn zobrist fails " << S.pz_fail << "\n";
}
