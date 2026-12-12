#!/usr/bin/env python3
"""Rook's engine-agnostic UCI conformance suite.  Enforces docs/UCI_CONTRACT.md.

Usage:
    .venv-rook/bin/python tests/rook/uci_conformance.py <engine-binary>
        [--only name,...]      run only these tests (comma separated, fnmatch globs ok)
        [--json out.json]      write machine-readable results
        [--quick]              reduced repetitions / positions (< 1 min)
        [--expect-name PREFIX] `id name` must be "PREFIX <version>" (default: Durga; '' disables)
        [--external]           skip Durga-tooling tests (id name prefix, bench, perft, d, eval)
        [--movetime-slack MS]  allowed movetime overshoot (default 50)
        [--list]               list tests and exit
        [-v]                   on FAIL, dump the tail of the engine's stdout

Every test runs against a fresh engine process, with hard timeouts on every
wait plus a per-test watchdog; engines are killed at the end of each test, so a
hanging engine yields FAIL and never hangs the suite.

Output: one line per test  `PASS|FAIL|SKIP  <name>: [REQ|REC] <detail>`, then a
summary.  REQ = clause of the contract, REC = recommended behaviour.
Exit status: 0 = no FAIL, 1 = at least one REQUIRED test failed,
             2 = only RECOMMENDED tests failed.

Needs python-chess (legality of every pv / bestmove is checked with it).
"""
import argparse
import collections
import fnmatch
import json
import os
import queue
import random
import re
import signal
import statistics
import subprocess
import sys
import threading
import time

try:
    import chess
except ImportError:  # pragma: no cover
    sys.exit("python-chess is required: run with .venv-rook/bin/python")

ENGINE = None
ARGS = None
QUICK = False

# --------------------------------------------------------------------------
# positions (all verified by selfcheck() at start-up)
# --------------------------------------------------------------------------
STARTFEN = chess.STARTING_FEN
MID = "r1bq1rk1/pp2bppp/2n1pn2/2pp4/3P4/2PBPN2/PP1N1PPP/R1BQ1RK1 w - - 0 8"
KIWI = "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1"
KIWI_B = "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R b KQkq - 0 1"
POS3 = "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1"
POS4 = "r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1"
POS5 = "rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8"
EP_FEN = "rnbqkbnr/ppp1p1pp/8/3pPp2/8/8/PPPP1PPP/RNBQKBNR w KQkq f6 0 3"
PROMO_W = "4k3/1P6/8/8/8/8/6p1/4K3 w - - 0 1"
PROMO_B = "4k3/1P6/8/8/8/8/6p1/4K3 b - - 0 1"
CASTLE_B = "r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1"
MATE1_W = "6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1"
MATE1_B = "r5k1/8/8/8/8/8/5PPP/6K1 b - - 0 1"
MATE2_W = "k7/8/2K5/8/8/8/8/7R w - - 0 1"
MATE2_B = "7r/8/8/8/8/2k5/8/K7 b - - 0 1"
MATED1 = "k7/8/1K6/8/8/8/8/7R b - - 0 1"        # only move Kb8, then Rh8#
MATED2 = "1k6/8/2K5/8/8/8/8/7R b - - 0 1"       # 3 legal moves, mated in 2
CHECKMATED = "rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3"
FOOLS_MOVES = ["f2f3", "e7e5", "g2g4", "d8h4"]
STALEMATED = "7k/5Q2/6K1/8/8/8/8/8 b - - 0 1"
KQK = "8/8/8/4k3/8/8/2K5/7Q w - - 0 1"
KK = "8/8/4k3/8/8/4K3/8/8 w - - 0 1"
STALEISH = "k7/8/1Q6/8/8/8/8/7K w - - 0 1"        # almost every quiet move stalemates
FEW_MOVES = "7k/8/8/8/8/8/6PP/7K w - - 0 1"       # exactly 5 legal moves
POV_POS = [  # (fen, expected sign of score for side to move)
    ("q3k3/8/8/8/8/8/8/4K3 b - - 0 1", +1),
    ("q3k3/8/8/8/8/8/8/4K3 w - - 0 1", -1),
    ("4k3/8/8/8/8/8/8/Q3K3 w - - 0 1", +1),
    ("4k3/8/8/8/8/8/8/Q3K3 b - - 0 1", -1),
]
NAJDORF = ["e2e4", "c7c5", "g1f3", "d7d6", "d2d4", "c5d4", "f3d4", "g8f6", "b1c3", "a7a6"]
ITALIAN_CASTLED = ["e2e4", "e7e5", "g1f3", "b8c6", "f1c4", "g8f6", "e1g1"]
EP_VIA_MOVES = ["e2e4", "a7a6", "e4e5", "d7d5"]
# threefold: white (queen down) can complete a threefold repetition with c3e2
REP_MOVES = ["e2e4", "e7e5", "d1h5", "g8f6", "h5f7", "e8f7",
             "g1e2", "b8c6", "e2c3", "c6b8", "c3e2", "b8c6", "e2c3", "c6b8"]
REP_DRAW_MOVE = "c3e2"
FIFTY_FEN = "k7/8/8/2q5/8/8/8/7K w - - 99 120"    # every legal move makes it 100 plies
PERFT_CASES = [  # (position command args, depth, expected)
    (None, [], 4, 197281),
    (KIWI, [], 3, 97862),
    (POS3, [], 4, 43238),
    (POS4, [], 3, 9467),
    (POS5, [], 3, 62379),
    (None, ["e2e4"], 3, 13160),
]

REQ_OPTIONS = [("Hash", 64, 1, 4096), ("Threads", 1, 1, 256),
               ("MultiPV", 1, 1, 256), ("Move Overhead", 10, 0, 5000)]


def P(fen=None, moves=()):
    """-> (position command, python-chess board)"""
    b = chess.Board(fen) if fen else chess.Board()
    for m in moves:
        b.push_uci(m)
    cmd = ("position fen " + fen) if fen else "position startpos"
    if moves:
        cmd += " moves " + " ".join(moves)
    return cmd, b


# --------------------------------------------------------------------------
# tiny mate solver used to verify the test positions themselves
# --------------------------------------------------------------------------
def _mate_in(b, n):
    for m in list(b.legal_moves):
        b.push(m)
        ok = b.is_checkmate() or (n > 1 and not b.is_game_over() and _all_replies_mated(b, n - 1))
        b.pop()
        if ok:
            return True
    return False


def _all_replies_mated(b, n):
    ms = list(b.legal_moves)
    if not ms:
        return False
    for m in ms:
        b.push(m)
        ok = _mate_in(b, n)
        b.pop()
        if not ok:
            return False
    return True


def selfcheck():
    """Verify the suite's own fixtures with python-chess; a failure here is a test bug."""
    for f in [MID, KIWI, KIWI_B, POS3, POS4, POS5, EP_FEN, PROMO_W, PROMO_B, CASTLE_B, MATE1_W,
              MATE1_B, MATE2_W, MATE2_B, MATED1, MATED2, CHECKMATED, STALEMATED, KQK, KK,
              STALEISH, FEW_MOVES, FIFTY_FEN] + [p for p, _ in POV_POS]:
        assert chess.Board(f).is_valid(), f
    for f in (MATE1_W, MATE1_B):
        assert _mate_in(chess.Board(f), 1), f
    for f in (MATE2_W, MATE2_B):
        b = chess.Board(f)
        assert not _mate_in(b, 1) and _mate_in(b, 2), f
    assert _all_replies_mated(chess.Board(MATED1), 1)
    b = chess.Board(MATED2)
    assert not _all_replies_mated(b, 1) and _all_replies_mated(b, 2)
    assert chess.Board(CHECKMATED).is_checkmate()
    assert P(None, FOOLS_MOVES)[1].is_checkmate()
    assert chess.Board(STALEMATED).is_stalemate()
    assert chess.Board(EP_FEN).has_legal_en_passant()
    assert P(None, EP_VIA_MOVES)[1].has_legal_en_passant()
    assert chess.Board(FEW_MOVES).legal_moves.count() == 5
    _, b = P(None, REP_MOVES)
    assert not b.is_repetition(3) and b.is_repetition(2)
    draws = []
    for m in list(b.legal_moves):
        b.push(m)
        if b.is_repetition(3):
            draws.append(m.uci())
        b.pop()
    assert draws == [REP_DRAW_MOVE], draws
    b = chess.Board(FIFTY_FEN)
    assert b.halfmove_clock == 99 and not b.is_fifty_moves()
    for m in list(b.legal_moves):
        assert not b.is_capture(m) and b.piece_type_at(m.from_square) != chess.PAWN
        b.push(m)
        assert b.is_fifty_moves() and not b.is_checkmate()
        b.pop()
    for fen, moves, bad, _ in ILLEGAL_MOVE_CASES:
        _, pb = P(fen, moves)
        assert bad not in {m.uci() for m in pb.legal_moves}, bad


# position cases with an illegal move: (fen, legal prefix, illegal token, continuation)
ILLEGAL_MOVE_CASES = [
    (None, ["e2e4", "e7e5", "g1f3"], "e1e8", ["b8c6"]),          # nonsense move
    (None, ["e2e4", "e7e5", "g1f3"], "zz99", ["b8c6"]),          # garbage token
    (None, ["e2e4", "d7d6", "f1b5"], "g8f6", ["b1c3"]),          # ignores check
    (KIWI, ["e1c1", "e8g8"], "e1g1", ["a6b5"]),                  # castle after castling
]


# --------------------------------------------------------------------------
# engine process wrapper
# --------------------------------------------------------------------------
class Fail(Exception):
    pass


class Skip(Exception):
    pass


LIVE = []
LIVE_LOCK = threading.Lock()


def first(line):
    t = line.split(None, 1)
    return t[0] if t else ""


def ms(dt):
    return f"{dt * 1000:.0f}"


