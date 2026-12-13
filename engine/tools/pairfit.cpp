// pairfit.cpp - fits the pair tables that sit on top of the hand-crafted evaluation
//
//   build/pairfit <out.bin> <epochs> <lambda> <val.bin> <train.bin> [more.bin ...]
//
// Model.  Every piece on the board is one of 768 "piece-squares" (colour, type,
// square). The pair term of a position is the sum, over all unordered pairs of
// pieces on the board, of a learned weight W[a][b] (one value for the
// middlegame, one for the endgame, interpolated by game phase like the rest of
// the evaluation):
//
//   eval = hand-crafted eval + sum_{a<b on board} W[a][b]
//
// W is antisymmetric under the colour flip (swap colours, mirror ranks), so
// the term is exactly colour-symmetric and has about 147 000 free pairs x 2
// phases. It is a linear model: no hidden layer, no network. The weights are
// fitted by Adam on the same target as the Texel tuner (lambda x game result +
// (1 - lambda) x sigmoid(K x search score)), with weight decay, and judged on
// games that are not in the training set.
//
// Environment: PAIR_L2 (weight decay, default 1e-8), PAIR_THREADS, PAIR_K (default 0.7931),
// PAIR_KING=1 restricts the table to pairs that contain a king (ablation).
//
// Only Durga's own games are used. Standard library only.

#include "../src/bitboard.h"
#include "../src/datagen.h"
#include "../src/eval.h"
#include "../src/nnue.h"
#include "../src/position.h"
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <random>
#include <string>
#include <thread>
#include <vector>

