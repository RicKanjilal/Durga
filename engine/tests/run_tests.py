#!/usr/bin/env python3
"""Durga developer test suite.  Usage: run_tests.py <engine-binary> [--quick] [--light] [--filter substr]

--light skips the tests that use more than one search thread, so the suite may
run under tools/lightlock while a match holds the heavy lock (docs/ARCHITECTURE.md §3).
Run the full suite under tools/cpulock."""
import argparse, os, queue, random, re, string, subprocess, sys, threading, time

ENGINE = None
QUICK = False
HERE = os.path.dirname(os.path.abspath(__file__))
STARTFEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
START_MOVES = set("a2a3 a2a4 b2b3 b2b4 c2c3 c2c4 d2d3 d2d4 e2e3 e2e4 f2f3 f2f4 g2g3 g2g4 h2h3 h2h4 b1a3 b1c3 g1f3 g1h3".split())
MOVE_RE = re.compile(r"^[a-h][1-8][a-h][1-8][qrbn]?$")


class Fail(Exception):
    pass


def check(cond, msg):
    if not cond:
        raise Fail(msg)


class Engine:
    """Engine subprocess with a reader thread feeding a queue. Keeps a transcript."""
    live = []   # engines of the running test (transcripts are dumped on failure)

    def __init__(self):
        self.p = subprocess.Popen([ENGINE], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=subprocess.DEVNULL, text=True, bufsize=1)
        self.q = queue.Queue()
        self.log = []
        self.t0 = time.monotonic()
        self.t_sent = self.t_match = self.t0
        self.eof = False
        Engine.live.append(self)
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self):
        try:
            for line in self.p.stdout:
                self.q.put((time.monotonic(), line.rstrip("\r\n")))
        except Exception:
            pass
        self.q.put((time.monotonic(), None))

    def send(self, cmd):
        self.t_sent = time.monotonic()
        self.log.append((self.t_sent - self.t0, ">>", cmd))
        try:
            self.p.stdin.write(cmd + "\n")
            self.p.stdin.flush()
        except (BrokenPipeError, OSError, ValueError):
            raise Fail("engine died / stdin closed while sending %r (rc=%s)" % (cmd[:60], self.p.poll()))

    def _get(self, timeout):
        """Next (t, line) or None on timeout; raises Fail on EOF."""
        if self.eof:
            raise Fail("engine output closed (rc=%s)" % self.p.poll())
        try:
            t, line = self.q.get(timeout=max(timeout, 0))
        except queue.Empty:
            return None
        if line is None:
            self.eof = True
            raise Fail("engine exited unexpectedly (rc=%s)" % self.p.poll())
        self.log.append((t - self.t0, "<<", line))
        return t, line

    def wait_for(self, prefix, timeout=30, must=True):
        """Collect lines until one starts with prefix; return all collected (matching one last).
        On timeout: raise Fail (or return None if must=False)."""
        end = time.monotonic() + timeout
        out = []
        while True:
            r = self._get(end - time.monotonic())
            if r is None:
                if must:
                    raise Fail("timeout (%.1fs) waiting for %r; got %d lines, last: %r"
                               % (timeout, prefix, len(out), out[-3:]))
                self.stash = out
                return None
            self.t_match = r[0]
            out.append(r[1])
            if r[1].startswith(prefix):
                return out

    def drain(self, secs):
        """Collect everything arriving during secs seconds."""
        end = time.monotonic() + secs
        out = []
        while True:
            r = self._get(end - time.monotonic())
            if r is None:
                return out
            out.append(r[1])

    def sync(self, timeout=20):
        self.send("isready")
        return self.wait_for("readyok", timeout)[:-1]

    def wait_exit(self, timeout):
        try:
            self.p.wait(timeout)
            return time.monotonic()
        except subprocess.TimeoutExpired:
            return None

    def close(self):
        try:
            if self.p.poll() is None:
                try:
                    self.p.stdin.write("quit\n"); self.p.stdin.flush()
                except Exception:
                    pass
                try:
                    self.p.wait(0.5)
                except subprocess.TimeoutExpired:
                    pass
            if self.p.poll() is None:
                self.p.kill()
            self.p.wait(5)
        except Exception:
            pass
        for f in (self.p.stdin, self.p.stdout):
            try:
                f.close()
            except Exception:
                pass


