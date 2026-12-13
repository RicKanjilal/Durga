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
#include "movepick.h"
#include "tb.h"
#include <cctype>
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
int multi_pv = 1;
int move_overhead_ms = 10;
int tb_probe_depth = 1;

namespace {

// ------------------------- Tunables -------------------------
// TUNE(name, default, min, max): a compile-time constant in a normal build.
// With -DDURGA_TUNE (make tune-build) it is a variable exposed as a UCI spin
// option, so that bench/spsa.py can tune it by self-play.
#ifdef DURGA_TUNE
struct TuneEntry { const char* name; int* value; int def, lo, hi; };
std::vector<TuneEntry>& tune_registry() { static std::vector<TuneEntry> r; return r; }
struct TuneReg { TuneReg(const char* n, int* v, int lo, int hi) { tune_registry().push_back({n, v, *v, lo, hi}); } };
#define TUNE(name, def, lo, hi) int name = def; TuneReg tune_reg_##name(#name, &name, lo, hi);
#else
#define TUNE(name, def, lo, hi) constexpr int name = def;
#endif

TUNE(ASPIRATION_DELTA, 17, 6, 40)
TUNE(RFP_MARGIN, 83, 40, 150)
TUNE(RAZOR_MARGIN, 309, 150, 500)
TUNE(FUTILITY_MARGIN, 85, 50, 200)
TUNE(NMP_BASE, 213, 128, 320)          // null-move reduction = (NMP_BASE + depth * NMP_DEPTH) / 64 + eval term
TUNE(NMP_DEPTH, 18, 8, 32)
TUNE(NMP_EVAL_DIV, 204, 100, 400)
TUNE(PROBCUT_MARGIN, 200, 100, 350)
TUNE(PROBCUT_IMPROVING, 56, 0, 120)
TUNE(SE_BETA, 31, 8, 64)               // singular bound = tt score - depth * SE_BETA / 16
TUNE(SE_DOUBLE, 25, 4, 60)             // margin below the singular bound for a double extension
TUNE(HIST_PRUNE, 3515, 1500, 8000)     // history pruning threshold per depth
TUNE(SEE_CAPTURE, 41, 10, 80)          // SEE pruning thresholds per depth
TUNE(SEE_QUIET, 57, 20, 120)
TUNE(LMR_HIST_DIV, 11407, 5000, 24000)
TUNE(LMR_BASE, 30, -50, 150)           // late-move reduction = LMR_BASE/100 + ln(depth) ln(moves) / (LMR_DIV/100)
TUNE(LMR_DIV, 222, 150, 350)
// Adjustments to the late-move reduction, in 1/1024 of a ply.
TUNE(LMR_NON_PV, 1154, 0, 2048)
TUNE(LMR_CUT_NODE, 961, 0, 2048)
TUNE(LMR_CAPTURE, 1001, 0, 2048)        // less for captures
TUNE(LMR_NOT_IMPROVING, 925, 0, 2048)
TUNE(LMR_CHECK, 949, 0, 2048)          // less for checking moves
TUNE(LMR_TT_CAPTURE, 1113, 0, 2048)     // more for quiets when the TT move is a capture
TUNE(LMR_CORR, 13, 0, 48)               // less per centipawn of correction: the evaluation is unreliable here
TUNE(LMR_DEEPER, 39, 0, 120)            // re-search one ply deeper when the reduced search beat the best by this much
TUNE(LMR_SHALLOWER, 8, 0, 40)           // and one ply shallower when it beat it by less than this
// Correction-history weights, in 1/128: how much of each table's learned
// error is added to the static evaluation.
TUNE(CORR_W_PAWN, 122, 0, 256)
TUNE(CORR_W_NONPAWN, 94, 0, 256)
TUNE(CORR_W_MINOR, 66, 0, 256)
TUNE(CORR_W_MAJOR, 49, 0, 256)
TUNE(CORR_W_CONT, 69, 0, 256)
#ifdef DURGA_TUNE
// Tuning build only: scales (percent) on groups of evaluation weights, so that
// bench/spsa.py can tune the evaluation by playing games. The values it finds
// are written into eval_params.inc by `bench/spsa.py --apply`.
TUNE(EV_KNIGHT, 100, 80, 120) TUNE(EV_BISHOP, 100, 80, 120) TUNE(EV_ROOK, 100, 80, 120) TUNE(EV_QUEEN, 100, 80, 120)
TUNE(EV_PSQT_MG, 100, 50, 150) TUNE(EV_PSQT_EG, 100, 50, 150)
TUNE(EV_MOBILITY_MG, 100, 50, 150) TUNE(EV_MOBILITY_EG, 100, 50, 150)
TUNE(EV_PAWNS_MG, 100, 50, 150) TUNE(EV_PAWNS_EG, 100, 50, 150)
TUNE(EV_PASSED_MG, 100, 50, 150) TUNE(EV_PASSED_EG, 100, 50, 150)
TUNE(EV_PIECES_MG, 100, 50, 150) TUNE(EV_PIECES_EG, 100, 50, 150)
TUNE(EV_KINGPAWNS_MG, 100, 50, 150) TUNE(EV_KINGPAWNS_EG, 100, 50, 150)
TUNE(EV_THREATS_MG, 100, 50, 150) TUNE(EV_THREATS_EG, 100, 50, 150)
TUNE(EV_SAFETY, 100, 50, 150)
TUNE(EV_TEMPO, 100, 0, 300)
void apply_eval_scales() {
    using namespace Eval;
    tune_scale(MATERIAL + 1, 1, EV_KNIGHT, EV_KNIGHT);
    tune_scale(MATERIAL + 2, 1, EV_BISHOP, EV_BISHOP);
    tune_scale(MATERIAL + 3, 1, EV_ROOK, EV_ROOK);
    tune_scale(MATERIAL + 4, 1, EV_QUEEN, EV_QUEEN);
    tune_scale(PSQT, PSQT_END - PSQT + 1, EV_PSQT_MG, EV_PSQT_EG);
    tune_scale(MOB_KNIGHT, MOB_QUEEN_END - MOB_KNIGHT + 1, EV_MOBILITY_MG, EV_MOBILITY_EG);
    tune_scale(PAWN_ISOLATED, PAWN_CONNECTED_END - PAWN_ISOLATED + 1, EV_PAWNS_MG, EV_PAWNS_EG);
    tune_scale(PASSED_RANK, PASSED_ROOK_BEHIND_END - PASSED_RANK + 1, EV_PASSED_MG, EV_PASSED_EG);
    tune_scale(BISHOP_PAIR, 1, EV_PIECES_MG, EV_PIECES_EG);
    tune_scale(KNIGHT_OUTPOST, ROOK_SEVENTH_END - KNIGHT_OUTPOST + 1, EV_PIECES_MG, EV_PIECES_EG);
    tune_scale(SHELTER, STORM_END - SHELTER + 1, EV_KINGPAWNS_MG, EV_KINGPAWNS_EG);
    tune_scale(THREAT_BY_PAWN, PAWN_PUSH_THREAT_END - THREAT_BY_PAWN + 1, EV_THREATS_MG, EV_THREATS_EG);
    tune_scale(SAFETY_ATTACKER, NPARAMS - SAFETY_ATTACKER, EV_SAFETY, EV_SAFETY);
    tune_scale(TEMPO, 1, EV_TEMPO, EV_TEMPO);
}
#endif
constexpr int RFP_MAX_DEPTH    = 8;
constexpr int RAZOR_MAX_DEPTH  = 3;
constexpr int FUTILITY_MAX_DEPTH = 7;
constexpr int LMR_MIN_DEPTH    = 3;
constexpr int LMR_MIN_MOVES    = 3;
constexpr int NULL_MIN_DEPTH   = 2;
constexpr int IIR_MIN_DEPTH    = 4;
constexpr int CHECK_EXT        = 1;
constexpr int SE_MIN_DEPTH     = 7;     // singular extension search from this depth
constexpr int PROBCUT_MIN_DEPTH = 5;
constexpr int VALUE_TB_WIN     = 30000;  // tablebase win; below the mate range, above any evaluation
constexpr int CORR_SIZE        = 16384;
constexpr int CORR_GRAIN       = 256;
constexpr int CORR_MAX         = 64 * CORR_GRAIN;   // at most 64 cp of correction per table
constexpr int CORR_CONT_SIZE   = 1 << 20;           // [piece, to] of the last move x [piece, to] of the one before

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
    int  dext;           // double extensions on the path to this node
    PieceTo* cont;       // continuation-history table of the move made at this ply (never null)
};

