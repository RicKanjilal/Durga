// train.cpp - NNUE trainer for Durga
//
// Trains a (768 -> H) x 2 -> 1 network with SCReLU activations on the 32-byte
// records written by `durga datagen` and writes a quantised network file that
// the engine embeds or loads.
//
//   input features   768 per perspective: [own/opponent][piece type][square],
//                    squares mirrored vertically for the second perspective
//   hidden layer     H neurons, shared weights for both perspectives
//                    ("accumulator"), activation clamp(x, 0, 1)^2
//   output           one value from the concatenation [side to move | opponent]
//
//   target = lambda * sigmoid(score / K) + (1 - lambda) * game_result
//   loss   = (sigmoid(output) - target)^2,  optimiser Adam, step-decayed LR
//
// Build:  g++ -O3 -march=native -ffast-math -pthread -o build/nnue-train nnue/train.cpp
// Usage:  nnue-train out=net.nnue data=a.bin[,b.bin...] [hidden=128] [epochs=20]
//                    [batch=16384] [lr=0.001] [lambda=0.6] [k=0 (fit)] [threads=4]
//                    [maxscore=3000] [seed=1] [init=net.nnue (resume, same hidden)]
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <random>
#include <string>
#include <thread>
#include <vector>

struct Record {
    uint64_t occ;
    uint8_t  pieces[16];
    int16_t  score;
    uint8_t  result;
    uint8_t  ksq, opp_ksq, ply;
    uint8_t  pad[2];
};
static_assert(sizeof(Record) == 32, "record size");

constexpr int INPUTS = 768;
constexpr int QA = 255;       // accumulator quantisation
constexpr int QB = 64;        // output-weight quantisation

struct Net {
    int H = 0;
    std::vector<float> w1;    // [INPUTS][H]
    std::vector<float> b1;    // [H]
    std::vector<float> w2;    // [2H]
    float b2 = 0;
    void init(int h, std::mt19937_64& rng) {
        H = h;
        w1.resize(size_t(INPUTS) * H); b1.assign(H, 0.0f); w2.resize(2 * H); b2 = 0;
        std::uniform_real_distribution<float> d1(-0.1f, 0.1f), d2(-0.1f, 0.1f);
        for (auto& x : w1) x = d1(rng);
        for (auto& x : w2) x = d2(rng);
    }
    size_t size() const { return w1.size() + b1.size() + w2.size() + 1; }
};

// Flat parameter views so Adam can treat everything uniformly.
struct Grad {
    std::vector<float> w1, b1, w2;
    float b2 = 0;
    double loss = 0;
    void init(int H) { w1.assign(size_t(INPUTS) * H, 0); b1.assign(H, 0); w2.assign(2 * H, 0); b2 = 0; loss = 0; }
    void zero() {
        std::fill(w1.begin(), w1.end(), 0.0f); std::fill(b1.begin(), b1.end(), 0.0f);
        std::fill(w2.begin(), w2.end(), 0.0f); b2 = 0; loss = 0;
    }
};

// Active feature indices of a record for both perspectives. Returns the count.
static inline int features(const Record& r, int* stm, int* opp) {
    int n = 0;
    uint64_t b = r.occ;
    while (b) {
        int sq = __builtin_ctzll(b);
        b &= b - 1;
        int code = (r.pieces[n >> 1] >> (4 * (n & 1))) & 15;
        int pt = code & 7, theirs = code >> 3;
        stm[n] = theirs * 384 + pt * 64 + sq;
        opp[n] = (theirs ^ 1) * 384 + pt * 64 + (sq ^ 56);
        ++n;
    }
    return n;
}

static inline float sigmoid(float x) { return 1.0f / (1.0f + std::exp(-x)); }

struct Workspace {
    std::vector<float> acc_s, acc_o, act_s, act_o, d_s, d_o;
    void init(int H) { acc_s.resize(H); acc_o.resize(H); act_s.resize(H); act_o.resize(H); d_s.resize(H); d_o.resize(H); }
};

