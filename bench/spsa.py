#!/usr/bin/env python3
"""SPSA tuner for Durga's search parameters and evaluation group scales (self-play, fastchess).

    make -C engine tune-build                       # -> engine/build/durga-tune
    bench/spsa.py --name s1                         # run (or resume) the tuning run "s1"
    bench/spsa.py --name s1 --iterations 1500 --concurrency 3 --tc 3+0.03
    bench/spsa.py --name s1 --nodes 20000           # fixed nodes per move instead of a clock
    bench/spsa.py --name s1 --show                  # print the current values and stop
    bench/spsa.py --name s1 --apply                 # write the current values into the source

How it works. The tuning build exposes every TUNE(...) parameter of engine/src/search.cpp as a
UCI option: the search constants, the correction-history weights, and (tuning build only) a
scale in percent on each group of evaluation weights (EV_*), so that the evaluation is tuned by
what wins games and not only by what predicts results. Each iteration picks a random direction (every parameter up or down by its current
step c_k), plays `--pairs` opening pairs between the "plus" and the "minus" setting (each opening
with both colours), and moves every parameter a little towards the side that won. The steps shrink
over the run (standard SPSA schedules, as used by fishtest: alpha 0.602, gamma 0.101).

State is written to bench/spsa/<name>.json after every iteration, so a run can be stopped with
Ctrl+C and continued with the same command. Nothing here touches the ledger: the result of a
tuning run is a set of numbers, and whether they are better is decided afterwards by an SPRT of
the retuned build against the old one (bench/match.py --sprt 0 10).

Python standard library only.
"""
import argparse, json, math, os, random, re, subprocess, sys, time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FASTCHESS = os.path.join(ROOT, "third_party", "fastchess", "fastchess")
BOOK = os.path.join(ROOT, "third_party", "books", "UHO_Lichess_4852_v1.epd")
BOOK_FALLBACK = os.path.join(ROOT, "third_party", "books", "8moves_v3.pgn")
ALPHA, GAMMA = 0.602, 0.101


def read_params(engine):
    """the tunable options of the tuning build: [(name, default, lo, hi)]"""
    out = subprocess.run([engine], input="uci\nquit\n", capture_output=True, text=True, timeout=20).stdout
    params = []
    for line in out.splitlines():
        m = re.match(r"option name ([A-Z][A-Z0-9_]+) type spin default (-?\d+) min (-?\d+) max (-?\d+)$", line.strip())
        if m:
            params.append((m.group(1), int(m.group(2)), int(m.group(3)), int(m.group(4))))
    return params


# Evaluation group scale -> the sections of eval_params.inc it covers (see apply_eval_scales() in search.cpp).
EV_GROUPS = {
    "PSQT": ["PSQT"],
    "MOBILITY": ["MOB_KNIGHT", "MOB_BISHOP", "MOB_ROOK", "MOB_QUEEN"],
    "PAWNS": ["PAWN_ISOLATED", "PAWN_DOUBLED", "PAWN_BACKWARD", "PAWN_CONNECTED"],
    "PASSED": ["PASSED_RANK", "PASSED_BLOCKED", "PASSED_FREE", "PASSED_OWN_KING", "PASSED_ENEMY_KING",
               "PASSED_ROOK_BEHIND"],
    "PIECES": ["BISHOP_PAIR", "KNIGHT_OUTPOST", "BISHOP_OUTPOST", "MINOR_BEHIND_PAWN", "BISHOP_BAD_PAWNS",
               "ROOK_OPEN", "ROOK_SEMIOPEN", "ROOK_SEVENTH"],
    "KINGPAWNS": ["SHELTER", "STORM"],
    "THREATS": ["THREAT_BY_PAWN", "THREAT_BY_MINOR", "THREAT_BY_ROOK", "HANGING", "PAWN_PUSH_THREAT"],
}
EV_SAFETY = ["SAFETY_ATTACKER", "SAFETY_ATTACKS", "SAFETY_WEAK", "SAFETY_NO_QUEEN", "SAFETY_CHECK", "SAFETY_ADJUST"]
EV_PIECES = ["EV_KNIGHT", "EV_BISHOP", "EV_ROOK", "EV_QUEEN"]      # MATERIAL entries 1..4


