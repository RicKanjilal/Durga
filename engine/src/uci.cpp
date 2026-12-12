// uci.cpp - UCI protocol main loop
//
// Implements the standard UCI commands needed by any GUI: uci, isready,
// ucinewgame, position [startpos|fen] [moves ...], go [wtime btime winc binc
// movetime depth nodes movestogo infinite], stop, quit.
#include "types.h"
#include "bitboard.h"
#include "position.h"
#include "movegen.h"
#include "eval.h"
#include "tt.h"
#include "search.h"
#include <iostream>
#include <sstream>
#include <string>
#include <thread>
#include <atomic>

namespace {

const char* ENGINE_NAME    = "Monstrosity VX++ 1.0";
const char* ENGINE_AUTHOR  = "Ric Kanjilal";

std::string move_to_uci(Move m) {
    if (m == MOVE_NONE) return "0000";
    std::string s;
    Square f = from_sq(m), t = to_sq(m);
    s += char('a' + file_of(f));
    s += char('1' + rank_of(f));
    s += char('a' + file_of(t));
    s += char('1' + rank_of(t));
    if (is_promo(m)) {
        static const char* P = "nbrq";
        s += P[(m >> 12) & 3];
    }
    return s;
}

// Parse a UCI move string against the current position.
Move uci_to_move(const Position& pos, const std::string& s) {
    MoveList list;
    generate<GEN_ALL>(pos, list);
    for (int i = 0; i < list.size(); ++i) {
        if (pos.is_legal(list[i]) && move_to_uci(list[i]) == s)
            return list[i];
    }
    return MOVE_NONE;
}

// Persistent state for the search thread / position
StateInfo state_pool[1024];
int state_pool_idx = 0;
Position pos;
std::thread search_thread;
std::atomic<bool> searching{false};

void info_print(const Search::SearchInfo& info) {
    std::ostringstream os;
    os << "info depth " << info.depth << " seldepth " << info.seldepth;
    if (is_mate_score(info.score)) {
        int mate_dist = (info.score > 0)
            ? (VALUE_MATE - info.score + 1) / 2
            : -(VALUE_MATE + info.score) / 2;
        os << " score mate " << mate_dist;
    } else {
        os << " score cp " << info.score;
    }
    os << " nodes " << info.nodes
       << " nps " << (info.time_ms > 0 ? (info.nodes * 1000 / info.time_ms) : info.nodes)
       << " hashfull " << info.hashfull
       << " time " << info.time_ms
       << " pv";
    for (int i = 0; i < info.pv_len; ++i) os << ' ' << move_to_uci(info.pv[i]);
    std::cout << os.str() << std::endl;
}

void set_position(std::istringstream& iss) {
    std::string token;
    iss >> token;
    state_pool_idx = 0;
    std::string fen;
    if (token == "startpos") {
        fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
        iss >> token;  // consume "moves" or end
    } else if (token == "fen") {
        while (iss >> token && token != "moves") {
            if (!fen.empty()) fen += ' ';
            fen += token;
        }
    } else {
        return;
    }
    pos.set(fen, &state_pool[state_pool_idx++]);
    if (token == "moves") {
        while (iss >> token) {
            Move m = uci_to_move(pos, token);
            if (m == MOVE_NONE) break;
            pos.make_move(m, state_pool[state_pool_idx++]);
        }
    }
}

void wait_search_done() {
    if (search_thread.joinable()) search_thread.join();
    searching.store(false);
}

void start_search(const Search::Limits& limits) {
    wait_search_done();
    searching.store(true);
    search_thread = std::thread([limits]() {
        Move best = Search::go(pos, limits);
        std::cout << "bestmove " << move_to_uci(best) << std::endl;
        searching.store(false);
    });
}

void parse_go(std::istringstream& iss) {
    Search::Limits limits{};
    std::string token;
    while (iss >> token) {
        if      (token == "wtime")     iss >> limits.wtime;
        else if (token == "btime")     iss >> limits.btime;
        else if (token == "winc")      iss >> limits.winc;
        else if (token == "binc")      iss >> limits.binc;
        else if (token == "movestogo") iss >> limits.movestogo;
        else if (token == "movetime")  iss >> limits.movetime;
        else if (token == "depth")     iss >> limits.depth;
        else if (token == "nodes")     iss >> limits.nodes;
        else if (token == "infinite")  limits.infinite = true;
    }
    start_search(limits);
}

void main_loop() {
    Search::info_callback = info_print;
    pos.set("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", &state_pool[state_pool_idx++]);

    std::string line;
    while (std::getline(std::cin, line)) {
        std::istringstream iss(line);
        std::string cmd;
        iss >> cmd;
        if (cmd == "uci") {
            std::cout << "id name " << ENGINE_NAME << "\n";
            std::cout << "id author " << ENGINE_AUTHOR << "\n";
            std::cout << "option name Hash type spin default 64 min 1 max 4096\n";
            std::cout << "option name Threads type spin default 1 min 1 max 256\n";
            std::cout << "uciok" << std::endl;
        } else if (cmd == "isready") {
            std::cout << "readyok" << std::endl;
        } else if (cmd == "ucinewgame") {
            wait_search_done();
            TT::clear();
            Search::clear();
        } else if (cmd == "position") {
            wait_search_done();
            set_position(iss);
        } else if (cmd == "go") {
            parse_go(iss);
        } else if (cmd == "stop") {
            Search::stop_flag.store(true);
            wait_search_done();
        } else if (cmd == "setoption") {
            wait_search_done();
            std::string token, name;
            int value = 0;
            while (iss >> token) {
                if      (token == "name")  iss >> name;
                else if (token == "value") iss >> value;
            }
            if (name == "Hash")    TT::resize_mb(value > 0 ? value : 64);
            if (name == "Threads") Search::set_threads(value > 0 ? value : 1);
        } else if (cmd == "quit") {
            Search::stop_flag.store(true);
            wait_search_done();
            return;
        } else if (cmd == "bench") {
            // Quick speed test
            auto t0 = std::chrono::steady_clock::now();
            const char* positions[] = {
                "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
                "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1",
                "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1",
            };
            for (auto fen : positions) {
                StateInfo si;
                pos.set(fen, &si);
                Search::Limits lim;
                lim.depth = 10;
                Search::go(pos, lim);
            }
            auto t1 = std::chrono::steady_clock::now();
            int ms = int(std::chrono::duration<double, std::milli>(t1 - t0).count());
            std::cout << "bench: " << ms << " ms" << std::endl;
        }
    }
    // EOF: clean up running search before returning.
    Search::stop_flag.store(true);
    wait_search_done();
}

} // namespace

int main(int argc, char* argv[]) {
    BB::init();
    Position::init_zobrist();
    init_castle_data();
    Eval::init();
    Search::init();
    TT::resize_mb(64);

    if (argc > 1 && std::string(argv[1]) == "bench") {
        std::string fake = "bench\nquit\n";
        std::cin.rdbuf(new std::stringbuf(fake));
        main_loop();
        return 0;
    }

    main_loop();
    return 0;
}