// Forward pass; returns the raw output (pre-sigmoid).
static inline float forward(const Net& net, const Record& r, Workspace& ws, int* fs, int* fo, int& n) {
    const int H = net.H;
    n = features(r, fs, fo);
    float* as = ws.acc_s.data(); float* ao = ws.acc_o.data();
    std::memcpy(as, net.b1.data(), sizeof(float) * H);
    std::memcpy(ao, net.b1.data(), sizeof(float) * H);
    for (int i = 0; i < n; ++i) {
        const float* ws_ = &net.w1[size_t(fs[i]) * H];
        const float* wo_ = &net.w1[size_t(fo[i]) * H];
        for (int j = 0; j < H; ++j) { as[j] += ws_[j]; ao[j] += wo_[j]; }
    }
    float out = net.b2;
    float* xs = ws.act_s.data(); float* xo = ws.act_o.data();
    const float* w2 = net.w2.data();
    for (int j = 0; j < H; ++j) {
        float cs = std::min(std::max(as[j], 0.0f), 1.0f);
        float co = std::min(std::max(ao[j], 0.0f), 1.0f);
        xs[j] = cs; xo[j] = co;                      // clamped pre-square values
        out += cs * cs * w2[j] + co * co * w2[H + j];
    }
    return out;
}

static inline float target_of(const Record& r, float K, float lambda, int maxscore) {
    int sc = std::max(-maxscore, std::min(maxscore, int(r.score)));
    return lambda * sigmoid(float(sc) / K) + (1.0f - lambda) * (float(r.result) * 0.5f);
}

static void train_slice(const Net& net, const Record* data, const uint32_t* idx, int count,
                        float K, float lambda, int maxscore, Grad& g, Workspace& ws) {
    const int H = net.H;
    int fs[32], fo[32], n;
    g.zero();
    const float* w2 = net.w2.data();
    for (int k = 0; k < count; ++k) {
        const Record& r = data[idx[k]];
        float out = forward(net, r, ws, fs, fo, n);
        float p = sigmoid(out);
        float t = target_of(r, K, lambda, maxscore);
        float diff = p - t;
        g.loss += double(diff) * diff;
        float dout = 2.0f * diff * p * (1.0f - p);
        g.b2 += dout;
        float* xs = ws.act_s.data(); float* xo = ws.act_o.data();
        float* ds = ws.d_s.data();   float* dd = ws.d_o.data();
        float* gw2 = g.w2.data();    float* gb1 = g.b1.data();
        for (int j = 0; j < H; ++j) {
            float cs = xs[j], co = xo[j];
            gw2[j]     += dout * cs * cs;
            gw2[H + j] += dout * co * co;
            // d(clamp(x)^2)/dx = 2*clamp(x) inside (0,1), 0 outside
            float gs = (cs > 0.0f && cs < 1.0f) ? 2.0f * cs * dout * w2[j] : 0.0f;
            float go = (co > 0.0f && co < 1.0f) ? 2.0f * co * dout * w2[H + j] : 0.0f;
            ds[j] = gs; dd[j] = go;
            gb1[j] += gs + go;
        }
        for (int i = 0; i < n; ++i) {
            float* gs_ = &g.w1[size_t(fs[i]) * H];
            float* go_ = &g.w1[size_t(fo[i]) * H];
            for (int j = 0; j < H; ++j) { gs_[j] += ds[j]; go_[j] += dd[j]; }
        }
    }
}

struct Adam {
    std::vector<float> m, v;
    void init(size_t n) { m.assign(n, 0); v.assign(n, 0); }
};

