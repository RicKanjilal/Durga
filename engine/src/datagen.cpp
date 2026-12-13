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
#include "tb.h"
#include "tt.h"
#include <chrono>
#include <cstdio>
#include <cstring>
#include <deque>
#include <fstream>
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

// FEN of a record: the side to move is White, castling rights and the move
// counters are not stored.
std::string record_fen(const Record& r) {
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
        board[s] = (code & 8) ? c : char(c - 32);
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

// Relabel: the same positions with a deeper verdict. The evaluation is taught
// what a long search concludes, so that it "knows" it at a glance.
int64_t relabel(const Options& opt) {
    FILE* in = std::fopen(opt.relabel_in.c_str(), "rb");
    FILE* out = in ? std::fopen(opt.out.c_str(), "ab") : nullptr;
    if (!in || !out) {
        std::cerr << "datagen relabel: cannot open " << (in ? opt.out : opt.relabel_in) << "\n";
        if (in) std::fclose(in);
        return 0;
    }
    auto saved_callback = Search::info_callback;
    Search::info_callback = nullptr;
    Search::set_threads(1);
    Search::multi_pv = 1;
    TT::resize_mb(16);
    const auto t0 = std::chrono::steady_clock::now();
    auto seconds = [&] { return std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count(); };
    int64_t done = 0, skipped = 0, nodes = 0;
    double last_report = 0;
    Record r;
    // Skip what an earlier, interrupted run already wrote (the output is appended to).
    std::fseek(out, 0, SEEK_END);
    const long have = std::ftell(out) / long(sizeof(Record));
    if (have > 0) std::fseek(in, have * long(sizeof(Record)), SEEK_SET);
    while (std::fread(&r, sizeof(r), 1, in) == 1) {
        if (opt.max_seconds > 0 && seconds() >= opt.max_seconds) break;
        if (opt.max_games > 0 && done >= opt.max_games) break;
        Search::RootPosition root;
        root.fen = record_fen(r);
        Search::Limits lim;
        lim.soft_nodes = opt.soft_nodes;
        lim.nodes = opt.soft_nodes * 8;
        if (opt.rearm) { if (!opt.rearm()) break; }
        else Search::stop_flag.store(false);
        TT::clear();
        Search::clear();
        Search::Result res = Search::go(root, lim);
        nodes += res.nodes;
        if (res.best == MOVE_NONE || is_mate_score(res.score)) ++skipped;   // keep the old label
        else r.score = int16_t(std::max(-32000, std::min(32000, res.score)));
        std::fwrite(&r, sizeof(Record), 1, out);
        ++done;
        if (seconds() - last_report >= 30) {
            last_report = seconds();
            std::fflush(out);
            std::cout << "relabel: " << done << " positions, " << int64_t(done / last_report) << " pos/s, "
                      << int64_t(nodes / last_report) << " nps" << std::endl;
        }
    }
    std::fclose(in);
    std::fclose(out);
    std::cout << "relabel done: " << done << " positions (" << skipped << " kept their old score, "
              << have << " were already in the output) in " << int64_t(seconds()) << " s" << std::endl;
    Search::info_callback = saved_callback;
    return done;
}

int64_t run(const Options& opt) {
    if (!opt.relabel_in.empty()) return relabel(opt);
    // Opening book: one FEN per line (EPD). Games then start from sensible
    // positions instead of from random moves.
    std::vector<std::string> book;
    if (!opt.book.empty()) {
        std::ifstream bf(opt.book);
        std::string line;
        while (std::getline(bf, line)) {
            const size_t semi = line.find(';');
            if (semi != std::string::npos) line = line.substr(0, semi);
            if (line.size() > 10) book.push_back(line);
        }
        if (book.empty()) {
            std::cerr << "datagen: no positions in book " << opt.book << "\n";
            return 0;
        }
    }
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

    int64_t games = 0, written = 0, searched_nodes = 0, tb_adjudicated = 0;
    int64_t results[3] = {0, 0, 0};          // white losses / draws / white wins
    double last_report = 0;

    bool aborted = false;
    struct Pending { Record rec; Color stm; };
    std::vector<Pending> pending;

    while ((opt.max_games == 0 || games < opt.max_games)
           && (opt.max_seconds == 0 || seconds() < opt.max_seconds)) {
        // ---- opening: a book position (if a book is given), then a few
        // uniformly random legal moves
        Position pos;
        std::deque<StateInfo> states;
        states.emplace_back();
        Search::RootPosition root;
        root.fen = book.empty() ? std::string(START_FEN) : book[size_t(rng.next() % U64(book.size()))];
        if (!pos.set(root.fen, &states.back())) continue;

        const int base_plies = (!book.empty() && !opt.random_plies_set) ? 2 : opt.random_plies;
        const int random_plies = base_plies + int(games & 1);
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

            // Tablebases (when SyzygyPath is set): the result is known exactly.
            // The position is recorded with that result and the game ends.
            if (TB::largest() && BB::popcount(pos.pieces()) <= TB::largest()) {
                const int wdl = TB::probe_wdl(pos);
                if (wdl != TB::WDL_FAIL) {
                    const int stm_result = wdl == TB::WDL_WIN ? 2 : wdl == TB::WDL_LOSS ? 0 : 1;
                    result_white = pos.side_to_move() == WHITE ? stm_result : 2 - stm_result;
                    ++tb_adjudicated;
                    break;
                }
            }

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
              << results[2] << "/" << results[1] << "/" << results[0]
              << (tb_adjudicated ? ", " + std::to_string(tb_adjudicated) + " games ended by tablebase" : std::string()) << std::endl;

    Search::info_callback = saved_callback;
    return written;
}

} // namespace Datagen
