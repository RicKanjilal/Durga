// movegen.h - pseudo-legal move generation
#pragma once
#include "position.h"

enum GenType { GEN_ALL, GEN_CAPTURES, GEN_QUIETS, GEN_EVASIONS };

struct MoveList {
    Move moves[MAX_MOVES];
    int  count;
    MoveList() : count(0) {}
    void add(Move m) { moves[count++] = m; }
    int size() const { return count; }
    Move& operator[](int i) { return moves[i]; }
    Move  operator[](int i) const { return moves[i]; }
    Move* begin() { return moves; }
    Move* end()   { return moves + count; }
};

template<GenType GT>
void generate(const Position& pos, MoveList& list);

// Generate fully legal moves (filtered). Use sparingly.
void generate_legal(const Position& pos, MoveList& list);
