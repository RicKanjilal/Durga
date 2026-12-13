// uci.cpp - UCI protocol front end for Durga
//
// Implements docs/UCI_CONTRACT.md: uci, isready, setoption, ucinewgame,
// position, go (depth / movetime / nodes / infinite / clock / searchmoves),
// stop, quit, plus the tooling commands bench, perft, d and eval.
//
// Threading model: this file's loop runs on the main thread and only ever
// parses input and prints replies. A search runs on one worker thread
// (Search::go), which spawns its own Lazy-SMP helpers. The loop therefore stays
// responsive to `stop`, `isready` and `quit` at all times. Everything that
// mutates engine state (position, options, hash) first stops and joins a
// running search, so no state is ever changed underneath it.
//
// The tooling commands (bench, perft, verify, datagen) run on the same worker
// as "jobs". `stop` and `quit` cut a job short; every other command that reads
// or changes engine state, and EOF, waits for it to finish. Note for scripts:
// `isready` is answered at once even while a job runs, so `readyok` is NOT a
// "job finished" barrier - wait for the job's own last line instead
// ("Nodes searched: ...", "<nodes> nodes <nps> nps", "verify depth ...").
#include "types.h"
#include "bitboard.h"
#include "position.h"
#include "movegen.h"
#include "eval.h"
#include "tt.h"
#include "search.h"
#include "datagen.h"
#include "tb.h"
#include "version.h"
#include <algorithm>
#include <atomic>
#include <cctype>
#include <deque>
#include <iostream>
#include <mutex>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