static inline void adam_step(float* w, const float* g, float* m, float* v, size_t n,
                             float lr, float scale, float lo, float hi) {
    const float b1 = 0.9f, b2 = 0.999f, eps = 1e-8f;
    for (size_t i = 0; i < n; ++i) {
        float gi = g[i] * scale;
        m[i] = b1 * m[i] + (1 - b1) * gi;
        v[i] = b2 * v[i] + (1 - b2) * gi * gi;
        float x = w[i] - lr * m[i] / (std::sqrt(v[i]) + eps);
        w[i] = std::min(std::max(x, lo), hi);
    }
}

static bool save_net(const Net& net, const std::string& path, float K) {
    FILE* f = std::fopen(path.c_str(), "wb");
    if (!f) return false;
    const char magic[4] = {'D', 'N', 'N', '1'};
    int32_t h = net.H, scale = int32_t(std::lround(K));
    std::fwrite(magic, 1, 4, f);
    std::fwrite(&h, 4, 1, f);
    std::fwrite(&scale, 4, 1, f);
    auto q16 = [](float x, int q) {
        long v = std::lround(double(x) * q);
        return int16_t(std::max(-32767L, std::min(32767L, v)));
    };
    std::vector<int16_t> buf;
    buf.reserve(net.w1.size());
    for (float x : net.w1) buf.push_back(q16(x, QA));
    std::fwrite(buf.data(), 2, buf.size(), f);
    buf.clear();
    for (float x : net.b1) buf.push_back(q16(x, QA));
    std::fwrite(buf.data(), 2, buf.size(), f);
    buf.clear();
    for (float x : net.w2) buf.push_back(q16(x, QB));
    std::fwrite(buf.data(), 2, buf.size(), f);
    int32_t bias = int32_t(std::lround(double(net.b2) * QA * QB));
    std::fwrite(&bias, 4, 1, f);
    std::fclose(f);
    return true;
}

static bool load_net(Net& net, const std::string& path) {
    FILE* f = std::fopen(path.c_str(), "rb");
    if (!f) return false;
    char magic[4]; int32_t h = 0, scale = 0;
    if (std::fread(magic, 1, 4, f) != 4 || std::memcmp(magic, "DNN1", 4) != 0
        || std::fread(&h, 4, 1, f) != 1 || std::fread(&scale, 4, 1, f) != 1 || h != net.H) {
        std::fclose(f);
        return false;
    }
    std::vector<int16_t> buf(net.w1.size());
    bool ok = std::fread(buf.data(), 2, buf.size(), f) == buf.size();
    for (size_t i = 0; i < buf.size(); ++i) net.w1[i] = float(buf[i]) / QA;
    buf.resize(net.H);
    ok = ok && std::fread(buf.data(), 2, buf.size(), f) == buf.size();
    for (int i = 0; i < net.H; ++i) net.b1[i] = float(buf[i]) / QA;
    buf.resize(2 * net.H);
    ok = ok && std::fread(buf.data(), 2, buf.size(), f) == buf.size();
    for (int i = 0; i < 2 * net.H; ++i) net.w2[i] = float(buf[i]) / QB;
    int32_t bias = 0;
    ok = ok && std::fread(&bias, 4, 1, f) == 1;
    net.b2 = float(bias) / (QA * QB);
    std::fclose(f);
    return ok;
}