class engine:
    """Context manager: fresh engine, always killed."""
    def __enter__(self):
        self.e = Engine()
        return self.e

    def __exit__(self, *a):
        self.e.close()


# ------------------------------------------------------------------ helpers
def setpos(e, fen=None, moves=()):
    s = "position startpos" if fen in (None, "startpos") else "position fen " + fen
    if moves:
        s += " moves " + " ".join(moves)
    e.send(s)


def legal_moves(e):
    """Legal moves of the engine's current position, via `perft 1`."""
    e.send("perft 1")
    lines = e.wait_for("NPS:", 30)
    return [l.split(":")[0] for l in lines if re.match(r"^[a-h][1-8][a-h][1-8][qrbn]?: 1$", l)]


def bestmove(lines):
    bm = [l for l in lines if l.startswith("bestmove")]
    check(len(bm) == 1, "expected exactly one bestmove, got %r" % bm)
    parts = bm[0].split()
    check(len(parts) >= 2, "malformed bestmove %r" % bm[0])
    return parts[1]


def parse_info(line):
    """Return dict(depth, multipv, kind, score, bound, nodes, pv) or None for non-search info."""
    t = line.split()
    if len(t) < 2 or t[0] != "info" or "score" not in t:
        return None
    d = dict(depth=0, multipv=1, bound=None, nodes=None, pv=[])
    i = 1
    while i < len(t):
        k = t[i]
        if k in ("depth", "multipv", "nodes", "seldepth", "time", "nps", "hashfull") and i + 1 < len(t):
            d[k] = int(t[i + 1]); i += 2
        elif k == "score":
            d["kind"], d["score"] = t[i + 1], int(t[i + 2]); i += 3
        elif k in ("lowerbound", "upperbound"):
            d["bound"] = k; i += 1
        elif k == "pv":
            d["pv"] = t[i + 1:]; break
        else:
            i += 1
    return d


def infos(lines):
    return [d for d in map(parse_info, lines) if d]


def last_score(lines):
    inf = [d for d in infos(lines) if d["multipv"] == 1]
    check(inf, "no info score line received")
    return inf[-1]


def assert_legal_bestmove(e, lines, what=""):
    """bestmove in lines must be legal in the engine's current position (checked via perft 1)."""
    mv = bestmove(lines)
    legal = legal_moves(e)
    check(mv in legal, "%sbestmove %s not legal (legal: %s)" % (what, mv, " ".join(legal)))
    return mv


KIWI = "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1"
TESTS = []
MULTI_THREADED = set()      # names of tests that set Threads > 1 (skipped by --light)


def test(name, quick=True, threads=False):
    def deco(fn):
        TESTS.append((name, fn))
        if threads:
            MULTI_THREADED.add(name)
        return fn
    return deco