class Engine:
    def __init__(self, path=None):
        self.path = path or ENGINE
        self.p = subprocess.Popen([self.path], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=subprocess.PIPE, bufsize=0)
        self.q = queue.Queue()
        self.log = []
        self.cr_seen = False
        self.unterminated = b""
        self.err_tail = collections.deque(maxlen=20)
        self.wq = queue.Queue()
        self.write_error = None
        with LIVE_LOCK:
            LIVE.append(self)
        for fn in (self._reader, self._err_reader, self._writer):
            threading.Thread(target=fn, daemon=True).start()

    # --- threads ---
    def _reader(self):
        fd = self.p.stdout.fileno()
        buf = b""
        try:
            while True:
                chunk = os.read(fd, 65536)
                if not chunk:
                    break
                t = time.monotonic()
                buf += chunk
                *lines, buf = buf.split(b"\n")
                for raw in lines:
                    if raw.endswith(b"\r"):
                        self.cr_seen = True
                        raw = raw[:-1]
                    s = raw.decode("utf-8", "replace")
                    self.log.append((t, s))
                    self.q.put((t, s))
        except OSError:
            pass
        if buf:
            self.unterminated = buf
            s = buf.decode("utf-8", "replace")
            self.log.append((time.monotonic(), s))
            self.q.put((time.monotonic(), s))
        self.q.put(None)

    def _err_reader(self):
        try:
            for raw in self.p.stderr:
                self.err_tail.append(raw.decode("utf-8", "replace").rstrip())
        except (OSError, ValueError):
            pass

    def _writer(self):
        fd = self.p.stdin.fileno()
        while True:
            item = self.wq.get()
            if item is None:
                try:
                    self.p.stdin.close()
                except OSError:
                    pass
                return
            data, ev, box = item
            if self.write_error is None:
                try:
                    mv = memoryview(data)
                    while mv:
                        n = os.write(fd, mv)
                        mv = mv[n:]
                    box.append(time.monotonic())
                except OSError as ex:
                    self.write_error = ex
            ev.set()

    # --- I/O ---
    def send(self, *cmds, wait=2.0):
        """Write one or more lines in a single write. Returns the monotonic time the
        write completed (None if the engine did not accept the bytes within `wait`)."""
        data = b"".join((c if isinstance(c, bytes) else c.encode()) + b"\n" for c in cmds)
        return self.send_raw(data, wait)

    def send_raw(self, data, wait=2.0):
        ev, box = threading.Event(), []
        self.wq.put((data, ev, box))
        if wait is None:
            return None
        ev.wait(wait)
        return box[0] if box else None

    def close_stdin(self):
        self.wq.put(None)

    def wait_for(self, pred, timeout):
        """Consume stdout lines until pred(line). -> (t, line, consumed[(t, line)]);
        t is None on timeout or engine EOF."""
        if isinstance(pred, str):
            tok = pred
            pred = lambda l: first(l) == tok  # noqa: E731
        end = time.monotonic() + timeout
        got = []
        while True:
            rem = end - time.monotonic()
            if rem <= 0:
                return None, None, got
            try:
                item = self.q.get(timeout=min(rem, 0.05))
            except queue.Empty:
                continue
            if item is None:
                self.q.put(None)
                return None, None, got
            got.append(item)
            if pred(item[1]):
                return item[0], item[1], got

    def collect(self, duration):
        _, _, got = self.wait_for(lambda l: False, duration)
        return got

    def dead(self):
        return self.p.poll() is not None

    def why(self):
        rc = self.p.poll()
        if rc is None:
            if self.write_error:
                return f" (stdin write failed: {self.write_error})"
            return ""
        if rc < 0:
            try:
                return f" (engine died: {signal.Signals(-rc).name})"
            except ValueError:
                return f" (engine died: signal {-rc})"
        return f" (engine exited with code {rc})"

    def kill(self):
        try:
            self.p.kill()
        except OSError:
            pass
        try:
            self.p.wait(timeout=2)
        except subprocess.TimeoutExpired:
            pass

    # --- protocol helpers ---
    def uci(self, timeout=5.0):
        self.send("uci")
        t, _, got = self.wait_for("uciok", timeout)
        if not t:
            raise Fail(f"no uciok within {timeout:g}s{self.why()}")
        return [l for _, l in got]

    def ready(self, timeout=5.0, ctx=""):
        """isready -> readyok; returns the lines that arrived before readyok."""
        self.send("isready")
        t, _, got = self.wait_for("readyok", timeout)
        if not t:
            raise Fail(f"no readyok within {timeout:g}s{ctx}{self.why()}")
        return [l for _, l in got[:-1]]

    def opt(self, name, value=None):
        self.send(f"setoption name {name}" + ("" if value is None else f" value {value}"))


def start(handshake=True):
    e = Engine()
    if handshake:
        e.uci()
        e.ready()
    return e


# --------------------------------------------------------------------------
# info / bestmove parsing and validation
# --------------------------------------------------------------------------
INT_KEYS = {"depth", "seldepth", "time", "nodes", "multipv", "currmovenumber", "hashfull",
            "nps", "tbhits", "sbhits", "cpuload"}
MOVE_RE = re.compile(r"^[a-h][1-8][a-h][1-8][qrbn]?$")
INT_RE = re.compile(r"^-?\d+$")


def _int(toks, i, key):
    if i >= len(toks):
        raise ValueError(f"missing value for '{key}'")
    if not INT_RE.match(toks[i]):
        raise ValueError(f"non-integer value {toks[i]!r} for '{key}'")
    return int(toks[i])


def parse_info(line):
    toks = line.split()
    if toks[:1] != ["info"]:
        raise ValueError("not an info line")
    d, i = {}, 1
    while i < len(toks):
        k = toks[i]
        if k in d:
            raise ValueError(f"duplicate '{k}'")
        if k == "string":
            d["string"] = " ".join(toks[i + 1:])
            break
        if k in ("pv", "refutation", "currline"):
            d[k] = toks[i + 1:]
            break
        if k == "score":
            kind = toks[i + 1] if i + 1 < len(toks) else None
            if kind not in ("cp", "mate"):
                raise ValueError(f"score kind {kind!r} (want cp|mate)")
            d["score"] = (kind, _int(toks, i + 2, "score " + kind))
            i += 3
            while i < len(toks) and toks[i] in ("lowerbound", "upperbound"):
                d["bound"] = toks[i]
                i += 1
            continue
        if k == "wdl":
            d["wdl"] = [_int(toks, i + j, "wdl") for j in (1, 2, 3)]
            i += 4
            continue
        if k == "currmove":
            if i + 1 >= len(toks):
                raise ValueError("missing value for 'currmove'")
            d[k] = toks[i + 1]
            i += 2
            continue
        if k in INT_KEYS:
            d[k] = _int(toks, i + 1, k)
            i += 2
            continue
        raise ValueError(f"unknown token {k!r}")
    return d


def info_value_errors(d):
    errs = []
    for k in ("depth", "seldepth", "nodes", "time", "nps"):
        if k in d and d[k] < 0:
            errs.append(f"negative {k}")
    if "hashfull" in d and not 0 <= d["hashfull"] <= 1000:
        errs.append(f"hashfull {d['hashfull']} outside 0..1000")
    if "multipv" in d and d["multipv"] < 1:
        errs.append(f"multipv {d['multipv']} < 1")
    if "pv" in d:
        if not d["pv"]:
            errs.append("empty pv")
        bad = [m for m in d["pv"] if not MOVE_RE.match(m)]
        if bad:
            errs.append(f"pv token {bad[0]!r} is not long algebraic")
    if d.get("score") == ("mate", 0) and d.get("depth", 0) != 0:
        errs.append("'score mate 0' at depth > 0")
    return errs


def move_error(board, tok):
    if not MOVE_RE.match(tok):
        return f"{tok!r} is not long algebraic"
    if tok not in {m.uci() for m in board.legal_moves}:
        return f"{tok!r} illegal in {board.fen()}"
    return None


def pv_error(board, pv):
    if not pv:
        return "empty pv"
    b = board.copy(stack=False)
    for i, tok in enumerate(pv):
        err = move_error(b, tok)
        if err:
            return f"pv move #{i + 1} {err} (pv: {' '.join(pv[:i + 1])})"
        b.push_uci(tok)
    return None


def bestmove_error(board, line):
    toks = line.split()
    if not (len(toks) == 2 or (len(toks) == 4 and toks[2] == "ponder")):
        return f"malformed bestmove line {line!r}"
    if not any(True for _ in board.legal_moves):
        return None if toks[1] == "0000" else f"no legal moves but {line!r} (want 'bestmove 0000')"
    err = move_error(board, toks[1])
    if err:
        return "bestmove " + err
    if len(toks) == 4:
        b = board.copy(stack=False)
        b.push_uci(toks[1])
        err = move_error(b, toks[3])
        if err:
            return "ponder move " + err
    return None


def score_key(d):
    kind, v = d["score"]
    if kind == "cp":
        return v
    if v > 0:
        return 100000 - v
    if v < 0:
        return -100000 - v
    return -100000


def fmt_score(d):
    if not d or "score" not in d:
        return "no score"
    return f"{d['score'][0]} {d['score'][1]}" + (f" {d['bound']}" if "bound" in d else "")


class Search:
    def __init__(self, cmd, board, t0, t_stop, tb, best, lines, early):
        self.cmd, self.board, self.t0, self.t_stop, self.tb = cmd, board, t0, t_stop, tb
        self.best, self.lines, self.early = best, lines, early
        self.bestmove = best.split()[1] if len(best.split()) > 1 else None
        self.elapsed_ms = (tb - t0) * 1000
        self.infos, self.errors = [], []
        for t, l in lines:
            if first(l) != "info":
                continue
            try:
                d = parse_info(l)
            except ValueError as ex:
                self.errors.append((l, str(ex)))
                continue
            d["_t"], d["_line"] = t, l
            self.infos.append(d)

    def pvs(self):
        return [d for d in self.infos if "pv" in d]

    def exact_pvs(self):
        return [d for d in self.pvs() if "bound" not in d]

    def final(self):
        main = [d for d in self.exact_pvs() if d.get("multipv", 1) == 1]
        if main:
            return main[-1]
        if self.pvs():
            return self.pvs()[-1]
        sc = [d for d in self.infos if "score" in d]
        return sc[-1] if sc else None

    def max_depth(self):
        ds = [d["depth"] for d in self.pvs() if "depth" in d]
        return max(ds) if ds else None

    def last_nodes(self):
        ns = [d["nodes"] for d in self.infos if "nodes" in d]
        return ns[-1] if ns else None


def go(e, cmd, board=None, timeout=30.0, stop_after=None):
    """Send `cmd` (a go command); with stop_after, send `stop` after that many seconds
    unless a bestmove already arrived (Search.early).  Waits for bestmove."""
    t0 = e.send(cmd) or time.monotonic()
    got, t_stop = [], None
    early = False
    if stop_after is not None:
        t, l, g = e.wait_for("bestmove", stop_after)
        got += g
        if t:
            early = True
        else:
            t_stop = e.send("stop") or time.monotonic()
            t, l, g = e.wait_for("bestmove", timeout)
            got += g
    else:
        t, l, g = e.wait_for("bestmove", timeout)
        got += g
    if not t:
        raise Fail(f"no bestmove within {timeout:g}s after '{cmd}'"
                   + (" + 'stop'" if t_stop else "") + e.why())
    return Search(cmd, board, t0, t_stop, t, l, got, early)


def no_second_bestmove(e, wait=0.15, ctx=""):
    got = e.collect(wait)
    lines = [l for _, l in got] + e.ready(3, ctx)
    extra = [l for l in lines if first(l) == "bestmove"]
    if extra:
        raise Fail(f"second bestmove {extra[0]!r}{ctx}")


def check_search(s, ctx=""):
    """Common validation: bestmove legal, pv legal on every pv line, grammar ok."""
    if s.errors:
        raise Fail(f"unparseable info line{ctx}: {s.errors[0][1]}: {s.errors[0][0][:150]!r}")
    err = bestmove_error(s.board, s.best)
    if err:
        raise Fail(err + ctx)
    for d in s.pvs():
        err = pv_error(s.board, d["pv"])
        if err:
            raise Fail(err + ctx + f" [{d['_line'][:160]}]")


# --------------------------------------------------------------------------
# test registry and runner
# --------------------------------------------------------------------------
TESTS = []


def test(level="REQUIRED", budget=60, quick=True, durga=False):
    def deco(fn):
        TESTS.append(dict(name=fn.__name__[2:] if fn.__name__.startswith("t_") else fn.__name__,
                          fn=fn, level=level, budget=budget, quick=quick, durga=durga,
                          doc=(fn.__doc__ or "").strip().splitlines()[0] if fn.__doc__ else ""))
        return fn
    return deco


def add_test(name, fn, **kw):
    fn.__name__ = "t_" + name
    test(**kw)(fn)


# ============================ handshake ===================================
@test()
def t_handshake_uciok():
    """`uci` is answered with `uciok` within 5 s."""
    e = Engine()
    t0 = e.send("uci")
    t, _, got = e.wait_for("uciok", 5.0)
    if not t:
        raise Fail("no uciok within 5 s" + e.why())
    return f"uciok after {ms(t - t0)} ms ({len(got) - 1} lines before it)"


@test()
def t_handshake_id():
    """`id name` and `id author` precede `uciok`."""
    lines = Engine().uci()
    names = [l for l in lines if l.startswith("id name ") and l[8:].strip()]
    authors = [l for l in lines if l.startswith("id author ") and l[10:].strip()]
    if len(names) != 1:
        raise Fail(f"expected exactly one non-empty 'id name', got {len(names)}")
    if len(authors) != 1:
        raise Fail(f"expected exactly one non-empty 'id author', got {len(authors)}")
    return f"{names[0]!r}, {authors[0]!r}"


@test(durga=True)
def t_handshake_id_name_prefix():
    """`id name <PREFIX> <version>` (contract: `id name Durga <version>`)."""
    if not ARGS.expect_name:
        raise Skip("--expect-name ''")
    lines = Engine().uci()
    names = [l for l in lines if l.startswith("id name ")]
    want = re.compile(r"^id name " + re.escape(ARGS.expect_name) + r" \S+")
    if not names or not want.match(names[0]):
        raise Fail(f"got {names[0] if names else None!r}, want 'id name {ARGS.expect_name} <version>'")
    return names[0]


