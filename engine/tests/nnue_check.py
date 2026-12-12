#!/usr/bin/env python3
"""Cross-check the engine's NNUE inference against an independent reference.

Usage: nnue_check.py <engine> <net.nnue> <datagen.bin> [count=200]

For records of a datagen file this script
  1. evaluates the quantised network in pure Python (same integer arithmetic
     as documented in engine/src/nnue.h),
  2. asks the engine for `eval` of the same position with White to move, and of
     the colour-mirrored position with Black to move,
and requires all three to agree exactly. It then runs the engine's `verify`
walk with the network loaded (incremental accumulator == rebuilt accumulator).
Python standard library only.
"""
import struct, subprocess, sys

QA, QB = 255, 64

def load_net(path):
    d = open(path, "rb").read()
    assert d[:4] == b"DNN1", "bad magic"
    h, scale = struct.unpack_from("<ii", d, 4)
    off = 12
    w1 = struct.unpack_from("<%dh" % (768 * h), d, off); off += 768 * h * 2
    b1 = struct.unpack_from("<%dh" % h, d, off); off += h * 2
    w2 = struct.unpack_from("<%dh" % (2 * h), d, off); off += 4 * h
    b2, = struct.unpack_from("<i", d, off)
    return h, scale, w1, b1, w2, b2

def records(path, count):
    d = open(path, "rb").read()
    n = len(d) // 32
    step = max(1, n // count)
    for k in range(0, n, step):
        r = d[k * 32:k * 32 + 32]
        occ, = struct.unpack_from("<Q", r, 0)
        pcs = r[8:24]
        board, i = {}, 0
        for sq in range(64):
            if occ >> sq & 1:
                code = (pcs[i // 2] >> (4 * (i & 1))) & 15
                i += 1
                board[sq] = (code & 7, code >> 3)      # (piece type 0..5, 1 if opponent's)
        yield board

def trunc_div(a, b):
    q = abs(a) // abs(b)
    return q if (a >= 0) == (b > 0) else -q

def reference_eval(net, board):
    h, scale, w1, b1, w2, b2 = net
    acc_s, acc_o = list(b1), list(b1)
    for sq, (pt, theirs) in board.items():
        fs = theirs * 384 + pt * 64 + sq
        fo = (theirs ^ 1) * 384 + pt * 64 + (sq ^ 56)
        for j in range(h):
            acc_s[j] += w1[fs * h + j]
            acc_o[j] += w1[fo * h + j]
    total = 0
    for j in range(h):
        v = min(max(acc_s[j], 0), QA); total += v * w2[j] * v
        v = min(max(acc_o[j], 0), QA); total += v * w2[h + j] * v
    out = trunc_div((trunc_div(total, QA) + b2) * scale, QA * QB)
    return max(-20000, min(20000, out))

def fen_of(board, mirror):
    """mirror=False: side to move is White. mirror=True: flip the board and swap colours, Black to move."""
    rows = []
    for r in range(7, -1, -1):
        row, empty = "", 0
        for f in range(8):
            sq = r * 8 + f
            src = sq ^ 56 if mirror else sq
            if src in board:
                pt, theirs = board[src]
                ch = "PNBRQK"[pt]
                white = (theirs == 0) != mirror
                if empty: row += str(empty); empty = 0
                row += ch if white else ch.lower()
            else:
                empty += 1
        if empty: row += str(empty)
        rows.append(row)
    return "/".join(rows) + (" b" if mirror else " w") + " - - 0 1"

def main():
    engine, netpath, datapath = sys.argv[1:4]
    count = int(sys.argv[4]) if len(sys.argv) > 4 else 200
    net = load_net(netpath)
    boards = list(records(datapath, count))
    cmds = ["setoption name EvalFile value " + netpath]
    for b in boards:
        cmds += ["position fen " + fen_of(b, False), "eval", "position fen " + fen_of(b, True), "eval"]
    cmds += ["position startpos", "verify 3",
             "position fen r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1", "verify 3",
             "position fen rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8", "verify 3",
             "position fen 8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1", "verify 4"]
    # No trailing `quit`: it would cut the last verify short. At EOF the engine finishes a running job, then exits.
    out = subprocess.run([engine], input="\n".join(cmds) + "\n", capture_output=True, text=True, timeout=600).stdout
    evals = [int(l.split("(side to move)")[0].split(",")[-1].split()[0]) for l in out.splitlines() if l.startswith("info string eval ")]
    verifies = [l for l in out.splitlines() if l.startswith("verify depth") or "verify FAILED" in l]
    bad = 0
    if len(evals) != 2 * len(boards):
        print("FAIL: expected %d eval lines, got %d (rejected FENs?)" % (2 * len(boards), len(evals))); bad += 1
    else:
        for i, b in enumerate(boards):
            ref = reference_eval(net, b)
            if not (evals[2 * i] == evals[2 * i + 1] == ref):
                bad += 1
                if bad <= 5:
                    print("MISMATCH %s: reference %d, engine %d, engine mirrored %d" % (fen_of(b, False), ref, evals[2 * i], evals[2 * i + 1]))
    for l in verifies: print(l)
    ok = bad == 0 and len(verifies) == 4 and all(l.endswith(" 0 errors") for l in verifies)
    print("%s  nnue-check: %d positions x 2 orientations vs reference, %d mismatches" % ("PASS" if ok else "FAIL", len(boards), bad))
    sys.exit(0 if ok else 1)

main()