# ------------------------------------------------------------------ perft
PERFT = [
    ("startpos", STARTFEN, [20, 400, 8902, 197281, 4865609]),
    ("kiwipete", "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1", [48, 2039, 97862, 4085603]),
    ("pos3", "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1", [14, 191, 2812, 43238, 674624, 11030083]),
    ("pos4", "r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1", [6, 264, 9467, 422333, 15833292]),
    ("pos4-mirror", "r2q1rk1/pP1p2pp/Q4n2/bbp1p3/Np6/1B3NBn/pPPP1PPP/R3K2R b KQ - 0 1", [6, 264, 9467, 422333, 15833292]),
    ("pos5", "rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8", [44, 1486, 62379, 2103487]),
    ("pos6", "r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10", [46, 2079, 89890, 3894594]),
]
EDGE = [
    ("3k4/3p4/8/K1P4r/8/8/8/8 b - - 0 1", 6, 1134888),
    ("8/8/4k3/8/2p5/8/B2P2K1/8 w - - 0 1", 6, 1015133),
    ("8/8/1k6/2b5/2pP4/8/5K2/8 b - d3 0 1", 6, 1440467),
    ("5k2/8/8/8/8/8/8/4K2R w K - 0 1", 6, 661072),
    ("3k4/8/8/8/8/8/8/R3K3 w Q - 0 1", 6, 803711),
    ("r3k2r/1b4bq/8/8/8/8/7B/R3K2R w KQkq - 0 1", 4, 1274206),
    ("r3k2r/8/3Q4/8/8/5q2/8/R3K2R b KQkq - 0 1", 4, 1720476),
    ("2K2r2/4P3/8/8/8/8/8/3k4 w - - 0 1", 6, 3821001),
    ("8/8/1P2K3/8/2n5/1q6/8/5k2 b - - 0 1", 5, 1004658),
    ("4k3/1P6/8/8/8/8/K7/8 w - - 0 1", 6, 217342),
    ("8/P1k5/K7/8/8/8/8/8 w - - 0 1", 6, 92683),
    ("K1k5/8/P7/8/8/8/8/8 w - - 0 1", 6, 2217),
    ("8/k1P5/8/1K6/8/8/8/8 w - - 0 1", 7, 567584),
    ("8/8/2k5/5q2/5n2/8/5K2/8 b - - 0 1", 4, 23527),
]


def run_perft(e, fen, depth, expect):
    setpos(e, fen)
    e.send("perft %d" % depth)
    lines = e.wait_for("Nodes searched:", 600)
    got = int(lines[-1].split(":")[1])
    e.wait_for("NPS:", 10)
    check(got == expect, "perft %d of '%s': expected %d, got %d" % (depth, fen, expect, got))


def make_perft(name, fen, counts):
    def fn():
        cs = counts[:-1] if QUICK and len(counts) > 1 else counts
        with engine() as e:
            for d, c in enumerate(cs, 1):
                run_perft(e, fen, d, c)
        return "d1-d%d" % len(cs)
    TESTS.append(("perft:" + name, fn))


def make_edge(i, fen, depth, count):
    def fn():
        with engine() as e:
            run_perft(e, fen, depth, count)
        return "d%d=%d" % (depth, count)
    TESTS.append(("perft-edge:%02d" % i, fn))


for n, f, c in PERFT:
    make_perft(n, f, c)
for i, (f, d, c) in enumerate(EDGE, 1):
    make_edge(i, f, d, c)


# ------------------------------------------------------------------ bench
@test("bench-determinism")
def t_bench():
    sigs = []
    for _ in range(2):
        r = subprocess.run([ENGINE, "bench"], capture_output=True, text=True, timeout=300)
        out = r.stdout.strip().splitlines()
        check(r.returncode == 0 and out, "bench rc=%s, no output" % r.returncode)
        m = re.match(r"^(\d+) nodes (\d+) nps$", out[-1])
        check(m, "bad last bench line: %r" % out[-1])
        sigs.append(int(m.group(1)))
    check(sigs[0] > 0, "bench nodes == 0")
    check(sigs[0] == sigs[1], "bench not deterministic: %d vs %d" % tuple(sigs))
    f = os.path.join(HERE, "bench_signature.txt")
    if os.path.exists(f):
        want = int(open(f).read().strip())
        check(want == sigs[0], "bench signature %d != bench_signature.txt %d" % (sigs[0], want))
    return "signature %d" % sigs[0]


# ------------------------------------------------------------------ UCI basics
@test("uci-handshake")
def t_uci():
    with engine() as e:
        e.send("uci")
        lines = e.wait_for("uciok", 10)
        check(any(l.startswith("id name Durga") for l in lines), "no 'id name Durga' line")
        for opt in ("Hash", "Threads", "MultiPV", "Move Overhead"):
            check(any(l.startswith("option name %s type" % opt) for l in lines), "option %s missing" % opt)
        e.send("isready")
        e.wait_for("readyok", 5)


