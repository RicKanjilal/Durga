#!/usr/bin/env python3
"""Differential perft test: engine (perft_cli) vs python-chess / published counts.

  perft_diff.py curated   [--no-deep]      published-count suite + edge-case FENs (oracle python-chess)
  perft_diff.py hashcheck                  perft_cli hashcheck on curated + edge FENs
  perft_diff.py random -n 500 [--seed S] [--depth 3]
  perft_diff.py all [-n 500]               curated + hashcheck + random
Options: --cli PATH (default ./perft_cli next to this script), -j JOBS
Exit status 0 only if everything passed.
"""
import argparse, os, random, subprocess, sys, time
from multiprocessing import Pool
import chess

HERE = os.path.dirname(os.path.abspath(__file__))
CLI = os.path.join(HERE, "perft_cli")

START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
KIWI = "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1"
POS3 = "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1"
POS4 = "r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1"
POS5 = "rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8"
POS6 = "r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10"

# (name, fen, depth, published count, hashcheck depth). Published values: chessprogramming.org Perft Results.
PUBLISHED = [
    ("startpos d6", START, 6, 119060324, 4),
    ("kiwipete d5", KIWI, 5, 193690690, 3),
    ("pos3 d6", POS3, 6, 11030083, 5),
    ("pos3 d7", POS3, 7, 178633661, 0),
    ("pos4 d5", POS4, 5, 15833292, 3),
    ("pos4 mirrored d5", "r2q1rk1/pP1p2pp/Q4n2/bbp1p3/Np6/1B3NBn/pPPP1PPP/R3K2R b KQ - 0 1", 5, 15833292, 3),
    ("pos5 d5", POS5, 5, 89941194, 3),
    ("pos6 d5", POS6, 5, 164075551, 3),
]
# also cheap published shallow ones (sanity of the harness itself)
PUBLISHED_SHALLOW = [
    ("startpos d4", START, 4, 197281), ("kiwipete d3", KIWI, 3, 97862), ("pos3 d5", POS3, 5, 674624),
    ("pos4 d4", POS4, 4, 422333), ("pos5 d3", POS5, 3, 62379), ("pos6 d4", POS6, 4, 3894594),
]

# (name, fen, oracle depth)
EDGE = [
    ("ep exposes king on rank (W)", "8/8/8/KPp4r/8/8/8/7k w - c6 0 1", 4),
    ("ep exposes king on rank (B)", "7K/8/8/8/kpP4R/8/8/8 b - c3 0 1", 4),
    ("ep discovered check (file)", "4k3/8/8/3pP3/8/8/8/4R1K1 w - d6 0 1", 4),
    ("ep captures checking pawn", "7k/8/8/2Pp4/4K3/8/8/8 w - d6 0 1", 4),
    ("ep set, no capturing pawn", "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1", 3),
    ("ep set, capturer pinned on file", "3k4/8/8/8/3pP3/8/8/3RK3 b - e3 0 1", 4),
    ("ep legal normal", "rnbqkbnr/ppp1pppp/8/8/3pP3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 3", 3),
    ("ep capturer pinned diagonally", "8/8/5B2/8/3pP3/8/1k6/7K b - e3 0 1", 4),
    ("castle through check (f1)", "r3k2r/8/8/8/8/5r2/8/R3K2R w KQkq - 0 1", 4),
    ("castle out of check", "r3k2r/8/8/8/4r3/8/8/R3K2R w KQkq - 0 1", 4),
    ("castle into check (g1/c1)", "2r1k1r1/8/8/8/8/8/8/R3K2R w KQ - 0 1", 4),
    ("castle Q with b1 attacked (legal)", "1r2k2r/8/8/8/8/8/8/R3K2R w KQk - 0 1", 4),
    ("castle blocked by piece", "r3k2r/8/8/8/8/8/8/RN2K1NR w KQkq - 0 1", 4),
    ("castle rights loss: rook captured", "r3k2r/1B6/8/8/8/8/8/R3K2R w KQkq - 0 1", 4),
    ("castle rights loss: rook moved/captured, pawns", "r3k2r/p6p/8/8/8/8/P6P/R3K2R w KQkq - 0 1", 4),
    ("black castling both", "r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K2R b KQkq - 0 1", 3),
    ("promotions both sides (cpw)", "n1n5/PPPk4/8/8/8/8/4Kppp/5N1N b - - 0 1", 4),
    ("underpromo with capture", "1n2k3/P1P5/8/8/8/8/5p2/4K1N1 w - - 0 1", 4),
    ("underpromo with capture (B)", "4k1n1/5P2/8/8/8/8/p1p5/1N2K3 b - - 0 1", 4),
    ("promotion giving check (rank)", "4k3/6P1/8/8/8/8/8/4K3 w - - 0 1", 4),
    ("knight promotion giving check", "8/5P1k/8/8/8/8/8/4K3 w - - 0 1", 4),
    ("promo capture of rook, pinned pawn", "r3k3/1P6/8/8/8/8/8/R3K3 w Q - 0 1", 4),
    ("double check", "4k3/8/8/8/1b6/5n2/8/4K3 w - - 0 1", 4),
    ("stalemate", "7k/5Q2/6K1/8/8/8/8/8 b - - 0 1", 3),
    ("checkmate", "7k/6Q1/6K1/8/8/8/8/8 b - - 0 1", 3),
    ("pinned piece + king x-ray", "4k3/4r3/8/8/8/8/4N3/r3K3 w - - 0 1", 4),
    ("kiwipete after a1b1 (rights)", "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/1R2K2R b Kkq - 1 1", 3),
    ("ep + promotion mix", "r3k3/1P4P1/8/2pP4/8/8/p5p1/4K2R w K c6 0 1", 3),
]


