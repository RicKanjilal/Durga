// datagen.h - self-play training-data generation for NNUE
#pragma once
#include "types.h"
#include <string>

namespace Datagen {

// One training position, 32 bytes, always from the side to move's point of
// view (the board is flipped vertically when Black is to move, so the side to
// move is always "White" in the record).
struct Record {
    U64     occ;        // occupied squares
    U8      pieces[16]; // 4 bits per occupied square, in LSB-first square order:
                        //   bits 0-2 = piece type - 1 (pawn 0 .. king 5), bit 3 = 1 if it belongs to the opponent
    int16_t score;      // search score in centipawns, side to move's view
    U8      result;     // game result, side to move's view: 0 = loss, 1 = draw, 2 = win
    U8      ksq;        // side to move's king square
    U8      opp_ksq;    // opponent's king square
    U8      ply;        // game ply (saturated at 255)
    U8      pad[2];
};
static_assert(sizeof(Record) == 32, "Record must be 32 bytes");

struct Options {
    std::string out;            // output file (appended to)
    int64_t  soft_nodes = 5000; // per-move soft node limit
    int64_t  max_seconds = 0;   // stop after this much wall time (finishing the current game); 0 = off
    int64_t  max_games = 0;     // stop after this many games; 0 = off
    U64      seed = 1;
    int      random_plies = 8;  // random opening plies (one extra for every other game)
    std::string book;           // EPD file of opening positions (one FEN per line); empty = start position.
                                // With a book the default is 2 random plies after the book position.
    bool     random_plies_set = false;
    // Relabel mode: instead of playing games, read the records of `relabel_in`,
    // search each position with the node budget and write it to `out` with the new score.
    std::string relabel_in;
    // Called before every search instead of clearing Search::stop_flag directly;
    // returns false when the run has been asked to end early (the unfinished
    // game is dropped, everything written so far is kept). Null = never.
    bool   (*rearm)() = nullptr;
};

// Runs until a limit is hit. Returns the number of positions written.
int64_t run(const Options& opt);
int64_t relabel(const Options& opt);

} // namespace Datagen
