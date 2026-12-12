#!/usr/bin/env python3
"""Rook's UCI adversarial probes. Usage: uci_probe.py <engine-binary>"""
import subprocess, sys, time, threading, queue
ENG = sys.argv[1]

class E:
    def __init__(s):
        s.p = subprocess.Popen([ENG], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1)
        s.q = queue.Queue()
        threading.Thread(target=s._rd, daemon=True).start()
    def _rd(s):
        for l in s.p.stdout: s.q.put((time.monotonic(), l.rstrip()))
    def send(s, x): s.p.stdin.write(x + "\n"); s.p.stdin.flush()
    def wait(s, prefix, timeout):
        end = time.monotonic() + timeout; lines = []
        while time.monotonic() < end:
            try: t, l = s.q.get(timeout=0.05)
            except queue.Empty: continue
            lines.append(l)
            if l.startswith(prefix): return t, l, lines
        return None, None, lines
    def kill(s): s.p.kill()

def test(name, fn):
    try: ok, msg = fn()
    except Exception as ex: ok, msg = False, f"exception {ex}"
    print(f"{'PASS' if ok else 'FAIL'}  {name}: {msg}")

MID = "r1bq1rk1/pp2bppp/2n1pn2/2pp4/3P4/2PBPN2/PP1N1PPP/R1BQ1RK1 w - - 0 8"

def low_time_with_inc():
    e = E(); e.send("uci"); e.wait("uciok", 5); e.send(f"position fen {MID}")
    t0 = time.monotonic(); e.send("go wtime 600 btime 600 winc 1000 binc 1000")
    t, l, _ = e.wait("bestmove", 10); e.kill()
    dt = (t - t0) * 1000 if t else None
    return (dt is not None and dt < 600 + 0), f"remaining=600ms inc=1000ms, engine used {dt:.0f} ms" if dt else "no bestmove"

def stop_race():
    fails = 0
    for i in range(30):
        e = E(); e.send("uci"); e.wait("uciok", 5); e.send("position startpos")
        e.send("go infinite"); e.send("stop")
        t, l, _ = e.wait("bestmove", 3); e.kill()
        if not t: fails += 1
    return fails == 0, f"{fails}/30 runs never answered 'stop' with bestmove"

def infinite_no_early_bestmove():
    e = E(); e.send("uci"); e.wait("uciok", 5); e.send("position fen 8/8/8/4k3/8/8/2K5/7Q w - - 0 1")
    e.send("go infinite"); t, l, _ = e.wait("bestmove", 3)
    e.send("stop"); e.wait("bestmove", 3); e.kill()
    return t is None, ("bestmove sent before 'stop' during go infinite: " + l) if t else "ok"

def multipv_option():
    e = E(); e.send("uci"); _, _, lines = e.wait("uciok", 5); e.kill()
    return any("MultiPV" in x for x in lines), "options: " + "; ".join(x for x in lines if x.startswith("option"))

def go_depth_mate_score_sane():
    # quiet equal middlegame; any 'score mate' here is bogus
    e = E(); e.send("uci"); e.wait("uciok", 5); e.send(f"position fen {MID}"); e.send("go depth 14")
    _, l, lines = e.wait("bestmove", 120); e.kill()
    bad = [x for x in lines if " score mate " in x]
    return not bad, f"{len(bad)} mate-score lines" + (": " + bad[0] if bad else "")

for n, f in [("low_time_with_inc", low_time_with_inc), ("stop_race", stop_race),
             ("infinite_no_early_bestmove", infinite_no_early_bestmove),
             ("multipv_option", multipv_option), ("go_depth_mate_score_sane", go_depth_mate_score_sane)]:
    test(n, f)