@test("isready-during-search")
def t_isready_search():
    with engine() as e:
        setpos(e); e.send("go infinite")
        time.sleep(0.3)
        e.send("isready")
        e.wait_for("readyok", 1.0)
        lat = e.t_match - e.t_sent
        e.send("stop")
        bestmove(e.wait_for("bestmove", 5))
        return "readyok in %.0f ms" % (lat * 1000)


@test("stop-latency")
def t_stop():
    with engine() as e:
        setpos(e); e.send("go infinite")
        time.sleep(0.3)
        e.send("stop")
        lines = e.wait_for("bestmove", 2)
        lat = e.t_match - e.t_sent
        check(lat < 0.5, "bestmove %.0f ms after stop (limit 500)" % (lat * 1000))
        extra = e.drain(0.3)
        check(not any(l.startswith("bestmove") for l in extra), "second bestmove after stop: %r" % extra)
        return "latency %.0f ms" % (lat * 1000)


@test("go-infinite-no-early-bestmove")
def t_infinite():
    with engine() as e:
        setpos(e, "8/8/8/4k3/8/8/2K5/7Q w - - 0 1"); e.send("go infinite")
        got = e.drain(2.0)
        check(not any(l.startswith("bestmove") for l in got), "bestmove without stop (KQ vs K): %r" % got[-3:])
        e.send("stop"); bestmove(e.wait_for("bestmove", 5))
    with engine() as e:
        setpos(e, "6k1/5ppp/8/8/8/8/8/R6K w - - 0 1"); e.send("go infinite")
        got = e.drain(2.0)
        check(not any(l.startswith("bestmove") for l in got), "bestmove without stop (mate in 1): %r" % got[-3:])
        e.send("stop")
        got += e.wait_for("bestmove", 5)
        check(bestmove(got) == "a1a8", "bestmove %s, expected a1a8" % bestmove(got))
        check(any(" score mate 1" in l for l in got), "no info line with 'score mate 1'")


@test("go-stop-race")
def t_race():
    worst = 0
    for i in range(20):
        with engine() as e:
            e.send("position startpos"); e.send("go infinite"); e.send("stop")
            lines = e.wait_for("bestmove", 3)
            worst = max(worst, e.t_match - e.t_sent)
            mv = bestmove(lines)
            check(mv in START_MOVES, "run %d: bestmove %r not a legal startpos move" % (i, mv))
    return "worst %.0f ms" % (worst * 1000)


@test("no-legal-moves")
def t_nomoves():
    with engine() as e:
        setpos(e, "rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3"); e.send("go depth 5")
        lines = e.wait_for("bestmove", 10)
        check(any("score mate 0" in l for l in lines if l.startswith("info")), "no info 'score mate 0'")
        check(lines[-1] == "bestmove 0000", "got %r" % lines[-1])
        setpos(e, "7k/5Q2/6K1/8/8/8/8/8 b - - 0 1"); e.send("go depth 5")
        lines = e.wait_for("bestmove", 10)
        check(any("score cp 0" in l for l in lines if l.startswith("info")), "no info 'score cp 0' (stalemate)")
        check(lines[-1] == "bestmove 0000", "got %r" % lines[-1])


def final_multipv(lines):
    """{k: info} for the deepest depth, ignoring bound lines."""
    inf = [d for d in infos(lines) if not d["bound"]]
    check(inf, "no info lines")
    dmax = max(d["depth"] for d in inf)
    res = {}
    for d in inf:
        if d["depth"] == dmax:
            res[d["multipv"]] = d
    return dmax, res