def run_cli(args, cli, timeout=900):
    p = subprocess.run([cli] + [str(a) for a in args], capture_output=True, text=True, timeout=timeout)
    return p.returncode, p.stdout, p.stderr


def eng_perft(cli, fen, depth):
    rc, out, err = run_cli([depth, fen], cli)
    if rc != 0:
        raise RuntimeError(f"engine failed rc={rc}: {out}{err}")
    return int(out.split()[0])


def eng_divide(cli, fen, depth):
    rc, out, _ = run_cli(["divide", depth, fen], cli)
    d = {}
    for line in out.splitlines():
        if ": " in line and not line.startswith(("total", "FAIL")):
            k, v = line.split(": ")
            d[k] = int(v)
    return d


def py_perft(board, depth):
    if depth == 1:
        return board.legal_moves.count()
    n = 0
    for m in list(board.legal_moves):
        board.push(m)
        n += py_perft(board, depth - 1)
        board.pop()
    return n


def py_divide(fen, depth):
    b = chess.Board(fen)
    d = {}
    for m in list(b.legal_moves):
        b.push(m)
        d[m.uci()] = 1 if depth == 1 else py_perft(b, depth - 1)
        b.pop()
    return d


def describe_mismatch(cli, fen, depth):
    """Return text localizing the bad root move(s); recurses into first differing child."""
    lines = []
    cur_fen, cur_d = fen, depth
    while True:
        e = eng_divide(cli, cur_fen, cur_d)
        p = py_divide(cur_fen, cur_d)
        diff = [(k, e.get(k), p.get(k)) for k in sorted(set(e) | set(p)) if e.get(k) != p.get(k)]
        lines.append(f"    divide depth {cur_d} fen {cur_fen}")
        for k, a, b in diff:
            lines.append(f"      {k}: engine={a} oracle={b}")
        if cur_d <= 1 or not diff:
            break
        # descend into first differing move that exists in both
        both = [x for x in diff if x[1] is not None and x[2] is not None]
        if not both:
            break
        b = chess.Board(cur_fen)
        b.push_uci(both[0][0])
        cur_fen, cur_d = b.fen(), cur_d - 1
    return "\n".join(lines)


# ---- workers (top-level for multiprocessing) ----
def _edge_job(a):
    cli, name, fen, depth = a
    t = time.time()
    b = chess.Board(fen)
    status = b.status()
    exp = py_perft(b, depth) if depth > 0 else 1
    try:
        got = eng_perft(cli, fen, depth)
    except Exception as ex:
        got = f"ERR {ex}"
    return name, fen, depth, exp, got, int(status), time.time() - t


def _rand_job(a):
    cli, fen, depth = a
    exp = py_perft(chess.Board(fen), depth)
    try:
        got = eng_perft(cli, fen, depth)
    except Exception as ex:
        got = f"ERR {ex}"
    return fen, depth, exp, got


def _hash_job(a):
    cli, name, fen, depth = a
    rc, out, err = run_cli(["hashcheck", depth, fen], cli)
    return name, fen, depth, rc, out.strip()[-600:]