int main(int argc, char** argv) {
    std::string out = "net.nnue", data_arg, init;
    int hidden = 128, epochs = 20, batch = 16384, threads = 4, maxscore = 3000;
    float lr = 0.001f, lambda = 0.6f, K = 0;
    uint64_t seed = 1;
    for (int i = 1; i < argc; ++i) {
        std::string a = argv[i];
        auto eq = a.find('=');
        if (eq == std::string::npos) continue;
        std::string k = a.substr(0, eq), v = a.substr(eq + 1);
        if (k == "out") out = v; else if (k == "data") data_arg = v; else if (k == "init") init = v;
        else if (k == "hidden") hidden = std::atoi(v.c_str());
        else if (k == "epochs") epochs = std::atoi(v.c_str());
        else if (k == "batch") batch = std::atoi(v.c_str());
        else if (k == "threads") threads = std::atoi(v.c_str());
        else if (k == "maxscore") maxscore = std::atoi(v.c_str());
        else if (k == "lr") lr = float(std::atof(v.c_str()));
        else if (k == "lambda") lambda = float(std::atof(v.c_str()));
        else if (k == "k") K = float(std::atof(v.c_str()));
        else if (k == "seed") seed = std::strtoull(v.c_str(), nullptr, 10);
    }
    if (data_arg.empty()) { std::fprintf(stderr, "usage: nnue-train out=net.nnue data=a.bin[,b.bin] [hidden=128] ...\n"); return 1; }

    // ---- load data
    std::vector<Record> data;
    {
        size_t start = 0;
        while (start <= data_arg.size()) {
            size_t comma = data_arg.find(',', start);
            std::string path = data_arg.substr(start, comma == std::string::npos ? std::string::npos : comma - start);
            start = comma == std::string::npos ? data_arg.size() + 1 : comma + 1;
            if (path.empty()) continue;
            FILE* f = std::fopen(path.c_str(), "rb");
            if (!f) { std::fprintf(stderr, "cannot open %s\n", path.c_str()); return 1; }
            std::fseek(f, 0, SEEK_END);
            size_t n = size_t(std::ftell(f)) / sizeof(Record);
            std::fseek(f, 0, SEEK_SET);
            size_t old = data.size();
            data.resize(old + n);
            if (std::fread(data.data() + old, sizeof(Record), n, f) != n) { std::fprintf(stderr, "short read %s\n", path.c_str()); return 1; }
            std::fclose(f);
            std::printf("loaded %zu records from %s\n", n, path.c_str());
        }
    }
    if (data.size() < size_t(batch) * 2) { std::fprintf(stderr, "not enough data (%zu records)\n", data.size()); return 1; }

    std::mt19937_64 rng(seed);
    // Hold out 2% (at most 200k) for validation, chosen at random.
    std::vector<uint32_t> order(data.size());
    for (size_t i = 0; i < order.size(); ++i) order[i] = uint32_t(i);
    std::shuffle(order.begin(), order.end(), rng);
    size_t n_val = std::min<size_t>(200000, data.size() / 50);
    std::vector<uint32_t> val(order.end() - n_val, order.end());
    order.resize(order.size() - n_val);
    const size_t n_train = order.size();

    // ---- fit K: the score scale that best maps search scores onto results
    if (K <= 0) {
        const size_t n_fit = std::min<size_t>(1000000, n_train);
        double best = 1e30; float bestK = 400;
        for (float k = 100; k <= 1500; k += 25) {
            double e = 0;
            for (size_t i = 0; i < n_fit; ++i) {
                const Record& r = data[order[i]];
                int sc = std::max(-maxscore, std::min(maxscore, int(r.score)));
                double d = sigmoid(float(sc) / k) - r.result * 0.5;
                e += d * d;
            }
            if (e < best) { best = e; bestK = k; }
        }
        K = bestK;
        std::printf("fitted K = %.0f (score-only loss %.5f on %zu records)\n", K, best / n_fit, n_fit);
    }

    Net net;
    net.init(hidden, rng);
    if (!init.empty()) {
        if (!load_net(net, init)) { std::fprintf(stderr, "cannot resume from %s\n", init.c_str()); return 1; }
        std::printf("resumed from %s\n", init.c_str());
    }
    std::printf("records %zu (train %zu, val %zu), hidden %d, batch %d, epochs %d, lr %g, lambda %g, K %.0f, threads %d\n",
                data.size(), n_train, n_val, hidden, batch, epochs, lr, lambda, K, threads);

    std::vector<Grad> grads(threads);
    std::vector<Workspace> wss(threads);
    for (int t = 0; t < threads; ++t) { grads[t].init(hidden); wss[t].init(hidden); }
    Grad total; total.init(hidden);
    Adam a_w1, a_b1, a_w2, a_b2;
    a_w1.init(net.w1.size()); a_b1.init(net.b1.size()); a_w2.init(net.w2.size()); a_b2.init(1);

    auto validate = [&]() {
        std::vector<double> part(threads, 0.0);
        std::vector<std::thread> pool;
        for (int t = 0; t < threads; ++t)
            pool.emplace_back([&, t] {
                int fs[32], fo[32], n;
                size_t lo = val.size() * t / threads, hi = val.size() * (t + 1) / threads;
                for (size_t i = lo; i < hi; ++i) {
                    const Record& r = data[val[i]];
                    float p = sigmoid(forward(net, r, wss[t], fs, fo, n));
                    float d = p - target_of(r, K, lambda, maxscore);
                    part[t] += double(d) * d;
                }
            });
        for (auto& th : pool) th.join();
        double s = 0; for (double x : part) s += x;
        return s / val.size();
    };

    const size_t batches_per_epoch = n_train / batch;
    const auto t0 = std::chrono::steady_clock::now();
    const float w1_lim = 32767.0f / QA * 0.99f, w2_lim = 127.0f / QB;   // stay inside the quantised ranges
    for (int epoch = 1; epoch <= epochs; ++epoch) {
        // step decay: x0.1 over the run in three steps
        float cur_lr = lr * std::pow(0.3f, float((epoch - 1) * 4 / std::max(1, epochs)));
        std::shuffle(order.begin(), order.end(), rng);
        double epoch_loss = 0;
        for (size_t b = 0; b < batches_per_epoch; ++b) {
            const uint32_t* idx = order.data() + b * batch;
            std::vector<std::thread> pool;
            for (int t = 0; t < threads; ++t) {
                int lo = batch * t / threads, hi = batch * (t + 1) / threads;
                pool.emplace_back(train_slice, std::cref(net), data.data(), idx + lo, hi - lo,
                                  K, lambda, maxscore, std::ref(grads[t]), std::ref(wss[t]));
            }
            for (auto& th : pool) th.join();
            // reduce
            total.zero();
            for (int t = 0; t < threads; ++t) {
                const Grad& g = grads[t];
                for (size_t i = 0; i < total.w1.size(); ++i) total.w1[i] += g.w1[i];
                for (size_t i = 0; i < total.b1.size(); ++i) total.b1[i] += g.b1[i];
                for (size_t i = 0; i < total.w2.size(); ++i) total.w2[i] += g.w2[i];
                total.b2 += g.b2; total.loss += g.loss;
            }
            epoch_loss += total.loss;
            float scale = 1.0f / batch;
            adam_step(net.w1.data(), total.w1.data(), a_w1.m.data(), a_w1.v.data(), net.w1.size(), cur_lr, scale, -w1_lim, w1_lim);
            adam_step(net.b1.data(), total.b1.data(), a_b1.m.data(), a_b1.v.data(), net.b1.size(), cur_lr, scale, -w1_lim, w1_lim);
            adam_step(net.w2.data(), total.w2.data(), a_w2.m.data(), a_w2.v.data(), net.w2.size(), cur_lr, scale, -w2_lim, w2_lim);
            adam_step(&net.b2, &total.b2, a_b2.m.data(), a_b2.v.data(), 1, cur_lr, scale, -100.0f, 100.0f);
        }
        double secs = std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
        std::printf("epoch %2d/%d  lr %.5f  train loss %.6f  val loss %.6f  %.0f s  %.0f pos/s\n",
                    epoch, epochs, cur_lr, epoch_loss / (double(batches_per_epoch) * batch), validate(), secs,
                    double(epoch) * batches_per_epoch * batch / secs);
        std::fflush(stdout);
        save_net(net, out, K);
    }
    std::printf("saved %s (hidden %d, scale %.0f)\n", out.c_str(), hidden, K);
    return 0;
}