@test("multipv")
def t_multipv():
    with engine() as e:
        e.send("setoption name MultiPV value 3"); setpos(e); e.send("go depth 8")
        lines = e.wait_for("bestmove", 60)
        dmax, res = final_multipv(lines)
        check(sorted(res) == [1, 2, 3], "final depth %d has multipv lines %s" % (dmax, sorted(res)))
        firsts = [res[k]["pv"][0] for k in (1, 2, 3)]
        check(len(set(firsts)) == 3, "PV first moves not distinct: %s" % firsts)
        sc = [res[k]["score"] for k in (1, 2, 3)]
        check(sc[0] >= sc[1] >= sc[2], "scores not non-increasing: %s" % sc)
        check(bestmove(lines) == firsts[0], "bestmove %s != multipv 1 move %s" % (bestmove(lines), firsts[0]))
        # fewer legal moves than MultiPV (clamped to 256 anyway)
        e.send("setoption name MultiPV value 500")
        for fen in ("7k/8/8/8/8/8/5q2/7K w - - 0 1", "7k/8/8/8/8/2q5/8/K7 w - - 0 1"):
            setpos(e, fen)
            n = len(legal_moves(e))
            e.send("go depth 6")
            lines = e.wait_for("bestmove", 30)
            ks = {d["multipv"] for d in infos(lines)}
            if n == 0:   # no legal moves: contract allows a single 'info depth 0' line, then bestmove 0000
                check(lines[-1] == "bestmove 0000", "%s: perft says 0 legal moves, got %r" % (fen, lines[-1]))
                continue
            check(ks == set(range(1, n + 1)), "%s: perft says %d legal moves, multipv indices seen %s" % (fen, n, sorted(ks)))
            if n:
                dmax, res = final_multipv(lines)
                check(len(res) == n, "%s: %d multipv lines at final depth, %d legal" % (fen, len(res), n))
        e.sync()


@test("searchmoves")
def t_searchmoves():
    with engine() as e:
        setpos(e); e.send("go depth 6 searchmoves a2a3 h2h3")
        mv = bestmove(e.wait_for("bestmove", 30))
        check(mv in ("a2a3", "h2h3"), "bestmove %s outside searchmoves" % mv)


@test("illegal-move-in-list")
def t_illegal():
    with engine() as e:
        e.send("position startpos moves e2e4 e7e5 e1e8 g1f3"); e.send("d"); e.send("isready")
        lines = e.wait_for("readyok", 10)
        check(any(l.startswith("info string") for l in lines), "no 'info string' for illegal move")
        fen = [l for l in lines if l.startswith("Fen: ")]
        want = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2"
        check(fen and fen[0][5:] == want, "d shows %r, want %r" % (fen, want))


def get_fen(e):
    e.send("d")
    lines = e.wait_for("Checkers:", 10)
    f = [l for l in lines if l.startswith("Fen: ")]
    check(f, "d printed no Fen line")
    return f[0][5:]


@test("invalid-fens")
def t_badfen():
    bad = ["position fen",
           "position fen 8/8/8/8/8/8/8/8 w - - 0 1",
           "position fen rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBN w KQkq - 0 1",
           "position fen kk6/8/8/8/8/8/8/KK6 w - - 0 1",
           "position fen garbage",
           "position fen rnbqkbnr/pppppppp/9/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"]
    with engine() as e:
        e.send("position startpos moves e2e4")
        base = get_fen(e)
        for cmd in bad:
            e.send(cmd); e.sync(10)
            got = get_fen(e)
            check(got == base, "after %r position changed: %r (was %r)" % (cmd, got, base))
            e.send("go depth 4")
            assert_legal_bestmove(e, e.wait_for("bestmove", 20), "after %r: " % cmd)
        # valid after sanitising bogus castling rights / ep square
        e.send("position fen 4k3/8/8/8/8/8/8/4K2R w KQkq e6 0 1"); e.sync(10)
        got = get_fen(e)
        check(got == "4k3/8/8/8/8/8/8/4K2R w K - 0 1", "sanitised FEN shows %r" % got)
        e.send("go depth 4"); assert_legal_bestmove(e, e.wait_for("bestmove", 20))
        check(e.p.poll() is None, "engine died")


