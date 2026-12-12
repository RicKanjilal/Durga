// search.h - alpha-beta search with modern enhancements + Lazy SMP
#pragma once
#include "position.h"
#include "movegen.h"
#include <atomic>
#include <chrono>
#include <functional>

namespace Search {

struct Limits {
    int64_t wtime = 0, btime = 0, winc = 0, binc = 0;
    int movestogo = 0;
    int64_t movetime = 0;    // ms
    int depth = 0;            // 0 = unlimited
    int64_t nodes = 0;        // 0 = unlimited
    bool infinite = false;
};

struct SearchInfo {
    int depth;
    int seldepth;
    int score;
    int64_t nodes;
    int64_t time_ms;
    int hashfull;
    Move pv[MAX_PLY];
    int  pv_len;
};

extern std::atomic<bool> stop_flag;
extern std::function<void(const SearchInfo&)> info_callback;

void init();
void clear();              // reset history / countermoves on every thread
void set_threads(int n);   // resize the Lazy SMP thread pool
Move go(Position& pos, const Limits& limits);

} // namespace Search
