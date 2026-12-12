#!/usr/bin/env python3
"""Independent recomputation of a match result from its PGN + sensitivity to disturbed time windows.
Usage: gate_sensitivity.py <games.pgn> <hero-name-prefix> [--window HH:MM:SS-HH:MM:SS ...]
Drops every opening pair containing a game that overlaps any window; recomputes W/D/L, pentanomial Elo, 95% CI.
Stdlib only (no engine, no CPU load)."""
import sys, re, math, argparse, datetime
ap = argparse.ArgumentParser(); ap.add_argument("pgn"); ap.add_argument("hero")
ap.add_argument("--window", action="append", default=[]); a = ap.parse_args()
games, cur = [], {}
for line in open(a.pgn, errors="replace"):
    m = re.match(r'\[(\w+) "(.*)"\]', line)
    if m:
        if m.group(1) == "Event" and cur: games.append(cur); cur = {}
        cur[m.group(1)] = m.group(2)
if cur: games.append(cur)
def t(s): return datetime.datetime.strptime(s.split(" ")[0], "%Y-%m-%dT%H:%M:%S").time()
wins = []
for w in a.window:
    x, y = w.split("-"); wins.append((datetime.time.fromisoformat(x), datetime.time.fromisoformat(y)))
done = [g for g in games if g.get("Result") in ("1-0", "0-1", "1/2-1/2")]
def score(g):
    s = {"1-0": 1, "0-1": 0, "1/2-1/2": .5}[g["Result"]]
    return s if g["White"].startswith(a.hero) else 1 - s
rounds = sorted({int(g["Round"]) for g in done})
per_round = {}
for g in done: per_round.setdefault(int(g["Round"]), []).append(g)
paired_by_round = all(len(v) <= 2 for v in per_round.values()) and any(len(v) == 2 for v in per_round.values())
key = (lambda g: int(g["Round"])) if paired_by_round else (lambda g: (int(g["Round"]) + 1) // 2)
pairs = {}
for g in done: pairs.setdefault(key(g), []).append(g)
def disturbed(g):
    s, e = t(g["GameStartTime"]), t(g["GameEndTime"])
    return any(s <= we and e >= ws for ws, we in wins)
def report(label, ps):
    full = [p for p in ps if len(p) == 2]
    gs = [g for p in ps for g in p]
    w = sum(score(g) == 1 for g in gs); d = sum(score(g) == .5 for g in gs); l = sum(score(g) == 0 for g in gs)
    xs = [sum(score(g) for g in p) / 2 for p in full]
    n = len(xs); m = sum(xs) / n; var = sum((x - m) ** 2 for x in xs) / n; se = math.sqrt(var / n)
    E = lambda s: -400 * math.log10(1 / s - 1)
    lo, hi = E(max(1e-9, m - 1.96 * se)), E(min(1 - 1e-9, m + 1.96 * se))
    print(f"{label:28} games {len(gs):4}  W-D-L {w}-{d}-{l}  pairs {n:3}  score {m*100:.2f}%  Elo {E(m):+.1f}  95% CI [{lo:+.1f}, {hi:+.1f}]")
    return lo
allp = list(pairs.values())
print(f"pairing: {'Round tag' if paired_by_round else '(Round+1)//2'}; finished games {len(done)}")
lo_all = report("all games", allp)
if wins:
    bad = [p for p in allp if any(disturbed(g) for g in p)]
    print("dropped pairs:", sorted(key(p[0]) for p in bad), "games:", sorted(int(g['Round']) for p in bad for g in p))
    lo_ex = report("excluding disturbed pairs", [p for p in allp if p not in bad])