def parse_option(line):
    toks = line.split()
    if toks[:2] != ["option", "name"]:
        raise ValueError("does not start with 'option name'")
    if "type" not in toks[2:]:
        raise ValueError("no 'type'")
    ti = toks.index("type", 2)
    name = " ".join(toks[2:ti])
    if not name:
        raise ValueError("empty name")
    typ = toks[ti + 1] if ti + 1 < len(toks) else None
    if typ not in ("check", "spin", "combo", "button", "string"):
        raise ValueError(f"bad type {typ!r}")
    o = {"name": name, "type": typ, "var": []}
    key, cur = None, []

    def flush():
        if key is None:
            return
        v = " ".join(cur)
        if key == "var":
            o["var"].append(v)
        elif key in o:
            raise ValueError(f"duplicate '{key}'")
        else:
            o[key] = v
    for tok in toks[ti + 2:]:
        if tok in ("default", "min", "max", "var"):
            flush()
            key, cur = tok, []
        else:
            if key is None:
                raise ValueError(f"unexpected token {tok!r}")
            cur.append(tok)
    flush()
    if typ == "spin":
        for k in ("default", "min", "max"):
            if k not in o or not INT_RE.match(o[k]):
                raise ValueError(f"spin needs integer '{k}'")
            o[k] = int(o[k])
        if not o["min"] <= o["default"] <= o["max"]:
            raise ValueError("default outside min..max")
    elif typ == "check":
        if o.get("default") not in ("true", "false"):
            raise ValueError("check default must be true|false")
    elif typ == "combo":
        if not o["var"] or o.get("default") not in o["var"]:
            raise ValueError("combo default not among vars")
    elif typ == "string":
        if "default" not in o:
            raise ValueError("string option without default")
    return o


def engine_options():
    e = Engine()
    lines = e.uci()
    opts, errs = {}, []
    for l in lines:
        if first(l) == "option":
            try:
                o = parse_option(l)
                opts[o["name"]] = o
            except ValueError as ex:
                errs.append(f"{l!r}: {ex}")
    return lines, opts, errs


@test()
def t_handshake_option_grammar():
    """All `option` lines parse (name/type/default/min/max/var, defaults in range)."""
    lines, opts, errs = engine_options()
    if errs:
        raise Fail(f"{len(errs)} bad option line(s): {errs[0]}")
    lower = collections.Counter(n.lower() for n in opts)
    dup = [n for n, c in lower.items() if c > 1]
    if dup:
        raise Fail(f"duplicate option names (case-insensitive): {dup}")
    other = [l for l in lines if first(l) not in ("id", "option", "uciok", "info", "")]
    return f"{len(opts)} options: {', '.join(opts)}" + (f"; ignored non-UCI lines: {other[:2]}" if other else "")


def _make_option_test(name, default, lo, hi):
    def fn():
        _, opts, _ = engine_options()
        o = opts.get(name)
        if o is None:
            ci = [n for n in opts if n.lower() == name.lower()]
            raise Fail(f"option '{name}' missing" + (f" (found as {ci[0]!r})" if ci else ""))
        got = (o["type"], o.get("default"), o.get("min"), o.get("max"))
        want = ("spin", default, lo, hi)
        if got != want:
            raise Fail(f"got type/default/min/max {got}, want {want}")
        return f"spin default {default} min {lo} max {hi}"
    fn.__doc__ = f"Required option `{name}`: spin, default {default}, range {lo}..{hi}."
    add_test("option_" + name.lower().replace(" ", "_"), fn)


for _o in REQ_OPTIONS:
    _make_option_test(*_o)


# ============================ isready ===================================
@test()
def t_isready_idle():
    """`isready` -> `readyok` when idle."""
    e = start()
    t0 = e.send("isready")
    t, _, _ = e.wait_for("readyok", 2.0)
    if not t:
        raise Fail("no readyok within 2 s" + e.why())
    return f"readyok after {ms(t - t0)} ms"


@test()
def t_isready_burst():
    """50 `isready` in one write -> 50 `readyok`."""
    e = start()
    e.send(*["isready"] * 50)
    n = 0
    end = time.monotonic() + 5
    while n < 50:
        t, _, _ = e.wait_for("readyok", end - time.monotonic())
        if not t:
            raise Fail(f"only {n}/50 readyok within 5 s{e.why()}")
        n += 1
    return "50/50 readyok"


@test()
def t_isready_during_search():
    """`isready` answered promptly while searching; search not ended by it."""
    e = start()
    cmd, b = P(MID)
    out = []
    for gocmd in ("go infinite", "go depth 99", "go movetime 20000"):
        e.send(cmd)
        e.ready()
        e.send(gocmd)
        t_info, _, _ = e.wait_for("info", 2.0)
        time.sleep(0.2)
        t1 = e.send("isready")
        t, _, got = e.wait_for("readyok", 2.0)
        if not t:
            raise Fail(f"no readyok within 2 s during '{gocmd}'{e.why()}")
        lat = (t - t1) * 1000
        if any(first(l) == "bestmove" for _, l in got):
            raise Fail(f"search ended (bestmove) around isready during '{gocmd}'")
        if lat > 500:
            raise Fail(f"readyok took {lat:.0f} ms during '{gocmd}' (limit 500)")
        s = go(e, "stop", b, timeout=2.0)  # 'stop' is the command we send; wait for bestmove
        check_search(s, f" after '{gocmd}'")
        out.append(f"{gocmd.split()[1]}: {lat:.0f} ms")
    return "readyok latency " + ", ".join(out)


# ============================ quit / EOF ===================================
def _quit_case(setup, delay, eof=False, threads=None):
    e = start()
    if threads:
        e.opt("Threads", threads)
        e.ready()
    for c in setup:
        e.send(c)
    if delay:
        time.sleep(delay)
    t0 = time.monotonic()
    if eof:
        e.close_stdin()
    else:
        e.send("quit", wait=0.5)
    try:
        rc = e.p.wait(timeout=1.0)
    except subprocess.TimeoutExpired:
        raise Fail(f"still running 1 s after {'EOF' if eof else 'quit'}")
    dt = time.monotonic() - t0
    if rc < 0:
        raise Fail(f"exited by signal {signal.Signals(-rc).name} after {'EOF' if eof else 'quit'}")
    return f"exited in {ms(dt)} ms (code {rc})"


def _mk_quit(name, setup, delay, eof=False, threads=None, doc="", **kw):
    def fn():
        return _quit_case(setup, delay, eof, threads)
    fn.__doc__ = doc
    add_test(name, fn, **kw)


_mk_quit("quit_idle", [], 0, doc="`quit` when idle exits within 1 s.")
_mk_quit("quit_during_infinite", ["position startpos", "go infinite"], 0.3,
         doc="`quit` during `go infinite` exits within 1 s.")
_mk_quit("quit_during_depth", [f"position fen {MID}", "go depth 99"], 0.3,
         doc="`quit` during a long `go depth` exits within 1 s.")
_mk_quit("quit_during_movetime", [f"position fen {KIWI}", "go movetime 30000"], 0.3,
         doc="`quit` during `go movetime 30000` exits within 1 s.")
_mk_quit("quit_right_after_go", ["position startpos", "go infinite"], 0,
         doc="`quit` sent immediately after `go infinite` exits within 1 s.")
_mk_quit("eof_idle", [], 0, eof=True, doc="EOF on stdin when idle = quit (exit within 1 s).")
_mk_quit("eof_during_search", [f"position fen {MID}", "go infinite"], 0.3, eof=True,
         doc="EOF on stdin during `go infinite` = quit (exit within 1 s).")


# ============================ robustness / fuzz ===================================
FUZZ_LINES = [
    b"", b"   ", b"\t\t", b" \t \t ", b"foo", b"xyzzy plugh 1 2 3", b"uci2", b"UCI_garbage",
    b"position", b"position foo", b"position startpos moves", b"position moves e2e4",
    b"position startpos moves e2e4 e7e5 zz99 g1f3", b"position startpos moves e2e4 E7E5",
    b"position startpos moves e7e5", b"position startpos moves e2e4 e7e5 e1e3",
    b"position fen", b"position fen moves e2e4",
    b"setoption", b"setoption name", b"setoption name  value 3", b"setoption value 16 name Hash",
    b"setoption name Nonexistent Option value 5", b"setoption name Totally Unknown",
    b"setoption name Hash value abc", b"setoption name Hash value", b"setoption name Hash value -",
    b"setoption name Threads value 1.5", b"setoption name MultiPV value two",
    b"setoption name Move Overhead value ten", b"setoption name Hash value 99999999999999999999999999",
    b"setoption name Threads value -99999999999999999999",
    b"register later", b"debug on", b"debug off", b"ponderhit", b"info depth 1",
    b"bestmove e2e4", b"readyok", b"uciok", b"id name x", b"option name x type spin",
    b"ucinewgame now please",
    b"\x00\x01\x02\xff\xfe binary", b"\xc3\x28 invalid utf8", b"\x1b[2J\x07",
    b"A" * 1_000_000,
    b"position startpos moves " + b"e2e4 " * 50_000,
    b"setoption name " + b"x" * 100_000 + b" value 1",
]


@test(budget=90)
def t_fuzz_garbage():
    """Unknown commands / garbage / huge lines are ignored: engine stays alive and correct."""
    e = start()
    for item in FUZZ_LINES:
        e.send(item, wait=10)
        e.ready(10, ctx=f" after {item[:60]!r}{'...' if len(item) > 60 else ''}")
    e.send("position startpos moves e2e4")
    _, b = P(None, ["e2e4"])
    s = go(e, "go depth 4", b, timeout=20)
    check_search(s, " (final sanity search after fuzz)")
    bms = [l for _, l in e.log if first(l) == "bestmove"]
    if len(bms) != 1:
        raise Fail(f"{len(bms)} bestmove lines; garbage must not trigger searches: {bms[:3]}")
    return f"{len(FUZZ_LINES)} garbage lines (incl. 1 MB line, 50k-token move list) ignored; final search ok"


FUZZ_GO = [
    "go depth -1", "go depth 0", "go depth 99999999999999999999", "go depth",
    "go movetime -5", "go movetime 0", "go movetime", "go movetime abc",
    "go nodes -1", "go nodes 0", "go nodes 99999999999999999999999",
    "go wtime -100 btime -100", "go wtime 0 btime 0", "go wtime abc btime def",
    "go wtime 999999999999999 btime 999999999999999 depth 2",
    "go movestogo 0 wtime 1000 btime 1000", "go movestogo -3 wtime 1000 btime 1000",
    "go wtime 500 btime 500 winc -1000 binc -1000",
    "go wtime 100 btime 100 winc 99999999999999999 binc 99999999999999999",
    "go infinite infinite", "go searchmoves", "go searchmoves zz99 e9e9", "go depth 3 garbage tokens",
]


@test(budget=150)
def t_fuzz_go_bad_numbers():
    """`go` with negative/huge/non-numeric values: no crash, <= 1 bestmove, legal if given."""
    e = start()
    _, b = P()
    items = FUZZ_GO[::3] if QUICK else FUZZ_GO
    nobm = []
    for g in items:
        e.send("position startpos")
        e.send(g)
        t, l, got = e.wait_for("bestmove", 1.5)
        lines = [x for _, x in got]
        if not t:
            e.send("stop")
            t, l, got = e.wait_for("bestmove", 1.5)
            lines += [x for _, x in got]
        lines += [x for _, x in e.collect(0.1)]
        lines += e.ready(3, ctx=f" after '{g}' (+stop)")
        bms = [x for x in lines if first(x) == "bestmove"]
        if len(bms) > 1:
            raise Fail(f"'{g}' produced {len(bms)} bestmoves")
        if bms:
            err = bestmove_error(b, bms[0])
            if err:
                raise Fail(f"'{g}': {err}")
        else:
            nobm.append(g)
    s = go(e, "go depth 3", b, timeout=10)
    check_search(s, " (sanity search after fuzz)")
    return f"{len(items)} malformed go commands survived" + (f"; ignored (no bestmove): {nobm}" if nobm else "")


