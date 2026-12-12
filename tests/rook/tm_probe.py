import sys, time
sys.argv=[sys.argv[0], sys.argv[1]]
exec(open('uci_probe.py').read().split("def test(")[0])
MID="r1bq1rk1/pp2bppp/2n1pn2/2pp4/3P4/2PBPN2/PP1N1PPP/R1BQ1RK1 w - - 0 8"
fens=[MID,"r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1","2r2rk1/1bqnbppp/p2ppn2/1p6/3NP3/1BN1BP2/PPPQ2PP/2KR3R w - - 0 13","rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"]
for rem,inc in [(300,2000),(200,3000),(1000,5000),(150,1000)]:
    for f in fens:
        e=E(); e.send("uci"); e.wait("uciok",5); e.send("position fen "+f)
        t0=time.monotonic(); e.send(f"go wtime {rem} btime {rem} winc {inc} binc {inc}")
        t,l,_=e.wait("bestmove",15); e.kill()
        dt=(t-t0)*1000
        print(f"{'FLAG' if dt>rem else 'ok  '} rem={rem} inc={inc} used={dt:.0f}ms")