// One legal move at the root, with the result of its latest search. Root moves
// are kept sorted best-first; root_moves[0] is always the move we would play,
// including when a search is interrupted mid-iteration.
struct RootMove {
    Move move = MOVE_NONE;
    int  score = -VALUE_INF;        // -VALUE_INF = not (yet) resolved in this iteration
    int  prev_score = -VALUE_INF;   // score at the end of the previous iteration
    Bound bound = BOUND_EXACT;      // what `score` is: exact, or a bound from an aspiration window
    int64_t nodes = 0;              // nodes spent below this move (this thread, whole search)
    int  seldepth = 0;
    Move pv[MAX_PLY];
    int  pv_len = 0;
};

// ----------------------------------------------------------------------
// Thread: ALL per-search mutable state lives here, one instance per thread.
// Nothing in here is shared between threads, so there are no data races on
// any of it. The only shared state in the whole search is the TT (racy by
// design) and the atomic stop_flag.
// ----------------------------------------------------------------------
struct Thread {
    Position  pos;                    // this thread's own board to make/unmake on
    std::vector<StateInfo> game_states;   // state chain for the game history up to the root
    std::vector<RootMove>  root_moves;
    int       pv_idx = 0;             // MultiPV line currently being searched
    int       id = 0;
    bool      is_main = false;

    History   hist;                   // move-ordering statistics
    // Correction history: how far the search result has recently been from
    // the static evaluation, for positions with this pawn structure.
    int16_t   corr[2][CORR_SIZE];
    // The same, for the non-pawn pieces of each colour, for the minor pieces
    // and the major pieces (each with both kings), and for the last two moves.
    int16_t   corr_np[2][2][CORR_SIZE];
    int16_t   corr_minor[2][CORR_SIZE];
    int16_t   corr_major[2][CORR_SIZE];
    int16_t   corr_cont[CORR_CONT_SIZE];
    Stack stack[MAX_PLY + 10];

    // Written by the owning thread only; read by the main thread for the
    // node total, hence atomic (relaxed, no contention).
    std::atomic<int64_t> nodes{0};
    std::atomic<int64_t> tb_hits{0};
    int     seldepth = 0;
    int     completed_depth = 0;
    int     root_depth = 0;           // depth of the iteration in progress

    void count_node() { nodes.store(nodes.load(std::memory_order_relaxed) + 1, std::memory_order_relaxed); }
    int64_t node_count() const { return nodes.load(std::memory_order_relaxed); }

    RootMove* find_root_move(Move m) {
        for (size_t i = pv_idx; i < root_moves.size(); ++i)
            if (root_moves[i].move == m) return &root_moves[i];
        return nullptr;
    }