MALFORMED_FENS = [  # (fen text, board field broken?)
    ("garbage", True),
    ("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP w KQkq - 0 1", True),
    ("rnbqkbnr/pppppppp/9/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", True),
    ("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNRR w KQkq - 0 1", True),
    ("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNX w KQkq - 0 1", True),
    ("8/8/8/8/8/8/8/8/8/8/8/8 w - - 0 1", True),
    ("////////// w", True),
    ("1" * 500, True),
    ("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR x KQkq - 0 1", False),
    ("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w XYZ - 0 1", False),
    ("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq z9 0 1", False),
    ("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - -5 abc", False),
]
ILLEGAL_FENS = [
    "8/8/8/8/8/8/8/8 w - - 0 1",                 # no kings
    "8/8/8/8/8/8/8/4K3 w - - 0 1",               # no black king
    "4k3/8/8/8/8/8/8/3KK3 w - - 0 1",            # two white kings
    "4k3/8/8/8/8/8/8/4R1K1 w - - 0 1",           # side not to move in check
    "P3k3/8/8/8/8/8/8/4K2p w - - 0 1",           # pawns on back ranks
    "4k3/8/8/8/8/8/8/4K3 w KQkq - 0 1",          # castling rights without rooks
    "4k3/8/8/8/8/8/8/4K3 w - e3 0 1",            # impossible ep square
    "QQQQQQQQ/QQQQQQQQ/8/8/8/8/k7/2K5 w - - 0 1",  # 16 queens, black stalemated/checked
]


def _fen_robustness(fens, check_prev):
    e = start()
    prev_cmd, prev_b = P(None, ["e2e4"])
    survived, kept, not_kept = 0, 0, []
    for fen, *rest in fens:
        e.send(prev_cmd)
        e.send("position fen " + fen)
        e.ready(5, ctx=f" after 'position fen {fen[:50]}'")
        e.send("go depth 3")
        t, l, got = e.wait_for("bestmove", 2.0)
        lines = [x for _, x in got]
        if not t:
            e.send("stop")
            t, l, got = e.wait_for("bestmove", 1.5)
            lines += [x for _, x in got]
        lines += e.ready(3, ctx=f" after go on 'position fen {fen[:50]}'")
        bms = [x for x in lines if first(x) == "bestmove"]
        if len(bms) > 1:
            raise Fail(f"{len(bms)} bestmoves after 'position fen {fen[:50]}' + go")
        survived += 1
        if check_prev and rest and rest[0]:
            if bms and bestmove_error(prev_b, bms[0]) is None:
                kept += 1
            else:
                not_kept.append((fen[:40], bms[0] if bms else "no bestmove"))
    return e, survived, kept, not_kept


@test(budget=90)
def t_fuzz_malformed_fen():
    """`position fen <malformed>` (+ `go`) never crashes the engine."""
    _, n, _, _ = _fen_robustness(MALFORMED_FENS, False)
    return f"{n} malformed FENs (each followed by go depth 3) survived"


@test(level="RECOMMENDED", budget=90)
def t_malformed_fen_keeps_previous_position():
    """A FEN with a broken board field is ignored: the previous position stays current."""
    _, _, kept, not_kept = _fen_robustness(MALFORMED_FENS, True)
    if not_kept:
        raise Fail(f"{len(not_kept)} broken FENs replaced the position, e.g. {not_kept[0]}")
    return f"{kept} broken FENs ignored (search still from previous position)"


@test(level="RECOMMENDED", budget=90)
def t_illegal_fen_no_crash():
    """Syntactically valid but illegal positions (no king, opponent in check...) + go: no crash."""
    _, n, _, _ = _fen_robustness([(f,) for f in ILLEGAL_FENS], False)
    return f"{n} illegal-position FENs (each followed by go depth 3) survived"


@test(level="RECOMMENDED")
def t_crlf_input():
    """Commands terminated by CRLF are understood."""
    e = start()
    e.send_raw(b"isready\r\n")
    t, _, _ = e.wait_for("readyok", 2)
    if not t:
        raise Fail("no readyok for 'isready\\r\\n'" + e.why())
    e.send_raw(b"position startpos moves e2e4\r\n")
    _, b = P(None, ["e2e4"])
    e.send_raw(b"go depth 3\r\n")
    t, l, got = e.wait_for("bestmove", 10)
    if not t:
        raise Fail("no bestmove for 'go depth 3\\r\\n'" + e.why())
    err = bestmove_error(b, l)
    if err:
        raise Fail("last move token with trailing CR not applied: " + err)
    return "CRLF commands ok"


@test(level="RECOMMENDED")
def t_whitespace_tolerance():
    """Arbitrary spaces/tabs between tokens are accepted (UCI: 'arbitrary white space')."""
    e = start()
    e.send("   isready   ")
    t, _, _ = e.wait_for("readyok", 2)
    if not t:
        raise Fail("no readyok for '   isready   '" + e.why())
    _, b = P(None, ["e2e4", "e7e5"])
    e.send("position   startpos    moves   e2e4\t e7e5   ")
    s = go(e, "go \t depth   3  ", b, timeout=10)
    check_search(s, " (position/go with extra whitespace)")
    return "extra whitespace and tabs tolerated"


# ============================ setoption ===================================
def _mpv_seen(e, cmd="position startpos", depth=5):
    e.send(cmd)
    e.ready()
    s = go(e, f"go depth {depth}", P()[1] if cmd == "position startpos" else None, timeout=30)
    return max([d.get("multipv", 1) for d in s.pvs()] or [0])


def _hashfull(name, value):
    e = start()
    if name:
        e.opt(name, value)
        e.ready(10)
    e.send(f"position fen {MID}")
    s = go(e, "go depth 11", None, timeout=60)
    e.kill()
    hf = [d["hashfull"] for d in s.infos if "hashfull" in d]
    return hf[-1] if hf else None


@test()
def t_setoption_case_insensitive():
    """`setoption` names are case-insensitive (observed via MultiPV, and Hash via hashfull)."""
    notes, observed = [], False
    e = start()
    e.opt("MultiPV", 2)
    if _mpv_seen(e) >= 2:
        observed = True
        for variant in ("multipv", "MULTIPV", "mUlTiPv"):
            e = start()
            e.opt(variant, 2)
            k = _mpv_seen(e)
            if k < 2:
                raise Fail(f"'setoption name {variant} value 2' ignored (max multipv {k}) "
                           "while 'MultiPV' works")
        notes.append("multipv/MULTIPV/mUlTiPv honoured")
    else:
        notes.append("MultiPV not observable (unsupported)")
    h_exact = _hashfull("Hash", 1)
    h_def = _hashfull(None, None)
    if h_exact is not None and h_def is not None and h_exact >= 2 * h_def + 50:
        observed = True
        h_low = _hashfull("hash", 1)
        if h_low is None or h_low < (h_exact + h_def) / 2:
            raise Fail(f"'setoption name hash value 1' ignored: hashfull {h_low} vs {h_exact} with "
                       f"'Hash' (default Hash gives {h_def})")
        notes.append(f"hash=1 honoured (hashfull {h_low} vs default {h_def})")
    else:
        notes.append(f"hashfull not discriminating (Hash 1: {h_exact}, default: {h_def})")
    if not observed:
        raise Skip("; ".join(notes))
    return "; ".join(notes)


def _sanity(e, ctx, gocmd="go depth 4", cmd=None, b=None):
    if cmd is None:
        cmd, b = P(MID)
    e.send(cmd)
    e.ready(10, ctx=ctx)
    s = go(e, gocmd, b, timeout=20)
    check_search(s, ctx)
    return s


@test(budget=90)
def t_option_out_of_range_clamped():
    """Out-of-range / extreme option values are clamped; engine keeps working."""
    e = start()
    notes = []
    for name, vals in (("Hash", (0, -5)), ("Threads", (0, -1)), ("MultiPV", (0, -3)),
                       ("Move Overhead", (-50,))):
        for v in vals:
            e.opt(name, v)
            _sanity(e, f" after setoption {name} {v}")
    # MultiPV 0 must behave as 1
    e.opt("MultiPV", 0)
    s = _sanity(e, " (MultiPV 0)", "go depth 5")
    k = max([d.get("multipv", 1) for d in s.pvs()] or [1])
    if k != 1:
        raise Fail(f"MultiPV 0 produced multipv {k} lines (should clamp to 1)")
    # MultiPV huge -> min(256, legal moves)
    e.opt("MultiPV", 100000)
    cmd, b = P()
    s = _sanity(e, " (MultiPV 100000)", "go depth 4", cmd, b)
    k = max([d.get("multipv", 1) for d in s.pvs()] or [1])
    if k > b.legal_moves.count():
        raise Fail(f"MultiPV 100000 on startpos produced multipv {k} > 20 legal moves")
    notes.append(f"MultiPV 100000 -> {k} lines")
    e.opt("MultiPV", 1)
    # Threads huge -> 256 (tiny search only)
    e.opt("Threads", 100000)
    _sanity(e, " after setoption Threads 100000", "go depth 2")
    e.opt("Threads", 1)
    # Move Overhead huge -> 5000: must still answer a clock search without flagging
    e.opt("Move Overhead", 999999)
    cmd, b = P(MID)
    e.send(cmd)
    e.ready()
    s = go(e, "go wtime 2000 btime 2000", b, timeout=5)
    check_search(s, " (Move Overhead 999999)")
    if s.elapsed_ms >= 2000:
        raise Fail(f"with Move Overhead 999999 engine used {s.elapsed_ms:.0f} ms of 2000")
    notes.append(f"Move Overhead 999999: moved in {s.elapsed_ms:.0f} ms of 2000")
    e.opt("Move Overhead", 10)
    # Hash huge -> 4096 MB; only when the machine can afford it
    avail = _mem_available_mb()
    if avail and avail > 6000:
        e.opt("Hash", 99999999)
        _sanity(e, " after setoption Hash 99999999", "go depth 3")
        notes.append("Hash 99999999 ok")
    else:
        notes.append(f"Hash>max not tried (MemAvailable {avail} MB)")
    return "low values (Hash/Threads/MultiPV 0 & negative, Move Overhead -50) ok; " + "; ".join(notes)


def _mem_available_mb():
    try:
        with open("/proc/meminfo") as f:
            for l in f:
                if l.startswith("MemAvailable:"):
                    return int(l.split()[1]) // 1024
    except OSError:
        pass
    return None


@test()
def t_hash_resize_then_search():
    """Hash resized between searches (1, 128, 16 MB): searches stay correct."""
    e = start()
    out = []
    for mb in (1, 128, 16):
        e.opt("Hash", mb)
        s = _sanity(e, f" after Hash {mb}", "go depth 9")
        hf = [d["hashfull"] for d in s.infos if "hashfull" in d]
        out.append(f"{mb}MB hashfull={hf[-1] if hf else '-'}")
    e.send("ucinewgame")
    _sanity(e, " after ucinewgame", "go depth 6")
    return ", ".join(out)


# ============================ ucinewgame ===================================
@test()
def t_ucinewgame_no_output():
    """`ucinewgame` produces no output (idle and after a search)."""
    e = start()
    for ctx in ("at start", "after a search"):
        if ctx != "at start":
            _sanity(e, "", "go depth 6")
        e.send("ucinewgame")
        lines = [l for _, l in e.collect(0.4)] + e.ready(10, ctx=" after ucinewgame")
        if lines:
            raise Fail(f"ucinewgame {ctx} printed {lines[:3]}")
    return "silent"


def _nodes_for(setup, cmd, depth):
    e = start()
    for c in setup:
        if c == "ucinewgame":
            e.send(c)
            e.ready(10)
        else:
            e.send(c[0])
            e.ready()
            go(e, f"go depth {depth}", c[1], timeout=60)
    e.send(cmd[0])
    e.ready()
    s = go(e, f"go depth {depth}", cmd[1], timeout=60)
    e.kill()
    return s.last_nodes(), s.bestmove


