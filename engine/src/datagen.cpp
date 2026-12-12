// datagen.cpp - self-play training-data generation
//
// Plays games against itself from randomised openings at a fixed node budget
// per move and writes the quiet positions it meets, each labelled with the
// search score and (once the game is over) the game result.
#include "datagen.h"
#include "bitboard.h"
#include "movegen.h"
#include "position.h"
#include "search.h"
#include "tt.h"
#include <chrono>
#include <cstdio>
#include <cstring>
#include <deque>
#include <iostream>
#include <vector>

namespace Datagen {

namespace {

const char* START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

// xorshift64*: small, fast, reproducible from the seed.
struct Rng {
    U64 s;
    explicit Rng(U64 seed) : s(seed * 0x9E3779B97F4A7C15ULL + 0x1234567ULL) { if (!s) s = 1; next(); next(); }
    U64 next() {
        s ^= s >> 12; s ^= s << 25; s ^= s >> 27;
        return s * 0x2545F4914F6CDD1DULL;
    }
    int below(int n) { return int(next() % U64(n)); }
};

Record make_record(const Position& pos, int score_stm, int ply) {
    Record r;
    std::memset(&r, 0, sizeof(r));
    const bool flip = pos.side_to_move() == BLACK;
    Color us = pos.side_to_move();
    U64 occ = 0;
    // Build the (possibly flipped) occupancy first, then pieces in its LSB order.
    Piece board[64];
    for (int s = 0; s < 64; ++s) {
        Piece p = pos.piece_at(Square(s));
        int t = flip ? (s ^ 56) : s;
        board[t] = p;
        if (p != NO_PIECE) occ |= 1ULL << t;
    }
    r.occ = occ;
    int n = 0;
    U64 b = occ;
    while (b) {
        Square s = BB::pop_lsb(b);
        Piece p = board[s];
        U8 code = U8((type_of(p) - 1) | (color_of(p) != us ? 8 : 0));
        r.pieces[n / 2] |= U8(code << (4 * (n & 1)));
        ++n;
    }
    if (score_stm > 32000) score_stm = 32000;
    if (score_stm < -32000) score_stm = -32000;
    r.score = int16_t(score_stm);
    r.result = 1;
    Square k = pos.king_sq(us), ok = pos.king_sq(~us);
    r.ksq = U8(flip ? (k ^ 56) : k);
    r.opp_ksq = U8(flip ? (ok ^ 56) : ok);
    r.ply = U8(ply > 255 ? 255 : ply);
    return r;
}

} // namespace

int64_t run(const Options& opt) {
    FILE* out = std::fopen(opt.out.c_str(), "ab");
    if (!out) {
        std::cerr << "datagen: cannot open " << opt.out << " for writing\n";
        return 0;
    }

    auto saved_callback = Search::info_callback;
    Search::info_callback = nullptr;
    Search::set_threads(1);
    Search::multi_pv = 1;
    TT::resize_mb(16);

    Rng rng(opt.seed);
    const auto t0 = std::chrono::steady_clock::now();
    auto seconds = [&] {
        return std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
    };

    int64_t games = 0, written = 0, searched_nodes = 0;
    int64_t results[3] = {0, 0, 0};          // white losses / draws / white wins
    double last_report = 0;

    bool aborted = false;
    struct Pending { Record rec; Color stm; };
    std::vector<Pending> pending;

    while ((opt.max_games == 0 || games < opt.max_games)
           && (opt.max_seconds == 0 || seconds() < opt.max_seconds)) {
        // ---- opening: a few uniformly random legal moves from the start position
        Position pos;
        std::deque<StateInfo> states;
        states.emplace_back();
        pos.set(START_FEN, &states.back());
        Search::RootPosition root;
        root.fen = START_FEN;

        const int random_plies = opt.random_plies + int(games & 1);
        bool ok = true;
        for (int i = 0; i < random_plies && ok; ++i) {
            MoveList legal;
            generate_legal(pos, legal);
            if (legal.size() == 0) { ok = false; break; }
            Move m = legal[rng.below(legal.size())];
            states.emplace_back();
            pos.make_move(m, states.back());
            root.moves.push_back(m);
        }
        if (ok) {
            MoveList legal;
            generate_legal(pos, legal);
            ok = legal.size() > 0 && !pos.is_draw(0);
        }
        if (!ok) continue;

        TT::clear();
        Search::clear();
        pending.clear();

        // ---- self-play
        int result_white = -1;            // 0 loss, 1 draw, 2 win for White
        int win_plies = 0, draw_plies = 0;
        bool first_move = true;
        for (int ply = 0; ; ++ply) {
            MoveList legal;
            generate_legal(pos, legal);
            if (legal.size() == 0) {
                result_white = pos.in_check() ? (pos.side_to_move() == WHITE ? 0 : 2) : 1;
                break;
            }
            // Draw by rule (root distance 0: only a true threefold counts as a repetition).
            if (pos.is_draw(0) || ply >= 400) { result_white = 1; break; }

            Search::Limits lim;
            lim.soft_nodes = opt.soft_nodes;
            lim.nodes = opt.soft_nodes * 8;
            if (opt.rearm) { if (!opt.rearm()) { aborted = true; break; } }
            else Search::stop_flag.store(false);
            Search::Result res = Search::go(root, lim);
            searched_nodes += res.nodes;
            if (res.best == MOVE_NONE) { result_white = 1; break; }

            int score = res.score;                         // side to move's view
            // Throw away openings that the random moves already decided.
            if (first_move && std::abs(score) > 1000) { result_white = -1; break; }
            first_move = false;

            // Record quiet positions only: not in check, best move not a
            // capture or promotion, score not a mate score.
            if (!pos.in_check() && !pos.is_capture_or_promo(res.best) && !is_mate_score(score))
                pending.push_back({make_record(pos, score, int(root.moves.size())), pos.side_to_move()});

            // Adjudication, as in engine testing: decisive scores that persist
            // end the game; long dead-equal stretches are drawn.
            int white_score = pos.side_to_move() == WHITE ? score : -score;
            if (std::abs(score) >= 2500) {
                if (++win_plies >= 4) { result_white = white_score > 0 ? 2 : 0; break; }
            } else {
                win_plies = 0;
            }
            if (ply >= 80 && std::abs(score) <= 8) {
                if (++draw_plies >= 12) { result_white = 1; break; }
            } else {
                draw_plies = 0;
            }

            states.emplace_back();
            pos.make_move(res.best, states.back());
            root.moves.push_back(res.best);
        }
        if (aborted) break;
        if (result_white < 0) continue;                    // discarded opening

        ++games;
        ++results[result_white];
        for (Pending& p : pending) {
            p.rec.result = U8(p.stm == WHITE ? result_white : 2 - result_white);
            std::fwrite(&p.rec, sizeof(Record), 1, out);
        }
        written += int64_t(pending.size());

        if (seconds() - last_report >= 30) {
            last_report = seconds();
            std::fflush(out);
            std::cout << "datagen: " << games << " games, " << written << " positions, "
                      << int64_t(written / last_report) << " pos/s, "
                      << int64_t(searched_nodes / last_report) << " nps, W/D/L "
                      << results[2] << "/" << results[1] << "/" << results[0] << std::endl;
        }
    }

    std::fclose(out);
    double s = seconds();
    std::cout << "datagen done: " << games << " games, " << written << " positions in "
              << int64_t(s) << " s (" << int64_t(s > 0 ? written / s : 0) << " pos/s), W/D/L "
              << results[2] << "/" << results[1] << "/" << results[0] << std::endl;

    Search::info_callback = saved_callback;
    return written;
}

} // namespace Datagen