def apply_values(name, values):
    """writes tuned values into engine/src/search.cpp (TUNE defaults) and engine/src/eval_params.inc"""
    def scaled(v, pct):                     # the same integer arithmetic as Eval::tune_scale (C++ truncation)
        q = abs(v) * pct // 100
        return q if v >= 0 else -q

    src = os.path.join(ROOT, "engine", "src", "search.cpp")
    text = open(src).read()
    changed = []
    for k, v in values.items():
        if k.startswith("EV_"):
            continue
        new, n = re.subn(r"(TUNE\(" + k + r",\s*)-?\d+", lambda m: m.group(1) + str(v), text)
        if n != 1:
            sys.exit(f"cannot find TUNE({k}, ...) in {src}")
        if new != text:
            changed.append(k)
        text = new
    open(src, "w").write(text)
    print(f"search.cpp: {len(changed)} constants changed: {', '.join(changed) or 'none'}")

    pct = {}                                # section -> (mg percent, eg percent)
    for group, sections in EV_GROUPS.items():
        for sec in sections:
            pct[sec] = (values.get(f"EV_{group}_MG", 100), values.get(f"EV_{group}_EG", 100))
    for sec in EV_SAFETY:
        pct[sec] = (values.get("EV_SAFETY", 100),) * 2
    pct["TEMPO"] = (values.get("EV_TEMPO", 100),) * 2
    material = [100] + [values.get(k, 100) for k in EV_PIECES]
    if all(p == (100, 100) for p in pct.values()) and all(m == 100 for m in material):
        print("eval_params.inc: no evaluation scale differs from 100, left as it is")
        return
    inc = os.path.join(ROOT, "engine", "src", "eval_params.inc")
    out, section, idx = [], None, 0
    for line in open(inc).read().split("\n"):
        m = re.match(r"// ([A-Z_]+) \[\d+\]", line)
        if m:
            section, idx = m.group(1), 0
        elif line.startswith("//") or section is None:
            pass
        else:
            def one(m):
                nonlocal idx
                mg, eg = int(m.group(1)), int(m.group(2))
                if section == "MATERIAL":
                    p = (material[idx],) * 2 if idx < len(material) else (100, 100)
                else:
                    p = pct.get(section, (100, 100))
                idx += 1
                return f"S({scaled(mg, p[0])},{scaled(eg, p[1])})"
            line = re.sub(r"S\((-?\d+),\s*(-?\d+)\)", one, line)
        out.append(line)
    note = ("// Group scales found by playing games (bench/spsa.py, run " + name + ") are applied to the values below: "
            + ", ".join(f"{k}={v}" for k, v in sorted(values.items()) if k.startswith("EV_") and v != 100) + ".")
    out.insert(2, note)
    open(inc, "w").write("\n".join(out))
    print("eval_params.inc: evaluation scales applied")
    print("Now: make -C engine && echo bench | engine/build/durga   (then update engine/tests/bench_signature.txt)")