    void clear_tables() {
        hist.clear();
        std::memset(corr, 0, sizeof(corr));
        std::memset(corr_np, 0, sizeof(corr_np));
        std::memset(corr_minor, 0, sizeof(corr_minor));
        std::memset(corr_major, 0, sizeof(corr_major));
        std::memset(corr_cont, 0, sizeof(corr_cont));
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
int64_t soft_node_limit;
int     max_depth_limit;
int     g_tb_limit;       // probe positions with at most this many pieces (0 = no probing in the search)
bool    g_exact_time;     // true for `go movetime` — use the whole budget
bool    g_infinite;       // `go infinite`: never finish before `stop`

int elapsed_ms() {
    return int(std::chrono::duration<double, std::milli>(
        std::chrono::steady_clock::now() - start_time).count());
}

int64_t total_nodes() {
    int64_t n = 0;
    for (auto& t : g_threads) n += t->node_count();
    return n;
}

int64_t total_tb_hits() {
    int64_t n = 0;
    for (auto& t : g_threads) n += t->tb_hits.load(std::memory_order_relaxed);
    return n;
}

// Termination test. Every thread checks the shared stop_flag (cheap atomic
// load). Only the main thread looks at the clock; when it decides time is up
// it raises stop_flag so the helpers see it on their next check.
bool time_up(Thread& th) {
    // Depth 1 always runs to completion, whatever the limits and even after a
    // `stop`: it is a few hundred nodes at most, and it guarantees a searched
    // best move with an info line behind every `bestmove`.
    if (th.completed_depth == 0) return false;
    if (stop_flag.load(std::memory_order_relaxed)) return true;
    if (!th.is_main) return false;
    int64_t n = th.node_count();
    // Single-threaded `go nodes N` is honoured exactly (reproducible matches,
    // data generation); with helpers the total is polled like the clock.
    if (node_limit && g_threads.size() == 1 && n >= node_limit) { stop_flag.store(true); return true; }
    if ((n & 1023) != 0) return false;                 // only poll occasionally
    if (node_limit && total_nodes() >= node_limit) { stop_flag.store(true); return true; }
    if (time_limit_ms && elapsed_ms() >= time_limit_ms) { stop_flag.store(true); return true; }
    return false;
}

int stat_bonus(int depth) {
    return std::min(16 * depth * depth + 32 * depth + 16, 1600);
}

// Continuation history: the move (pc, to) in the context of the moves made
// 1, 2 and 4 plies earlier.
// A stack slot without a real move (below the root, or a null move) points at
// the shared sentinel table, which must stay all-zero: it is read like any
// other table, and near the root several of the three slots alias it.
void update_continuation(Stack* ss, Piece pc, Square to, int bonus) {
    for (int i : {1, 2, 4})
        if ((ss - i)->moved_piece != NO_PIECE)
            History::update((*(ss - i)->cont)[pc][to], bonus);
}

int quiet_history(const Thread& th, const Position& pos, const Stack* ss, Move m) {
    Piece pc = pos.piece_at(from_sq(m));
    Square to = to_sq(m);
    return 2 * th.hist.butterfly[pos.side_to_move()][from_sq(m)][to]
         + (*(ss - 1)->cont)[pc][to] + (*(ss - 2)->cont)[pc][to] + (*(ss - 4)->cont)[pc][to];
}

// Correction history. Each table remembers, for one aspect of the position
// (pawn structure, each side's pieces, minor pieces, major pieces, the last
// two moves), how far the search result has recently been from the static
// evaluation; the static evaluation is adjusted by a weighted sum of them.
struct CorrKeys {
    unsigned pawn, np[2], minor, major;
    int cont;                           // -1: no two real moves before this node
};

inline unsigned corr_hash(U64 h) {
    h ^= h >> 32;
    h *= 0x9E3779B97F4A7C15ULL;
    return unsigned(h >> 50);           // 14 bits = CORR_SIZE
}

CorrKeys corr_keys(const Position& pos, const Stack* ss) {
    constexpr U64 C1 = 0xD6E8FEB86659FD93ULL, C2 = 0xA5CB9243E1F1A7B5ULL, C3 = 0x94D049BB133111EBULL,
                  C4 = 0xBF58476D1CE4E5B9ULL, C5 = 0xC2B2AE3D27D4EB4FULL, C6 = 0x165667B19E3779F9ULL;
    CorrKeys k;
    k.pawn = unsigned(pos.pawn_zobrist() & (CORR_SIZE - 1));
    for (Color c : {WHITE, BLACK})
        k.np[c] = corr_hash(pos.pieces(c, KNIGHT) * C1 + pos.pieces(c, BISHOP) * C2 + pos.pieces(c, ROOK) * C3
                          + pos.pieces(c, QUEEN) * C4 + pos.pieces(c, KING) * C5);
    k.minor = corr_hash(pos.pieces(WHITE, KNIGHT) * C1 + pos.pieces(BLACK, KNIGHT) * C2 + pos.pieces(WHITE, BISHOP) * C3
                      + pos.pieces(BLACK, BISHOP) * C4 + pos.pieces(WHITE, KING) * C5 + pos.pieces(BLACK, KING) * C6);
    k.major = corr_hash(pos.pieces(WHITE, ROOK) * C1 + pos.pieces(BLACK, ROOK) * C2 + pos.pieces(WHITE, QUEEN) * C3
                      + pos.pieces(BLACK, QUEEN) * C4 + pos.pieces(WHITE, KING) * C5 + pos.pieces(BLACK, KING) * C6);
    k.cont = -1;
    if ((ss - 1)->moved_piece != NO_PIECE && (ss - 2)->moved_piece != NO_PIECE
        && (ss - 1)->move != MOVE_NONE && (ss - 2)->move != MOVE_NONE)
        k.cont = ((int((ss - 1)->moved_piece) * 64 + to_sq((ss - 1)->move)) << 10)
               | (int((ss - 2)->moved_piece) * 64 + to_sq((ss - 2)->move));
    return k;
}

// Static evaluation adjusted by the correction history.
int corrected_eval(const Thread& th, const Position& pos, const Stack* ss, int raw) {
    const Color us = pos.side_to_move();
    const CorrKeys k = corr_keys(pos, ss);
    int c = CORR_W_PAWN * th.corr[us][k.pawn]
          + CORR_W_NONPAWN * (th.corr_np[us][WHITE][k.np[WHITE]] + th.corr_np[us][BLACK][k.np[BLACK]])
          + CORR_W_MINOR * th.corr_minor[us][k.minor]
          + CORR_W_MAJOR * th.corr_major[us][k.major];
    if (k.cont >= 0) c += CORR_W_CONT * th.corr_cont[k.cont];
    return std::max(-VALUE_MATE_IN_MAX + 1, std::min(VALUE_MATE_IN_MAX - 1, raw + c / (128 * CORR_GRAIN)));
}

void update_correction(Thread& th, const Position& pos, const Stack* ss, int depth, int diff) {
    const Color us = pos.side_to_move();
    const CorrKeys k = corr_keys(pos, ss);
    const int scaled = std::max(-CORR_MAX, std::min(CORR_MAX, diff * CORR_GRAIN));
    const int w = std::min(16, depth + 1);
    auto learn = [&](int16_t& e) {
        int nv = (e * (256 - w) + scaled * w) / 256;
        e = int16_t(std::max(-CORR_MAX, std::min(CORR_MAX, nv)));
    };
    learn(th.corr[us][k.pawn]);
    learn(th.corr_np[us][WHITE][k.np[WHITE]]);
    learn(th.corr_np[us][BLACK][k.np[BLACK]]);
    learn(th.corr_minor[us][k.minor]);
    learn(th.corr_major[us][k.major]);
    if (k.cont >= 0) learn(th.corr_cont[k.cont]);
}

// ---------- Quiescence -------------------------------------
int qsearch(Position& pos, int alpha, int beta, int ply, Stack* ss, Thread& th) {
    if (time_up(th)) return 0;
    th.count_node();
    if (ply > th.seldepth) th.seldepth = ply;

    if (pos.is_draw(ply)) return 0;
    if (ply >= MAX_PLY - 1) return Eval::evaluate(pos);

    bool in_check = pos.in_check();

    TTData tt;
    bool hit = TT::probe(pos.zobrist(), tt);
    Move tt_move = hit ? tt.move : MOVE_NONE;
    int  tt_score = hit ? TT::score_from_tt(tt.score, ply) : VALUE_NONE;
    if (hit) {
        if (tt.bound == TT_EXACT) return tt_score;
        if (tt.bound == TT_LOWER && tt_score >= beta) return tt_score;
        if (tt.bound == TT_UPPER && tt_score <= alpha) return tt_score;
    }

    int raw_eval = VALUE_NONE;
    int stand_pat;
    int best_value;
    if (in_check) {
        stand_pat = -VALUE_INF;
        best_value = -VALUE_INF;
    } else {
        raw_eval = (hit && tt.static_eval != VALUE_NONE) ? tt.static_eval : Eval::evaluate(pos);
        stand_pat = corrected_eval(th, pos, ss, raw_eval);
        // A searched score that bounds the position from the useful side is
        // a better estimate than the static one.
        if (hit && !is_mate_score(tt_score)
            && ((tt.bound == TT_LOWER && tt_score > stand_pat) || (tt.bound == TT_UPPER && tt_score < stand_pat)))
            stand_pat = tt_score;
        if (stand_pat >= beta) return stand_pat;
        if (stand_pat > alpha) alpha = stand_pat;
        best_value = stand_pat;
    }

    MovePicker picker(pos, th.hist, tt_move);

    Move best_move = MOVE_NONE;
    int  alpha_orig = alpha;
    int  move_count = 0;

    for (Move m; (m = picker.next()) != MOVE_NONE; ) {
        if (!pos.is_legal(m)) continue;

        if (!in_check && !is_promo(m)) {
            int delta = 200;
            Piece cap = pos.piece_at(to_sq(m));
            int cap_v = (cap == NO_PIECE) ? Eval::MATERIAL_MG[PAWN] : Eval::MATERIAL_MG[type_of(cap)];
            if (stand_pat + cap_v + delta < alpha) continue;
            if (!pos.see_ge(m, 0)) continue;
        }

        // The child reads the move that led to it (correction history).
        ss->move = m;
        ss->moved_piece = pos.piece_at(from_sq(m));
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
              raw_eval, 0, bound);
    return best_value;
}

// ---------- Negamax ----------------------------------------
template<bool PV>
int search(Position& pos, int alpha, int beta, int depth, int ply,
           Stack* ss, bool cut_node, Thread& th) {
    if (PV) ss->pv[0] = MOVE_NONE;
    if (depth <= 0) return qsearch(pos, alpha, beta, ply, ss, th);
    if (time_up(th)) return 0;
    th.count_node();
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

    const int alpha_orig = alpha;

    Move excluded = ss->excluded;
    U64 key = pos.zobrist();
    TTData tt;
    bool hit = TT::probe(key, tt);
    Move tt_move = (hit && !excluded) ? tt.move : MOVE_NONE;
    // At the root the move to try first is the head of the current MultiPV
    // slice (the previous iteration's best among the moves still in play).
    if (root) tt_move = th.root_moves[th.pv_idx].move;
    int  tt_depth = hit ? tt.depth : 0;
    int  tt_score = hit ? TT::score_from_tt(tt.score, ply) : VALUE_NONE;
    TTBound tt_bound = hit ? tt.bound : TT_NONE;

    // Killers of the grandchildren belong to a different subtree by now.
    (ss + 2)->killers[0] = (ss + 2)->killers[1] = MOVE_NONE;

    // TT cutoff. Not near the 50-move horizon, where a stored score may not
    // survive the draw rule in this line.
    if (!PV && !excluded && hit && tt_depth >= depth && pos.halfmove_clock() < 90) {
        if (tt_bound == TT_EXACT) return tt_score;
        if (tt_bound == TT_LOWER && tt_score >= beta) {
            // The stored move refuted this position before: tell the move
            // ordering, which would otherwise never see this cutoff.
            if (tt.move != MOVE_NONE && pos.is_pseudo_legal(tt.move) && !pos.is_capture_or_promo(tt.move)) {
                const int bonus = stat_bonus(depth);
                History::update(th.hist.butterfly[pos.side_to_move()][from_sq(tt.move)][to_sq(tt.move)], bonus);
                update_continuation(ss, pos.piece_at(from_sq(tt.move)), to_sq(tt.move), bonus);
            }
            return tt_score;
        }
        if (tt_bound == TT_UPPER && tt_score <= alpha) return tt_score;
    }

    // Tablebase probe: the exact result of the position, when it is small
    // enough and a capture or pawn move has just reset the move counter.
    if (!root && !excluded && g_tb_limit) {
        const int pieces = BB::popcount(pos.pieces());
        if (pieces <= g_tb_limit && (pieces < g_tb_limit || depth >= tb_probe_depth)
            && pos.halfmove_clock() == 0 && pos.castling() == 0) {
            const int wdl = TB::probe_wdl(pos);
            if (wdl != TB::WDL_FAIL) {
                th.tb_hits.store(th.tb_hits.load(std::memory_order_relaxed) + 1, std::memory_order_relaxed);
                // Wins and losses that the 50-move rule turns into draws count as (almost) draws.
                const int v = wdl == TB::WDL_WIN ? VALUE_TB_WIN - ply
                            : wdl == TB::WDL_LOSS ? -VALUE_TB_WIN + ply : wdl;
                const TTBound b = wdl == TB::WDL_WIN ? TT_LOWER : wdl == TB::WDL_LOSS ? TT_UPPER : TT_EXACT;
                if (b == TT_EXACT || (b == TT_LOWER && v >= beta) || (b == TT_UPPER && v <= alpha)) {
                    TT::store(key, MOVE_NONE, v, VALUE_NONE, std::min(MAX_PLY - 1, depth + 6), b);
                    return v;
                }
            }
        }
    }

    int raw_eval, static_eval;
    if (in_check) raw_eval = static_eval = VALUE_NONE;
    else {
        raw_eval = (hit && tt.static_eval != VALUE_NONE) ? tt.static_eval : Eval::evaluate(pos);
        static_eval = corrected_eval(th, pos, ss, raw_eval);
    }
    ss->static_eval = static_eval;
    (ss + 1)->dext = ss->dext;
    // How much the correction history disagrees with the evaluation here.
    const int corr_abs = in_check ? 0 : std::abs(static_eval - raw_eval);

    // `eval` is the static evaluation corrected by the TT score when that
    // score is a bound in the useful direction: a searched value is a better
    // estimate of the position than the static one. Pruning decisions use it.
    int eval = static_eval;
    if (!in_check && hit && !excluded && tt_score != VALUE_NONE && !is_mate_score(tt_score)
        && (tt_bound == TT_EXACT
            || (tt_bound == TT_LOWER && tt_score > static_eval)
            || (tt_bound == TT_UPPER && tt_score < static_eval)))
        eval = tt_score;

    bool improving = !in_check && ply >= 2 && (ss - 2)->static_eval != VALUE_NONE
                     && static_eval > (ss - 2)->static_eval;

    if (!PV && !in_check && !excluded) {
        if (depth <= RFP_MAX_DEPTH
            && eval - RFP_MARGIN * (depth - improving) >= beta
            && !is_mate_score(beta)) {
            return eval;
        }

        if (depth <= RAZOR_MAX_DEPTH
            && eval + RAZOR_MARGIN * depth <= alpha) {
            int q = qsearch(pos, alpha, beta, ply, ss, th);
            if (q <= alpha) return q;
        }

        if (depth >= NULL_MIN_DEPTH
            && eval >= beta
            && pos.non_pawn_material(pos.side_to_move()) > 0
            && (ss - 1)->move != MOVE_NULL
            && !is_mate_score(beta)) {
            int R = (NMP_BASE + depth * NMP_DEPTH) / 64 + std::min(3, (eval - beta) / NMP_EVAL_DIV);
            int nd = std::max(1, depth - R);
            StateInfo st;
            // The null move is this node's move: the child must see it at
            // (ss-1) so it does not null-move again and uses no stale context.
            ss->move = MOVE_NULL;
            ss->moved_piece = NO_PIECE;
            ss->cont = &th.hist.continuation[NO_PIECE][0];
            pos.make_null(st);
            (ss + 1)->excluded = MOVE_NONE;
            int v = -search<false>(pos, -beta, -beta + 1, nd, ply + 1, ss + 1, !cut_node, th);
            pos.unmake_null();
            if (v >= beta) {
                if (is_mate_score(v)) v = beta;
                return v;
            }
        }

        // ProbCut: a capture that still beats beta by a margin in a reduced
        // search will almost always beat beta at full depth.
        const int pc_beta = beta + PROBCUT_MARGIN - PROBCUT_IMPROVING * improving;
        if (depth >= PROBCUT_MIN_DEPTH && !is_mate_score(beta)
            && !(hit && tt_depth >= depth - 3 && tt_score < pc_beta)) {
            MovePicker pc(pos, th.hist, tt_move);
            for (Move m; (m = pc.next()) != MOVE_NONE; ) {
                if (!pos.is_legal(m)) continue;
                if (!pos.see_ge(m, pc_beta - static_eval)) continue;
                ss->move = m;
                ss->moved_piece = pos.piece_at(from_sq(m));
                ss->cont = &th.hist.continuation[ss->moved_piece][to_sq(m)];
                StateInfo st;
                pos.make_move(m, st);
                int v = -qsearch(pos, -pc_beta, -pc_beta + 1, ply + 1, ss + 1, th);
                if (v >= pc_beta)
                    v = -search<false>(pos, -pc_beta, -pc_beta + 1, depth - 4, ply + 1, ss + 1, !cut_node, th);
                pos.unmake_move(m);
                if (time_up(th)) return 0;
                if (v >= pc_beta) {
                    TT::store(key, m, TT::score_to_tt(v, ply), raw_eval, depth - 3, TT_LOWER);
                    return v;
                }
            }
        }
    }

    // Internal iterative reduction: without a TT move the ordering here is
    // poor and the node is probably less important; search it one ply
    // shallower now and let the next visit (which will have a TT move) do the
    // full depth. Replaces the baseline's internal iterative deepening.
    if (!root && !in_check && !excluded && depth >= IIR_MIN_DEPTH && !tt_move && (PV || cut_node))
        --depth;

    Move counter = (ply > 0 && (ss-1)->move != MOVE_NONE && (ss-1)->move != MOVE_NULL)
                 ? th.hist.countermoves[(ss-1)->moved_piece][to_sq((ss-1)->move)]
                 : MOVE_NONE;
    const PieceTo* const cont[3] = { (ss - 1)->cont, (ss - 2)->cont, (ss - 4)->cont };
    MovePicker picker(pos, th.hist, cont, tt_move, ss->killers[0], ss->killers[1], counter);

    int best_value = -VALUE_INF;
    Move best_move = MOVE_NONE;
    int  legal_moves = 0;
    int  quiet_count = 0, capture_count = 0;
    Move quiets_tried[64];
    Move captures_tried[32];

    bool skip_quiets = false;
    const bool tt_capture = tt_move != MOVE_NONE && pos.is_capture_or_promo(tt_move);

    for (Move m; (m = picker.next()) != MOVE_NONE; ) {
        if (m == excluded) continue;
        if (!pos.is_legal(m)) continue;
        // Root: only moves in the current MultiPV slice (this also applies
        // `searchmoves` and skips lines already resolved in this iteration).
        RootMove* rm = root ? th.find_root_move(m) : nullptr;
        if (root && !rm) continue;

        bool is_cap = pos.is_capture_or_promo(m);
        bool is_quiet = !is_cap;
        if (skip_quiets && is_quiet && !pos.gives_check(m)) continue;

        ++legal_moves;
        ss->move_count = legal_moves;
        ss->move = m;
        ss->moved_piece = pos.piece_at(from_sq(m));
        ss->cont = &th.hist.continuation[ss->moved_piece][to_sq(m)];
        const int hist_score = is_quiet ? quiet_history(th, pos, ss, m) : 0;

        int extension = 0;
        bool gives_check = pos.gives_check(m);
        if (gives_check) extension = CHECK_EXT;

        // Singular extension. The TT says this move fails high at a depth
        // close to ours. Search every *other* move to reduced depth against a
        // bound a little below the TT score: if none of them reaches it, the TT
        // move is the only good move here and is searched one ply deeper.
        if (!root && depth >= SE_MIN_DEPTH && m == tt_move && !excluded
            && hit && tt_depth >= depth - 3 && tt_bound != TT_UPPER
            && !is_mate_score(tt_score) && ply < 2 * th.root_depth) {
            int s_beta = tt_score - depth * SE_BETA / 16;
            int s_depth = (depth - 1) / 2;
            ss->excluded = m;
            int sv = search<false>(pos, s_beta - 1, s_beta, s_depth, ply, ss, cut_node, th);
            ss->excluded = MOVE_NONE;
            if (time_up(th)) return 0;
            // The verification search used this stack entry; restore it.
            ss->move_count = legal_moves;
            ss->move = m;
            ss->moved_piece = pos.piece_at(from_sq(m));
            ss->cont = &th.hist.continuation[ss->moved_piece][to_sq(m)];

            if (sv < s_beta) {
                extension = 1;
                // Far from every alternative: extend twice (bounded per line).
                if (!PV && sv < s_beta - SE_DOUBLE && ss->dext < 6) extension = 2;
            } else if (s_beta >= beta) {
                // Multi-cut: even without the TT move something reaches a bound
                // that is already above beta, so this node fails high.
                return s_beta;
            } else if (tt_score >= beta || cut_node) {
                // The TT move is not singular and we expect a cutoff anyway:
                // spend less on it.
                extension = gives_check ? 0 : -1;
            }
        }

        // Move-loop pruning. Only once some move has already been searched and
        // did not lose by force: otherwise a node whose every move is pruned
        // would return -VALUE_INF (and store it in the TT as a bound).
        bool may_prune = best_value > -VALUE_MATE_IN_MAX;

        if (may_prune && !PV && !in_check && !is_cap && depth <= 8 && !gives_check
            && legal_moves > LMP_TABLE[improving][std::min(depth, 15)]) {
            skip_quiets = true;
        }

        if (may_prune && !PV && !in_check && !is_cap && depth <= FUTILITY_MAX_DEPTH
            && !gives_check && !is_mate_score(alpha)
            && static_eval + FUTILITY_MARGIN * depth <= alpha) {
            skip_quiets = true;
            continue;
        }

        // Quiets with a very bad history at low depth.
        if (may_prune && !PV && !in_check && is_quiet && depth <= 4 && !gives_check
            && hist_score < -HIST_PRUNE * depth)
            continue;

        if (may_prune && !root && depth <= 8) {
            int see_threshold = is_cap ? (-SEE_CAPTURE * depth) : (-SEE_QUIET * depth);
            if (!pos.see_ge(m, see_threshold)) continue;
        }

        int new_depth = depth - 1 + extension;
        (ss + 1)->dext = ss->dext + (extension >= 2);
        const int64_t nodes_before = root ? th.node_count() : 0;
        StateInfo st;
        pos.make_move(m, st);
        (ss + 1)->pv[0] = MOVE_NONE;

        int v;
        if (legal_moves == 1) {
            v = -search<PV>(pos, -beta, -alpha, new_depth, ply + 1, ss + 1, !cut_node, th);
        } else {
            int r = 0;
            if (depth >= LMR_MIN_DEPTH && legal_moves >= LMR_MIN_MOVES && !in_check) {
                int rr = LMR[std::min(depth, 63)][std::min(legal_moves, 63)];
                if (!PV) rr += LMR_NON_PV;
                if (cut_node) rr += LMR_CUT_NODE;
                if (is_cap) rr -= LMR_CAPTURE;
                if (!improving) rr += LMR_NOT_IMPROVING;
                if (gives_check) rr -= LMR_CHECK;
                if (tt_capture && is_quiet) rr += LMR_TT_CAPTURE;
                rr -= hist_score * 1024 / LMR_HIST_DIV;
                rr -= corr_abs * LMR_CORR;
                r = rr / 1024;
                if (r < 0) r = 0;
                if (r > new_depth - 1) r = new_depth - 1;
            }
            const int new_depth_reduced = new_depth - r;
            v = -search<false>(pos, -alpha - 1, -alpha, new_depth_reduced, ply + 1, ss + 1, true, th);
            if (v > alpha && r > 0) {
                // The reduced search beat alpha. How clearly it did so says how
                // deep the verification should go.
                if (best_value > -VALUE_MATE_IN_MAX) {
                    if (v > best_value + LMR_DEEPER + 2 * new_depth) ++new_depth;
                    else if (v < best_value + LMR_SHALLOWER) --new_depth;
                }
                if (new_depth > new_depth_reduced)
                    v = -search<false>(pos, -alpha - 1, -alpha, new_depth, ply + 1, ss + 1, !cut_node, th);
            }
            if (PV && v > alpha && (root || v < beta)) {
                v = -search<PV>(pos, -beta, -alpha, new_depth, ply + 1, ss + 1, false, th);
            }
        }
        pos.unmake_move(m);

        if (root) rm->nodes += th.node_count() - nodes_before;
        if (time_up(th)) return 0;

        if (root) {
            // The first move and every move that raises alpha get an exact (or
            // window-bounded) score and a PV; everything else is only known to
            // be no better than alpha.
            if (legal_moves == 1 || v > alpha) {
                rm->score = v;
                rm->bound = v <= alpha_orig ? BOUND_UPPER : (v >= beta ? BOUND_LOWER : BOUND_EXACT);
                rm->seldepth = th.seldepth;
                rm->pv[0] = m;
                int j = 0;
                while ((ss + 1)->pv[j] != MOVE_NONE && j < MAX_PLY - 2) {
                    rm->pv[j + 1] = (ss + 1)->pv[j];
                    ++j;
                }
                rm->pv_len = j + 1;
            } else {
                rm->score = -VALUE_INF;
            }
        }

        if (v > best_value) {
            best_value = v;
            // Only a move that raised alpha is worth remembering: at a
            // fail-low node the "best" move is noise and would overwrite a
            // useful TT move.
            if (v > alpha) best_move = m;
            if (PV && v > alpha) {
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
                    // Beta cutoff: reward the move that caused it, penalise
                    // the moves that were tried before it and did not.
                    int bonus = stat_bonus(depth);
                    Color us = pos.side_to_move();
                    if (is_quiet) {
                        if (ss->killers[0] != m) {
                            ss->killers[1] = ss->killers[0];
                            ss->killers[0] = m;
                        }
                        History::update(th.hist.butterfly[us][from_sq(m)][to_sq(m)], bonus);
                        update_continuation(ss, pos.piece_at(from_sq(m)), to_sq(m), bonus);
                        for (int j = 0; j < quiet_count; ++j) {
                            Move q = quiets_tried[j];
                            History::update(th.hist.butterfly[us][from_sq(q)][to_sq(q)], -bonus);
                            update_continuation(ss, pos.piece_at(from_sq(q)), to_sq(q), -bonus);
                        }
                        if ((ss - 1)->move != MOVE_NULL && (ss - 1)->move != MOVE_NONE)
                            th.hist.countermoves[(ss - 1)->moved_piece][to_sq((ss - 1)->move)] = m;
                    } else if (pos.is_capture(m)) {
                        PieceType victim = is_ep(m) ? PAWN : type_of(pos.piece_at(to_sq(m)));
                        History::update(th.hist.capture[pos.piece_at(from_sq(m))][to_sq(m)][victim], bonus);
                    }
                    for (int j = 0; j < capture_count; ++j) {
                        Move c = captures_tried[j];
                        PieceType victim = is_ep(c) ? PAWN : type_of(pos.piece_at(to_sq(c)));
                        History::update(th.hist.capture[pos.piece_at(from_sq(c))][to_sq(c)][victim], -bonus);
                    }
                    break;
                }
            }
        }
        if (is_quiet) {
            if (quiet_count < 64) quiets_tried[quiet_count++] = m;
        } else if (pos.is_capture(m)) {
            if (capture_count < 32) captures_tried[capture_count++] = m;
        }
    }

    if (legal_moves == 0) {
        if (excluded) return alpha;
        return in_check ? mated_in(ply) : 0;
    }

    // Exact only if some move actually raised alpha; a PV node that failed low
    // only knows an upper bound (the baseline stored those as exact).
    TTBound bound = (best_value >= beta) ? TT_LOWER
                  : (best_value > alpha_orig ? TT_EXACT : TT_UPPER);
    if (!excluded && !(root && th.pv_idx > 0))
        TT::store(key, best_move, TT::score_to_tt(best_value, ply), raw_eval, depth, bound);

    // Teach the correction history what the search found, when the result
    // says something about the static evaluation (a quiet outcome, and a
    // bound on the right side of it).
    if (!in_check && !excluded && std::abs(best_value) < VALUE_TB_WIN - MAX_PLY
        && (best_move == MOVE_NONE || !pos.is_capture_or_promo(best_move))
        && !(bound == TT_LOWER && best_value <= static_eval)
        && !(bound == TT_UPPER && best_value >= static_eval))
        update_correction(th, pos, ss, depth, best_value - static_eval);

    return best_value;
}

// ---------- UCI info for the main thread -------------------
// Emits one line per MultiPV slot, best first. A slot not yet resolved in the
// current iteration is skipped while intermediate (bound) output is printed.
void report(Thread& th, int depth) {
    if (!info_callback) return;
    int64_t nodes = total_nodes();
    int64_t ms = elapsed_ms();
    int hashfull = TT::hashfull();
    int pv_count = std::min<int>(multi_pv, int(th.root_moves.size()));
    for (int i = 0; i < pv_count; ++i) {
        const RootMove& rm = th.root_moves[i];
        bool updated = rm.score != -VALUE_INF;
        int score = updated ? rm.score : rm.prev_score;
        if (score == -VALUE_INF) continue;            // nothing known about this slot yet
        SearchInfo info;
        info.depth = updated ? depth : std::max(1, depth - 1);
        info.seldepth = std::max(rm.seldepth, 1);
        info.multipv = i + 1;
        info.score = score;
        info.bound = updated ? rm.bound : BOUND_EXACT;
        info.nodes = nodes;
        info.time_ms = ms;
        info.hashfull = hashfull;
        info.tbhits = total_tb_hits();
        info.pv_len = rm.pv_len;
        for (int j = 0; j < rm.pv_len; ++j) info.pv[j] = rm.pv[j];
        info_callback(info);
    }
}

bool root_move_better(const RootMove& a, const RootMove& b) {
    return a.score != b.score ? a.score > b.score : a.prev_score > b.prev_score;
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
        s.cont = &th.hist.continuation[NO_PIECE][0];
        s.static_eval = VALUE_NONE; s.ply = i; s.move_count = 0; s.dext = 0;
    }
    th.seldepth = 0;
    th.completed_depth = 0;