@test(budget=120)
def t_ucinewgame_clears_state():
    """After `ucinewgame` a search is identical to one in a fresh process (TT/history cleared)."""
    D = 9 if QUICK else 11
    X, Y = P(MID), P(KIWI)
    a = _nodes_for([], X, D)
    c = _nodes_for([], X, D)
    if a != c:
        raise Skip(f"engine not deterministic at depth {D} (fresh runs: {a} vs {c})")
    b = _nodes_for([Y, "ucinewgame"], X, D)
    b0 = _nodes_for([Y], X, D)
    if b != a:
        raise Fail(f"after search+ucinewgame: nodes/bestmove {b} != fresh process {a}")
    return f"nodes {a[0]} identical to fresh process" + (
        "" if b0 != a else " (note: without ucinewgame also identical -> not discriminating)")


# ============================ stop ===================================
@test(budget=150)
def t_stop_latency_and_single_bestmove():
    """30x go infinite/stop (1/3 with stop in the same write as go): bestmove < 50 ms, exactly one, legal."""
    n = 10 if QUICK else 30
    rng = random.Random(4242)
    positions = [P(), P(MID), P(KIWI)]
    e = start()
    lat, hangs, extra, early, illegal = [], [], [], [], []
    same = 0
    for i in range(n):
        cmd, b = positions[i % 3]
        e.send(cmd)
        try:
            e.ready(3)
        except Fail:
            hangs.append(i)
            e.kill()
            e = start()
            continue
        mode = i % 3
        if mode == 0:
            same += 1
            ts = e.send("go infinite", "stop")
            got_before = []
        else:
            e.send("go infinite")
            d = rng.uniform(0.001, 0.03) if mode == 1 else rng.uniform(0.05, 0.4)
            _, _, got_before = e.wait_for("bestmove", d)
            ts = e.send("stop")
        if any(first(l) == "bestmove" for _, l in got_before):
            early.append(i)
        t, l, got = e.wait_for("bestmove", 1.0)
        if not t and not any(first(x) == "bestmove" for _, x in got_before):
            hangs.append(i)
            e.kill()
            e = start()
            continue
        if t:
            lat.append((t - ts) * 1000)
            err = bestmove_error(b, l)
            if err:
                illegal.append(f"run {i}: {err}")
        try:
            no_second_bestmove(e, 0.1)
        except Fail:
            extra.append(i)
            e.kill()
            e = start()
    det = (f"{n} runs ({same} with stop in same write): " +
           (f"latency max {max(lat):.1f} ms, median {statistics.median(lat):.1f} ms" if lat else "no latency data"))
    probs = []
    if hangs:
        probs.append(f"{len(hangs)} runs never answered stop with bestmove (runs {hangs[:10]})")
    if early:
        probs.append(f"bestmove before stop in runs {early}")
    if extra:
        probs.append(f"second bestmove in runs {extra}")
    if illegal:
        probs.append(f"illegal bestmove: {illegal[0]}")
    slow = [x for x in lat if x >= 50]
    if slow:
        probs.append(f"{len(slow)} stops took >= 50 ms (max {max(slow):.1f})")
    if probs:
        raise Fail(det + "; " + "; ".join(probs))
    return det


@test()
def t_stop_when_idle_no_bestmove():
    """`stop` with no search running (fresh, and after a finished search) emits no bestmove."""
    e = start()
    e.send("stop")
    lines = [l for _, l in e.collect(0.3)] + e.ready(3)
    if any(first(l) == "bestmove" for l in lines):
        raise Fail("bestmove after 'stop' with no search ever started")
    cmd, b = P()
    e.send(cmd)
    s = go(e, "go depth 3", b, timeout=10)
    check_search(s)
    e.send("stop")
    lines = [l for _, l in e.collect(0.3)] + e.ready(3)
    if any(first(l) == "bestmove" for l in lines):
        raise Fail("second bestmove after 'stop' following a finished 'go depth 3'")
    return "no spurious bestmove"


@test(budget=90)
def t_go_infinite_never_early_bestmove():
    """`go infinite` emits no bestmove before `stop` even when the search finishes (mate/max depth/no moves)."""
    dur = 0.6 if QUICK else 2.0
    cases = [("mate-in-1", P(MATE1_W)), ("KQ vs K", P(KQK)), ("K vs K", P(KK)),
             ("stalemate-ish", P(STALEISH)), ("checkmated", P(CHECKMATED)),
             ("stalemated", P(STALEMATED))]
    bad = []
    for name, (cmd, b) in cases:
        e = start()
        e.send(cmd)
        e.ready()
        try:
            s = go(e, "go infinite", b, timeout=1.0, stop_after=dur)
        except Fail as ex:
            bad.append(f"{name}: {ex}")
            continue
        if s.early:
            bad.append(f"{name}: '{s.best}' {s.elapsed_ms:.0f} ms after go, before stop")
            e.send("stop")
            continue
        err = bestmove_error(b, s.best)
        if err:
            bad.append(f"{name}: {err}")
            continue
        try:
            no_second_bestmove(e)
        except Fail as ex:
            bad.append(f"{name}: {ex}")
        e.kill()
    if bad:
        raise Fail(f"{len(bad)}/{len(cases)} positions: " + "; ".join(bad))
    return f"{len(cases)} positions held bestmove for {dur:g}s until stop"


# ============================ go limits ===================================
@test()
def t_go_depth():
    """`go depth N`: reaches exactly depth N (no deeper pv lines), legal bestmove."""
    e = start()
    out = []
    for cmd, b in (P(), P(MID), P(KIWI)):
        for depth in ((1, 4, 7) if QUICK else (1, 5, 9)):
            e.send(cmd)
            s = go(e, f"go depth {depth}", b, timeout=60)
            check_search(s, f" (go depth {depth})")
            md = s.max_depth()
            if md != depth:
                raise Fail(f"'go depth {depth}' on {b.fen()}: deepest pv line depth {md}")
            no_second_bestmove(e, 0.05)
        out.append(depth)
    return "depth 1/5/9 respected on 3 positions" if not QUICK else "depth 1/4/7 respected on 3 positions"


@test()
def t_go_movetime():
    """`go movetime T`: bestmove within T + slack (reports overshoot)."""
    e = start()
    cmd, b = P(MID)
    out, bad = [], []
    for mt in ((100, 300) if QUICK else (100, 500, 1000)):
        e.send(cmd)
        e.ready()
        s = go(e, f"go movetime {mt}", b, timeout=mt / 1000 + 5)
        check_search(s, f" (movetime {mt})")
        over = s.elapsed_ms - mt
        out.append(f"{mt}->{s.elapsed_ms:.0f}ms({over:+.0f})")
        if over > ARGS.movetime_slack:
            bad.append(mt)
    det = ", ".join(out) + f" [slack {ARGS.movetime_slack} ms]"
    if bad:
        raise Fail("overshoot > slack: " + det)
    return det


@test()
def t_go_nodes():
    """`go nodes N`: search ends near N nodes (<= 1.1N + 2048 reported), legal bestmove."""
    e = start()
    cmd, b = P(MID)
    out = []
    for n in ((1000, 50000) if QUICK else (1000, 20000, 300000)):
        e.send(cmd)
        e.send("ucinewgame")
        e.ready()
        s = go(e, f"go nodes {n}", b, timeout=60)
        check_search(s, f" (nodes {n})")
        got = s.last_nodes()
        if got is None:
            raise Fail(f"'go nodes {n}': no info line with nodes, cannot verify")
        out.append(f"{n}->{got}")
        if got > n * 1.1 + 2048:
            raise Fail(f"'go nodes {n}' searched {got} nodes ({', '.join(out)})")
    return "reported nodes: " + ", ".join(out)


@test()
def t_go_combinations():
    """Combined limits: whichever limit hits first ends the search."""
    e = start()
    cmd, b = P(MID)
    sl = ARGS.movetime_slack
    cases = [
        ("go depth 4 movetime 10000", lambda s: s.max_depth() == 4 and s.elapsed_ms < 5000),
        ("go movetime 300 depth 99", lambda s: s.elapsed_ms <= 300 + sl),
        ("go nodes 20000 movetime 10000", lambda s: s.elapsed_ms < 5000 and (s.last_nodes() or 0) <= 20000 * 1.1 + 2048),
        ("go wtime 10000 btime 10000 depth 3", lambda s: (s.max_depth() or 0) <= 3 and s.elapsed_ms < 5000),
        ("go movetime 300 nodes 1000000000", lambda s: s.elapsed_ms <= 300 + sl),
        ("go depth 5 wtime 100000 btime 100000 winc 1000 binc 1000 movestogo 20", lambda s: (s.max_depth() or 0) <= 5),
    ]
    out = []
    for g, ok in cases:
        e.send(cmd)
        e.ready()
        s = go(e, g, b, timeout=15)
        check_search(s, f" ('{g}')")
        info = f"depth {s.max_depth()}, {s.elapsed_ms:.0f} ms, nodes {s.last_nodes()}"
        if not ok(s):
            raise Fail(f"'{g}': {info}")
        out.append(info)
    return f"{len(cases)} combinations ok"


@test(level="RECOMMENDED")
def t_go_searchmoves():
    """`go ... searchmoves m1 m2`: bestmove and pv roots restricted to the list."""
    e = start()
    cmd, b = P()
    allowed = {"a2a3", "h2h3"}
    e.send(cmd)
    s = go(e, "go depth 6 searchmoves a2a3 h2h3", b, timeout=30)
    check_search(s)
    roots = {d["pv"][0] for d in s.pvs() if d["pv"]}
    if s.bestmove not in allowed or not roots <= allowed:
        raise Fail(f"bestmove {s.bestmove}, pv roots {sorted(roots)}; allowed {sorted(allowed)}")
    return f"bestmove {s.bestmove} within searchmoves"


# ============================ clocks ===================================
CLOCK_POS = [P(MID), P(KIWI), P(), P(POS3), P(KIWI_B), P(None, NAJDORF)]


def _clock_run(cases, positions):
    """cases: (wtime, btime, winc, binc, movestogo). The side to move's clock is the limit."""
    e = start()
    worst, n = None, 0
    for (cmd, b) in positions:
        for wt, bt, wi, bi, mtg in cases:
            rem = wt if b.turn == chess.WHITE else bt
            g = f"go wtime {wt} btime {bt} winc {wi} binc {bi}" + (f" movestogo {mtg}" if mtg else "")
            e.send(cmd)
            e.ready()
            s = go(e, g, b, timeout=rem / 1000 + 5)
            check_search(s, f" ('{g}')")
            n += 1
            ratio = s.elapsed_ms / rem
            if worst is None or ratio > worst[0]:
                worst = (ratio, g, s.elapsed_ms, rem, b.turn)
            if s.elapsed_ms >= rem:
                raise Fail(f"flagged: '{g}' ({'white' if b.turn else 'black'} to move) used "
                           f"{s.elapsed_ms:.0f} ms of {rem} ms remaining")
    r, g, el, rem, _ = worst
    return f"{n} searches within clock; worst {el:.0f}/{rem} ms ({r:.0%}) on '{g}'"


@test(budget=90)
def t_clock_basic():
    """Clock search never exceeds the remaining time (no increment)."""
    cases = [(1000, 1000, 0, 0, 0), (3000, 3000, 0, 0, 0), (200, 200, 0, 0, 0)]
    return _clock_run(cases[::2] if QUICK else cases, CLOCK_POS[:3] if QUICK else CLOCK_POS)


@test(budget=120)
def t_clock_low_time_big_increment():
    """Low remaining time with a big increment: never spend more than the remaining time."""
    cases = [(300, 300, 2000, 2000, 0), (1000, 1000, 5000, 5000, 0), (200, 200, 3000, 3000, 0),
             (150, 150, 1000, 1000, 0), (600, 600, 1000, 1000, 0), (100, 100, 500, 500, 0)]
    return _clock_run(cases[:3] if QUICK else cases, CLOCK_POS[:3] if QUICK else CLOCK_POS)


@test(budget=90)
def t_clock_movestogo():
    """`movestogo` (incl. movestogo 1) never exceeds the remaining time."""
    cases = [(1000, 1000, 0, 0, 1), (500, 500, 200, 200, 1), (2000, 2000, 0, 0, 2),
             (300, 300, 0, 0, 5), (100, 100, 0, 0, 1)]
    return _clock_run(cases[::2] if QUICK else cases, CLOCK_POS[:2] if QUICK else CLOCK_POS[:4])