namespace {

const char* START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

// ---------------------------------------------------------------- output
// Every line goes through say(): one lock, one write, one flush, so lines from
// the search thread and the command loop never interleave.
std::mutex out_mutex;
void say(const std::string& line) {
    std::lock_guard<std::mutex> lock(out_mutex);
    std::cout << line << '\n' << std::flush;
}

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

// Parse a UCI move string against a position; MOVE_NONE if it is not legal there.
Move uci_to_move(const Position& pos, std::string s) {
    for (char& c : s) c = char(std::tolower(static_cast<unsigned char>(c)));
    MoveList list;
    generate<GEN_ALL>(pos, list);
    for (int i = 0; i < list.size(); ++i)
        if (pos.is_legal(list[i]) && move_to_uci(list[i]) == s)
            return list[i];
    return MOVE_NONE;
}

std::string lower(std::string s) {
    for (char& c : s) c = char(std::tolower(static_cast<unsigned char>(c)));
    return s;
}

// ---------------------------------------------------------------- state
// The current position, kept twice: as a Position (for move parsing, d, eval,
// perft) and as "start FEN + moves" (what the search threads replay).
Position pos;
std::deque<StateInfo> states;          // deque: element addresses are stable
Search::RootPosition root;

// The worker thread runs either a search (`go`) or a tooling job (perft,
// bench, verify, datagen), so the command loop always stays responsive.
std::thread search_thread;
std::atomic<bool> searching{false};
bool worker_is_job = false;            // command thread only: the worker was started by start_job()
std::atomic<bool> job_abort{false};    // asks a running tooling job to give up (`stop`, `quit`)

struct Options {
    int hash_mb = 64;
    int threads = 1;
    int multi_pv = 1;
    int move_overhead = 10;
} options;

bool set_root(const std::string& fen) {
    // Validate into scratch objects first so a bad FEN leaves the position unchanged.
    Position probe;
    StateInfo probe_st;
    if (!probe.set(fen, &probe_st)) return false;
    states.clear();
    states.emplace_back();
    pos.set(fen, &states.back());
    root.fen = fen;
    root.moves.clear();
    return true;
}

// `stop` / `quit`: ends whatever the worker is doing, search or tooling job,
// and joins it. job_abort is raised before stop_flag: see rearm_search().
void stop_search() {
    job_abort.store(true);
    Search::stop_flag.store(true);
    if (search_thread.joinable()) search_thread.join();
    searching.store(false);
    worker_is_job = false;
}

// Called before every command that reads or changes engine state. A search
// is stopped; a tooling job is finite and is allowed to finish, so a script
// like "position ... / perft 5 / position ... / perft 5" runs in order, just
// as if the jobs were synchronous. Only `stop` and `quit` cut a job short.
void settle() {
    if (worker_is_job && search_thread.joinable()) search_thread.join();
    stop_search();
}

// Runs a tooling command on the worker thread. The caller has already called
// settle(), so the worker is idle and owns the position until joined.
template <typename F>
void start_job(F&& fn) {
    job_abort.store(false);
    Search::stop_flag.store(false);
    worker_is_job = true;
    search_thread = std::thread(std::forward<F>(fn));
}

// A job that runs several searches clears stop_flag before each one. Doing
// that blindly could swallow a `quit` that arrived in between, so re-check
// job_abort afterwards (stop_search raises job_abort first, stop_flag second).
// Returns false if the job has been asked to give up.
bool rearm_search() {
    if (job_abort.load()) return false;
    Search::stop_flag.store(false);
    if (job_abort.load()) { Search::stop_flag.store(true); return false; }
    return true;
}

bool resize_hash(int mb) {
    try {
        TT::resize_mb(mb);
        return true;
    } catch (const std::bad_alloc&) {
        return false;
    }
}

// ---------------------------------------------------------------- info lines
std::string score_to_uci(int score) {
    std::ostringstream os;
    if (is_mate_score(score)) {
        int mate = (score > 0) ? (VALUE_MATE - score + 1) / 2
                               : -(VALUE_MATE + score) / 2;
        os << "mate " << mate;
    } else {
        os << "cp " << score;
    }
    return os.str();
}

void info_print(const Search::SearchInfo& info) {
    std::ostringstream os;
    os << "info depth " << info.depth << " seldepth " << info.seldepth
       << " multipv " << info.multipv
       << " score " << score_to_uci(info.score);
    if (info.bound == Search::BOUND_LOWER) os << " lowerbound";
    if (info.bound == Search::BOUND_UPPER) os << " upperbound";
    os << " nodes " << info.nodes
       << " nps " << (info.time_ms > 0 ? (info.nodes * 1000 / info.time_ms) : info.nodes)
       << " hashfull " << info.hashfull;
    if (TB::largest()) os << " tbhits " << info.tbhits;
    os << " time " << info.time_ms;
    if (info.pv_len > 0) {
        os << " pv";
        for (int i = 0; i < info.pv_len; ++i) os << ' ' << move_to_uci(info.pv[i]);
    }
    say(os.str());
}

// ---------------------------------------------------------------- commands
void cmd_uci() {
    std::ostringstream os;
    os << "id name " << DURGA_NAME << ' ' << DURGA_VERSION << '\n'
       << "id author " << DURGA_AUTHOR << '\n'
       << "option name Hash type spin default 64 min 1 max 4096\n"
       << "option name Threads type spin default 1 min 1 max 256\n"
       << "option name MultiPV type spin default 1 min 1 max 256\n"
       << "option name Move Overhead type spin default 10 min 0 max 5000\n"
       << "option name Clear Hash type button\n"
       << "option name SyzygyPath type string default <empty>\n"
       << "option name SyzygyProbeDepth type spin default 1 min 1 max 100\n"
       << "option name EvalFile type string default " << (NNUE::load_embedded_available ? "<embedded>" : "<none>") << "\n"
       << Search::tune_options()
       << "uciok";
    say(os.str());
}

void cmd_setoption(std::istringstream& iss) {
    // setoption name <name, may contain spaces> [value <value>]
    std::string token, name, value;
    bool in_value = false;
    iss >> token;                      // "name"
    while (iss >> token) {
        if (!in_value && lower(token) == "value") { in_value = true; continue; }
        std::string& dst = in_value ? value : name;
        if (!dst.empty()) dst += ' ';
        dst += token;
    }
    name = lower(name);

    auto to_int = [&](int lo, int hi, int fallback) {
        try {
            long long v = std::stoll(value);
            return int(std::max<long long>(lo, std::min<long long>(hi, v)));
        } catch (...) {
            return fallback;
        }
    };

    if (name == "hash") {
        settle();
        int mb = to_int(1, 4096, options.hash_mb);
        if (resize_hash(mb)) {
            options.hash_mb = mb;
        } else {
            say("info string could not allocate " + std::to_string(mb) + " MB of hash, keeping "
                + std::to_string(options.hash_mb) + " MB");
            resize_hash(options.hash_mb);
        }
    } else if (name == "threads") {
        settle();
        options.threads = to_int(1, 256, options.threads);
        Search::set_threads(options.threads);
    } else if (name == "multipv") {
        settle();
        options.multi_pv = to_int(1, 256, options.multi_pv);
        Search::multi_pv = options.multi_pv;
    } else if (name == "move overhead") {
        settle();
        options.move_overhead = to_int(0, 5000, options.move_overhead);
        Search::move_overhead_ms = options.move_overhead;
    } else if (name == "clear hash") {
        settle();
        TT::clear();
        Search::clear();
    } else if (name == "syzygypath") {
        settle();
        const int n = TB::init(value);
        if (value.empty() || value == "<empty>") say("info string Syzygy tablebases off");
        else if (n) say("info string Syzygy tablebases: up to " + std::to_string(n) + " pieces found in " + value);
        else say("info string no Syzygy tablebases found in " + value);
        TT::clear();
    } else if (name == "syzygyprobedepth") {
        settle();
        Search::tb_probe_depth = to_int(1, 100, Search::tb_probe_depth);
    } else if (name == "evalfile") {
        // <none> = hand-crafted evaluation, <embedded> = compiled-in network,
        // anything else = path of a network file.
        settle();
        bool ok = true;
        if (value.empty() || value == "<none>") NNUE::unload();
        else if (value == "<embedded>") ok = NNUE::load_embedded();
        else ok = NNUE::load_file(value);
        if (!ok) say("info string could not load network '" + value + "', evaluation unchanged");
        say("info string evaluation: " + NNUE::description());
        TT::clear();              // stored static evals belong to the old evaluation
        Search::clear();
    } else if (Search::tune_set(name, to_int(-1000000, 1000000, 0))) {
        // a search parameter of the tuning build
    } else {
        say("info string unknown option '" + name + "'");
    }
}

void cmd_position(std::istringstream& iss) {
    std::string token, fen;
    iss >> token;
    if (token == "startpos") {
        fen = START_FEN;
        iss >> token;                  // "moves" or nothing
    } else if (token == "fen") {
        while (iss >> token && token != "moves") {
            if (!fen.empty()) fen += ' ';
            fen += token;
        }
    } else {
        say("info string position: expected 'startpos' or 'fen'");
        return;
    }
    if (!set_root(fen)) {
        say("info string invalid FEN, position unchanged");
        return;
    }
    if (token == "moves") {
        while (iss >> token) {
            Move m = uci_to_move(pos, token);
            if (m == MOVE_NONE) {
                say("info string illegal move '" + token + "', ignoring it and the rest of the move list");
                break;
            }
            states.emplace_back();
            pos.make_move(m, states.back());
            root.moves.push_back(m);
        }
    }
}

void cmd_go(std::istringstream& iss) {
    Search::Limits limits;
    std::string token;
    bool in_searchmoves = false;
    bool clock_given = false;
    while (iss >> token) {
        if (in_searchmoves) {
            Move m = uci_to_move(pos, token);
            if (m != MOVE_NONE) { limits.searchmoves.push_back(m); continue; }
            in_searchmoves = false;    // not a move: fall through and parse as a keyword
        }
        if      (token == "wtime")     { iss >> limits.wtime; clock_given = true; }
        else if (token == "btime")     { iss >> limits.btime; clock_given = true; }
        else if (token == "winc")      { iss >> limits.winc;  clock_given = true; }
        else if (token == "binc")      { iss >> limits.binc;  clock_given = true; }
        else if (token == "movestogo") iss >> limits.movestogo;
        else if (token == "movetime")  iss >> limits.movetime;
        else if (token == "depth")     iss >> limits.depth;
        else if (token == "nodes")     iss >> limits.nodes;
        else if (token == "infinite")  limits.infinite = true;
        else if (token == "searchmoves") in_searchmoves = true;
        if (iss.fail()) { iss.clear(); }       // "go depth x": ignore the bad number
    }
    // A clock that has already run out (wtime 0, or negative from a laggy GUI)
    // still has to produce a move at once rather than search forever.
    if (clock_given && !limits.infinite && limits.movetime <= 0) {
        bool white = pos.side_to_move() == WHITE;
        if ((white ? limits.wtime : limits.btime) <= 0 && (white ? limits.winc : limits.binc) <= 0)
            limits.movetime = 1;
    }

    // Clear the stop flag here, on the command thread, before the worker
    // exists: a `stop` that arrives right after this `go` must not be lost.
    Search::stop_flag.store(false);
    searching.store(true);
    Search::RootPosition root_copy = root;
    search_thread = std::thread([limits, root_copy]() {
        Search::Result r = Search::go(root_copy, limits);
        std::string line = "bestmove " + move_to_uci(r.best);
        if (r.best != MOVE_NONE && r.ponder != MOVE_NONE) line += " ponder " + move_to_uci(r.ponder);
        say(line);
        searching.store(false);
    });
}

U64 perft(Position& p, int depth) {
    MoveList list;
    generate<GEN_ALL>(p, list);
    U64 nodes = 0;
    for (int i = 0; i < list.size(); ++i) {
        if (!p.is_legal(list[i])) continue;
        if (depth <= 1) { ++nodes; continue; }
        if (depth >= 3 && job_abort.load(std::memory_order_relaxed)) return 0;
        StateInfo st;
        p.make_move(list[i], st);
        nodes += perft(p, depth - 1);
        p.unmake_move(list[i]);
    }
    return nodes;
}

void cmd_perft(int depth) {
    auto t0 = std::chrono::steady_clock::now();
    MoveList list;
    generate_legal(pos, list);
    U64 total = 0;
    for (int i = 0; i < list.size(); ++i) {
        U64 n = 1;
        if (depth > 1) {
            StateInfo st;
            pos.make_move(list[i], st);
            n = perft(pos, depth - 1);
            pos.unmake_move(list[i]);
        }
        if (job_abort.load()) { say("info string perft aborted"); return; }
        total += n;
        say(move_to_uci(list[i]) + ": " + std::to_string(n));
    }
    double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
    std::ostringstream os;
    os << "\nNodes searched: " << total << "\nTime: " << int(ms) << " ms\nNPS: "
       << (ms > 0 ? U64(total / (ms / 1000.0)) : total);
    say(os.str());
}

// Debug aid: walk the legal move tree and cross-check the incremental
// machinery against from-scratch recomputation at every node:
//   gives_check(m)      == "side to move is in check after m"
//   incremental zobrist == zobrist of the same position loaded from its FEN
//   unmake_move         restores key and FEN exactly
struct VerifyStats { U64 nodes = 0; U64 errors = 0; };

void verify_walk(Position& p, int depth, VerifyStats& vs) {
    if (job_abort.load(std::memory_order_relaxed)) return;
    MoveList list;
    generate<GEN_ALL>(p, list);
    const U64 key_before = p.zobrist();
    const std::string fen_before = p.fen();

    // Generator partition: CAPTURES and QUIETS are disjoint and together equal ALL.
    {
        MoveList caps, quiets;
        generate<GEN_CAPTURES>(p, caps);
        generate<GEN_QUIETS>(p, quiets);
        bool ok = caps.size() + quiets.size() == list.size();
        for (int i = 0; ok && i < list.size(); ++i) {
            int found = 0;
            for (int j = 0; j < caps.size(); ++j) found += caps[j] == list[i];
            for (int j = 0; j < quiets.size(); ++j) found += quiets[j] == list[i];
            ok = found == 1;
        }
        for (int j = 0; ok && j < quiets.size(); ++j)
            ok = !p.is_capture(quiets[j]);
        if (!ok && ++vs.errors <= 10)
            say("info string verify FAILED: captures/quiets partition at " + fen_before);
    }
    // is_pseudo_legal must agree with the generator on every 16-bit pattern
    // (sampled: this is 65536 probes per position).
    if ((vs.nodes & 255) == 0) {
        std::vector<char> generated(65536, 0);
        for (int i = 0; i < list.size(); ++i) generated[list[i]] = 1;
        for (int m = 0; m < 65536; ++m)
            if (p.is_pseudo_legal(Move(m)) != bool(generated[m])) {
                if (++vs.errors <= 10)
                    say("info string verify FAILED: is_pseudo_legal(" + move_to_uci(Move(m)) + " raw "
                        + std::to_string(m) + ") disagrees with the generator at " + fen_before);
                break;
            }
    }

    for (int i = 0; i < list.size(); ++i) {
        Move m = list[i];
        if (!p.is_legal(m)) continue;
        const bool predicted_check = p.gives_check(m);
        StateInfo st;
        p.make_move(m, st);
        ++vs.nodes;
        auto fail = [&](const char* what) {
            if (++vs.errors <= 10)
                say(std::string("info string verify FAILED: ") + what + " after " + move_to_uci(m)
                    + " from " + fen_before);
        };
        if (predicted_check != p.in_check()) fail("gives_check mismatch");
        Position q;
        StateInfo qs;
        if (!q.set(p.fen(), &qs)) fail("resulting FEN rejected");
        else if (q.zobrist() != p.zobrist() || q.pawn_zobrist() != p.pawn_zobrist()) fail("zobrist mismatch");
        else if (q.checkers() != p.checkers()) fail("checkers mismatch");
        // NNUE: the incrementally updated accumulator must give exactly the
        // evaluation of an accumulator rebuilt from the board.
        else if (NNUE::available() && Eval::evaluate(p) != Eval::evaluate(q)) fail("NNUE incremental update mismatch");
        if (depth > 1) verify_walk(p, depth - 1, vs);
        p.unmake_move(m);
        if (p.zobrist() != key_before || p.fen() != fen_before) fail("unmake did not restore the position");
    }
}

void cmd_verify(int depth) {
    VerifyStats vs;
    verify_walk(pos, depth, vs);
    if (job_abort.load()) { say("info string verify aborted"); return; }
    say("verify depth " + std::to_string(depth) + ": " + std::to_string(vs.nodes) + " nodes, "
        + std::to_string(vs.errors) + " errors");
}

// datagen out <file> [nodes N] [seconds S] [games G] [seed X] [randomplies P] [book <file.epd>]
// datagen out <file> relabel <in.bin> nodes N [seconds S] [games <positions>]   (deeper scores for existing records)
bool parse_datagen(std::istringstream& iss, Datagen::Options& opt) {
    std::string token;
    while (iss >> token) {
        if      (token == "out")         iss >> opt.out;
        else if (token == "nodes")       iss >> opt.soft_nodes;
        else if (token == "seconds")     iss >> opt.max_seconds;
        else if (token == "games")       iss >> opt.max_games;
        else if (token == "seed")        iss >> opt.seed;
        else if (token == "randomplies") { iss >> opt.random_plies; opt.random_plies_set = true; }
        else if (token == "book")        iss >> opt.book;
        else if (token == "relabel")     iss >> opt.relabel_in;
    }
    if (opt.out.empty() || (opt.relabel_in.empty() && opt.max_seconds <= 0 && opt.max_games <= 0)) {
        say("info string usage: datagen out <file> [nodes N] [seconds S] [games G] [seed X] [randomplies P] [book <file.epd>]");
        say("info string        datagen out <file> relabel <in.bin> nodes N [seconds S] [games <positions>]");
        return false;
    }
    return true;
}

void cmd_datagen(Datagen::Options opt) {
    opt.rearm = rearm_search;
    Datagen::run(opt);
    // Restore the user's configuration.
    Search::set_threads(options.threads);
    Search::multi_pv = options.multi_pv;
    resize_hash(options.hash_mb);
    Search::clear();
}

void cmd_d() {
    std::ostringstream os;
    os << pos.ascii() << "Fen: " << pos.fen() << "\nKey: " << std::hex << pos.zobrist() << std::dec
       << "\nCheckers:";
    U64 c = pos.checkers();
    while (c) {
        Square s = BB::pop_lsb(c);
        os << ' ' << char('a' + file_of(s)) << char('1' + rank_of(s));
    }
    say(os.str());
}

void cmd_eval() {
    int stm_score = Eval::evaluate(pos);
    int white = pos.side_to_move() == WHITE ? stm_score : -stm_score;
    say("info string eval " + std::to_string(white) + " cp (white point of view), "
        + std::to_string(stm_score) + " cp (side to move), " + NNUE::description());
}

// Fixed positions for `bench`: openings, middlegames, endgames, tactical and
// quiet positions. The node total at a fixed depth is the engine's functional
// signature: it changes if and only if search or evaluation behaviour changes.
const char* BENCH_FENS[] = {
    "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
    "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1",
    "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1",
    "r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1",
    "rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8",
    "r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10",
    "r1bq1rk1/pp2bppp/2n1pn2/2pp4/3P4/2PBPN2/PP1N1PPP/R1BQ1RK1 w - - 0 8",
    "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3",
    "rnbqkb1r/pp2pppp/3p1n2/8/3NP3/2N5/PPP2PPP/R1BQKB1R b KQkq - 2 5",
    "r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQK2R b KQkq - 0 5",
    "rnbq1rk1/ppp1ppbp/3p1np1/8/2PPP3/2N2N2/PP2BPPP/R1BQK2R b KQ - 3 6",
    "r2q1rk1/ppp2ppp/2npbn2/2b1p3/4P3/2PP1N2/PPB2PPP/RNBQ1RK1 w - - 4 9",
    "2rq1rk1/pp1bppbp/2np1np1/8/3NP3/1BN1BP2/PPPQ2PP/2KR3R b - - 6 11",
    "r1b2rk1/2q1bppp/p2p1n2/np2p3/3PP3/2P2N1P/PPBN1PP1/R1BQR1K1 b - - 2 13",
    "3r1rk1/pp3ppp/1qn1bn2/3p4/3P4/P1NBPN2/1P3PPP/R2Q1RK1 w - - 3 14",
    "r4rk1/pp1n1ppp/2p1pn2/q7/1bPP4/2N1PN2/PPQ2PPP/R1B2RK1 w - - 1 11",
    "2r2rk1/1bqnbppp/pp1ppn2/8/2P1P3/1PN2NP1/PB2QPBP/2RR2K1 w - - 2 15",
    "r1bq1rk1/1p3ppp/p1nbpn2/8/2BP4/2N2N2/PP2QPPP/R1B2RK1 w - - 2 11",
    "r2qr1k1/1b1nbppp/p2p1n2/1pp1p3/4P3/2PP1NNP/PPB2PP1/R1BQR1K1 w - - 1 14",
    "1r3rk1/2qbbppp/p1nppn2/1p6/3NPP2/1BN1B3/PPP1Q1PP/3R1R1K w - - 4 15",
    "4rrk1/pp1n3p/3q2pQ/2p1pb2/2PP4/2P3N1/P2B2PP/4RRK1 b - - 7 19",
    "r3r1k1/2p2ppp/p1p1bn2/8/1q2P3/2NPQN2/PPP3PP/R4RK1 b - - 2 15",
    "6k1/5pp1/7p/3p4/3P4/1rn1PN1P/5PP1/R5K1 w - - 0 31",
    "8/5pk1/6p1/3R3p/7P/1r4P1/5PK1/8 w - - 4 41",
    "8/8/1p1k4/p1p2p2/P1P2P2/1P2K3/8/8 w - - 0 45",
    "8/3k4/8/3P4/3K4/8/8/8 w - - 0 1",
    "8/pp3k2/2p1bp2/8/3PP3/5P2/PP2N3/6K1 w - - 0 30",
    "2r3k1/5ppp/p3p3/1p1pP3/3P4/P1R2P2/1P4PP/6K1 w - - 0 28",
    "6k1/1p3ppp/p1n5/3p4/3P4/P4N1P/1P3PP1/6K1 b - - 0 27",
    "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1",
    "8/8/8/5k2/8/5K2/5Q2/8 w - - 0 1",
    "5rk1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1",
    "r1b1k2r/ppppnppp/2n2q2/2b5/3NP3/2P1B3/PP3PPP/RN1QKB1R w KQkq - 3 7",
    "rnb1kbnr/ppp1pppp/8/3q4/8/2N5/PPPP1PPP/R1BQKBNR b KQkq - 1 3",
    "r2q1rk1/pb1nbppp/1p2pn2/2pp2B1/2PP4/2N1PN2/PPQ1BPPP/R4RK1 w - - 0 10",
    "8/k7/3p4/p2P1p2/P2P1P2/8/8/K7 w - - 0 1",
};

void cmd_bench(int depth) {

    // Fixed, isolated configuration: 1 thread, 16 MB, MultiPV 1, fresh tables
    // before every position. The user's options are restored afterwards.
    auto saved_callback = Search::info_callback;
    Search::info_callback = nullptr;
    Search::set_threads(1);
    Search::multi_pv = 1;
    resize_hash(16);

    int64_t total_nodes = 0;
    auto t0 = std::chrono::steady_clock::now();
    int idx = 0;
    for (const char* fen : BENCH_FENS) {
        ++idx;
        Position probe;
        StateInfo st;
        if (!probe.set(fen, &st)) {
            say("info string bench position " + std::to_string(idx) + " is invalid: " + fen);
            continue;
        }
        TT::clear();
        Search::clear();
        Search::RootPosition rp;
        rp.fen = fen;
        Search::Limits lim;
        lim.depth = depth;
        if (!rearm_search()) break;
        Search::Result r = Search::go(rp, lim);
        if (job_abort.load()) break;
        total_nodes += r.nodes;
        std::ostringstream os;
        os << "info string bench " << idx << "/" << (sizeof(BENCH_FENS) / sizeof(BENCH_FENS[0]))
           << " bestmove " << move_to_uci(r.best) << " score " << score_to_uci(r.score)
           << " nodes " << r.nodes;
        say(os.str());
    }
    double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();

    Search::info_callback = saved_callback;
    Search::set_threads(options.threads);
    Search::multi_pv = options.multi_pv;
    resize_hash(options.hash_mb);
    TT::clear();
    Search::clear();

    // An aborted bench must not print something that looks like a signature.
    if (job_abort.load()) { say("info string bench aborted"); return; }

    std::ostringstream os;
    os << total_nodes << " nodes " << int64_t(ms > 0 ? total_nodes / (ms / 1000.0) : total_nodes) << " nps";
    say(os.str());
}

// Executes one command line. Returns false on `quit`.
bool execute(const std::string& line) {
    std::istringstream iss(line);
    std::string cmd;
    if (!(iss >> cmd)) return true;

    if (cmd == "uci") {
        cmd_uci();
    } else if (cmd == "isready") {
        say("readyok");
    } else if (cmd == "stop") {
        stop_search();
    } else if (cmd == "quit") {
        stop_search();
        return false;
    } else if (cmd == "ponderhit" || cmd == "debug" || cmd == "register") {
        // accepted, nothing to do
    } else if (cmd == "ucinewgame") {
        settle();
        TT::clear();
        Search::clear();
    } else if (cmd == "setoption") {
        cmd_setoption(iss);
    } else if (cmd == "position") {
        settle();
        cmd_position(iss);
    } else if (cmd == "go") {
        settle();
        cmd_go(iss);
    } else if (cmd == "perft") {
        settle();
        int depth = 1;
        if (!(iss >> depth) || depth < 1) depth = 1;
        start_job([depth] { cmd_perft(depth); });
    } else if (cmd == "bench") {
        settle();
        int depth = 11;
        if (!(iss >> depth) || depth < 1) depth = 11;
        start_job([depth] { cmd_bench(depth); });
    } else if (cmd == "datagen") {
        settle();
        Datagen::Options opt;
        if (parse_datagen(iss, opt)) start_job([opt] { cmd_datagen(opt); });
    } else if (cmd == "verify") {
        settle();
        int depth = 3;
        if (!(iss >> depth) || depth < 1) depth = 3;
        start_job([depth] { cmd_verify(depth); });
    } else if (cmd == "d") {
        settle();
        cmd_d();
    } else if (cmd == "eval") {
        settle();
        cmd_eval();
    } else {
        say("info string unknown command '" + cmd + "'");
    }
    return true;
}

} // namespace

int main(int argc, char* argv[]) {
    BB::init();
    Position::init_zobrist();
    init_castle_data();
    Eval::init();
    Search::init();
    resize_hash(options.hash_mb);
    NNUE::load_embedded();        // no-op when the binary was built without a network
    Search::info_callback = info_print;
    set_root(START_FEN);

    // `durga bench`, `durga "perft 5"` ...: run the arguments as one command and exit.
    if (argc > 1) {
        std::string line;
        for (int i = 1; i < argc; ++i) {
            if (i > 1) line += ' ';
            line += argv[i];
        }
        execute(line);
        // A `go ...` given on the command line runs to completion.
        if (search_thread.joinable()) search_thread.join();
        return 0;
    }

    std::string line;
    bool eof = true;
    while (std::getline(std::cin, line)) {
        if (!line.empty() && line.back() == '\r') line.pop_back();
        if (!execute(line)) { eof = false; break; }
    }
    // EOF is treated as quit, with one allowance for shell use
    // (`echo bench | durga`): a tooling job that is already running is finite
    // and is allowed to finish. A search is stopped at once.
    if (eof) settle(); else stop_search();
    return 0;
}