@test("garbage-input")
def t_garbage():
    rnd = random.Random(1)
    junk = ["", "xyzzy", "go depth", "go depth abc", "setoption", "setoption name", "setoption name Hash value abc",
            "setoption name Hash value -5", "setoption name Threads value 0", "setoption name NoSuchThing value 1",
            "position", "position startpos moves", "perft",
            "".join(rnd.choice(string.ascii_letters) for _ in range(5000))]
    with engine() as e:
        for j in junk:
            e.send(j); e.send("isready")
            e.wait_for("readyok", 20)
            check(e.p.poll() is None, "engine died after %r" % j[:40])
        e.send("stop"); e.sync()
        e.send("position startpos"); e.send("go depth 3")
        bestmove(e.wait_for("bestmove", 20))
        check(e.p.poll() is None, "engine not alive")
        e.send("quit")
        check(e.wait_exit(2) is not None, "no exit within 2 s of quit")
        check(e.p.returncode == 0, "exit code %s" % e.p.returncode)


@test("quit-and-eof-during-search")
def t_quit():
    with engine() as e:
        setpos(e); e.send("go infinite"); time.sleep(0.3)
        e.send("quit")
        t = e.wait_exit(3)
        check(t is not None, "no exit after quit during search")
        lq = t - e.t_sent
        check(lq < 1.0, "exit took %.0f ms after quit (limit 1000)" % (lq * 1000))
    with engine() as e:
        setpos(e); e.send("go infinite"); time.sleep(0.3)
        ts = time.monotonic(); e.p.stdin.close()
        t = e.wait_exit(4)
        check(t is not None, "no exit after EOF during search")
        le = t - ts
        check(le < 2.0, "exit took %.0f ms after EOF (limit 2000)" % (le * 1000))
    return "quit %.0f ms, eof %.0f ms" % (lq * 1000, le * 1000)


@test("time-management")
def t_time():
    mid = "r1bq1rk1/pp2bppp/2n1pn2/2pp4/3P4/2PBPN2/PP1N1PPP/R1BQ1RK1 w - - 0 8"
    res = []
    with engine() as e:
        def timed(fen, go, lo, hi):
            setpos(e, fen); e.sync()
            e.send(go); lines = e.wait_for("bestmove", 4)
            dt = e.t_match - e.t_sent
            check(lo <= dt <= hi, "'%s' bestmove after %.0f ms, expected %d..%d" % (go, dt * 1000, lo * 1000, hi * 1000))
            bestmove(lines)
            res.append("%.0f" % (dt * 1000))
        timed(None, "go movetime 300", 0.1, 0.55)
        timed(mid, "go wtime 600 btime 600 winc 1000 binc 1000", 0, 0.6)
        timed(None, "go wtime 50 btime 50", 0, 0.2)
        timed(None, "go wtime 0 btime 0", 0, 0.5)
    return "ms: " + "/".join(res)


@test("go-nodes")
def t_nodes():
    with engine() as e:
        setpos(e); e.send("go nodes 20000")
        lines = e.wait_for("bestmove", 20)
        bestmove(lines)
        inf = infos(lines)
        n = inf[-1]["nodes"] if inf else 0
        check(n <= 22100, "final info reports %d nodes (limit 22100)" % n)
        return "nodes %d" % n


@test("repetition-history")
def t_repetition():
    base = "7k/8/8/8/8/8/8/KQ6 w - - 0 1"
    m4 = "b1b2 h8g8 b2b1 g8h8".split()
    with engine() as e:
        setpos(e, base, m4 + m4); e.send("go depth 8")
        lines = e.wait_for("bestmove", 30)
        assert_legal_bestmove(e, lines)
        s3 = last_score(lines)
        setpos(e, base, m4); e.send("go depth 10 searchmoves b1b2")
        lines = e.wait_for("bestmove", 30)
        s1 = last_score(lines)
        check(s1["kind"] == "mate" or s1["score"] > 300, "single earlier occurrence: score %s %d, expected clearly winning" % (s1["kind"], s1["score"]))
        setpos(e, base, m4 + m4); e.send("go depth 10 searchmoves b1b2")
        lines = e.wait_for("bestmove", 30)
        s2 = last_score(lines)
        check(s2["kind"] == "cp" and s2["score"] == 0, "threefold via b1b2: final score %s %d, expected cp 0" % (s2["kind"], s2["score"]))
        return "root3x=%s %d, once=%s %d" % (s3["kind"], s3["score"], s1["kind"], s1["score"])


