// search.h - alpha-beta search with modern enhancements + Lazy SMP
#pragma once
#include "position.h"
#include "movegen.h"
#include <atomic>
#include <chrono>
#include <functional>
#include <string>
#include <vector>

namespace Search {

struct Limits {
    int64_t wtime = 0, btime = 0, winc = 0, binc = 0;
    int movestogo = 0;
    int64_t movetime = 0;    // ms
    int depth = 0;            // 0 = unlimited
    int64_t nodes = 0;        // 0 = unlimited (hard limit, checked inside the search)
    int64_t soft_nodes = 0;   // 0 = off; no new iteration is started once this many nodes are used
    bool infinite = false;
    std::vector<Move> searchmoves;   // empty = all legal moves
};

enum Bound { BOUND_EXACT = 0, BOUND_LOWER = 1, BOUND_UPPER = 2 };

// One `info` line: a principal variation for one MultiPV slot.
struct SearchInfo {
    int depth;
    int seldepth;
    int multipv;      // 1-based
    int score;
    Bound bound;
    int64_t nodes;
    int64_t time_ms;
    int hashfull;
    int64_t tbhits;   // tablebase probes that succeeded
    Move pv[MAX_PLY];
    int  pv_len;
};

// Result of a finished search.
struct Result {
    Move best = MOVE_NONE;
    Move ponder = MOVE_NONE;
    int  score = 0;
    int  depth = 0;
    int64_t nodes = 0;
    int64_t time_ms = 0;
};

// Root of a search: a start position plus the game moves that lead to the
// position to search. Keeping the moves (not just the final FEN) is what lets
// every search thread see the game history for repetition detection.
struct RootPosition {
    std::string fen;
    std::vector<Move> moves;
};

extern std::atomic<bool> stop_flag;
extern std::function<void(const SearchInfo&)> info_callback;

// Engine options (set while idle).
extern int multi_pv;          // number of PV lines to report
extern int move_overhead_ms;  // safety margin subtracted from clock budgets
extern int tb_probe_depth;    // minimum depth for a tablebase probe at the largest table size

// Tuning build (-DDURGA_TUNE) only; empty / false otherwise.
std::string tune_options();
bool tune_set(const std::string& lower_name, int value);

void init();
void clear();              // reset history / countermoves on every thread
void set_threads(int n);   // resize the Lazy SMP thread pool
int  threads();

// Blocking search. The caller must clear stop_flag *before* launching the
// thread that calls go(), so that a `stop` arriving immediately after `go` is
// never lost. With limits.infinite the call does not return until stop_flag
// is raised, even if the search itself has nothing left to do.
Result go(const RootPosition& root, const Limits& limits);

} // namespace Search
