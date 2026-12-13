// tune_s.cpp - EXPERIMENT: like tune_x.cpp, but the axes are per side: the terms of each side are
// gated by that side's own context (own/enemy pawns, own/enemy queen, own/enemy piece material).
// TUNE_AXES=tp,op,ep,oq,eq,om,em
//
// (derived from) tune_x.cpp - EXPERIMENT: Texel tuner with position-type axes ("team of evaluations").
// The effective weight of every linear term is  theta_0 + sum_a gate_a(position) * theta_a,
// where each gate is a colour-symmetric number in [0, 1] (pawn count, king distance, closedness, queens).
// TUNE_AXES=pawns,kings,closed,queens selects the axes (empty = plain tuner). Reports validation loss only.
//
// (derived from tune.cpp) Texel tuner for the hand-crafted evaluation
//
//   build/tune <out.inc> <epochs> <lambda> <data.bin> [more.bin ...]
//
// Input: the engine's own self-play records (`durga datagen`, 32 bytes each:
// position, search score, game result). Every position is evaluated once
// with a trace, which records how often each weight was applied; after that
// the evaluation of a position is a function of the weights alone and can be
// differentiated exactly. The weights are then fitted by Adam so that
// sigmoid(K * eval) predicts the target, and written as eval_params.inc.
// The target of a position is lambda x game result + (1 - lambda) x
// sigmoid(K * recorded search score): the result is the truth but is one
// noisy bit per game, the search score is a low-noise estimate per position. K is fitted first, on the recorded search scores, so the
// new weights stay on the engine's existing centipawn scale.
//
// Only Durga's own games are used. Standard library only.

#include "../src/bitboard.h"
#include "../src/datagen.h"
#include "../src/eval.h"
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

using namespace Eval;