@test("fifty-move-rule")
def t_fifty():
    with engine() as e:
        setpos(e, "7k/8/8/8/8/8/8/KQ6 w - - 99 80"); e.send("go depth 6")
        lines = e.wait_for("bestmove", 30)
        mv = assert_legal_bestmove(e, lines)
        s = last_score(lines)
        return "%s, score %s %d" % (mv, s["kind"], s["score"])


@test("threads-and-hash", threads=True)
def t_threads():
    with engine() as e:
        e.send("setoption name Threads value 4"); setpos(e); e.send("go movetime 300")
        lines = e.wait_for("bestmove", 10)
        assert_legal_bestmove(e, lines)
        inf = infos(lines)
        check(inf and inf[-1]["nodes"] > 0, "no nodes reported with 4 threads")
        e.send("setoption name Threads value 1"); e.send("go depth 6")
        assert_legal_bestmove(e, e.wait_for("bestmove", 30))
        for h in (1, 256):
            e.send("setoption name Hash value %d" % h); e.send("go movetime 100")
            assert_legal_bestmove(e, e.wait_for("bestmove", 10), "Hash %d: " % h)
        return "4-thread nodes %d" % inf[-1]["nodes"]


@test("tiny-budget-has-searched-move")
def t_tiny_budget():
    # However small the budget, depth 1 completes: there is an info line and
    # bestmove is its first PV move (contract: bestmove == last multipv 1 line).
    for go in ("go wtime 1 btime 1", "go movetime 1", "go nodes 1", "go wtime 12 btime 12 winc 0 binc 0"):
        for fen in (None, KIWI):
            with engine() as e:
                setpos(e, fen); e.send(go)
                lines = e.wait_for("bestmove", 10)
                mv = assert_legal_bestmove(e, lines, go + ": ")
                inf = [i for i in infos(lines) if i.get("pv")]
                check(inf, "%s: bestmove %s without any info line" % (go, mv))
                check(inf[-1]["pv"][0] == mv, "%s: bestmove %s != last pv %s" % (go, mv, inf[-1]["pv"][0]))
    return "4 limits x 2 positions"


@test("stop-right-after-go-has-searched-move")
def t_stop_at_once():
    for _ in range(20):
        with engine() as e:
            setpos(e, KIWI); e.send("go infinite"); e.send("stop")
            lines = e.wait_for("bestmove", 10)
            mv = assert_legal_bestmove(e, lines)
            inf = [i for i in infos(lines) if i.get("pv")]
            check(inf and inf[-1]["pv"][0] == mv, "bestmove %s not backed by an info line" % mv)
    return "20 go/stop pairs"


@test("quit-during-tooling-job")
def t_quit_job():
    # bench / perft / verify run on the worker thread: quit ends the process within 1 s.
    out = []
    for cmd in ("bench 30", "perft 9", "verify 9"):
        with engine() as e:
            setpos(e); e.send(cmd); time.sleep(0.3)
            check(e.p.poll() is None, "%s finished before quit could be tested" % cmd)
            e.send("isready"); e.wait_for("readyok", 2)          # still responsive
            t = time.monotonic(); e.send("quit")
            try:
                e.p.wait(timeout=1.0)
            except subprocess.TimeoutExpired:
                raise Fail("%s: no exit within 1 s of quit" % cmd)
            out.append("%s %.0fms" % (cmd.split()[0], (time.monotonic() - t) * 1000))
    return ", ".join(out)