    const int pv_count = std::min<int>(multi_pv, int(th.root_moves.size()));
    // Not "stopped" until depth 1 is complete (see time_up).
    auto stopped = [&th] { return th.completed_depth > 0 && stop_flag.load(std::memory_order_relaxed); };
    std::vector<RootMove> completed;            // MultiPV > 1: state after the last complete depth
    Move last_reported_move = MOVE_NONE;
    int  last_reported_score = VALUE_NONE;
    // Time management state (main thread).
    Move stable_move = MOVE_NONE;
    int  stability = 0;                         // consecutive iterations with the same best move
    int  prev_iter_score = VALUE_NONE;

    for (int depth = 1; depth <= max_depth_limit && !stopped(); ++depth) {
        th.root_depth = depth;
        // Every root move starts the iteration unresolved. Without the reset a
        // move that was best for a while in the previous iteration would keep
        // that old score and could sort ahead of a best move that fails low now.
        for (RootMove& rm : th.root_moves) { rm.prev_score = rm.score; rm.score = -VALUE_INF; }

        for (th.pv_idx = 0; th.pv_idx < pv_count && !stopped(); ++th.pv_idx) {
            int prev = th.root_moves[th.pv_idx].prev_score;
            int delta = ASPIRATION_DELTA;
            bool windowed = depth >= 4 && prev != -VALUE_INF;
            int alpha = windowed ? std::max(-VALUE_INF, prev - delta) : -VALUE_INF;
            int beta  = windowed ? std::min( VALUE_INF, prev + delta) :  VALUE_INF;

            int fail_highs = 0;
            while (true) {
                int score = search<true>(th.pos, alpha, beta, std::max(1, depth - fail_highs), 0, ss, false, th);

                // Bring the best move of this slice to the front. Stable, so
                // unresolved moves (-VALUE_INF) keep their previous order; this
                // is also what makes an interrupted iteration usable.
                std::stable_sort(th.root_moves.begin() + th.pv_idx, th.root_moves.end(), root_move_better);
                if (stopped()) break;

                if (score <= alpha) {
                    if (th.is_main && pv_count == 1 && elapsed_ms() > 1000) report(th, depth);
                    beta = (alpha + beta) / 2;
                    alpha = std::max(-VALUE_INF, alpha - delta);
                    delta += delta / 2 + 5;
                    fail_highs = 0;
                } else if (score >= beta) {
                    if (th.is_main && pv_count == 1 && elapsed_ms() > 1000) report(th, depth);
                    beta = std::min(VALUE_INF, beta + delta);
                    delta += delta / 2 + 5;
                    if (fail_highs < 3) ++fail_highs;
                } else {
                    break;
                }
                if (delta > 1000) { alpha = -VALUE_INF; beta = VALUE_INF; }
            }

            // Keep the resolved lines ordered best-first.
            std::stable_sort(th.root_moves.begin(), th.root_moves.begin() + th.pv_idx + 1, root_move_better);

        }
        th.pv_idx = 0;

        if (stopped()) {
            // Interrupted iteration. With one PV the partial result is kept:
            // root_moves[0] is the best move known (a move that displaced the
            // old best mid-iteration is usually right). The main thread prints
            // it, so `bestmove` always equals the first move of the last
            // `multipv 1` line. With MultiPV > 1 a half-finished iteration
            // would mix depths, so fall back to the last complete one.
            if (pv_count > 1) {
                if (!completed.empty()) th.root_moves = completed;
            } else if (th.is_main && depth > 1
                       && th.root_moves[0].score != -VALUE_INF
                       && (th.root_moves[0].move != last_reported_move
                           || th.root_moves[0].score != last_reported_score)) {
                report(th, depth);
            }
            break;
        }

        // A completed depth: every reported line is exact and at this depth.
        th.completed_depth = depth;
        if (pv_count > 1) completed = th.root_moves;
        if (th.is_main) {
            report(th, depth);
            last_reported_move = th.root_moves[0].move;
            last_reported_score = th.root_moves[0].score;
        }

        // Main thread owns the soft time cutoff between iterations. For a
        // fixed `movetime` search we use the whole budget (the hard limit in
        // time_up stops us); this cutoff is only for game clocks.
        //
        // The optimum time is scaled by how settled the search looks:
        //   * the same best move for several iterations  -> less time
        //   * the score dropping since the last iteration -> more time
        //   * most nodes spent on the best move           -> less time
        if (th.is_main && !g_exact_time && soft_time_limit_ms) {
            const RootMove& best = th.root_moves[0];
            if (best.move == stable_move) ++stability; else { stable_move = best.move; stability = 0; }
            double f_stab = 1.40 - 0.10 * std::min(stability, 6);
            double f_score = 1.0;
            if (prev_iter_score != VALUE_NONE)
                f_score = std::max(0.90, std::min(1.50, 1.0 + (prev_iter_score - best.score) / 100.0));
            prev_iter_score = best.score;
            int64_t my_nodes = th.node_count();
            double frac = my_nodes > 0 ? double(best.nodes) / double(my_nodes) : 0.5;
            double f_nodes = std::max(0.55, std::min(1.40, 1.60 - 1.20 * frac));
            double factor = depth >= 6 ? f_stab * f_score * f_nodes : 1.0;
            if (elapsed_ms() >= soft_time_limit_ms * factor) break;
        }
        if (th.is_main && soft_node_limit && total_nodes() >= soft_node_limit)
            break;
    }
    th.pv_idx = 0;

