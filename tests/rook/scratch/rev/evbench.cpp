#include "position.h"
#include "movegen.h"
#include "eval.h"
#include <chrono>
#include <iostream>
#include <random>
#include <vector>
int main(){
  BB::init(); Position::init_zobrist(); init_castle_data(); Eval::init();
  const char* f[]={"r1bq1rk1/pp2ppbp/2np1np1/8/3NP3/2N1BP2/PPPQ2PP/R3KB1R w KQ - 3 9","r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10","8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1"};
  std::vector<std::string> fens; std::mt19937 rng(1);
  for(auto ff:f){ Position p; std::vector<StateInfo> st(64); StateInfo r; p.set(ff,&r); for(int i=0;i<40;++i){ fens.push_back(p.fen()); MoveList l,g; generate<GEN_ALL>(p,l); for(Move m:l) if(p.is_legal(m)) g.add(m); if(!g.size())break; p.make_move(g[rng()%g.size()], st[i]); } }
  std::vector<Position> ps(fens.size()); std::vector<StateInfo> ss(fens.size());
  for(size_t i=0;i<fens.size();++i) ps[i].set(fens[i],&ss[i]);
  long sum=0; auto t0=std::chrono::steady_clock::now();
  for(int it=0;it<20000;++it) for(auto&p:ps) sum+=Eval::evaluate(p);
  auto t1=std::chrono::steady_clock::now();
  double ns=std::chrono::duration<double,std::nano>(t1-t0).count()/(20000.0*ps.size());
  std::cout<<"ns/eval "<<ns<<" checksum "<<sum<<"\n";
}