def play(engine, plus, minus, a, seed):
    """plays a.pairs opening pairs, returns (wins of plus, wins of minus, draws)"""
    def eng(name, values):
        return ["-engine", f"cmd={engine}", f"name={name}"] + [f"option.{k}={v}" for k, v in values.items()]
    book = BOOK if os.path.exists(BOOK) else BOOK_FALLBACK
    fmt = "epd" if book.endswith(".epd") else "pgn"
    cmd = ([FASTCHESS] + eng("plus", plus) + eng("minus", minus)
           + ["-each", "proto=uci"] + ([f"tc=inf", f"nodes={a.nodes}"] if a.nodes else [f"tc={a.tc}"]) + [ f"option.Hash={a.hash}", "option.Threads=1",
              "-rounds", str(a.pairs), "-games", "2", "-repeat", "-concurrency", str(a.concurrency),
              "-openings", f"file={book}", f"format={fmt}", "order=random", "-srand", str(seed),
              "-draw", "movenumber=40", "movecount=8", "score=10",
              "-resign", "movecount=3", "score=600", "twosided=true", "-recover"])
    out = subprocess.run(cmd, capture_output=True, text=True, cwd=os.path.join(ROOT, "bench", "spsa")).stdout
    w = l = d = 0
    for m in re.finditer(r"Finished game \d+ \((\w+) vs (\w+)\): (\S+)", out):
        white, _, res = m.groups()
        if res == "1/2-1/2":
            d += 1
        elif (res == "1-0") == (white == "plus"):
            w += 1
        elif res in ("1-0", "0-1"):
            l += 1
    if w + l + d == 0:
        sys.exit("fastchess played no game. Its output:\n" + out[-2000:])
    return w, l, d


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--name", required=True, help="name of the tuning run (state in bench/spsa/<name>.json)")
    ap.add_argument("--engine", default=os.path.join(ROOT, "engine", "build", "durga-tune"))
    ap.add_argument("--iterations", type=int, default=1000)
    ap.add_argument("--pairs", type=int, default=8, help="opening pairs per iteration (games = 2 x pairs)")
    ap.add_argument("--tc", default="3+0.03")
    ap.add_argument("--nodes", type=int, default=0,
                    help="fixed nodes per move instead of a time control (immune to machine load; "
                         "good for a first pass, confirm the result at a real time control)")
    ap.add_argument("--hash", type=int, default=16)
    ap.add_argument("--concurrency", type=int, default=3)
    ap.add_argument("--params", default="", help="comma-separated subset of parameters (default: all)")
    ap.add_argument("--r-end", type=float, default=0.002, help="final learning rate (fishtest r_end)")
    ap.add_argument("--c-div", type=float, default=15.0, help="final step of a parameter = (max - min) / c-div")
    ap.add_argument("--seed", type=int, default=20261212)
    ap.add_argument("--show", action="store_true")
    ap.add_argument("--apply", action="store_true",
                    help="write the current rounded values into engine/src/search.cpp and eval_params.inc")
    a = ap.parse_args()

    os.makedirs(os.path.join(ROOT, "bench", "spsa"), exist_ok=True)
    state_path = os.path.join(ROOT, "bench", "spsa", a.name + ".json")
    if not os.path.exists(a.engine):
        sys.exit(f"no tuning build at {a.engine}: run  make -C engine tune-build")
    params = read_params(a.engine)
    if a.params:
        keep = set(a.params.split(","))
        params = [p for p in params if p[0] in keep]
    if not params:
        sys.exit("the engine reports no tunable parameters (is it the tuning build?)")

    if os.path.exists(state_path):
        st = json.load(open(state_path))
        missing = [p[0] for p in params if p[0] not in st["theta"]]
        if missing:
            sys.exit(f"{state_path} was started with other parameters (missing {missing}); use another --name")
    else:
        st = {"k": 0, "iterations": a.iterations, "theta": {p[0]: float(p[1]) for p in params},
              "games": 0, "wdl": [0, 0, 0], "history": [], "tc": a.tc, "pairs": a.pairs}
    N = st["iterations"]

    def show():
        print(f"\n{a.name}: iteration {st['k']}/{N}, {st['games']} games, plus-minus W/D/L {st['wdl'][0]}/{st['wdl'][2]}/{st['wdl'][1]}")
        print(f"  {'parameter':20s} {'start':>8s} {'now':>9s} {'rounded':>8s}   range")
        for name, d, lo, hi in params:
            t = st["theta"][name]
            print(f"  {name:20s} {d:8d} {t:9.1f} {round(t):8d}   [{lo}, {hi}]")
        sys.stdout.flush()

    if a.show:
        show()
        return
    if a.apply:
        show()
        apply_values(a.name, {name: int(round(st["theta"][name])) for name, _, _, _ in params})
        return
    if not os.path.exists(FASTCHESS):
        sys.exit("fastchess is missing: see bench/README.md, Setup")

    rng = random.Random(a.seed + st["k"])
    A = 0.1 * N
    t0 = time.time()
    try:
        while st["k"] < N:
            k = st["k"] + 1
            plus, minus, step = {}, {}, {}
            for name, d, lo, hi in params:
                c_end = max(0.5, (hi - lo) / a.c_div)
                c_k = c_end * (N / k) ** GAMMA
                a_end = a.r_end * c_end * c_end
                a_k = a_end * ((A + N) / (A + k)) ** ALPHA
                delta = rng.choice((-1, 1))
                t = st["theta"][name]
                plus[name] = int(round(min(hi, max(lo, t + c_k * delta))))
                minus[name] = int(round(min(hi, max(lo, t - c_k * delta))))
                step[name] = (a_k / (c_k * c_k)) * c_k * delta
            w, l, d = play(a.engine, plus, minus, a, a.seed + k)
            for name, _, lo, hi in params:
                st["theta"][name] = min(hi, max(lo, st["theta"][name] + step[name] * (w - l)))
            st["k"] = k
            st["games"] += w + l + d
            st["wdl"] = [st["wdl"][0] + w, st["wdl"][1] + l, st["wdl"][2] + d]
            if k % 25 == 0:
                st["history"].append({"k": k, "theta": {n: round(v, 2) for n, v in st["theta"].items()}})
            tmp = state_path + ".tmp"
            with open(tmp, "w") as f:
                json.dump(st, f, indent=1)
            os.replace(tmp, state_path)
            if k % 10 == 0 or k == N:
                print(f"iteration {k}/{N}  games {st['games']}  last +{w} ={d} -{l}  ({(time.time() - t0) / 60:.0f} min this session)", flush=True)
            if k % 100 == 0:
                show()
    except KeyboardInterrupt:
        print("\nstopped; run the same command again to continue")
    show()
    if st["k"] >= N:
        print("\nFinished. Write the values into the source with  bench/spsa.py --name " + a.name + " --apply , rebuild,\n"
              "update engine/tests/bench_signature.txt, and confirm with:  bench/match.py --label spsa-" + a.name
              + " --sprt 0 10 --rounds 1000 new=engine/build/durga old=bench/bin/<previous build>")


if __name__ == "__main__":
    main()