namespace {

constexpr int NPS = 768;                       // piece-squares: [colour 2][type 6][square 64]

struct Entry {
    float   hce;                               // hand-crafted eval, side to move's (= White's) view
    float   target;                            // blended target
    float   result;                            // 0, 0.5, 1
    uint8_t phase, n;
    uint16_t ps[32];
};

std::vector<Entry> train, val;
std::vector<int32_t> pid;                      // [a * 768 + b] -> parameter index, -1 = always zero
std::vector<int8_t>  psign;                    // +1 / -1
int    n_params = 0;
int    n_threads = 1;
double K = 0.7931, l2 = 1e-8;
double pred_scale = 1.0;                       // multiplies the evaluation in predict(); 1 except in the scan
bool   use_net = false;                         // PAIR_NET: measure a network instead of the hand-crafted eval
const double LN10_400 = std::log(10.0) / 400.0;

inline int flip_ps(int a) {                    // swap colour, mirror rank
    const int c = a / 384, pt = (a % 384) / 64, sq = a % 64;
    return (1 - c) * 384 + pt * 64 + (sq ^ 56);
}

void build_index(bool king_only) {
    pid.assign(size_t(NPS) * NPS, -1);
    psign.assign(size_t(NPS) * NPS, 0);
    for (int a = 0; a < NPS; ++a)
        for (int b = a + 1; b < NPS; ++b) {
            if (pid[size_t(a) * NPS + b] != -1 || psign[size_t(a) * NPS + b] != 0) continue;
            const int sa = a % 64, sb = b % 64;
            if (sa == sb) { psign[size_t(a) * NPS + b] = 1; continue; }           // same square: impossible
            const int ta = (a % 384) / 64, tb = (b % 384) / 64;
            if (king_only && ta != 5 && tb != 5) { psign[size_t(a) * NPS + b] = 1; continue; }
            int fa = flip_ps(a), fb = flip_ps(b);
            if (fa > fb) std::swap(fa, fb);
            if (fa == a && fb == b) { psign[size_t(a) * NPS + b] = 1; continue; } // self-mirror: zero
            const int id = n_params++;
            pid[size_t(a) * NPS + b] = id;   psign[size_t(a) * NPS + b] = 1;
            pid[size_t(fa) * NPS + fb] = id; psign[size_t(fa) * NPS + fb] = -1;
        }
}

std::string record_fen(const Datagen::Record& r, Entry& e) {
    char board[64];
    std::memset(board, 0, sizeof(board));
    U64 b = r.occ;
    int n = 0, phase = 0;
    static const int PW[6] = {0, 1, 1, 2, 4, 0};
    e.n = 0;
    while (b) {
        int s = __builtin_ctzll(b);
        b &= b - 1;
        int code = (r.pieces[n / 2] >> (4 * (n & 1))) & 15;
        ++n;
        const int pt = code & 7, opp = (code & 8) ? 1 : 0;
        char c = "pnbrqk"[pt];
        board[s] = opp ? c : char(c - 32);
        phase += PW[pt];
        if (e.n < 32) e.ps[e.n++] = uint16_t(opp * 384 + pt * 64 + s);
    }
    std::sort(e.ps, e.ps + e.n);
    e.phase = uint8_t(std::min(24, phase));
    std::string fen;
    for (int rank = 7; rank >= 0; --rank) {
        int empty = 0;
        for (int file = 0; file < 8; ++file) {
            char c = board[rank * 8 + file];
            if (!c) { ++empty; continue; }
            if (empty) { fen += char('0' + empty); empty = 0; }
            fen += c;
        }
        if (empty) fen += char('0' + empty);
        if (rank) fen += '/';
    }
    return fen + " w - - 0 1";
}

inline double sigmoid(double x) { return 1.0 / (1.0 + std::exp(-x)); }

bool load(const char* path, std::vector<Entry>& out, double lambda) {
    FILE* f = std::fopen(path, "rb");
    if (!f) { std::perror(path); return false; }
    Datagen::Record r;
    StateInfo st;
    Position pos;
    while (std::fread(&r, sizeof(r), 1, f) == 1) {
        Entry e;
        if (!pos.set(record_fen(r, e), &st)) continue;
        e.hce = float(use_net ? NNUE::evaluate(pos) : Eval::evaluate_hce(pos));
        e.result = r.result / 2.0f;
        const double sc = std::max(-3000, std::min(3000, int(r.score)));
        e.target = float(lambda * e.result + (1 - lambda) * sigmoid(K * LN10_400 * sc));
        out.push_back(e);
    }
    std::fclose(f);
    return true;
}

std::vector<float> W;                           // [param * 2 + phase]

inline void pair_sum(const Entry& e, double& mg, double& eg) {
    mg = eg = 0;
    for (int i = 0; i < e.n; ++i)
        for (int j = i + 1; j < e.n; ++j) {
            const size_t k = size_t(e.ps[i]) * NPS + e.ps[j];     // ps[] is ascending
            const int id = pid[k];
            if (id < 0) continue;
            mg += psign[k] * W[size_t(id) * 2];
            eg += psign[k] * W[size_t(id) * 2 + 1];
        }
}

inline double predict(const Entry& e, bool with_pairs) {
    double v = e.hce;
    if (with_pairs) {
        double mg, eg;
        pair_sum(e, mg, eg);
        v += (mg * e.phase + eg * (24 - e.phase)) / 24.0;
    }
    return sigmoid(K * LN10_400 * pred_scale * v);
}

void losses(const std::vector<Entry>& set, bool with_pairs, double& blended, double& result) {
    std::vector<double> lb(n_threads, 0.0), lr(n_threads, 0.0);
    std::vector<std::thread> pool;
    for (int t = 0; t < n_threads; ++t)
        pool.emplace_back([&, t] {
            for (size_t i = t; i < set.size(); i += n_threads) {
                const double p = predict(set[i], with_pairs);
                lb[t] += (p - set[i].target) * (p - set[i].target);
                lr[t] += (p - set[i].result) * (p - set[i].result);
            }
        });
    for (auto& th : pool) th.join();
    blended = result = 0;
    for (int t = 0; t < n_threads; ++t) { blended += lb[t]; result += lr[t]; }
    blended /= double(set.size());
    result /= double(set.size());
}

} // namespace

