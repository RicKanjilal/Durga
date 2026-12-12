// tt.cpp - lock-free transposition table (see tt.h for the scheme)
#include "tt.h"
#include <cstdlib>
#include <cstring>
#include <new>

namespace TT {

namespace {

// data word layout (low to high):
//   bits  0-15  move
//   bits 16-31  score        (int16)
//   bits 32-47  static eval  (int16)
//   bits 48-55  depth        (uint8)
//   bits 56-57  bound
//   bits 58-63  age          (6 bits, wraps)
struct Entry {
    std::atomic<U64> key_xor_data;
    std::atomic<U64> data;
};
struct alignas(64) Cluster {
    Entry entry[4];
};
static_assert(sizeof(Cluster) == 64, "cluster must be exactly one cache line");

Cluster* table = nullptr;
size_t   cluster_count = 0;
U8       age = 0;                 // written only between searches

constexpr int AGE_BITS = 6;
constexpr int AGE_MASK = (1 << AGE_BITS) - 1;

inline U64 pack(Move move, int score, int static_eval, int depth, TTBound bound, U8 a) {
    return U64(move)
         | (U64(U16(int16_t(score))) << 16)
         | (U64(U16(int16_t(static_eval))) << 32)
         | (U64(U8(depth)) << 48)
         | (U64(bound) << 56)
         | (U64(a & AGE_MASK) << 58);
}
inline Move    d_move(U64 d)  { return Move(d & 0xFFFF); }
inline int     d_score(U64 d) { return int16_t(U16(d >> 16)); }
inline int     d_eval(U64 d)  { return int16_t(U16(d >> 32)); }
inline int     d_depth(U64 d) { return int(U8(d >> 48)); }
inline TTBound d_bound(U64 d) { return TTBound((d >> 56) & 3); }
inline int     d_age(U64 d)   { return int((d >> 58) & AGE_MASK); }

// Map a key to a cluster without a division: high word of key * count.
inline Cluster& cluster_of(U64 key) {
    return table[size_t((static_cast<unsigned __int128>(key) * cluster_count) >> 64)];
}

void release() {
    if (table) { std::free(table); table = nullptr; }
    cluster_count = 0;
}

} // namespace

void resize_mb(int mb) {
    if (mb < 1) mb = 1;
    size_t count = size_t(mb) * 1024 * 1024 / sizeof(Cluster);
    if (count == 0) count = 1;
    release();
    void* mem = std::aligned_alloc(alignof(Cluster), count * sizeof(Cluster));
    if (!mem) throw std::bad_alloc();
    table = static_cast<Cluster*>(mem);
    cluster_count = count;
    clear();
}

void clear() {
    // Entries are trivially-constructible atomics; zero bytes are a valid
    // "empty" state (key 0 with data 0 only matches a position whose key is 0,
    // and such an entry carries bound TT_NONE, which probe() rejects).
    if (table) std::memset(static_cast<void*>(table), 0, cluster_count * sizeof(Cluster));
    age = 0;
}

void new_search() {
    age = U8((age + 1) & AGE_MASK);
}

void prefetch(U64 key) {
    __builtin_prefetch(&cluster_of(key));
}

bool probe(U64 key, TTData& out) {
    Cluster& c = cluster_of(key);
    for (Entry& e : c.entry) {
        U64 d = e.data.load(std::memory_order_relaxed);
        U64 k = e.key_xor_data.load(std::memory_order_relaxed);
        if ((k ^ d) != key || d_bound(d) == TT_NONE) continue;
        // Keep entries that are still being used alive across searches.
        if (d_age(d) != age) {
            U64 nd = (d & ~(U64(AGE_MASK) << 58)) | (U64(age) << 58);
            e.data.store(nd, std::memory_order_relaxed);
            e.key_xor_data.store(key ^ nd, std::memory_order_relaxed);
        }
        out.move = d_move(d);
        out.score = d_score(d);
        out.static_eval = d_eval(d);
        out.depth = d_depth(d);
        out.bound = d_bound(d);
        return true;
    }
    return false;
}

void store(U64 key, Move move, int score, int static_eval, int depth, TTBound bound) {
    Cluster& c = cluster_of(key);
    if (depth < 0) depth = 0;
    if (depth > 255) depth = 255;

    Entry* slot = nullptr;
    U64 old = 0;
    bool same = false;
    int worst = 1 << 30;
    for (Entry& e : c.entry) {
        U64 d = e.data.load(std::memory_order_relaxed);
        U64 k = e.key_xor_data.load(std::memory_order_relaxed);
        if ((k ^ d) == key && d_bound(d) != TT_NONE) { slot = &e; old = d; same = true; break; }
        // Replacement value: deep and recent entries are worth keeping.
        int value = d_bound(d) == TT_NONE ? -1000
                  : d_depth(d) - 8 * ((age - d_age(d)) & AGE_MASK);
        if (value < worst) { worst = value; slot = &e; }
    }

    if (same) {
        // Same position: keep the more valuable search result, but never lose a move.
        if (move == MOVE_NONE) move = d_move(old);
        bool replace = bound == TT_EXACT || depth + 4 > d_depth(old) || d_age(old) != age;
        if (!replace) {
            if (move == d_move(old)) return;
            // only refresh the move
            U64 nd = (old & ~U64(0xFFFF)) | U64(move);
            slot->data.store(nd, std::memory_order_relaxed);
            slot->key_xor_data.store(key ^ nd, std::memory_order_relaxed);
            return;
        }
    }
    U64 nd = pack(move, score, static_eval, depth, bound, age);
    slot->data.store(nd, std::memory_order_relaxed);
    slot->key_xor_data.store(key ^ nd, std::memory_order_relaxed);
}

int score_to_tt(int score, int ply) {
    if (score >= VALUE_MATE_IN_MAX)  return score + ply;
    if (score <= -VALUE_MATE_IN_MAX) return score - ply;
    return score;
}
int score_from_tt(int score, int ply) {
    if (score >= VALUE_MATE_IN_MAX)  return score - ply;
    if (score <= -VALUE_MATE_IN_MAX) return score + ply;
    return score;
}

int hashfull() {
    size_t sample = cluster_count < 250 ? cluster_count : 250;
    if (sample == 0) return 0;
    int count = 0;
    for (size_t i = 0; i < sample; ++i)
        for (const Entry& e : table[i].entry) {
            U64 d = e.data.load(std::memory_order_relaxed);
            if (d_bound(d) != TT_NONE && d_age(d) == age) ++count;
        }
    return int(count * 1000 / (sample * 4));
}

} // namespace TT
