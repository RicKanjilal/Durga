// tt.cpp - transposition table implementation.
// Uses cluster-of-4 layout: each cluster is one cache line, replacement is
// "lowest depth among same-generation entries; force replace different gens".
#include "tt.h"
#include "types.h"
#include <vector>
#include <cstring>

namespace TT {

struct Cluster {
    TTEntry entry[4];
};
static_assert(sizeof(Cluster) <= 64, "cluster must fit in a cache line");

static std::vector<Cluster> table;
static size_t cluster_count = 0;
static U8 generation = 0;

void resize_mb(int mb) {
    size_t bytes = size_t(mb) * 1024 * 1024;
    cluster_count = bytes / sizeof(Cluster);
    if (cluster_count == 0) cluster_count = 1;
    table.assign(cluster_count, Cluster{});
    generation = 0;
}

void clear() {
    std::memset(table.data(), 0, cluster_count * sizeof(Cluster));
    generation = 0;
}

void new_search() {
    generation = (generation + 1) & 0x3F;
}

bool probe(U64 key, TTEntry*& tte, bool& hit) {
    size_t idx = (key % cluster_count);
    Cluster& c = table[idx];
    U16 k16 = U16(key >> 48);
    for (int i = 0; i < 4; ++i) {
        if (c.entry[i].key16 == k16 && c.entry[i].bound() != TT_NONE) {
            // Refresh generation on hit
            c.entry[i].gen_bound = (generation << 2) | (c.entry[i].gen_bound & 3);
            tte = &c.entry[i];
            hit = true;
            return true;
        }
    }
    // Find replacement: prefer empty / different gen / lower depth
    TTEntry* best = &c.entry[0];
    int best_score = best->bound() == TT_NONE
        ? 1000000
        : ((best->gen() != generation ? 100 : 0) - best->depth);
    for (int i = 1; i < 4; ++i) {
        int s = c.entry[i].bound() == TT_NONE
            ? 1000000
            : ((c.entry[i].gen() != generation ? 100 : 0) - c.entry[i].depth);
        if (s > best_score) { best = &c.entry[i]; best_score = s; }
    }
    tte = best;
    hit = false;
    return false;
}

void store(U64 key, Move move, int score, int static_eval, int depth, TTBound bound) {
    TTEntry* tte;
    bool hit;
    probe(key, tte, hit);
    U16 k16 = U16(key >> 48);
    if (!hit || depth + 4 > tte->depth || bound == TT_EXACT) {
        tte->key16 = k16;
        if (move || !hit) tte->move = move;  // preserve existing best move on shallow store
        tte->score = int16_t(score);
        tte->static_eval = int16_t(static_eval);
        tte->depth = U8(depth < 0 ? 0 : (depth > 255 ? 255 : depth));
        tte->gen_bound = (generation << 2) | bound;
    }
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
    int count = 0;
    int sample = std::min<size_t>(1000, cluster_count);
    for (int i = 0; i < sample; ++i) {
        for (int j = 0; j < 4; ++j) {
            if (table[i].entry[j].bound() != TT_NONE && table[i].entry[j].gen() == generation)
                ++count;
        }
    }
    return (count * 250) / sample;
}

} // namespace TT
