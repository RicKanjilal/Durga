// search.cpp - alpha-beta search with modern enhancements + Lazy SMP
//
// Single-thread search: iterative deepening, aspiration windows, PVS, null-move
// pruning (zugzwang gate), late-move reductions, late-move pruning, reverse
// futility, razoring, futility pruning, internal iterative deepening, check
// extensions, SEE pruning, killers, history, countermoves, TT cutoffs, and a
// quiescence search with SEE filtering and delta pruning.
//
// Lazy SMP: N threads each run the search above on their own copy of the root
// position, with their own history / killers / stack / node counter. The ONLY
// shared structure is the transposition table, which is treated as a lockless
// "racy" cache (see tt.cpp / design notes). Threads diverge naturally because
// their TT contents differ moment to moment, so they explore different parts of
// the tree; the shared TT lets each thread reuse the others' discoveries, and
// the team reaches a greater depth in the same wall-clock time than one thread.
// Thread 0 is the "main" thread: it owns the clock and prints UCI info; helper
// threads just search and feed the TT until the main thread raises stop_flag.

#include "search.h"
#include "eval.h"
#include "tt.h"
#include "bitboard.h"
#include <cmath>
#include <cstring>
#include <algorithm>
#include <chrono>
#include <vector>
#include <thread>
#include <memory>
#include <string>

namespace Search {

std::atomic<bool> stop_flag(false);
std::function<void(const SearchInfo&)> info_callback;

namespace {

// ------------------------- Tunables -------------------------
constexpr int ASPIRATION_DELTA = 18;
constexpr int RFP_MAX_DEPTH    = 8;
constexpr int RFP_MARGIN       = 80;
constexpr int RAZOR_MAX_DEPTH  = 3;
constexpr int RAZOR_MARGIN     = 300;
constexpr int FUTILITY_MAX_DEPTH = 7;
constexpr int FUTILITY_MARGIN  = 100;
constexpr int LMR_MIN_DEPTH    = 3;
constexpr int LMR_MIN_MOVES    = 3;
constexpr int NULL_MIN_DEPTH   = 2;
constexpr int IID_MIN_DEPTH    = 5;
constexpr int CHECK_EXT        = 1;

// Move-ordering bonuses
constexpr int MO_TT          = 1 << 28;
constexpr int MO_GOOD_CAP    = 1 << 24;
constexpr int MO_KILLER1     = 1 << 22;
constexpr int MO_KILLER2     = (1 << 22) - 1;
constexpr int MO_COUNTER     = 1 << 21;
constexpr int MO_BAD_CAP     = -(1 << 16);

// Reduction / pruning tables (read-only after init -> safe to share)
int LMR[64][64];
int LMP_TABLE[2][16];

// Per-ply search stack node.
struct Stack {
    Move pv[MAX_PLY];
    int  pv_len;
    Move excluded;
    Move killers[2];
    Move move;
    int  static_eval;
    int  ply;
    int  move_count;
    Piece moved_piece;
};

// ----------------------------------------------------------------------
// Thread: ALL per-search mutable state lives here, one instance per thread.
// Nothing in here is shared between threads, so there are no data races on
// any of it. The only shared state in the whole search is the TT (racy by
// design) and the atomic stop_flag.
// ----------------------------------------------------------------------
struct Thread {
    Position  pos;                    // this thread's own board to make/unmake on
    StateInfo root_si;                // root state for pos.set()
    int       id = 0;
    bool      is_main = false;

    int   history[2][64][64];         // [stm][from][to]
    Move  countermoves[16][64];       // [moving_piece][to_sq]
    Stack stack[MAX_PLY + 10];

    int64_t nodes = 0;
    int     seldepth = 0;

    // Results of this thread's iterative deepening.
    Move root_best_move = MOVE_NONE;
    int  root_best_score = 0;
    int  completed_depth = 0;