    // When the main thread is done, tell every helper to stop too.
    if (th.is_main && !g_infinite) stop_flag.store(true);
}

} // anonymous namespace

void init() {
    for (int d = 0; d < 64; ++d) {
        for (int n = 0; n < 64; ++n) {
            if (d < 1 || n < 1) { LMR[d][n] = 0; continue; }
            double r = LMR_BASE / 100.0 + std::log(d) * std::log(n) / (LMR_DIV / 100.0);
            LMR[d][n] = int(r * 1024);      // in 1/1024 of a ply
        }
    }
    for (int d = 0; d < 16; ++d) {
        LMP_TABLE[0][d] = 3 + d * d / 2;
        LMP_TABLE[1][d] = 4 + d * d;
    }
    if (g_threads.empty()) set_threads(1);
}

// Tuning build only: the tunable parameters as UCI options.
std::string tune_options() {
    std::string out;
#ifdef DURGA_TUNE
    for (const TuneEntry& e : tune_registry())
        out += "option name " + std::string(e.name) + " type spin default " + std::to_string(e.def)
             + " min " + std::to_string(e.lo) + " max " + std::to_string(e.hi) + "\n";
#endif
    return out;
}

bool tune_set(const std::string& lower_name, int value) {
#ifdef DURGA_TUNE
    for (const TuneEntry& e : tune_registry()) {
        std::string n = e.name;
        for (char& c : n) c = char(std::tolower(static_cast<unsigned char>(c)));
        if (n != lower_name) continue;
        *e.value = std::max(e.lo, std::min(e.hi, value));
        init();                       // the reduction table depends on two of them
        apply_eval_scales();
        return true;
    }
#else
    (void)lower_name; (void)value;
#endif
    return false;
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

int threads() { return int(g_threads.size()); }

namespace {

// Clock management. Sets soft_time_limit_ms (checked between iterations) and
// time_limit_ms (hard, checked inside the search). Both always leave
// `move_overhead_ms` plus a reserve on the clock, so the engine cannot lose on
// time by its own choice of budget.
void set_time_limits(const Limits& limits, Color stm) {
    time_limit_ms = soft_time_limit_ms = 0;
    g_exact_time = false;
    if (limits.infinite) return;
    if (limits.movetime > 0) {
        time_limit_ms = soft_time_limit_ms = std::max<int64_t>(1, limits.movetime - move_overhead_ms);
        g_exact_time = true;
        return;
    }
    int64_t our_time = (stm == WHITE) ? limits.wtime : limits.btime;
    int64_t our_inc  = (stm == WHITE) ? limits.winc  : limits.binc;
    bool has_clock = (stm == WHITE ? limits.wtime : limits.btime) != 0 || our_inc != 0;
    if (!has_clock) return;
    if (our_time < 0) our_time = 0;
    if (our_inc < 0) our_inc = 0;

    // Plan for `mtg` more moves: the stated number in a moves-to-go control,
    // otherwise a fixed horizon (the remaining time shrinks as the game goes
    // on, so each move gets a constant fraction of what is left).
    int mtg = limits.movestogo > 0 ? std::min(limits.movestogo, 40) : 22;
    int64_t usable = std::max<int64_t>(0, our_time - move_overhead_ms);
    int64_t base = usable / mtg + our_inc * 3 / 4;
    // Never plan to spend more than this on one move, whatever the base says.
    int64_t cap = (limits.movestogo == 1) ? usable * 4 / 5 : usable / 2;
    if (cap < 1) cap = 1;
    // Optimum (scaled between iterations by the stability factors) and hard limit.
    soft_time_limit_ms = std::max<int64_t>(1, std::min(base * 7 / 10, cap));
    time_limit_ms      = std::max<int64_t>(1, std::min(base * 7 / 2, cap));
}

} // anonymous namespace

Result go(const RootPosition& root, const Limits& limits) {
    start_time = std::chrono::steady_clock::now();
    max_depth_limit = limits.depth > 0 ? std::min(limits.depth, MAX_PLY - 1) : MAX_PLY - 1;
    node_limit = limits.nodes > 0 ? limits.nodes : 0;
    soft_node_limit = limits.soft_nodes > 0 ? limits.soft_nodes : 0;

    if (g_threads.empty()) set_threads(1);
    Thread& main = *g_threads[0];

    // Give every thread its own independent copy of the game: the start
    // position and every move up to the root, so repetitions against the game
    // history are visible to the search. Also decay history so old data fades
    // but recent data still helps.
    for (auto& t : g_threads) {
        t->game_states.assign(root.moves.size() + 1, StateInfo{});
        t->pos.set(root.fen, &t->game_states[0]);
        for (size_t i = 0; i < root.moves.size(); ++i)
            t->pos.make_move(root.moves[i], t->game_states[i + 1]);
        t->nodes.store(0, std::memory_order_relaxed);
        t->tb_hits.store(0, std::memory_order_relaxed);
        for (int c = 0; c < 2; ++c)
            for (int f = 0; f < 64; ++f)
                for (int s = 0; s < 64; ++s)
                    t->hist.butterfly[c][f][s] /= 2;
    }

    set_time_limits(limits, main.pos.side_to_move());
    // `go` with no limit at all is an infinite search, as the protocol says.
    g_infinite = limits.infinite
              || (!time_limit_ms && !node_limit && !soft_node_limit && limits.depth <= 0);

    // Root move list (legal moves, optionally restricted by `searchmoves`).
    std::vector<RootMove> root_moves;
    {
        MoveList legal;
        generate_legal(main.pos, legal);
        for (int i = 0; i < legal.size(); ++i) {
            if (!limits.searchmoves.empty()
                && std::find(limits.searchmoves.begin(), limits.searchmoves.end(), legal[i]) == limits.searchmoves.end())
                continue;
            RootMove rm;
            rm.move = legal[i];
            rm.pv[0] = legal[i];
            rm.pv_len = 1;
            root_moves.push_back(rm);
        }
    }

    // Tablebases. A root position that is itself in the tables is handled
    // here: only moves that keep its result are searched (and, when winning,
    // only those that still win inside the 50-move rule, so the win cannot
    // be shuffled away); the search then picks among them and is not probed
    // again. Otherwise positions are probed inside the search.
    g_tb_limit = TB::largest();
    if (g_tb_limit && !root_moves.empty()) {
        TB::RootResult rr;
        if (TB::probe_root(main.pos, rr)) {
            std::vector<RootMove> kept;
            for (const RootMove& rm : root_moves)
                if (std::find(rr.keep.begin(), rr.keep.end(), rm.move) != rr.keep.end()) kept.push_back(rm);
            if (!kept.empty()) root_moves = kept;
            g_tb_limit = 0;
        }
    }

    Result res;
    if (root_moves.empty()) {
        // Checkmate or stalemate (or an empty searchmoves filter): nothing to search.
        if (info_callback) {
            SearchInfo info{};
            info.depth = 0; info.seldepth = 0; info.multipv = 1;
            info.score = main.pos.in_check() ? -VALUE_MATE : 0;
            info.bound = BOUND_EXACT;
            info.pv_len = 0;
            info_callback(info);
        }
        res.score = main.pos.in_check() ? -VALUE_MATE : 0;
    } else {
        TT::new_search();
        for (auto& t : g_threads) t->root_moves = root_moves;

        // Launch helper threads (ids 1..n-1); the main thread (id 0) runs here.
        std::vector<std::thread> pool;
        for (size_t i = 1; i < g_threads.size(); ++i)
            pool.emplace_back(thread_loop, std::ref(*g_threads[i]));

        thread_loop(main);

        // `go infinite`: the search may have run out of depth (or found a
        // forced mate) but the GUI has not asked for the move yet.
        if (g_infinite)
            while (!stop_flag.load(std::memory_order_relaxed))
                std::this_thread::sleep_for(std::chrono::milliseconds(1));
        stop_flag.store(true);
        for (auto& th : pool) th.join();

        const RootMove& best = main.root_moves[0];
        res.best = best.move;
        res.ponder = best.pv_len > 1 ? best.pv[1] : MOVE_NONE;
        res.score = best.score != -VALUE_INF ? best.score : best.prev_score;
        res.depth = main.completed_depth;
    }

    if (root_moves.empty() && g_infinite)
        while (!stop_flag.load(std::memory_order_relaxed))
            std::this_thread::sleep_for(std::chrono::milliseconds(1));

    res.nodes = total_nodes();
    res.time_ms = elapsed_ms();
    return res;
}

} // namespace Search
