#include "position.h"
#include "movegen.h"
#include "eval.h"
#include <iostream>
Move find(Position& p, const char* u){ MoveList l; generate<GEN_ALL>(p,l); for(Move m:l){ std::string s; s+=char('a'+file_of(from_sq(m))); s+=char('1'+rank_of(from_sq(m))); s+=char('a'+file_of(to_sq(m))); s+=char('1'+rank_of(to_sq(m))); if(s==u && (!is_promo(m)||promo_type(m)==QUEEN)) return m;} return MOVE_NONE; }
int main(){
  BB::init(); Position::init_zobrist(); init_castle_data(); Eval::init();
  // 1. ep key: FEN with e3 vs reached by e2e4
  Position a,b; StateInfo sa,sb,s1; a.set("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",&sa); a.make_move(find(a,"e2e4"),s1);
  b.set("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1",&sb);
  std::cout<<"ep-key: moved "<<std::hex<<a.zobrist()<<" fen "<<b.zobrist()<<std::dec<<" equal="<<(a.zobrist()==b.zobrist())<<" fen() after move: "<<a.fen()<<"\n";
  // 2. queen EG PST: queen alone with kings, endgame, rank 3/4/5 on e-file
  for (const char* f : {"4k3/8/8/8/8/4Q3/8/4K3 w - - 0 1","4k3/8/8/8/4Q3/8/8/4K3 w - - 0 1","4k3/8/8/4Q3/8/8/8/4K3 w - - 0 1","k7/8/8/8/7Q/8/8/K7 w - - 0 1","k7/8/8/8/8/7Q/8/K7 w - - 0 1"}) { Position p; StateInfo s; p.set(f,&s); std::cout<<f<<" eval "<<Eval::evaluate(p)<<"\n"; }
  // 3. castling rights without rook -> corrupt state
  { Position p; StateInfo s,s2; p.set("4k3/8/8/8/8/8/8/4K3 w K - 0 1",&s); Move m=find(p,"e1g1"); std::cout<<"castle w/o rook generated="<<(m!=MOVE_NONE)<<" legal="<<p.is_legal(m)<<"\n"; if(m){p.make_move(m,s2); std::cout<<"after: "<<p.fen()<<" white occ popcount="<<BB::popcount(p.pieces(WHITE))<<"\n";} }
  // 4. KNN v K and KR v KB eval
  for (const char* f : {"8/8/4k3/8/8/8/8/2NNK3 w - - 0 1","8/8/4k3/8/8/2b5/8/R3K3 w - - 0 1","8/5k2/8/8/2b5/8/4KB2/8 w - - 0 1"}) { Position p; StateInfo s; p.set(f,&s); std::cout<<f<<" eval "<<Eval::evaluate(p)<<" insuff="<<p.insufficient_material()<<"\n"; }
}