@test()
def t_clock_uses_side_to_move_clock():
    """The engine budgets from its own clock (btime when black is to move)."""
    out = []
    out.append(_clock_run([(300, 600000, 0, 10000, 0)], [P(MID), P()]))
    out.append(_clock_run([(600000, 300, 10000, 0, 0)], [P(KIWI_B), P(None, ["e2e4"])]))
    return " | ".join(out)


# ============================ info lines ===================================
def _corpus(e):
    """Searches over a varied set of positions -> list of Search."""
    depth = 7 if QUICK else 9
    cases = [P(), P(MID), P(KIWI), P(None, NAJDORF), P(EP_FEN), P(MATE2_W), P(POS4)]
    out = []
    for cmd, b in cases:
        e.send(cmd)
        e.ready()
        out.append(go(e, f"go depth {depth}", b, timeout=60))
    e.send(P(MID)[0])
    e.ready()
    out.append(go(e, "go infinite", P(MID)[1], timeout=2, stop_after=0.5 if QUICK else 1.0))
    return out


@test()
def t_info_grammar():
    """Every info line parses; pv lines carry depth, score cp|mate, nodes, time, non-empty pv."""
    e = start()
    nlines = 0
    for s in _corpus(e):
        if s.errors:
            l, err = s.errors[0]
            raise Fail(f"{err}: {l[:160]!r}")
        if not s.pvs():
            raise Fail(f"no pv info lines for '{s.cmd}' on {s.board.fen()}")
        for d in s.infos:
            nlines += 1
            errs = info_value_errors(d)
            if "pv" in d:
                errs += [f"missing '{k}'" for k in ("depth", "score", "nodes", "time") if k not in d]
            if errs:
                raise Fail(f"{errs[0]}: {d['_line'][:160]!r}")
    return f"{nlines} info lines ok"


@test()
def t_info_full_fields():
    """pv lines carry the full contract field set: seldepth, nps, hashfull (and depth/score/nodes/time)."""
    e = start()
    miss = collections.Counter()
    total = 0
    for s in _corpus(e):
        for d in s.pvs():
            total += 1
            for k in ("depth", "seldepth", "score", "nodes", "nps", "hashfull", "time"):
                if k not in d:
                    miss[k] += 1
    if miss:
        raise Fail(f"of {total} pv lines, missing: " + ", ".join(f"{k} x{v}" for k, v in miss.items()))
    return f"{total} pv lines complete"


@test()
def t_info_multipv_field_default():
    """With default MultiPV every pv line carries `multipv 1`."""
    e = start()
    total, miss, other = 0, 0, set()
    for s in _corpus(e):
        for d in s.pvs():
            total += 1
            if "multipv" not in d:
                miss += 1
            elif d["multipv"] != 1:
                other.add(d["multipv"])
    if miss or other:
        raise Fail(f"{miss}/{total} pv lines without multipv" + (f"; values {sorted(other)}" if other else ""))
    return f"{total} pv lines with multipv 1"


@test()
def t_info_every_iteration():
    """`go depth N` emits an exact (non-bound) pv line for every depth 1..N."""
    e = start()
    N = 7 if QUICK else 10
    for cmd, b in (P(), P(MID), P(KIWI)):
        e.send(cmd)
        e.ready()
        s = go(e, f"go depth {N}", b, timeout=60)
        have = {d.get("depth") for d in s.exact_pvs()}
        missing = [d for d in range(1, N + 1) if d not in have]
        if missing:
            raise Fail(f"no exact pv line for depth(s) {missing} on {b.fen()}")
    return f"depth 1..{N} reported on 3 positions"


@test()
def t_info_nodes_monotone():
    """`nodes` never decreases across the info lines of one search."""
    e = start()
    n = 0
    for s in _corpus(e):
        ns = [(d["nodes"], d["_line"]) for d in s.infos if "nodes" in d]
        for (a, la), (b2, lb) in zip(ns, ns[1:]):
            if b2 < a:
                raise Fail(f"nodes decreased {a} -> {b2}: {lb[:120]!r}")
        n += len(ns)
    return f"{n} node counts non-decreasing"


@test()
def t_info_time_consistent():
    """`time` is ms since go: non-decreasing and <= wall time to bestmove."""
    e = start()
    worst = 0
    searches = _corpus(e)
    cmd, b = P(MID)
    e.send(cmd)
    e.ready()
    searches.append(go(e, "go movetime 1000", b, timeout=6))
    for s in searches:
        ts = [d["time"] for d in s.infos if "time" in d]
        for a, c in zip(ts, ts[1:]):
            if c < a:
                raise Fail(f"time decreased {a} -> {c} in '{s.cmd}'")
        if ts and ts[-1] > s.elapsed_ms + 100:
            raise Fail(f"time {ts[-1]} > wall-clock {s.elapsed_ms:.0f} ms since go ('{s.cmd}')")
        if ts:
            worst = max(worst, ts[-1] - s.elapsed_ms)
    last = [d["time"] for d in searches[-1].infos if "time" in d]
    # Units sanity only: an engine may legitimately finish its last full iteration early
    # (baseline: 181 ms), so only flag values that look like seconds, not ms.
    if not last or last[-1] < 20:
        raise Fail(f"after 'go movetime 1000' the last info time is {last[-1] if last else None} (units?)")
    return f"monotone; last 'time' of movetime 1000 search = {last[-1]} ms"


@test()
def t_pv_legal():
    """Every pv (every line) is fully legal from the searched position (startpos+moves, FEN castling/ep/promo)."""
    e = start()
    depth = 6 if QUICK else 9
    cases = [P(), P(None, NAJDORF), P(None, ITALIAN_CASTLED), P(None, EP_VIA_MOVES), P(KIWI),
             P(EP_FEN), P(PROMO_W), P(PROMO_B), P(CASTLE_B), P(POS3), P(POS4), P(POS5), P(KIWI_B)]
    n = 0
    for cmd, b in cases:
        e.send(cmd)
        e.ready()
        s = go(e, f"go depth {depth}", b, timeout=60)
        if not s.pvs():
            raise Fail(f"no pv lines for {cmd}")
        for d in s.pvs():
            err = pv_error(b, d["pv"])
            if err:
                raise Fail(f"{err} after '{cmd}' [{d['_line'][:140]}]")
            n += 1
    return f"{n} pv lines legal over {len(cases)} positions"


@test()
def t_bestmove_legal():
    """bestmove (and ponder) is legal long-algebraic from the searched position."""
    e = start()
    cases = [P(), P(None, NAJDORF), P(None, ITALIAN_CASTLED), P(None, EP_VIA_MOVES), P(KIWI),
             P(EP_FEN), P(PROMO_W), P(PROMO_B), P(CASTLE_B), P(POS3), P(POS4), P(POS5), P(KIWI_B)]
    for cmd, b in cases:
        for g in ("go depth 6", "go movetime 150"):
            e.send(cmd)
            e.ready()
            s = go(e, g, b, timeout=30)
            err = bestmove_error(b, s.best)
            if err:
                raise Fail(f"{err} after '{cmd}' / '{g}'")
    return f"{2 * len(cases)} bestmoves legal"


@test(level="RECOMMENDED")
def t_bestmove_matches_pv():
    """bestmove equals the first move of the last multipv-1 pv."""
    e = start()
    bad = []
    for s in _corpus(e)[:-1]:
        f = s.final()
        if f and f.get("pv") and f["pv"][0] != s.bestmove:
            bad.append(f"{s.board.fen()}: bestmove {s.bestmove} vs pv {f['pv'][0]}")
    if bad:
        raise Fail("; ".join(bad[:2]))
    return "consistent"


# ============================ scores ===================================
def _final_score(e, fen, depth=10, moves=()):
    cmd, b = P(fen, moves)
    e.send(cmd)
    e.ready()
    s = go(e, f"go depth {depth}", b, timeout=60)
    check_search(s)
    f = s.final()
    if not f or "score" not in f:
        raise Fail(f"no score reported for {fen}")
    return s, f


@test()
def t_score_side_to_move_pov():
    """`score` is from the side to move's point of view (both colours)."""
    e = start()
    out = []
    for fen, sign in POV_POS:
        _, f = _final_score(e, fen, 8)
        k = score_key(f)
        ok = (k >= 300) if sign > 0 else (k <= -300)
        out.append(f"{'w' if ' w ' in fen else 'b'}{'+' if sign > 0 else '-'}:{fmt_score(f)}")
        if not ok:
            raise Fail(f"{fen}: side to move {'winning' if sign > 0 else 'losing'} but score {fmt_score(f)}")
    return ", ".join(out)


@test()
def t_mate_in_1_score():
    """Mate-in-1 for the side to move -> `score mate 1` and a mating bestmove (white and black)."""
    e = start()
    for fen in (MATE1_W, MATE1_B):
        s, f = _final_score(e, fen)
        b = chess.Board(fen)
        b.push_uci(s.bestmove)
        if not b.is_checkmate():
            raise Fail(f"{fen}: bestmove {s.bestmove} does not mate")
        if f["score"] != ("mate", 1):
            raise Fail(f"{fen}: final score {fmt_score(f)}, want mate 1")
    return "mate 1 (w and b), mating bestmove"


@test()
def t_mate_in_2_score():
    """Mate-in-2 for the side to move -> `score mate 2` (units are moves, not plies)."""
    e = start()
    for fen in (MATE2_W, MATE2_B):
        s, f = _final_score(e, fen)
        b = chess.Board(fen)
        b.push_uci(s.bestmove)
        if not _all_replies_mated(b, 1):
            raise Fail(f"{fen}: bestmove {s.bestmove} does not keep mate in 2")
        if f["score"] != ("mate", 2):
            raise Fail(f"{fen}: final score {fmt_score(f)}, want mate 2")
    return "mate 2 (w and b)"


@test()
def t_being_mated_score():
    """Side to move gets mated -> negative mate score (`mate -1`, `mate -2`)."""
    e = start()
    out = []
    for fen, want in ((MATED1, -1), (MATED2, -2)):
        _, f = _final_score(e, fen)
        out.append(fmt_score(f))
        if f["score"] != ("mate", want):
            raise Fail(f"{fen}: final score {fmt_score(f)}, want mate {want}")
    return ", ".join(out)


def _no_moves(fen, moves=()):
    cmd, b = P(fen, moves)
    e = start()
    res = []
    for g in ("go depth 5", "go movetime 200", "go wtime 1000 btime 1000 winc 0 binc 0", "go nodes 1000"):
        e.send(cmd)
        e.ready()
        s = go(e, g, b, timeout=5)
        if s.best.split() != ["bestmove", "0000"]:
            raise Fail(f"'{g}' -> {s.best!r}, want 'bestmove 0000'")
        zero = [d for d in s.infos if d.get("depth") == 0 and d.get("score") in (("mate", 0), ("cp", 0))]
        if not zero:
            shown = [d["_line"] for d in s.infos][:2]
            raise Fail(f"'{g}': no 'info depth 0 score mate 0|cp 0' before bestmove 0000 (got {shown})")
        withpv = [d["_line"] for d in s.infos if "pv" in d]
        if withpv:
            raise Fail(f"'{g}': pv info lines in a position without legal moves: {withpv[0]!r}")
        no_second_bestmove(e, 0.05, f" after '{g}'")
        res.append(zero[0]["score"])
    return res


@test()
def t_no_legal_moves_checkmated():
    """Checkmated side to move: `info depth 0 score mate 0|cp 0` then `bestmove 0000` (depth/movetime/clock/nodes)."""
    r1 = _no_moves(CHECKMATED)
    r2 = _no_moves(None, FOOLS_MOVES)
    return f"FEN and startpos+moves ok (scores {sorted(set(r1 + r2))})"


@test()
def t_no_legal_moves_stalemated():
    """Stalemated side to move: `info depth 0 score cp 0|mate 0` then `bestmove 0000`."""
    r = _no_moves(STALEMATED)
    return f"ok (scores {sorted(set(r))})"