@test("stop-aborts-job-and-engine-stays-usable")
def t_stop_job():
    with engine() as e:
        setpos(e); e.send("perft 9"); time.sleep(0.2); e.send("stop")
        e.wait_for("info string perft aborted", 3)
        e.send("bench 30"); time.sleep(0.2); e.send("stop")
        lines = e.wait_for("info string bench aborted", 3)
        check(not any(re.match(r"^\d+ nodes \d+ nps$", l) for l in lines), "aborted bench printed a signature line")
        e.send("go depth 5")
        assert_legal_bestmove(e, e.wait_for("bestmove", 10))
    return "perft, bench"


@test("piped-commands-run-in-order")
def t_piped():
    # A job is allowed to finish before the next state-changing command and at EOF.
    script = "position startpos\nperft 4\nposition fen %s\nperft 3\n" % KIWI
    out = subprocess.run([ENGINE], input=script, capture_output=True, text=True, timeout=60).stdout
    got = [int(l.split(":")[1]) for l in out.splitlines() if l.startswith("Nodes searched")]
    check(got == [197281, 97862], "piped perft results %s, expected [197281, 97862]" % got)
    out = subprocess.run([ENGINE], input="bench 6\n", capture_output=True, text=True, timeout=120).stdout
    check(re.search(r"^\d+ nodes \d+ nps$", out, re.M), "`echo bench 6 | engine` printed no result line")
    return "perft x2, bench at EOF"


@test("long-game")
def t_game():
    moves = []
    with engine() as e:
        e.send("ucinewgame"); e.sync()
        while len(moves) < 300:
            setpos(e, None, moves)
            legal = legal_moves(e)
            e.send("go nodes 2000")
            mv = bestmove(e.wait_for("bestmove", 30))
            if mv == "0000":
                check(not legal, "bestmove 0000 but %d legal moves at ply %d" % (len(legal), len(moves)))
                break
            check(mv in legal, "ply %d: illegal bestmove %s (moves so far: %s)" % (len(moves), mv, " ".join(moves)))
            moves.append(mv)
        check(e.p.poll() is None, "engine died")
    return "%d plies" % len(moves)


# ------------------------------------------------------------------ runner
def main():
    global ENGINE, QUICK
    ap = argparse.ArgumentParser()
    ap.add_argument("engine")
    ap.add_argument("--quick", action="store_true")
    ap.add_argument("--filter", default="")
    ap.add_argument("--light", action="store_true", help="skip tests that use more than one search thread")
    a = ap.parse_args()
    ENGINE, QUICK = os.path.abspath(a.engine), a.quick
    if not os.access(ENGINE, os.X_OK):
        print("engine not executable: " + ENGINE); return 2
    npass = nfail = 0
    t_all = time.monotonic()
    for name, fn in TESTS:
        if a.filter not in name:
            continue
        if a.light and name in MULTI_THREADED:
            print("SKIP  %s  (multi-threaded; run under tools/cpulock)" % name, flush=True)
            continue
        Engine.live = []
        t = time.monotonic()
        try:
            info = fn()
            print("PASS  %s  (%.2fs)%s" % (name, time.monotonic() - t, "  " + info if info else ""), flush=True)
            npass += 1
        except BaseException as ex:
            if isinstance(ex, KeyboardInterrupt):
                raise
            nfail += 1
            reason = str(ex) if isinstance(ex, Fail) else "%s: %s" % (type(ex).__name__, ex)
            print("FAIL  %s: %s  (%.2fs)" % (name, reason, time.monotonic() - t), flush=True)
            for e in Engine.live[-1:]:
                for ts, d, txt in e.log[-40:]:
                    print("      %7.3f %s %s" % (ts, d, txt[:200]))
        finally:
            for e in Engine.live:
                e.close()
    print("\n%d passed, %d failed, %.1fs total%s" % (npass, nfail, time.monotonic() - t_all, " (quick)" if QUICK else ""))
    return 0 if nfail == 0 and npass > 0 else 1


if __name__ == "__main__":
    sys.exit(main())
