// nnue.cpp - NNUE inference with lazily updated accumulators (see nnue.h)
#include "nnue.h"
#include "bitboard.h"
#include "position.h"
#include <cstdio>
#include <cstring>
#include <memory>
#include <vector>
#if defined(__AVX2__)
#include <immintrin.h>
#endif

// Optional network compiled into the binary (make EVALFILE=path).
#ifdef DURGA_EVALFILE
__asm__(".section .rodata\n"
        ".balign 64\n"
        ".global durga_embedded_net\n"
        "durga_embedded_net:\n"
        ".incbin \"" DURGA_EVALFILE "\"\n"
        ".global durga_embedded_net_end\n"
        "durga_embedded_net_end:\n"
        ".byte 0\n"
        ".previous\n");
extern "C" const unsigned char durga_embedded_net[];
extern "C" const unsigned char durga_embedded_net_end[];
#endif

namespace NNUE {

namespace {

struct Network {
    int H = 0;
    int scale = 400;
    // Feature weights, column-major: w1[feature * H + neuron]
    std::unique_ptr<int16_t[], void (*)(void*)> w1{nullptr, std::free};
    alignas(64) int16_t b1[MAX_HIDDEN];
    alignas(64) int16_t w2[2 * MAX_HIDDEN];
    int32_t b2 = 0;
    std::string name;
};

Network* net = nullptr;          // swapped only while no search is running

inline int feature_index(Color perspective, Piece p, Square s) {
    return (color_of(p) != perspective ? 384 : 0) + (type_of(p) - 1) * 64
         + (perspective == WHITE ? int(s) : int(s) ^ 56);
}

bool parse(const unsigned char* data, size_t size, const std::string& name) {
    if (size < 12 || std::memcmp(data, "DNN1", 4) != 0) return false;
    int32_t h, scale;
    std::memcpy(&h, data + 4, 4);
    std::memcpy(&scale, data + 8, 4);
    if (h < 16 || h > MAX_HIDDEN || h % 16 != 0 || scale < 1 || scale > 100000) return false;
    const size_t need = 12 + (size_t(768) * h + h + 2 * size_t(h)) * 2 + 4;
    if (size < need) return false;

    auto n = std::make_unique<Network>();
    n->H = h;
    n->scale = scale;
    n->name = name;
    void* mem = std::aligned_alloc(64, ((size_t(768) * h * 2 + 63) / 64) * 64);
    if (!mem) return false;
    n->w1.reset(static_cast<int16_t*>(mem));
    const unsigned char* p = data + 12;
    std::memcpy(n->w1.get(), p, size_t(768) * h * 2); p += size_t(768) * h * 2;
    std::memset(n->b1, 0, sizeof(n->b1));
    std::memset(n->w2, 0, sizeof(n->w2));
    std::memcpy(n->b1, p, size_t(h) * 2);            p += size_t(h) * 2;
    // Output weights are stored [side to move H][opponent H]; keep them at
    // fixed offsets 0 and MAX_HIDDEN so both halves are aligned.
    std::memcpy(n->w2, p, size_t(h) * 2);            p += size_t(h) * 2;
    std::memcpy(n->w2 + MAX_HIDDEN, p, size_t(h) * 2); p += size_t(h) * 2;
    std::memcpy(&n->b2, p, 4);

    delete net;
    net = n.release();
    return true;
}

inline void add_column(int16_t* acc, const int16_t* col, int H) {
    for (int i = 0; i < H; ++i) acc[i] = int16_t(acc[i] + col[i]);
}
inline void sub_column(int16_t* acc, const int16_t* col, int H) {
    for (int i = 0; i < H; ++i) acc[i] = int16_t(acc[i] - col[i]);
}

void refresh(const Position& pos, Accumulator& acc) {
    const int H = net->H;
    for (int c = 0; c < 2; ++c) {
        int16_t* a = acc.v[c];
        std::memcpy(a, net->b1, sizeof(int16_t) * H);
        U64 occ = pos.pieces();
        while (occ) {
            Square s = BB::pop_lsb(occ);
            add_column(a, &net->w1[size_t(feature_index(Color(c), pos.piece_at(s), s)) * H], H);
        }
    }
}

// acc(st) = acc(st->previous) with st's dirty pieces applied.
void update(const StateInfo* prev, StateInfo* st) {
    const int H = net->H;
    for (int c = 0; c < 2; ++c) {
        int16_t* a = st->acc.v[c];
        std::memcpy(a, prev->acc.v[c], sizeof(int16_t) * H);
        for (int i = 0; i < st->dirty_count; ++i) {
            const DirtyPiece& d = st->dirty[i];
            if (d.from != NO_SQ) sub_column(a, &net->w1[size_t(feature_index(Color(c), d.piece, d.from)) * H], H);
            if (d.to != NO_SQ)   add_column(a, &net->w1[size_t(feature_index(Color(c), d.piece, d.to)) * H], H);
        }
    }
}

// Sum of clamp(a, 0, QA)^2 * w over H neurons.
inline int64_t activate_dot(const int16_t* a, const int16_t* w, int H) {
#if defined(__AVX2__)
    const __m256i zero = _mm256_setzero_si256();
    const __m256i qa = _mm256_set1_epi16(QA);
    __m256i sum = zero;
    for (int i = 0; i < H; i += 16) {
        __m256i v = _mm256_load_si256(reinterpret_cast<const __m256i*>(a + i));
        v = _mm256_min_epi16(_mm256_max_epi16(v, zero), qa);
        __m256i wv = _mm256_load_si256(reinterpret_cast<const __m256i*>(w + i));
        // (v * w) fits in int16 because |w| <= 127 and v <= 255; madd then
        // multiplies by v again and adds neighbouring pairs into int32 lanes.
        sum = _mm256_add_epi32(sum, _mm256_madd_epi16(_mm256_mullo_epi16(v, wv), v));
    }
    __m128i s = _mm_add_epi32(_mm256_castsi256_si128(sum), _mm256_extracti128_si256(sum, 1));
    s = _mm_add_epi32(s, _mm_shuffle_epi32(s, _MM_SHUFFLE(1, 0, 3, 2)));
    s = _mm_add_epi32(s, _mm_shuffle_epi32(s, _MM_SHUFFLE(2, 3, 0, 1)));
    return _mm_cvtsi128_si32(s);
#else
    int64_t sum = 0;
    for (int i = 0; i < H; ++i) {
        int v = a[i] < 0 ? 0 : (a[i] > QA ? QA : a[i]);
        sum += int64_t(v * w[i]) * v;
    }
    return sum;
#endif
}

} // namespace

bool load_file(const std::string& path) {
    FILE* f = std::fopen(path.c_str(), "rb");
    if (!f) return false;
    std::vector<unsigned char> buf;
    unsigned char chunk[65536];
    size_t n;
    while ((n = std::fread(chunk, 1, sizeof(chunk), f)) > 0) {
        buf.insert(buf.end(), chunk, chunk + n);
        if (buf.size() > (size_t(1) << 28)) break;      // not a network file
    }
    std::fclose(f);
    return parse(buf.data(), buf.size(), path);
}

bool load_embedded() {
#ifdef DURGA_EVALFILE
    return parse(durga_embedded_net, size_t(durga_embedded_net_end - durga_embedded_net), "<embedded>");
#else
    return false;
#endif
}

void unload() { delete net; net = nullptr; }
bool available() { return net != nullptr; }
int  hidden_size() { return net ? net->H : 0; }
std::string description() {
    return net ? "NNUE " + net->name + " (768->" + std::to_string(net->H) + ")x2->1" : "hand-crafted";
}

int evaluate(const Position& pos) {
    StateInfo* st = pos.state();

    // Bring this position's accumulator up to date: find the nearest ancestor
    // that has one and replay the moves in between; if none is close, rebuild
    // from the board.
    if (!st->acc_valid) {
        StateInfo* chain[8];
        int n = 0;
        StateInfo* s = st;
        while (n < 8 && s && !s->acc_valid) { chain[n++] = s; s = s->previous; }
        if (s && s->acc_valid) {
            for (int i = n - 1; i >= 0; --i) {
                update(chain[i]->previous, chain[i]);
                chain[i]->acc_valid = true;
            }
        } else {
            refresh(pos, st->acc);
            st->acc_valid = true;
        }
    }

    const int H = net->H;
    Color us = pos.side_to_move();
    int64_t sum = activate_dot(st->acc.v[us], net->w2, H)
                + activate_dot(st->acc.v[~us], net->w2 + MAX_HIDDEN, H);
    int64_t out = (sum / QA + net->b2) * net->scale / (QA * QB);
    if (out > 20000) out = 20000;
    if (out < -20000) out = -20000;
    return int(out);
}

} // namespace NNUE