@test(level="RECOMMENDED")
def t_no_legal_moves_score_semantics():
    """Depth-0 score is `mate 0` when checkmated and `cp 0` when stalemated."""
    out = []
    for fen, want in ((CHECKMATED, ("mate", 0)), (STALEMATED, ("cp", 0))):
        cmd, b = P(fen)
        e = start()
        e.send(cmd)
        s = go(e, "go depth 3", b, timeout=5)
        z = [d for d in s.infos if d.get("depth") == 0 and "score" in d]
        if not z or z[0]["score"] != want:
            raise Fail(f"{fen}: depth-0 score {z[0]['score'] if z else None}, want {want}")
        out.append(f"{want[0]} {want[1]}")
        e.kill()
    return " / ".join(out)


# ============================ MultiPV ===================================
def _mpv_search(e, n, cmd, b, depth):
    e.opt("MultiPV", n)
    e.send(cmd)
    e.ready()
    s = go(e, f"go depth {depth}", b, timeout=60)
    check_search(s, f" (MultiPV {n})")
    return s


def _blocks(s):
    blocks, cur = [], None
    for d in s.exact_pvs():
        k = d.get("multipv")
        if k is None:
            raise Fail(f"pv line without multipv: {d['_line'][:120]!r}")
        if k == 1:
            cur = [d]
            blocks.append(cur)
        elif cur is None:
            raise Fail(f"multipv {k} line before any multipv 1 line")
        else:
            cur.append(d)
    return blocks


def _check_blocks(s, n):
    blocks = _blocks(s)
    if not blocks:
        raise Fail("no pv lines")
    for blk in blocks:
        ks = [d["multipv"] for d in blk]
        if ks != list(range(1, n + 1)):
            raise Fail(f"block with multipv sequence {ks}, want 1..{n} (depth {blk[0].get('depth')})")
        sc = [score_key(d) for d in blk]
        if any(b2 > a for a, b2 in zip(sc, sc[1:])):
            raise Fail(f"scores not best-first at depth {blk[0].get('depth')}: {[fmt_score(d) for d in blk]}")
        firsts = [d["pv"][0] for d in blk]
        if len(set(firsts)) != len(firsts):
            raise Fail(f"duplicate first moves at depth {blk[0].get('depth')}: {firsts}")
    return blocks


@test()
def t_multipv_3():
    """MultiPV 3: each depth emits multipv 1..3 in order, scores non-increasing, distinct first moves."""
    e = start()
    out = []
    for cmd, b in (P(MID), P(KIWI)):
        s = _mpv_search(e, 3, cmd, b, 7 if QUICK else 9)
        ks = {d.get("multipv") for d in s.pvs()}
        if not ks - {None, 1}:
            raise Fail(f"MultiPV 3 ignored: only multipv {sorted(k for k in ks if k)} lines" if ks != {None}
                       else "MultiPV 3 ignored: pv lines have no multipv field")
        blocks = _check_blocks(s, 3)
        depths = sorted({blk[0].get("depth") for blk in blocks})
        out.append(f"{len(blocks)} blocks, depths {depths[0]}..{depths[-1]}")
    return "; ".join(out)


@test()
def t_multipv_exceeds_legal_moves():
    """MultiPV > legal moves -> effective MultiPV = number of legal moves."""
    e = start()
    cmd, b = P(FEW_MOVES)
    n = b.legal_moves.count()
    s = _mpv_search(e, 10, cmd, b, 6)
    ks = [d.get("multipv") for d in s.pvs()]
    if max([k or 1 for k in ks]) < n:
        raise Fail(f"MultiPV 10 with {n} legal moves: max multipv {max([k or 1 for k in ks])}")
    if max(k or 1 for k in ks) > n:
        raise Fail(f"multipv {max(ks)} > {n} legal moves")
    _check_blocks(s, n)
    return f"{n} lines per depth"


@test()
def t_multipv_back_to_1():
    """MultiPV 3 then back to 1: only `multipv 1` lines afterwards."""
    e = start()
    cmd, b = P(MID)
    _mpv_search(e, 3, cmd, b, 6)
    s = _mpv_search(e, 1, cmd, b, 6)
    ks = [d.get("multipv") for d in s.exact_pvs()]
    if None in ks:
        raise Fail("pv lines without `multipv 1` after MultiPV back to 1")
    if set(ks) != {1}:
        raise Fail(f"multipv values {sorted(set(ks))} after MultiPV back to 1")
    _check_blocks(s, 1)
    return f"{len(ks)} lines, all multipv 1"


# ============================ position command ===================================
def _fen_from_d(e):
    e.send("d")
    lines = e.ready(5)
    rx = re.compile(r"([pnbrqkPNBRQK1-8]+/){7}[pnbrqkPNBRQK1-8]+ [wb] (-|[KQkqA-Ha-h]+) (-|[a-h][36]) \d+ \d+")
    for l in lines:
        m = rx.search(l)
        if m:
            return m.group(0), lines
    return None, lines


def _fen_matches(got, b):
    variants = {b.fen(en_passant=x) for x in ("legal", "fen", "xfen")}
    return got in variants


@test()
def t_position_illegal_move_keeps_prefix():
    """Illegal move in `position ... moves`: stop applying, keep position reached so far."""
    e = start()
    out = []
    for fen, prefix, bad, cont in ILLEGAL_MOVE_CASES:
        cmd = (f"position fen {fen}" if fen else "position startpos") + " moves " + " ".join(prefix + [bad] + cont)
        _, b = P(fen, prefix)
        e.send(cmd)
        e.ready(5, ctx=f" after '{cmd}'")
        s = go(e, "go depth 6", b, timeout=30)
        try:
            check_search(s)
        except Fail as ex:
            raise Fail(f"'{cmd}': search not from the prefix position ({ex})")
        dfen, _ = _fen_from_d(e)
        if dfen is not None and not _fen_matches(dfen, b):
            raise Fail(f"'{cmd}': d shows {dfen}, want {b.fen()}")
        out.append(bad)
    return f"{len(out)} cases ({', '.join(out)}) keep the prefix position"


@test()
def t_position_illegal_move_info_string():
    """Illegal move in `position ... moves` is reported with an `info string` line."""
    e = start()
    missing = []
    for fen, prefix, bad, cont in ILLEGAL_MOVE_CASES:
        cmd = (f"position fen {fen}" if fen else "position startpos") + " moves " + " ".join(prefix + [bad] + cont)
        e.send(cmd)
        lines = e.ready(5)
        if not any(l.startswith("info string") for l in lines):
            missing.append(bad)
    if missing:
        raise Fail(f"no 'info string' for illegal move(s) {missing}")
    return f"{len(ILLEGAL_MOVE_CASES)} illegal moves reported"


_GAME_CACHE = {}


def long_game(nplies, seed=20261212):
    """A legal, unfinished random game of exactly nplies (no threefold, 50-move kept < 50)."""
    key = (nplies, seed)
    if key in _GAME_CACHE:
        return _GAME_CACHE[key]
    rng = random.Random(seed)
    for attempt in range(50):
        b = chess.Board()
        seen = collections.Counter([b._transposition_key()])
        moves = []
        while len(moves) < nplies:
            legal = list(b.legal_moves)
            pawn = [m for m in legal if b.piece_type_at(m.from_square) == chess.PAWN
                    and not b.is_capture(m) and not m.promotion]
            quiet = [m for m in legal if b.piece_type_at(m.from_square) != chess.PAWN and not b.is_capture(m)]
            if b.halfmove_clock >= 70 and pawn:
                pools = [pawn, legal]
            elif b.halfmove_clock >= 90:
                pools = [[m for m in legal if b.is_capture(m)] or legal, legal]
            else:
                pools = [quiet, legal]
            pick = None
            for pool in pools:
                cand = pool[:]
                rng.shuffle(cand)
                for m in cand:
                    b.push(m)
                    k = b._transposition_key()
                    over = (seen[k] >= 1 or b.is_checkmate() or b.is_stalemate()
                            or b.is_insufficient_material() or b.halfmove_clock >= 99)
                    b.pop()
                    if not over:
                        pick = m
                        break
                if pick:
                    break
            if not pick:
                break
            b.push(pick)
            seen[b._transposition_key()] += 1
            moves.append(pick.uci())
        if len(moves) == nplies:
            _GAME_CACHE[key] = (moves, b)
            return moves, b
        seed += 1
        rng = random.Random(seed)
    raise RuntimeError("could not generate long game")


def _long_game_test(n):
    moves, final = long_game(n)
    e = start()
    cmd = "position startpos moves " + " ".join(moves)
    e.send(cmd, wait=5)
    e.ready(10, ctx=f" after a {n}-ply move list")
    s = go(e, "go depth 5", final, timeout=30)
    try:
        check_search(s)
    except Fail as ex:
        raise Fail(f"{n}-ply game not fully applied or bad search: {ex}")
    dfen, _ = _fen_from_d(e)
    note = ""
    if dfen is not None:
        if not _fen_matches(dfen, final):
            raise Fail(f"d shows {dfen}, want {final.fen()}")
        note = ", d FEN matches"
    e.ready(5)
    return f"{n} plies ({len(cmd)} bytes) applied, legal search from final position{note}"


for _n, _q in ((300, True), (600, True), (1100, False)):
    def _f(n=_n):
        return _long_game_test(n)
    _f.__doc__ = f"`position startpos moves` with a {_n}-ply legal game: no crash, search from the final position."
    add_test(f"position_long_game_{_n}", _f, quick=_q)


# ============================ Durga tooling commands ===================================
BENCH_RE = re.compile(r"^(\d+) nodes (\d+) nps$")


def _bench(timeout):
    e = start()
    e.send("bench", "isready")
    t, l, got = e.wait_for(lambda x: first(x) == "readyok" or BENCH_RE.match(x.strip()), timeout)
    if not t:
        raise Fail(f"no bench result / readyok within {timeout}s{e.why()}")
    lines = [x for _, x in got]
    if first(l) == "readyok":
        before = lines[:-1]
        if before and BENCH_RE.match(before[-1].strip()):
            return int(BENCH_RE.match(before[-1].strip()).group(1)), before[-1]
        # maybe asynchronous: wait for the result line
        t2, l2, got2 = e.wait_for(lambda x: BENCH_RE.match(x.strip()), timeout)
        if not t2:
            tail = before[-1] if before else "(no output)"
            raise Fail(f"last bench line {tail!r} does not match '<nodes> nodes <nps> nps'")
        l = l2
        after = [x for _, x in e.collect(0.5)]
    else:
        after = [x for x in e.ready(timeout)]
    if after:
        raise Fail(f"output after the '<nodes> nodes <nps> nps' line: {after[:2]}")
    return int(BENCH_RE.match(l.strip()).group(1)), l.strip()


@test(durga=True, budget=150)
def t_bench_format():
    """`bench`: last line is `<nodes> nodes <nps> nps`."""
    n, line = _bench(120)
    return repr(line)


@test(durga=True, budget=280, quick=False)
def t_bench_deterministic():
    """Two `bench` runs (separate processes) report the same node count."""
    a, la = _bench(120)
    b, lb = _bench(120)
    if a != b:
        raise Fail(f"{a} vs {b} nodes")
    return f"{a} nodes both runs"


@test(durga=True, budget=120)
def t_perft_counts():
    """`perft N` after `position` prints the correct node count (startpos d4, kiwipete d3, ...)."""
    e = start()
    out = []
    cases = PERFT_CASES[:2] if QUICK else PERFT_CASES
    for fen, moves, d, want in cases:
        cmd, _ = P(fen, moves)
        e.send(cmd)
        e.send(f"perft {d}")
        e.send("isready")
        t, _, got = e.wait_for(lambda x: first(x) == "readyok" or str(want) in re.findall(r"\d+", x), 60)
        lines = [x for _, x in got]
        found = any(str(want) in re.findall(r"\d+", x) for x in lines)
        if not found and t:
            t2, _, got2 = e.wait_for(lambda x: str(want) in re.findall(r"\d+", x), 30)
            found = bool(t2)
            lines += [x for _, x in got2]
        if not found:
            shown = [x for x in lines if first(x) != "readyok"][-3:]
            raise Fail(f"'{cmd}' perft {d}: expected {want}, output {shown or '(none)'}{e.why()}")
        e.ready(30)
        out.append(f"{want}")
    return "perft ok: " + ", ".join(out)