int main(int argc, char** argv) {
    if (argc < 6) {
        std::fprintf(stderr, "usage: pairfit <out.bin> <epochs> <lambda> <val.bin> <train.bin> [more.bin ...]\n");
        return 1;
    }
    BB::init();
    Position::init_zobrist();
    init_castle_data();
    Eval::init();
    n_threads = std::max(1u, std::thread::hardware_concurrency());
    if (const char* t = std::getenv("PAIR_THREADS")) n_threads = std::max(1, std::atoi(t));
    if (const char* t = std::getenv("PAIR_L2")) l2 = std::atof(t);
    if (const char* t = std::getenv("PAIR_K")) K = std::atof(t);
    const bool king_only = std::getenv("PAIR_KING") && std::atoi(std::getenv("PAIR_KING"));
    const int epochs = std::atoi(argv[2]);
    const double lambda = std::atof(argv[3]);

    if (const char* t = std::getenv("PAIR_NET")) {
        if (!NNUE::load_file(t)) { std::fprintf(stderr, "cannot load network %s\n", t); return 1; }
        use_net = true;
        std::printf("base evaluation: %s\n", NNUE::description().c_str());
    }
    build_index(king_only);
    if (!load(argv[4], val, lambda)) return 1;
    for (int i = 5; i < argc; ++i)
        if (!load(argv[i], train, lambda)) return 1;
    std::printf("pairs: %d free parameters x 2 phases; train %zu, validation %zu positions; K %.4f, L2 %g, threads %d\n",
                n_params, train.size(), val.size(), K, l2, n_threads);

    W.assign(size_t(n_params) * 2, 0.0f);
    double b0, r0;
    losses(val, false, b0, r0);
    std::printf("base eval only    : validation loss %.6f (blended)  %.6f (game result)\n", b0, r0);
    {   // the same with the best output scale for this evaluation, so that two evaluations can be compared fairly
        double best_s = 1, best_b = b0, best_r = r0;
        for (double sc = 0.5; sc <= 2.001; sc += 0.05) {
            pred_scale = sc;
            double b, r;
            losses(val, false, b, r);
            if (b < best_b) { best_b = b; best_r = r; best_s = sc; }
        }
        pred_scale = 1.0;
        std::printf("base eval, best output scale %.2f: validation loss %.6f (blended)  %.6f (game result)\n", best_s, best_b, best_r);
    }
    std::fflush(stdout);
    if (epochs <= 0) return 0;

    const size_t NW = W.size();
    std::vector<float> m(NW, 0.0f), v(NW, 0.0f);
    std::vector<std::vector<float>> grads(n_threads, std::vector<float>(NW, 0.0f));
    std::vector<uint32_t> order(train.size());
    for (size_t i = 0; i < order.size(); ++i) order[i] = uint32_t(i);
    std::mt19937_64 rng(20261212);
    const size_t batch = 16384;
    const size_t steps_total = size_t(epochs) * ((train.size() + batch - 1) / batch);
    size_t step = 0;
    double lr0 = 0.05;
    if (const char* t = std::getenv("PAIR_LR")) lr0 = std::atof(t);
    const double lr1 = lr0 * 0.03, b1 = 0.9, b2 = 0.999;
    double best_val = 1e9;
    std::vector<float> best;

    for (int ep = 1; ep <= epochs; ++ep) {
        std::shuffle(order.begin(), order.end(), rng);
        double train_loss = 0;
        for (size_t from = 0; from < train.size(); from += batch) {
            const size_t to = std::min(train.size(), from + batch);
            std::vector<double> part(n_threads, 0.0);
            std::vector<std::thread> pool;
            for (int t = 0; t < n_threads; ++t)
                pool.emplace_back([&, t] {
                    std::vector<float>& g = grads[t];
                    std::fill(g.begin(), g.end(), 0.0f);
                    for (size_t i = from + t; i < to; i += n_threads) {
                        const Entry& e = train[order[i]];
                        const double s = predict(e, true);
                        part[t] += (s - e.target) * (s - e.target);
                        const double dE = 2.0 * (s - e.target) * s * (1.0 - s) * K * LN10_400;
                        const float dmg = float(dE * e.phase / 24.0), deg = float(dE * (24 - e.phase) / 24.0);
                        for (int a = 0; a < e.n; ++a)
                            for (int b = a + 1; b < e.n; ++b) {
                                const size_t k = size_t(e.ps[a]) * NPS + e.ps[b];
                                const int id = pid[k];
                                if (id < 0) continue;
                                g[size_t(id) * 2]     += psign[k] * dmg;
                                g[size_t(id) * 2 + 1] += psign[k] * deg;
                            }
                    }
                });
            for (auto& th : pool) th.join();
            for (double x : part) train_loss += x;
            ++step;
            const double lr = lr0 * std::pow(lr1 / lr0, double(step) / double(steps_total));
            const double c1 = 1.0 - std::pow(b1, double(step)), c2 = 1.0 - std::pow(b2, double(step));
            const float inv = 1.0f / float(to - from);
            std::vector<std::thread> upd;
            for (int t = 0; t < n_threads; ++t)
                upd.emplace_back([&, t] {
                    const size_t lo = NW * t / n_threads, hi = NW * (t + 1) / n_threads;
                    for (size_t k = lo; k < hi; ++k) {
                        float g = 0;
                        for (int q = 0; q < n_threads; ++q) g += grads[q][k];
                        g = g * inv + float(l2) * W[k];
                        m[k] = float(b1) * m[k] + float(1 - b1) * g;
                        v[k] = float(b2) * v[k] + float(1 - b2) * g * g;
                        W[k] -= float(lr * (m[k] / c1) / (std::sqrt(v[k] / c2) + 1e-8));
                    }
                });
            for (auto& th : upd) th.join();
        }
        double vb, vr;
        losses(val, true, vb, vr);
        std::printf("epoch %2d  train %.6f  validation %.6f (blended)  %.6f (game result)\n",
                    ep, train_loss / double(train.size()), vb, vr);
        std::fflush(stdout);
        if (vb < best_val) { best_val = vb; best = W; }
    }
    W = best;
    double vb, vr;
    losses(val, true, vb, vr);
    std::printf("with pair tables  : validation loss %.6f (blended)  %.6f (game result)   [hand-crafted only: %.6f  %.6f]\n",
                vb, vr, b0, r0);

    // ---- write: int16 [768][768][2], full antisymmetric table (a < b filled, rest zero)
    std::vector<int16_t> out(size_t(NPS) * NPS * 2, 0);
    double max_abs = 0;
    for (int a = 0; a < NPS; ++a)
        for (int b = a + 1; b < NPS; ++b) {
            const size_t k = size_t(a) * NPS + b;
            if (pid[k] < 0) continue;
            for (int ph = 0; ph < 2; ++ph) {
                const double w = psign[k] * W[size_t(pid[k]) * 2 + ph];
                max_abs = std::max(max_abs, std::fabs(w));
                const int16_t q = int16_t(std::lround(std::max(-32000.0, std::min(32000.0, w * 16.0))));   // 1/16 cp
                out[k * 2 + ph] = q;
                out[(size_t(b) * NPS + a) * 2 + ph] = q;
            }
        }
    FILE* f = std::fopen(argv[1], "wb");
    if (!f) { std::perror(argv[1]); return 1; }
    std::fwrite(out.data(), sizeof(int16_t), out.size(), f);
    std::fclose(f);
    std::printf("largest weight %.1f cp; wrote %s (%zu bytes, units of 1/16 cp)\n", max_abs, argv[1], out.size() * 2);
    return 0;
}