def curated(cli, jobs, deep):
    ok = bad = 0
    print("== published counts (chessprogramming.org) ==")
    for name, fen, d, exp in PUBLISHED_SHALLOW + [(n, f, d, e) for n, f, d, e, _ in PUBLISHED if deep or d <= 5]:
        t = time.time()
        got = eng_perft(cli, fen, d)
        good = got == exp
        ok += good; bad += not good
        print(f"  {'PASS' if good else 'FAIL'}  {name:20s} got={got} expected={exp} ({time.time()-t:.1f}s)")
        if not good:
            print(f"    fen: {fen}")
            print("    (divide vs python-chess at depth 3:)\n" + describe_mismatch(cli, fen, 3))
    print("== edge cases (oracle python-chess) ==")
    with Pool(jobs) as p:
        for name, fen, d, exp, got, status, dt in p.imap(_edge_job, [(cli, n, f, d) for n, f, d in EDGE]):
            good = got == exp
            ok += good; bad += not good
            extra = "" if status == 0 else f" [python-chess status flags {status}: non-standard position]"
            print(f"  {'PASS' if good else 'FAIL'}  {name:42s} d{d} engine={got} oracle={exp}{extra} ({dt:.1f}s)")
            if not good:
                print(f"    fen: {fen}")
                if isinstance(got, int):
                    print(describe_mismatch(cli, fen, d))
    print(f"curated: {ok} passed, {bad} failed")
    return bad == 0, ok, bad


def hashcheck(cli, jobs):
    items = [(cli, n, f, hd) for n, f, d, e, hd in PUBLISHED if hd]
    items += [(cli, n, f, 3) for n, f, d in EDGE]
    ok = bad = 0
    print("== hashcheck / make-unmake integrity ==")
    with Pool(jobs) as p:
        for name, fen, d, rc, out in p.imap(_hash_job, items):
            good = rc == 0 and "OK hashcheck" in out
            ok += good; bad += not good
            print(f"  {'PASS' if good else 'FAIL'}  {name:42s} d{d}")
            if not good:
                print(f"    fen: {fen}\n    {out}")
    print(f"hashcheck: {ok} passed, {bad} failed")
    return bad == 0, ok, bad


def gen_random(n, seed):
    rng = random.Random(seed)
    out, seen = [], set()
    starts = [chess.STARTING_FEN, KIWI]
    while len(out) < n:
        b = chess.Board(starts[len(out) % 2])
        for _ in range(rng.randint(2, 90)):
            moves = list(b.legal_moves)
            if not moves:
                break
            b.push(rng.choice(moves))
        if b.is_game_over(claim_draw=False) and not any(b.legal_moves):
            if rng.random() < 0.9:
                continue  # keep a few terminal positions only
        f = b.fen()
        if f in seen:
            continue
        seen.add(f)
        out.append(f)
    return out


def random_mode(cli, jobs, n, seed, depth):
    fens = gen_random(n, seed)
    print(f"== random mode: {len(fens)} positions, depth {depth}, seed {seed} ==")
    ok = bad = 0
    with Pool(jobs) as p:
        for fen, d, exp, got in p.imap(_rand_job, [(cli, f, depth) for f in fens], chunksize=4):
            if got == exp:
                ok += 1
            else:
                bad += 1
                print(f"  FAIL fen: {fen}  engine={got} oracle={exp}")
                if isinstance(got, int):
                    print(describe_mismatch(cli, fen, d))
    print(f"random: {ok} passed, {bad} failed")
    return bad == 0, ok, bad


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("mode", choices=["curated", "hashcheck", "random", "all"])
    ap.add_argument("-n", type=int, default=500)
    ap.add_argument("--seed", type=int, default=12345)
    ap.add_argument("--depth", type=int, default=3)
    ap.add_argument("--no-deep", action="store_true", help="skip depth>5 published runs")
    ap.add_argument("--cli", default=CLI)
    ap.add_argument("-j", type=int, default=max(1, (os.cpu_count() or 2) // 2))
    a = ap.parse_args()
    t0 = time.time()
    allok = True
    if a.mode in ("curated", "all"):
        allok &= curated(a.cli, a.j, not a.no_deep)[0]
    if a.mode in ("hashcheck", "all"):
        allok &= hashcheck(a.cli, a.j)[0]
    if a.mode in ("random", "all"):
        allok &= random_mode(a.cli, a.j, a.n, a.seed, a.depth)[0]
    print(f"{'ALL PASS' if allok else 'FAILURES PRESENT'}  ({time.time()-t0:.0f}s)")
    sys.exit(0 if allok else 1)


if __name__ == "__main__":
    main()