@test(durga=True)
def t_d_command():
    """`d` prints the board and the FEN of the current position."""
    e = start()
    for fen, moves in ((None, ["e2e4", "e7e5", "g1f3"]), (KIWI, ["e1g1", "h3g2"]), (None, EP_VIA_MOVES)):
        cmd, b = P(fen, moves)
        e.send(cmd)
        e.ready()
        got, lines = _fen_from_d(e)
        if got is None:
            raise Fail(f"no FEN in 'd' output after '{cmd}': {lines[:3]}{e.why()}")
        if not _fen_matches(got, b):
            raise Fail(f"'d' FEN {got!r}, want {b.fen()!r}")
        if len([l for l in lines if l.strip()]) < 9:
            raise Fail(f"'d' printed only {len(lines)} lines (board missing?)")
    return "board + FEN correct (3 positions)"


@test(durga=True)
def t_eval_command():
    """`eval` prints the static evaluation (a number) of the current position."""
    e = start()
    out = []
    for fen in (None, KIWI, "4k3/8/8/8/8/8/8/Q3K3 w - - 0 1"):
        cmd, _ = P(fen)
        e.send(cmd)
        e.send("eval")
        lines = e.ready(5)
        nums = [l for l in lines if re.search(r"[-+]?\d+(\.\d+)?", l)]
        if not nums:
            raise Fail(f"no numeric eval output after '{cmd}': {lines[:3]}{e.why()}")
        out.append(nums[-1].strip()[:40])
    return " | ".join(out)


# ============================ threads ===================================
@test(budget=60)
def t_threads_4_search_and_stop():
    """Threads=4: legal bestmove, monotone nodes, prompt stop (incl. immediate), single bestmove."""
    e = start()
    e.opt("Threads", 4)
    e.ready(10)
    cmd, b = P(MID)
    lat = []
    for i, delay in enumerate((0.7, 0, 0.02, 0.15)):
        e.send(cmd)
        e.ready()
        if delay == 0:
            ts = e.send("go infinite", "stop")
            t, l, got = e.wait_for("bestmove", 1.0)
            if not t:
                raise Fail(f"no bestmove 1 s after go infinite+stop (same write) with 4 threads{e.why()}")
        else:
            e.send("go infinite")
            _, _, got0 = e.wait_for("bestmove", delay)
            if any(first(x) == "bestmove" for _, x in got0):
                raise Fail("bestmove before stop with 4 threads")
            ts = e.send("stop")
            t, l, got = e.wait_for("bestmove", 1.0)
            if not t:
                raise Fail(f"no bestmove 1 s after stop ({delay}s into search) with 4 threads{e.why()}")
        lat.append((t - ts) * 1000)
        err = bestmove_error(b, l)
        if err:
            raise Fail(err + " (4 threads)")
        no_second_bestmove(e, 0.1, " (4 threads)")
    e.send(cmd)
    e.ready()
    s = go(e, "go depth 10", b, timeout=60)
    check_search(s, " (4 threads, depth 10)")
    ns = [d["nodes"] for d in s.infos if "nodes" in d]
    if any(y < x for x, y in zip(ns, ns[1:])):
        raise Fail("nodes decreased across info lines with 4 threads")
    slow = [x for x in lat if x >= 50]
    if slow:
        raise Fail(f"stop latency with 4 threads: {', '.join(f'{x:.1f}' for x in lat)} ms")
    return f"stop latency {', '.join(f'{x:.1f}' for x in lat)} ms; depth 10 ok"


@test(level="RECOMMENDED", quick=False, budget=30)
def t_threads_nodes_total():
    """`nodes` is the total over threads: 4 threads report clearly more nodes than 1 in the same time."""
    cmd, b = P(MID)
    res = {}
    for th in (1, 4):
        e = start()
        e.opt("Threads", th)
        e.ready(10)
        e.send(cmd)
        e.ready()
        s = go(e, "go movetime 1000", b, timeout=6)
        res[th] = s.last_nodes() or 0
        e.kill()
    ratio = res[4] / max(1, res[1])
    load = os.getloadavg()[0]
    det = f"1 thread {res[1]} nodes, 4 threads {res[4]} nodes (x{ratio:.2f}; loadavg {load:.1f}, {os.cpu_count()} cpus)"
    if ratio < 1.5:
        raise Fail(det)
    return det


# ============================ history awareness ===================================
@test(level="RECOMMENDED")
def t_repetition_threefold_awareness():
    """Game history is used: a losing side that can complete a threefold repetition scores ~0 and plays it."""
    cmd, b = P(None, REP_MOVES)
    mt = 500 if QUICK else 1500
    e = start()
    e.send(f"position fen {b.fen()}")
    e.ready()
    ctrl = go(e, f"go movetime {mt}", b, timeout=mt / 1000 + 5)
    cf = ctrl.final()
    e.send("ucinewgame")
    e.send(cmd)
    e.ready()
    s = go(e, f"go movetime {mt}", b, timeout=mt / 1000 + 5)
    check_search(s)
    f = s.final()
    ok = s.bestmove == REP_DRAW_MOVE and f and f.get("score", ("x", 0))[0] == "cp" and abs(f["score"][1]) <= 50
    if ok:
        return f"plays {REP_DRAW_MOVE} with {fmt_score(f)} (without history: {fmt_score(cf)} {ctrl.bestmove})"
    if not cf or score_key(cf) > -200:
        raise Skip(f"not discriminating: without history the engine already scores {fmt_score(cf)}")
    raise Fail(f"with history: bestmove {s.bestmove} {fmt_score(f)}; want {REP_DRAW_MOVE} with |cp| <= 50 "
               f"(threefold claimable after it; without history {fmt_score(cf)})")


@test(level="RECOMMENDED")
def t_fifty_move_awareness():
    """Halfmove clock 99, losing side to move: every move draws by the 50-move rule -> score ~0."""
    e = start()
    ctrl_fen = FIFTY_FEN.replace(" 99 120", " 0 120")
    _, cf = _final_score(e, ctrl_fen, 10)
    e.send("ucinewgame")
    _, f = _final_score(e, FIFTY_FEN, 10)
    if f["score"][0] == "cp" and abs(f["score"][1]) <= 50:
        return f"{fmt_score(f)} at halfmove 99 (halfmove 0: {fmt_score(cf)})"
    if score_key(cf) > -200:
        raise Skip(f"not discriminating: at halfmove 0 the engine scores {fmt_score(cf)}")
    raise Fail(f"halfmove 99: {fmt_score(f)} (want |cp| <= 50; halfmove 0 gives {fmt_score(cf)})")


# ============================ output format ===================================
@test()
def t_output_line_endings():
    """Output lines are `\\n`-terminated (no `\\r`, no unterminated tail)."""
    e = start()
    _sanity(e, "", "go depth 6")
    e.send("quit")
    try:
        e.p.wait(timeout=1.5)
    except subprocess.TimeoutExpired:
        pass
    time.sleep(0.1)
    if e.cr_seen:
        raise Fail("'\\r' found in output lines")
    if e.unterminated:
        raise Fail(f"output ends without newline: {e.unterminated[:60]!r}")
    return f"{len(e.log)} lines, LF only"


# --------------------------------------------------------------------------
# runner
# --------------------------------------------------------------------------
def run_one(t):
    with LIVE_LOCK:
        LIVE.clear()
    box = {}

    def target():
        try:
            box["r"] = ("PASS", t["fn"]() or "")
        except Fail as ex:
            box["r"] = ("FAIL", str(ex))
        except Skip as ex:
            box["r"] = ("SKIP", str(ex))
        except Exception as ex:  # a bug in the test or an engine-induced pipe error
            box["r"] = ("FAIL", f"exception {type(ex).__name__}: {ex}")
    th = threading.Thread(target=target, daemon=True)
    t0 = time.monotonic()
    th.start()
    th.join(t["budget"])
    if th.is_alive():
        box["r"] = ("FAIL", f"test exceeded its {t['budget']} s budget (engine hang?)")
    with LIVE_LOCK:
        engines = LIVE[:]
    tails = []
    for e in engines:
        tails.append(e.log[-8:])
        e.kill()
    th.join(3)
    status, detail = box["r"]
    return status, detail, time.monotonic() - t0, tails


def main():
    global ENGINE, ARGS, QUICK
    ap = argparse.ArgumentParser(description="UCI conformance suite (docs/UCI_CONTRACT.md)")
    ap.add_argument("engine", nargs="?")
    ap.add_argument("--only", default="")
    ap.add_argument("--json")
    ap.add_argument("--quick", action="store_true")
    ap.add_argument("--expect-name", default="Durga")
    ap.add_argument("--external", action="store_true")
    ap.add_argument("--movetime-slack", type=int, default=50)
    ap.add_argument("--list", action="store_true")
    ap.add_argument("-v", "--verbose", action="store_true")
    ARGS = ap.parse_args()
    QUICK = ARGS.quick
    if ARGS.list:
        for t in TESTS:
            print(f"{t['name']:40s} {t['level'][:3]}{' durga' if t['durga'] else ''}"
                  f"{'' if t['quick'] else ' (full only)'}  {t['doc']}")
        return 0
    if not ARGS.engine:
        ap.error("engine binary required")
    ENGINE = os.path.abspath(ARGS.engine)
    if not (os.path.isfile(ENGINE) and os.access(ENGINE, os.X_OK)):
        sys.exit(f"not an executable: {ENGINE}")
    selfcheck()

    pats = [p.strip() for p in ARGS.only.split(",") if p.strip()]
    tests = [t for t in TESTS if not pats or any(fnmatch.fnmatch(t["name"], p) for p in pats)]
    if pats and not tests:
        sys.exit(f"--only matched no tests: {pats}")
    print(f"# engine {ENGINE}  mode {'quick' if QUICK else 'full'}  tests {len(tests)}", flush=True)
    results = []
    t_start = time.monotonic()
    for t in tests:
        if (ARGS.external and t["durga"]) or (QUICK and not t["quick"] and not pats):
            status, detail, dur, tails = "SKIP", ("--external" if ARGS.external and t["durga"] else "full mode only"), 0.0, []
        else:
            status, detail, dur, tails = run_one(t)
        lvl = "REQ" if t["level"] == "REQUIRED" else "REC"
        print(f"{status}  {t['name']}: [{lvl}] {detail}", flush=True)
        if ARGS.verbose and status == "FAIL":
            for tail in tails:
                for _, l in tail:
                    print(f"        | {l[:200]}")
        results.append(dict(name=t["name"], level=t["level"], status=status, detail=detail,
                            seconds=round(dur, 2), doc=t["doc"]))
    total = time.monotonic() - t_start
    c = collections.Counter((r["level"], r["status"]) for r in results)
    print(f"\n# summary ({total:.0f}s): REQUIRED {c[('REQUIRED', 'PASS')]} pass / {c[('REQUIRED', 'FAIL')]} fail / "
          f"{c[('REQUIRED', 'SKIP')]} skip;  RECOMMENDED {c[('RECOMMENDED', 'PASS')]} pass / "
          f"{c[('RECOMMENDED', 'FAIL')]} fail / {c[('RECOMMENDED', 'SKIP')]} skip")
    req_fail = [r["name"] for r in results if r["status"] == "FAIL" and r["level"] == "REQUIRED"]
    rec_fail = [r["name"] for r in results if r["status"] == "FAIL" and r["level"] != "REQUIRED"]
    if req_fail:
        print("# REQUIRED failures: " + ", ".join(req_fail))
    if rec_fail:
        print("# RECOMMENDED failures: " + ", ".join(rec_fail))
    if ARGS.json:
        with open(ARGS.json, "w") as f:
            json.dump(dict(engine=ENGINE, mode="quick" if QUICK else "full", seconds=round(total, 1),
                           results=results), f, indent=1)
    return 1 if req_fail else (2 if rec_fail else 0)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        with LIVE_LOCK:
            for _e in LIVE:
                _e.kill()
        sys.exit(130)