namespace {

struct Entry {
    uint32_t first, count;          // slice of `coefs`
    int8_t   safety[2][NSAFETY];
    float    result;                // White's (= side to move's) view: 0, 0.5, 1; later the blended target
    float    score;                 // recorded search score
    uint8_t  phase, scale;
    bool     has_safety[2];
    float    gate[2][9];            // [side][axis]; gate[.][0] = 1
};
struct Coef { uint16_t idx; int16_t n; };

std::vector<Entry> entries;
std::vector<Coef>  coefs;
constexpr int MAXA = 9;
int    n_axes = 1;                  // 1 + number of extra axes
double theta[MAXA][NPARAMS][2];     // [axis][param][mg, eg]; axis 0 = base weights
double l2x = 1e-9;                  // weight decay of the axis weights
int    n_threads = 1;
double l2 = 2e-9;                   // weight decay: keeps weights with little evidence near zero
double K = 1.0;

std::string record_fen(const Datagen::Record& r) {
    char board[64];
    std::memset(board, 0, sizeof(board));
    U64 b = r.occ;
    int n = 0;
    while (b) {
        int s = __builtin_ctzll(b);
        b &= b - 1;
        int code = (r.pieces[n / 2] >> (4 * (n & 1))) & 15;
        ++n;
        char c = "pnbrqk"[code & 7];
        board[s] = (code & 8) ? c : char(c - 32);       // side to move is White in the record
    }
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

double sigmoid(double x) { return 1.0 / (1.0 + std::exp(-x)); }
const double LN10_400 = std::log(10.0) / 400.0;

// Evaluation of one entry from the current weights (White's view), and the
// partial derivatives needed for the gradient.
struct Parts { double mg, eg, saf_mg[2], saf_eg[2]; };

double eval_entry(const Entry& e, Parts& p) {
    double mg = 0, eg = 0;
    for (int a = 0; a < n_axes; ++a) {
        double m[2] = {0, 0}, g[2] = {0, 0};
        for (uint32_t i = e.first; i < e.first + e.count; ++i) {
            const int side = coefs[i].idx >> 15, idx = coefs[i].idx & 32767;
            m[side] += theta[a][idx][0] * coefs[i].n;
            g[side] += theta[a][idx][1] * coefs[i].n;
        }
        mg += e.gate[0][a] * m[0] - e.gate[1][a] * m[1];
        eg += e.gate[0][a] * g[0] - e.gate[1][a] * g[1];
    }
    for (int c = 0; c < 2; ++c) {
        p.saf_mg[c] = p.saf_eg[c] = 0;
        if (!e.has_safety[c]) continue;
        double m = 0, g = 0;
        for (int i = 0; i < NSAFETY; ++i) {
            m += theta[0][NLINEAR + i][0] * e.safety[c][i];
            g += theta[0][NLINEAR + i][1] * e.safety[c][i];
        }
        p.saf_mg[c] = m; p.saf_eg[c] = g;
        const double sign = c == 0 ? 1 : -1;
        mg -= sign * m * std::max(0.0, m) / 720.0;
        eg -= sign * std::max(0.0, g) / 20.0;
    }
    p.mg = mg; p.eg = eg;
    return (mg * e.phase + eg * (24 - e.phase) * e.scale / 128.0) / 24.0;
}

double total_loss(size_t from, size_t to) {
    const int T = n_threads;
    std::vector<double> part(T, 0.0);
    std::vector<std::thread> pool;
    for (int t = 0; t < T; ++t)
        pool.emplace_back([&, t] {
            Parts p;
            for (size_t i = from + t; i < to; i += T) {
                double d = sigmoid(K * LN10_400 * eval_entry(entries[i], p)) - entries[i].result;
                part[t] += d * d;
            }
        });
    for (auto& th : pool) th.join();
    double s = 0;
    for (double x : part) s += x;
    return s / double(to - from);
}

void gradient(size_t from, size_t to, std::vector<double>& grad) {
    const int T = n_threads;
    std::vector<std::vector<double>> g(T, std::vector<double>(size_t(n_axes) * NPARAMS * 2, 0.0));
    std::vector<std::thread> pool;
    for (int t = 0; t < T; ++t)
        pool.emplace_back([&, t] {
            Parts p;
            std::vector<double>& gt = g[t];
            for (size_t i = from + t; i < to; i += T) {
                const Entry& e = entries[i];
                const double s = sigmoid(K * LN10_400 * eval_entry(e, p));
                const double dE = 2.0 * (s - e.result) * s * (1.0 - s) * K * LN10_400;
                const double dmg = dE * e.phase / 24.0;
                const double deg = dE * (24 - e.phase) * e.scale / 128.0 / 24.0;
                for (int a = 0; a < n_axes; ++a) {
                    const double gm[2] = {dmg * e.gate[0][a], -dmg * e.gate[1][a]};
                    const double ge[2] = {deg * e.gate[0][a], -deg * e.gate[1][a]};
                    double* ga = gt.data() + size_t(a) * NPARAMS * 2;
                    for (uint32_t j = e.first; j < e.first + e.count; ++j) {
                        const int side = coefs[j].idx >> 15, idx = coefs[j].idx & 32767;
                        ga[idx * 2]     += gm[side] * coefs[j].n;
                        ga[idx * 2 + 1] += ge[side] * coefs[j].n;
                    }
                }
                for (int c = 0; c < 2; ++c) {
                    if (!e.has_safety[c]) continue;
                    const double sign = c == 0 ? 1 : -1;
                    const double fm = -sign * 2.0 * std::max(0.0, p.saf_mg[c]) / 720.0 * dmg;
                    const double fe = -sign * (p.saf_eg[c] > 0 ? 1.0 / 20.0 : 0.0) * deg;
                    for (int k = 0; k < NSAFETY; ++k) {
                        gt[(NLINEAR + k) * 2]     += fm * e.safety[c][k];
                        gt[(NLINEAR + k) * 2 + 1] += fe * e.safety[c][k];
                    }
                }
            }
        });
    for (auto& th : pool) th.join();
    std::fill(grad.begin(), grad.end(), 0.0);
    for (int t = 0; t < T; ++t)
        for (size_t i = 0; i < grad.size(); ++i) grad[i] += g[t][i];
    const double inv = 1.0 / double(to - from);
    for (double& x : grad) x *= inv;
    // Weight decay on everything except the material values: the tables then
    // hold deviations from the piece value, and an entry with little
    // evidence stays near zero instead of fitting noise.
    for (int i = (MATERIAL_END + 1) * 2; i < NLINEAR * 2; ++i) grad[i] += 2.0 * l2 * theta[0][i / 2][i % 2];
    for (int a = 1; a < n_axes; ++a)
        for (int i = 0; i < NLINEAR * 2; ++i) grad[size_t(a) * NPARAMS * 2 + i] += 2.0 * l2x * theta[a][i / 2][i % 2];
}

} // namespace

int main(int argc, char** argv) {
    if (argc < 5) {
        std::fprintf(stderr, "usage: tune <out.inc> <epochs> <lambda> <data.bin> [more.bin ...]\n");
        return 1;
    }
    BB::init();
    Position::init_zobrist();
    init_castle_data();
    Eval::init();

    n_threads = std::max(1u, std::thread::hardware_concurrency());
    if (const char* t = std::getenv("TUNE_THREADS")) n_threads = std::max(1, std::atoi(t));
    if (const char* t = std::getenv("TUNE_L2")) l2 = std::atof(t);
    if (const char* t = std::getenv("TUNE_L2X")) l2x = std::atof(t);
    std::string axes = std::getenv("TUNE_AXES") ? std::getenv("TUNE_AXES") : "";
    std::vector<std::string> ax;
    {
        size_t i = 0;
        while (i < axes.size()) {
            size_t j = axes.find(',', i);
            if (j == std::string::npos) j = axes.size();
            if (j > i) ax.push_back(axes.substr(i, j - i));
            i = j + 1;
        }
    }
    n_axes = 1 + int(ax.size());
    if (n_axes > MAXA) { std::fprintf(stderr, "too many axes\n"); return 1; }
    const char* out_path = argv[1];
    const int epochs = std::atoi(argv[2]);
    const double lambda = std::max(0.0, std::min(1.0, std::atof(argv[3])));

    // ---- load and trace
    size_t skipped = 0, mismatches = 0;
    auto load_file = [&](const char* path) {
        FILE* f = std::fopen(path, "rb");
        if (!f) { std::perror(path); return false; }
        Datagen::Record r;
        Trace tr;
        StateInfo st;
        Position pos;
        while (std::fread(&r, sizeof(r), 1, f) == 1) {
            if (!pos.set(record_fen(r), &st)) { ++skipped; continue; }
            Score v = evaluate_trace(pos, tr);
            if (v != evaluate_hce(pos)) ++mismatches;
            Entry e;
            std::memset(&e, 0, sizeof(e));
            e.first = uint32_t(coefs.size());
            for (int side = 0; side < 2; ++side)
                for (int i = 0; i < NLINEAR; ++i)
                    if (tr.side_coef[side][i]) coefs.push_back({uint16_t(i | (side << 15)), tr.side_coef[side][i]});
            e.count = uint32_t(coefs.size()) - e.first;
            for (int c = 0; c < 2; ++c)
                for (int i = 0; i < NSAFETY; ++i) {
                    e.safety[c][i] = int8_t(std::max(-127, std::min(127, int(tr.safety[c][i]))));
                    if (tr.safety[c][i]) e.has_safety[c] = true;
                }
            for (int side = 0; side < 2; ++side) {
                const Color us = Color(side), them = ~us;
                auto npm = [&](Color c) {
                    return 3 * BB::popcount(pos.pieces(c, KNIGHT) | pos.pieces(c, BISHOP))
                         + 5 * BB::popcount(pos.pieces(c, ROOK)) + 9 * BB::popcount(pos.pieces(c, QUEEN));
                };
                int a = 0;
                e.gate[side][a++] = 1.0f;
                for (const std::string& name : ax) {
                    float g = 0;
                    if      (name == "tp") g = std::min(1.0f, BB::popcount(pos.pieces(PAWN)) / 16.0f);
                    else if (name == "op") g = BB::popcount(pos.pieces(us, PAWN)) / 8.0f;
                    else if (name == "ep") g = BB::popcount(pos.pieces(them, PAWN)) / 8.0f;
                    else if (name == "oq") g = pos.pieces(us, QUEEN) ? 1.0f : 0.0f;
                    else if (name == "eq") g = pos.pieces(them, QUEEN) ? 1.0f : 0.0f;
                    else if (name == "om") g = std::min(1.0f, npm(us) / 31.0f);
                    else if (name == "em") g = std::min(1.0f, npm(them) / 31.0f);
                    else { std::fprintf(stderr, "unknown axis %s\n", name.c_str()); std::exit(1); }
                    e.gate[side][a++] = g;
                }
            }
            e.phase = uint8_t(tr.phase);
            e.scale = uint8_t(tr.scale);
            e.result = r.result / 2.0f;
            e.score = float(std::max(-3000, std::min(3000, int(r.score))));
            entries.push_back(e);
        }
        std::fclose(f);
        return true;
    };
    for (int a = 4; a < argc; ++a)
        if (!load_file(argv[a])) return 1;
    std::printf("loaded %zu positions (%zu skipped, %zu trace mismatches), %zu coefficients\n",
                entries.size(), skipped, mismatches, coefs.size());
    if (entries.size() < 1000) { std::fprintf(stderr, "not enough data\n"); return 1; }

    std::mt19937_64 rng(20261212);
    std::shuffle(entries.begin(), entries.end(), rng);
    size_t n_val = entries.size() / 20;
    size_t n_train = entries.size() - n_val;
    // TUNE_VAL=<file>: validate on separate games instead (positions of one
    // game share its result, so a random split flatters the fit).
    if (const char* vf = std::getenv("TUNE_VAL")) {
        n_train = entries.size();
        if (!load_file(vf)) return 1;
        n_val = entries.size() - n_train;
        std::printf("validation: %zu positions from %s\n", n_val, vf);
    }

    std::memset(theta, 0, sizeof(theta));
    for (int i = 0; i < NPARAMS; ++i) { theta[0][i][0] = P[i].mg; theta[0][i][1] = P[i].eg; }
    for (size_t a = 0; a < ax.size(); ++a)
        if (ax[a] == "tp")
            for (int i = 0; i < NPARAMS; ++i) { theta[a + 1][i][0] = PX[i].mg; theta[a + 1][i][1] = PX[i].eg; }
    std::printf("axes: %s (%d weight sets), L2 %g, axis L2 %g\n", axes.empty() ? "none" : axes.c_str(), n_axes, l2, l2x);

    // ---- K from the recorded search scores (golden-section search)
    {
        auto loss_k = [&](double k) {
            double s = 0;
            for (const Entry& e : entries) {
                double d = sigmoid(k * LN10_400 * e.score) - e.result;
                s += d * d;
            }
            return s / double(entries.size());
        };
        double lo = 0.2, hi = 3.0;
        for (int it = 0; it < 40; ++it) {
            double a = lo + (hi - lo) * 0.382, b = lo + (hi - lo) * 0.618;
            if (loss_k(a) < loss_k(b)) hi = b; else lo = a;
        }
        K = (lo + hi) / 2;
        std::printf("K = %.4f (loss of the recorded search scores %.6f), lambda = %.2f\n", K, loss_k(K), lambda);
        for (Entry& e : entries)
            e.result = float(lambda * e.result + (1.0 - lambda) * sigmoid(K * LN10_400 * e.score));
    }
    std::printf("start: train %.6f  validation %.6f\n", total_loss(0, n_train), total_loss(n_train, entries.size()));

    // ---- Adam
    const size_t BATCH = 16384;
    const size_t NW = size_t(n_axes) * NPARAMS * 2;
    std::vector<double> grad(NW), m(NW, 0.0), v(NW, 0.0);
    double* flat = &theta[0][0][0];
    const double b1 = 0.9, b2 = 0.999, eps = 1e-8;
    double lr = 1.0;
    const double decay = std::exp(std::log(0.02) / std::max(1, epochs));    // 1.0 -> 0.02 over the run
    long step = 0;
    for (int ep = 1; ep <= epochs; ++ep) {
        for (size_t from = 0; from < n_train; from += BATCH) {
            const size_t to = std::min(n_train, from + BATCH);
            gradient(from, to, grad);
            ++step;
            for (size_t i = 0; i < NW; ++i) {
                m[i] = b1 * m[i] + (1 - b1) * grad[i];
                v[i] = b2 * v[i] + (1 - b2) * grad[i] * grad[i];
                const double mh = m[i] / (1 - std::pow(b1, step)), vh = v[i] / (1 - std::pow(b2, step));
                flat[i] -= lr * mh / (std::sqrt(vh) + eps);
            }
        }
        if (ep % 10 == 0 || ep == epochs)
            std::printf("epoch %3d  lr %.3f  train %.6f  validation %.6f\n", ep, lr,
                        total_loss(0, n_train), total_loss(n_train, entries.size()));
        std::fflush(stdout);
        lr *= decay;
    }

    (void)out_path;
    std::printf("RESULT axes=%s validation %.6f\n", axes.empty() ? "none" : axes.c_str(), total_loss(n_train, entries.size()));
    return 0;
}