    void clear_tables() {
        std::memset(history, 0, sizeof(history));
        std::memset(countermoves, 0, sizeof(countermoves));
    }
};

// The thread pool. unique_ptr so each Thread has a stable address even if the
// vector reallocates, and so the (large) Thread objects live on the heap.
std::vector<std::unique_ptr<Thread>> g_threads;

// Search-wide limits. Written once in go() before any thread starts, then only
// read by the threads -> no synchronization needed.
std::chrono::steady_clock::time_point start_time;
int64_t time_limit_ms;
int64_t soft_time_limit_ms;
int64_t node_limit;
int     max_depth_limit;
bool    g_exact_time;     // true for `go movetime` — use the whole budget

int elapsed_ms() {
    return int(std::chrono::duration<double, std::milli>(
        std::chrono::steady_clock::now() - start_time).count());
}

int64_t total_nodes() {
    int64_t n = 0;
    for (auto& t : g_threads) n += t->nodes;
    return n;
}

// Termination test. Every thread checks the shared stop_flag (cheap atomic
// load). Only the main thread looks at the clock; when it decides time is up
// it raises stop_flag so the helpers see it on their next check.
bool time_up(Thread& th) {
    if (stop_flag.load(std::memory_order_relaxed)) return true;
    if (!th.is_main) return false;
    if ((th.nodes & 2047) != 0) return false;          // only poll occasionally
    if (node_limit && total_nodes() >= node_limit) { stop_flag.store(true); return true; }
    if (time_limit_ms && elapsed_ms() >= time_limit_ms) { stop_flag.store(true); return true; }
    return false;
}

int score_capture(const Position& pos, Move m) {
    PieceType victim = type_of(pos.piece_at(to_sq(m)));
    PieceType attacker = type_of(pos.piece_at(from_sq(m)));
    if (is_ep(m)) victim = PAWN;
    return int(victim) * 16 - int(attacker);
}

void score_moves(Thread& th, const Position& pos, MoveList& list, int* scores,
                 Move tt_move, Move killer1, Move killer2, Move counter) {
    Color stm = pos.side_to_move();
    for (int i = 0; i < list.size(); ++i) {
        Move m = list[i];
        int sc;
        if (m == tt_move) {
            sc = MO_TT;
        } else if (pos.is_capture_or_promo(m)) {
            int mvv = score_capture(pos, m);
            if (is_promo(m) && promo_type(m) == QUEEN) mvv += 800;
            if (pos.see_ge(m, 0)) sc = MO_GOOD_CAP + mvv;
            else                  sc = MO_BAD_CAP + mvv;
        } else if (m == killer1) {
            sc = MO_KILLER1;
        } else if (m == killer2) {
            sc = MO_KILLER2;
        } else if (m == counter) {
            sc = MO_COUNTER;
        } else {
            sc = th.history[stm][from_sq(m)][to_sq(m)];
        }
        scores[i] = sc;
    }
}

Move pick_next(MoveList& list, int* scores, int from_idx) {
    int best = from_idx;
    for (int i = from_idx + 1; i < list.size(); ++i)
        if (scores[i] > scores[best]) best = i;
    std::swap(list[from_idx], list[best]);
    std::swap(scores[from_idx], scores[best]);
    return list[from_idx];
}

void update_history(int& h, int bonus) {
    h += bonus - h * std::abs(bonus) / 16384;
}

// ---------- Quiescence -------------------------------------
int qsearch(Position& pos, int alpha, int beta, int ply, Stack* ss, Thread& th) {
    if (time_up(th)) return 0;
    ++th.nodes;
    if (ply > th.seldepth) th.seldepth = ply;

    if (pos.is_draw(ply)) return 0;
    if (ply >= MAX_PLY - 1) return Eval::evaluate(pos);

    bool in_check = pos.in_check();

    TTEntry* tte; bool hit;
    TT::probe(pos.zobrist(), tte, hit);
    Move tt_move = hit ? tte->move : MOVE_NONE;
    int  tt_score = hit ? TT::score_from_tt(tte->score, ply) : VALUE_NONE;
    if (hit && tte->bound() != TT_NONE) {
        if (tte->bound() == TT_EXACT) return tt_score;
        if (tte->bound() == TT_LOWER && tt_score >= beta) return tt_score;
        if (tte->bound() == TT_UPPER && tt_score <= alpha) return tt_score;
    }

    int stand_pat;
    int best_value;
    if (in_check) {
        stand_pat = -VALUE_INF;
        best_value = -VALUE_INF;
    } else {
        stand_pat = (hit && tte->static_eval != VALUE_NONE) ? tte->static_eval : Eval::evaluate(pos);
        if (stand_pat >= beta) return stand_pat;
        if (stand_pat > alpha) alpha = stand_pat;
        best_value = stand_pat;
    }

    MoveList list;
    if (in_check) generate<GEN_ALL>(pos, list);
    else          generate<GEN_CAPTURES>(pos, list);

    int scores[MAX_MOVES];
    score_moves(th, pos, list, scores, tt_move, MOVE_NONE, MOVE_NONE, MOVE_NONE);

    Move best_move = MOVE_NONE;
    int  alpha_orig = alpha;
    int  move_count = 0;

    for (int i = 0; i < list.size(); ++i) {
        Move m = pick_next(list, scores, i);
        if (!pos.is_legal(m)) continue;

        if (!in_check && !is_promo(m)) {
            int delta = 200;
            Piece cap = pos.piece_at(to_sq(m));
            int cap_v = (cap == NO_PIECE) ? Eval::MATERIAL_MG[PAWN] : Eval::MATERIAL_MG[type_of(cap)];
            if (stand_pat + cap_v + delta < alpha) continue;
            if (!pos.see_ge(m, 0)) continue;
        }

        StateInfo st;
        pos.make_move(m, st);
        int v = -qsearch(pos, -beta, -alpha, ply + 1, ss + 1, th);
        pos.unmake_move(m);
        ++move_count;

        if (time_up(th)) return 0;
        if (v > best_value) {
            best_value = v;
            best_move = m;
            if (v > alpha) {
                alpha = v;
                if (v >= beta) break;
            }
        }
    }

    if (in_check && move_count == 0) return mated_in(ply);

    TTBound bound = (best_value >= beta) ? TT_LOWER
                  : (best_value > alpha_orig) ? TT_EXACT : TT_UPPER;
    TT::store(pos.zobrist(), best_move, TT::score_to_tt(best_value, ply),
              in_check ? VALUE_NONE : stand_pat, 0, bound);
    return best_value;
}

// ---------- Negamax ----------------------------------------
template<bool PV>
int search(Position& pos, int alpha, int beta, int depth, int ply,
           Stack* ss, bool cut_node, Thread& th) {
    if (PV) ss->pv[0] = MOVE_NONE;
    if (depth <= 0) return qsearch(pos, alpha, beta, ply, ss, th);
    if (time_up(th)) return 0;
    ++th.nodes;
    if (ply > th.seldepth) th.seldepth = ply;

    bool root = (ply == 0);
    bool in_check = pos.in_check();

    if (!root) {
        if (pos.is_draw(ply)) return 0;
        if (ply >= MAX_PLY - 1) return in_check ? 0 : Eval::evaluate(pos);
        alpha = std::max(alpha, mated_in(ply));
        beta  = std::min(beta,  mate_in(ply + 1));
        if (alpha >= beta) return alpha;
    }

    TTEntry* tte; bool hit;
    Move excluded = ss->excluded;
    U64 key = pos.zobrist();
    TT::probe(key, tte, hit);
    Move tt_move = (hit && !excluded) ? tte->move : MOVE_NONE;
    int  tt_depth = hit ? tte->depth : 0;
    int  tt_score = hit ? TT::score_from_tt(tte->score, ply) : VALUE_NONE;
    TTBound tt_bound = hit ? tte->bound() : TT_NONE;

    if (!PV && !excluded && hit && tt_depth >= depth) {
        if (tt_bound == TT_EXACT) return tt_score;
        if (tt_bound == TT_LOWER && tt_score >= beta) return tt_score;
        if (tt_bound == TT_UPPER && tt_score <= alpha) return tt_score;
    }

    int static_eval;
    if (in_check) static_eval = VALUE_NONE;
    else if (hit && tte->static_eval != VALUE_NONE) static_eval = tte->static_eval;
    else static_eval = Eval::evaluate(pos);
    ss->static_eval = static_eval;

    bool improving = !in_check && ply >= 2 && (ss - 2)->static_eval != VALUE_NONE
                     && static_eval > (ss - 2)->static_eval;

    if (!PV && !in_check && !excluded) {
        if (depth <= RFP_MAX_DEPTH
            && static_eval - RFP_MARGIN * (depth - improving) >= beta
            && !is_mate_score(beta)) {
            return static_eval;
        }

        if (depth <= RAZOR_MAX_DEPTH
            && static_eval + RAZOR_MARGIN * depth <= alpha) {
            int q = qsearch(pos, alpha, beta, ply, ss, th);
            if (q <= alpha) return q;
        }

        if (depth >= NULL_MIN_DEPTH
            && static_eval >= beta
            && pos.non_pawn_material(pos.side_to_move()) > 0
            && (ss - 1)->move != MOVE_NULL
            && !is_mate_score(beta)) {
            int R = 3 + depth / 4 + std::min(3, (static_eval - beta) / 200);
            int nd = std::max(1, depth - R);
            StateInfo st;
            pos.make_null(st);
            (ss + 1)->move = MOVE_NULL;
            (ss + 1)->excluded = MOVE_NONE;
            int v = -search<false>(pos, -beta, -beta + 1, nd, ply + 1, ss + 1, !cut_node, th);
            pos.unmake_null();
            if (v >= beta) {
                if (is_mate_score(v)) v = beta;
                return v;
            }
        }
    }

    if (PV && depth >= IID_MIN_DEPTH && !tt_move) {
        search<PV>(pos, alpha, beta, depth - 2, ply, ss, cut_node, th);
        TT::probe(key, tte, hit);
        if (hit) tt_move = tte->move;
    }

    MoveList list;
    generate<GEN_ALL>(pos, list);
    int scores[MAX_MOVES];
    Move counter = (ply > 0 && (ss-1)->move != MOVE_NONE && (ss-1)->move != MOVE_NULL)
                 ? th.countermoves[(ss-1)->moved_piece][to_sq((ss-1)->move)]
                 : MOVE_NONE;
    score_moves(th, pos, list, scores, tt_move, ss->killers[0], ss->killers[1], counter);

    int best_value = -VALUE_INF;
    Move best_move = MOVE_NONE;
    int  legal_moves = 0;
    int  quiet_count = 0;
    Move quiets_tried[64];

    bool skip_quiets = false;

    for (int i = 0; i < list.size(); ++i) {
        Move m = pick_next(list, scores, i);
        if (m == excluded) continue;
        if (!pos.is_legal(m)) continue;

        bool is_cap = pos.is_capture_or_promo(m);
        bool is_quiet = !is_cap;
        if (skip_quiets && is_quiet && !pos.gives_check(m)) continue;

        ++legal_moves;
        ss->move_count = legal_moves;
        ss->move = m;
        ss->moved_piece = pos.piece_at(from_sq(m));

        int extension = 0;
        bool gives_check = pos.gives_check(m);
        if (gives_check) extension = CHECK_EXT;

        if (!PV && !in_check && !is_cap && depth <= 8 && !gives_check
            && legal_moves > LMP_TABLE[improving][std::min(depth, 15)]) {
            skip_quiets = true;
        }

        if (!PV && !in_check && !is_cap && depth <= FUTILITY_MAX_DEPTH
            && !gives_check && !is_mate_score(alpha)
            && static_eval + FUTILITY_MARGIN * depth <= alpha) {
            skip_quiets = true;
            continue;
        }

        if (!root && depth <= 8) {
            int see_threshold = is_cap ? (-30 * depth) : (-60 * depth);
            if (!pos.see_ge(m, see_threshold)) continue;
        }

        int new_depth = depth - 1 + extension;
        StateInfo st;
        pos.make_move(m, st);
        (ss + 1)->pv[0] = MOVE_NONE;

        int v;
        if (legal_moves == 1) {
            v = -search<PV>(pos, -beta, -alpha, new_depth, ply + 1, ss + 1, !cut_node, th);
        } else {
            int r = 0;
            if (depth >= LMR_MIN_DEPTH && legal_moves >= LMR_MIN_MOVES && !in_check) {
                r = LMR[std::min(depth, 63)][std::min(legal_moves, 63)];
                if (!PV) ++r;
                if (cut_node) ++r;
                if (is_cap) r -= 1;
                if (!improving) ++r;
                if (gives_check) r -= 1;
                int h = th.history[pos.side_to_move() ^ 1][from_sq(m)][to_sq(m)];
                r -= h / 8192;
                if (r < 0) r = 0;
                if (r > new_depth - 1) r = new_depth - 1;
            }
            v = -search<false>(pos, -alpha - 1, -alpha, new_depth - r, ply + 1, ss + 1, true, th);
            if (v > alpha && r > 0) {
                v = -search<false>(pos, -alpha - 1, -alpha, new_depth, ply + 1, ss + 1, !cut_node, th);
            }
            if (PV && v > alpha && v < beta) {
                v = -search<PV>(pos, -beta, -alpha, new_depth, ply + 1, ss + 1, false, th);
            }
        }
        pos.unmake_move(m);

        if (time_up(th)) return 0;

        if (v > best_value) {
            best_value = v;
            best_move = m;
            if (PV) {
                ss->pv[0] = m;
                int j = 0;
                while ((ss + 1)->pv[j] != MOVE_NONE && j < MAX_PLY - 2) {
                    ss->pv[j + 1] = (ss + 1)->pv[j];
                    ++j;
                }
                ss->pv[j + 1] = MOVE_NONE;
                ss->pv_len = j + 1;
            }
            if (v > alpha) {
                alpha = v;
                if (v >= beta) {
                    if (is_quiet) {
                        if (ss->killers[0] != m) {
                            ss->killers[1] = ss->killers[0];
                            ss->killers[0] = m;
                        }
                        int bonus = std::min(depth * depth, 400);
                        update_history(th.history[pos.side_to_move()][from_sq(m)][to_sq(m)], bonus);
                        for (int j = 0; j < quiet_count; ++j) {
                            update_history(th.history[pos.side_to_move()][from_sq(quiets_tried[j])][to_sq(quiets_tried[j])], -bonus);
                        }
                        if (ply > 0) {
                            Piece prev_pc = (ss - 1)->moved_piece;
                            Square prev_to = to_sq((ss - 1)->move);
                            if ((ss - 1)->move != MOVE_NULL && (ss - 1)->move != MOVE_NONE)
                                th.countermoves[prev_pc][prev_to] = m;
                        }
                    }
                    break;
                }
            }
        }
        if (is_quiet) {
            if (quiet_count < 64) quiets_tried[quiet_count++] = m;
        }
    }

    if (legal_moves == 0) {
        if (excluded) return alpha;
        return in_check ? mated_in(ply) : 0;
    }

    TTBound bound = (best_value >= beta) ? TT_LOWER
                  : ((PV && best_move) ? TT_EXACT : TT_UPPER);
    if (!excluded)
        TT::store(key, best_move, TT::score_to_tt(best_value, ply), static_eval, depth, bound);

    return best_value;
}

// ---------- Per-thread iterative deepening loop -------------
void thread_loop(Thread& th) {
    // Initialize this thread's search stack (with 4 sentinel slots below ply 0).
    Stack* ss = th.stack + 4;
    for (int i = -4; i < MAX_PLY + 6; ++i) {
        Stack& s = th.stack[i + 4];
        s.pv[0] = MOVE_NONE; s.pv_len = 0; s.excluded = MOVE_NONE;
        s.killers[0] = s.killers[1] = MOVE_NONE;
        s.move = MOVE_NONE; s.moved_piece = NO_PIECE;
        s.static_eval = VALUE_NONE; s.ply = i; s.move_count = 0;
    }
    th.nodes = 0;
    th.seldepth = 0;
    th.root_best_move = MOVE_NONE;
    th.root_best_score = 0;
    th.completed_depth = 0;

    int prev_score = 0;

    for (int depth = 1; depth <= max_depth_limit; ++depth) {
        int delta = ASPIRATION_DELTA;
        int alpha = (depth >= 4) ? std::max(-VALUE_INF, prev_score - delta) : -VALUE_INF;
        int beta  = (depth >= 4) ? std::min( VALUE_INF, prev_score + delta) :  VALUE_INF;
        int score;

        while (true) {
            score = search<true>(th.pos, alpha, beta, depth, 0, ss, false, th);
            if (time_up(th)) break;
            if (score <= alpha) {
                beta = (alpha + beta) / 2;
                alpha = std::max(-VALUE_INF, alpha - delta);
                delta += delta / 2 + 5;
            } else if (score >= beta) {
                beta = std::min(VALUE_INF, beta + delta);
                delta += delta / 2 + 5;
            } else {
                break;
            }
            if (delta > 1000) { alpha = -VALUE_INF; beta = VALUE_INF; }
        }

        // Abandon this (incomplete) depth if we were stopped, but always keep
        // at least the depth-1 result so a move is available.
        if (stop_flag.load(std::memory_order_relaxed) && depth > 1) break;

        if (ss->pv[0] != MOVE_NONE) {
            th.root_best_move = ss->pv[0];
            th.root_best_score = score;
            prev_score = score;
        }
        th.completed_depth = depth;

        // Only the main thread reports to the GUI.
        if (th.is_main && info_callback) {
            SearchInfo info;
            info.depth = depth;
            int sd = 0;
            for (auto& t : g_threads) sd = std::max(sd, t->seldepth);
            info.seldepth = sd;
            info.score = score;
            info.nodes = total_nodes();
            info.time_ms = elapsed_ms();
            info.hashfull = TT::hashfull();
            int j = 0;
            while (j < MAX_PLY && ss->pv[j] != MOVE_NONE) { info.pv[j] = ss->pv[j]; ++j; }
            info.pv_len = j;
            info_callback(info);
        }

        // Main thread owns the soft time cutoff between iterations. For a
        // fixed `movetime` search we use the whole budget (the hard limit in
        // time_up stops us); the predictive cutoff is only for game clocks.
        if (th.is_main && !g_exact_time && soft_time_limit_ms
            && elapsed_ms() * 2 > soft_time_limit_ms)
            break;
    }

    // When the main thread is done, tell every helper to stop too.
    if (th.is_main) stop_flag.store(true);
}

} // anonymous namespace

void init() {
    for (int d = 0; d < 64; ++d) {
        for (int n = 0; n < 64; ++n) {
            if (d < 1 || n < 1) { LMR[d][n] = 0; continue; }
            double r = 0.75 + std::log(d) * std::log(n) / 2.25;
            LMR[d][n] = int(r);
        }
    }
    for (int d = 0; d < 16; ++d) {
        LMP_TABLE[0][d] = 3 + d * d / 2;
        LMP_TABLE[1][d] = 4 + d * d;
    }
    if (g_threads.empty()) set_threads(1);
}

void clear() {
    for (auto& t : g_threads) t->clear_tables();
}

void set_threads(int n) {
    if (n < 1)   n = 1;
    if (n > 256) n = 256;
    g_threads.clear();
    for (int i = 0; i < n; ++i) {
        auto t = std::make_unique<Thread>();
        t->id = i;
        t->is_main = (i == 0);
        t->clear_tables();
        g_threads.push_back(std::move(t));
    }
}

namespace {
int64_t pick_time_budget(const Limits& limits, Color stm) {
    if (limits.infinite) return 0;
    if (limits.movetime) return limits.movetime;
    int64_t our_time = (stm == WHITE) ? limits.wtime : limits.btime;
    int64_t our_inc  = (stm == WHITE) ? limits.winc  : limits.binc;
    if (our_time <= 0) return 0;
    int mtg = limits.movestogo ? limits.movestogo : 30;
    int64_t budget = our_time / (mtg + 2) + our_inc / 2;
    budget = std::min<int64_t>(budget, our_time - 50);
    if (budget < 10) budget = 10;
    return budget;
}
} // anonymous namespace

Move go(Position& pos, const Limits& limits) {
    stop_flag.store(false);
    start_time = std::chrono::steady_clock::now();
    max_depth_limit = limits.depth ? limits.depth : MAX_PLY;
    node_limit = limits.nodes;
    int64_t budget = pick_time_budget(limits, pos.side_to_move());
    soft_time_limit_ms = budget;
    time_limit_ms = budget * 4;
    if (limits.infinite || limits.movetime) time_limit_ms = limits.movetime ? limits.movetime : 0;
    if (limits.movetime) soft_time_limit_ms = limits.movetime;
    g_exact_time = (limits.movetime != 0);

    TT::new_search();
    if (g_threads.empty()) set_threads(1);

    // Give every thread its own independent copy of the root position, and
    // decay its history table so old data fades but recent data still helps.
    std::string root_fen = pos.fen();
    for (auto& t : g_threads) {
        t->pos.set(root_fen, &t->root_si);
        for (int c = 0; c < 2; ++c)
            for (int f = 0; f < 64; ++f)
                for (int s = 0; s < 64; ++s)
                    t->history[c][f][s] /= 2;
    }

    // Launch helper threads (ids 1..n-1); the main thread (id 0) runs here.
    std::vector<std::thread> pool;
    for (size_t i = 1; i < g_threads.size(); ++i)
        pool.emplace_back(thread_loop, std::ref(*g_threads[i]));

    thread_loop(*g_threads[0]);     // main thread; raises stop_flag when finished

    for (auto& th : pool) th.join();

    Move best = g_threads[0]->root_best_move;
    if (best == MOVE_NONE) {
        // Safety net: ensure we always return a legal move.
        MoveList ml;
        generate<GEN_ALL>(pos, ml);
        for (int i = 0; i < ml.size(); ++i)
            if (pos.is_legal(ml[i])) { best = ml[i]; break; }
    }
    return best;
}

} // namespace Search
