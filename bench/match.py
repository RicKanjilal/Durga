#!/usr/bin/env python3
"""Durga match harness: a reproducible wrapper around fastchess.

    bench/match.py --label v0.1-vs-vxpp durga vxpp
    bench/match.py --label sprt-lmr --sprt 0 10 durga-dev durga-v0.1
    bench/match.py --label gauntlet-v0.2 --rounds 100 durga blunder stash-25 weiss
    bench/match.py --label nodes-test --nodes 20000 durga vxpp

The FIRST engine is the one under test; every other engine is an opponent
(gauntlet).  Engines are aliases from bench/engines.json or NAME=path.

What it does, every run:
  * takes the machine-wide CPU lock (same lock as tools/cpulock)
  * runs fastchess with paired openings (each opening played with both colours)
  * writes bench/results/<stamp>_<label>/{games.pgn.gz,fastchess.log,result.json}
  * recomputes W/D/L, score, Elo and a 95% confidence interval from the PGN
    (pentanomial where pairs are complete, trinomial otherwise)
  * appends one line to bench/ledger.jsonl and regenerates bench/HISTORY.md

Python standard library only.
"""
import argparse, datetime, fcntl, gzip, hashlib, json, math, os, re, shutil, subprocess, sys, time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BENCH = os.path.join(ROOT, "bench")
FASTCHESS = os.path.join(ROOT, "third_party", "fastchess", "fastchess")
BOOKS = {
    "8moves": ("third_party/books/8moves_v3.pgn", "pgn"),
    "uho": ("third_party/books/UHO_Lichess_4852_v1.epd", "epd"),
}


def sha256(path, n=16):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()[:n]


def fsync_dir(path):
    fd = os.open(path, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def write_durable(path, text):
    """Crash-safe file write: temp file + fsync + atomic rename + directory fsync.
    (2026-12-12 power loss: a finished match lost result.json, PGN and its ledger line
    because nothing had been fsynced. See bench/recovery/.)"""
    tmp = path + ".tmp"
    with open(tmp, "w") as f:
        f.write(text)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)
    fsync_dir(os.path.dirname(path))


def read_jsonl(path):
    """Read a .jsonl file, skipping (and reporting) damaged lines instead of crashing."""
    rows = []
    if os.path.exists(path):
        with open(path, errors="replace") as f:
            for n, line in enumerate(f, 1):
                if not line.strip():
                    continue
                try:
                    rows.append(json.loads(line))
                except ValueError:
                    print(f"WARNING: {os.path.relpath(path, ROOT)} line {n} is not valid JSON - skipped. Tell Wemmbu.", file=sys.stderr)
    return rows


def load_engines():
    with open(os.path.join(BENCH, "engines.json")) as f:
        return json.load(f)["engines"]


def resolve(spec, table):
    """alias | NAME=path  ->  dict(name, cmd, options, proto extras)"""
    if "=" in spec:
        name, cmd = spec.split("=", 1)
        e = {"cmd": cmd}
    else:
        if spec not in table:
            sys.exit(f"unknown engine alias '{spec}'. Known: {', '.join(sorted(table))} (or use NAME=path)")
        name, e = spec, dict(table[spec])
    cmd = e["cmd"] if os.path.isabs(e["cmd"]) else os.path.join(ROOT, e["cmd"])
    if not (os.path.isfile(cmd) and os.access(cmd, os.X_OK)):
        sys.exit(f"engine '{name}': binary not found or not executable: {cmd}")
    return {"name": name, "cmd": cmd, "options": e.get("options", {}), "no_hash": e.get("no_hash", False),
            "no_threads": e.get("no_threads", False), "list_rating": e.get("list_rating")}


def uci_id(cmd):
    """Ask the engine for its `id name`. Waits for uciok before quitting (some engines drop buffered input)."""
    try:
        p = subprocess.Popen([cmd], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                             text=True, errors="replace", cwd=os.path.dirname(cmd))
        name, deadline = "?", time.time() + 10
        p.stdin.write("uci\n"); p.stdin.flush()
        for line in p.stdout:
            if line.startswith("id name "):
                name = line[8:].strip()
            if line.startswith("uciok") or time.time() > deadline:
                break
        try:
            p.stdin.write("quit\n"); p.stdin.flush()
            p.wait(timeout=3)
        except Exception:  # noqa
            p.kill()
        return name
    except Exception as ex:  # noqa
        return f"? ({ex.__class__.__name__})"


def git_state():
    def run(*a):
        return subprocess.run(["git", "-C", ROOT, *a], capture_output=True, text=True).stdout.strip()
    return {"head": run("rev-parse", "--short", "HEAD"), "engine_dirty": bool(run("status", "--porcelain", "--", "engine"))}


class CpuLock:
    def __enter__(self):
        d = os.path.join(ROOT, ".locks")
        os.makedirs(d, exist_ok=True)
        self.f = open(os.path.join(d, "cpu.lock"), "w")
        self.holder = os.path.join(d, "cpu.holder")
        try:
            fcntl.flock(self.f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            who = open(self.holder).read().strip() if os.path.exists(self.holder) else "?"
            print(f"[cpulock] waiting; held by: {who}", flush=True)
            fcntl.flock(self.f, fcntl.LOCK_EX)
        with open(self.holder, "w") as h:
            h.write(f"{self.label} (pid {os.getpid()}, since {time.strftime('%H:%M:%S')})\n")
        return self

    def __init__(self, label):
        self.label = label

    def __exit__(self, *a):
        try:
            os.remove(self.holder)
        except OSError:
            pass
        self.f.close()


# ---------------------------------------------------------------- statistics

def elo_from_score(s):
    if s <= 0.0:
        return float("-inf")
    if s >= 1.0:
        return float("inf")
    return -400.0 * math.log10(1.0 / s - 1.0)


def stats_trinomial(w, d, l):
    n = w + d + l
    if n == 0:
        return None
    s = (w + 0.5 * d) / n
    var = (w * (1 - s) ** 2 + d * (0.5 - s) ** 2 + l * (0 - s) ** 2) / n
    se = math.sqrt(var / n)
    return s, se


def stats_pentanomial(pairs):
    """pairs: list of pair scores in {0, .5, 1, 1.5, 2} (score of engine under test over 2 games)."""
    n = len(pairs)
    if n == 0:
        return None
    xs = [p / 2.0 for p in pairs]  # per-game score within the pair
    s = sum(xs) / n
    var = sum((x - s) ** 2 for x in xs) / n
    se = math.sqrt(var / n)  # standard error of the mean score
    return s, se


def summarise(s, se):
    lo, hi = max(1e-9, s - 1.96 * se), min(1 - 1e-9, s + 1.96 * se)
    elo = elo_from_score(s)
    return {"score": round(s, 5), "elo": None if math.isinf(elo) else round(elo, 1),
            "elo_lo": round(elo_from_score(lo), 1), "elo_hi": round(elo_from_score(hi), 1),
            "los": round(0.5 * (1 + math.erf((s - 0.5) / (se * math.sqrt(2)))), 4) if se > 0 else None}


# ---------------------------------------------------------------- PGN parsing

TAG = re.compile(r'^\[(\w+) "(.*)"\]\s*$')
COMMENT = re.compile(r"\{([^}]*)\}")
EVAL = re.compile(r"^([+-]?(?:M\d+|\d+\.\d+))/(\d+) ([\d.]+)s(.*)$")


def parse_pgn(path):
    games, tags, body = [], {}, []
    with open(path, encoding="utf-8", errors="replace") as f:
        for line in f:
            m = TAG.match(line)
            if m:
                if body and tags:
                    games.append((tags, " ".join(body)))
                    tags, body = {}, []
                tags[m.group(1)] = m.group(2)
            elif line.strip():
                body.append(line.strip())
    if tags:
        games.append((tags, " ".join(body)))
    return games


def per_move_stats(body):
    """yield (side 'w'|'b', depth, seconds, nodes|None, nps|None) for every engine move."""
    side = "w"
    for tok in re.findall(r"\{[^}]*\}|\d+\.\.\.|\d+\.|[^\s{}]+", body):
        if tok.endswith("..."):
            side = "b"
        elif tok[0].isdigit() and tok.endswith("."):
            side = "w"
        elif tok.startswith("{"):
            m = EVAL.match(tok[1:-1].strip())
            if m:
                mover = "b" if side == "w" else "w"  # side was already toggled after the move
                extra = m.group(4)
                nodes = re.search(r"n=(\d+)", extra)
                nps = re.search(r"nps=(\d+)", extra)
                yield mover, int(m.group(2)), float(m.group(3)), int(nodes.group(1)) if nodes else None, int(nps.group(1)) if nps else None
        elif tok in ("1-0", "0-1", "1/2-1/2", "*"):
            pass
        else:
            side = "b" if side == "w" else "w"


def analyse(pgn_path, hero, opponents):
    games = parse_pgn(pgn_path)
    per_opp = {o: {"w": 0, "d": 0, "l": 0, "rounds": {}} for o in opponents}
    term = {}
    eng = {}
    for tags, body in games:
        white, black, res = tags.get("White"), tags.get("Black"), tags.get("Result")
        if res not in ("1-0", "0-1", "1/2-1/2"):
            continue
        t = tags.get("Termination", "normal")
        if t not in ("normal", "adjudication"):
            loser = black if res == "1-0" else white if res == "0-1" else "?"
            term.setdefault(t, {}).setdefault(loser, 0)
            term[t][loser] += 1
        for side, depth, secs, nodes, nps in per_move_stats(body):
            name = white if side == "w" else black
            e = eng.setdefault(name, {"moves": 0, "depth": 0, "secs": 0.0, "nps": []})
            e["moves"] += 1; e["depth"] += depth; e["secs"] += secs
            if nps and secs >= 0.02 and nps < 500_000_000:   # some engines report garbage nps on instant moves
                e["nps"].append(nps)
        if hero not in (white, black):
            continue
        opp = black if white == hero else white
        if opp not in per_opp:
            continue
        pts = 1.0 if (res == "1-0") == (white == hero) and res != "1/2-1/2" else 0.5 if res == "1/2-1/2" else 0.0
        o = per_opp[opp]
        o["w" if pts == 1 else "d" if pts == 0.5 else "l"] += 1
        o["rounds"].setdefault(tags.get("Round", "?"), []).append(pts)
    out = {}
    tot = {"w": 0, "d": 0, "l": 0, "pairs": []}
    for opp, o in per_opp.items():
        pairs = [sum(v) for v in o["rounds"].values() if len(v) == 2]
        complete = len(pairs) * 2 == o["w"] + o["d"] + o["l"]
        st = stats_pentanomial(pairs) if complete and pairs else stats_trinomial(o["w"], o["d"], o["l"])
        r = {"games": o["w"] + o["d"] + o["l"], "wins": o["w"], "draws": o["d"], "losses": o["l"],
             "ci_model": "pentanomial" if complete and pairs else "trinomial"}
        if st:
            r.update(summarise(*st))
            r["penta"] = [sum(1 for p in pairs if p == x) for x in (0, 0.5, 1, 1.5, 2)] if complete else None
        out[opp] = r
        for k in "wdl":
            tot[k] += o[k]
        tot["pairs"] += pairs
    engines = {n: {"moves": e["moves"], "avg_depth": round(e["depth"] / e["moves"], 2) if e["moves"] else None,
                   "avg_move_s": round(e["secs"] / e["moves"], 4) if e["moves"] else None,
                   "median_nps": sorted(e["nps"])[len(e["nps"]) // 2] if e["nps"] else None} for n, e in eng.items()}
    return {"per_opponent": out, "abnormal_terminations": term, "engine_stats": engines, "games_parsed": len(games)}


# ---------------------------------------------------------------- history

def speed(r, name):
    e = r["results"]["engine_stats"].get(name)
    if not e:
        return "?"
    nps = e.get("median_nps", e.get("avg_nps"))
    nps = f"{nps / 1e6:.2f}M" if nps and nps < 5e8 else "?"
    return f"d{e['avg_depth']:.1f} / {nps}"


def regenerate_history():
    ledger = os.path.join(BENCH, "ledger.jsonl")
    rows = read_jsonl(ledger)
    head_path = os.path.join(BENCH, "HISTORY.head.md")
    head = open(head_path).read() if os.path.exists(head_path) else "# Durga benchmark history\n"
    lines = [head.rstrip(), "", "## Match ledger (auto-generated from `bench/ledger.jsonl` — do not edit by hand)", "",
             "| # | Date | Label | Engine under test | Opponent | TC / limit | Thr/Hash | Games | W-D-L | Score | Elo diff (95% CI) | Depth / nps (test · opp) | SPRT | Issues | Run dir |",
             "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|"]
    i = 0
    for r in rows:
        for opp, o in r["results"]["per_opponent"].items():
            i += 1
            f = lambda v: "−∞" if v is None or v <= -3000 else "+∞" if v >= 3000 else f"{v:+.0f}"
            elo = "n/a" if "elo_lo" not in o else f"{f(o.get('elo'))} [{f(o['elo_lo'])}, {f(o['elo_hi'])}]"
            issues = "; ".join(f"{t}: " + ", ".join(f"{n}×{c}" for n, c in d.items()) for t, d in r["results"]["abnormal_terminations"].items()) or "–"
            sprt = r.get("sprt_result") or "–"
            status = "" if r.get("valid", True) else " ⚠ INVALID"
            lines.append(f"| {i} | {r['date']} | {r['label']}{status} | {r['hero']['name']} ({r['hero']['id']}, {r['hero']['sha']}) | "
                         f"{opp} ({r['opponents'][opp]['id']}) | {r['limit']} | {r['threads']}T/{r['hash']}MB | {o['games']} | "
                         f"{o['wins']}-{o['draws']}-{o['losses']} | {100 * o.get('score', 0):.1f}% | {elo} | {speed(r, r['hero']['name'])} · {speed(r, opp)} | {sprt} | {issues} | `{r['dir']}` |")
    adir = os.path.join(BENCH, "anchored")
    ests = [json.load(open(os.path.join(adir, f))) for f in sorted(os.listdir(adir)) if f.endswith(".json")] if os.path.isdir(adir) else []
    if ests:
        lines += ["", "## List-anchored estimates (kind B, `bench/anchored_fit.py`; estimates under OUR conditions, never list ratings)", "",
                  "| Name | Engine | Estimate | 95% CI (incl. anchor error) | 95% CI (score only) | Games | Opponents (list rating: score) | Conditions | Meets §5 minimums | Runs |",
                  "|---|---|---|---|---|---|---|---|---|---|"]
        for e in ests:
            pool = "; ".join(f"{k} ({v['list_rating']['value']}): {100 * v['score']:.1f}%" for k, v in e["pool"].items())
            ok = "yes" if all(e["meets_methodology_s5"].values()) else "NO — not quotable"
            lines.append(f"| {e['name']} | {e['hero']} ({e['hero_id']}, {e['hero_sha']}) | **{e['estimate']}** | {e['ci95_with_anchor_error']} | {e['ci95_score_only']} | "
                         f"{e['games']} | {pool} | {e['limit']}, {e['threads']}T/{e['hash']}MB, {e['book']} | {ok} | {', '.join(e['labels'])} |")
    lines += ["", "Elo diff is from the point of view of the engine under test. CI = 95%, pentanomial (paired openings) unless noted in result.json.",
              "Notes for each run (purpose, conclusions) live in the run's `result.json` → `note`.", ""]
    voided = read_jsonl(os.path.join(BENCH, "voided.jsonl"))
    if voided:
        lines += ["## Voided runs — NOT evidence, not in the ledger, never to be quoted", "",
                  "Runs that finished or started but whose evidence is incomplete or whose conditions were invalid. Kept for the record only.", "",
                  "| Date | Label | What happened | What survives | Unverifiable summary | Superseded by |", "|---|---|---|---|---|---|"]
        lines += [f"| {v['date']} | {v['label']} | {v['reason']} | {v['survives']} | {v.get('summary', '–')} | {v.get('superseded_by', '–')} |" for v in voided]
        lines += [""]
    write_durable(os.path.join(BENCH, "HISTORY.md"), "\n".join(lines))


# ---------------------------------------------------------------- main

def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("engines", nargs="*", help="engine under test first, then opponent(s): alias or NAME=path")
    ap.add_argument("--label", help="short name for this run (required)")
    ap.add_argument("--tc", default="8+0.08", help="time control, cutechess format (default 8+0.08)")
    ap.add_argument("--nodes", type=int, help="fixed nodes per move instead of a time control")
    ap.add_argument("--depth", type=int, help="fixed depth per move instead of a time control")
    ap.add_argument("--rounds", type=int, default=100, help="opening pairs per opponent (games = 2*rounds); with --sprt this is the cap")
    ap.add_argument("--concurrency", type=int, default=3)
    ap.add_argument("--threads", type=int, default=1)
    ap.add_argument("--hash", type=int, default=16, help="MB per engine")
    ap.add_argument("--book", default=None, choices=sorted(BOOKS), help="default: uho for --sprt runs, 8moves otherwise (docs/RATING_METHODOLOGY.md §3)")
    ap.add_argument("--seed", type=int, default=20261212)
    ap.add_argument("--sprt", nargs=2, type=float, metavar=("ELO0", "ELO1"), help="stop early by SPRT (alpha=beta=0.05, normalized Elo)")
    ap.add_argument("--no-adjudication", action="store_true", help="play every game to the end")
    ap.add_argument("--note", default="", help="why this run exists / what it tests")
    ap.add_argument("--no-ledger", action="store_true", help="scratch run: do not record in ledger/HISTORY")
    ap.add_argument("--regen-history", action="store_true", help="only rebuild HISTORY.md from the ledger")
    a = ap.parse_args()

    a.book = a.book or ("uho" if a.sprt else "8moves")
    if a.regen_history:
        regenerate_history(); return
    if not a.label or len(a.engines) < 2:
        ap.error("need --label and at least two engines")
    if not re.fullmatch(r"[A-Za-z0-9._+-]+", a.label):
        ap.error("--label: letters, digits, . _ + - only")
    if a.concurrency > 4:
        ap.error("concurrency > 4 is not allowed on this 4-core machine")
    if not os.path.exists(FASTCHESS):
        sys.exit("fastchess missing: see bench/README.md (setup)")

    table = load_engines()
    engs = [resolve(s, table) for s in a.engines]
    if len({e["name"] for e in engs}) != len(engs):
        sys.exit("engine names must be unique")
    hero, opps = engs[0], engs[1:]
    book_rel, book_fmt = BOOKS[a.book]
    book = os.path.join(ROOT, book_rel)
    if not os.path.exists(book):
        sys.exit(f"opening book missing: {book_rel} (see bench/README.md)")

    stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
    rel_dir = os.path.join("bench", "results", f"{stamp}_{a.label}")
    out = os.path.join(ROOT, rel_dir)
    os.makedirs(out)
    pgn = os.path.join(out, "games.pgn")

    def status(text):   # QUEUED -> RUNNING -> COMPLETE; a dir without COMPLETE is not a result
        write_durable(os.path.join(out, "STATUS"), f"{text} {datetime.datetime.now().strftime('%F %T')} label={a.label}\n")
    status("QUEUED")

    limit = f"nodes={a.nodes}" if a.nodes else f"depth={a.depth}" if a.depth else f"tc={a.tc}"
    cmd = [FASTCHESS]
    for e in engs:
        cmd += ["-engine", f"cmd={e['cmd']}", f"name={e['name']}", f"dir={os.path.dirname(e['cmd'])}"]
        opts = dict(e["options"])
        if not e["no_hash"]:
            opts.setdefault("Hash", a.hash)
        if not e["no_threads"]:
            opts.setdefault("Threads", a.threads)
        cmd += [f"option.{k}={v}" for k, v in opts.items()]
    each = ["-each", "proto=uci"]
    if a.nodes:
        each += [f"nodes={a.nodes}", "tc=inf"]
    elif a.depth:
        each += [f"depth={a.depth}", "tc=inf"]
    else:
        each += [f"tc={a.tc}"]
    cmd += each
    if len(engs) > 2:
        cmd += ["-tournament", "gauntlet", "-seeds", "1"]
    cmd += ["-rounds", str(a.rounds), "-games", "2", "-concurrency", str(a.concurrency),
            "-openings", f"file={book}", f"format={book_fmt}", "order=random", "-srand", str(a.seed),
            "-recover", "-ratinginterval", "20", "-report", "penta=true",
            "-pgnout", f"file={pgn}", "nodes=true", "nps=true"]
    if not a.no_adjudication:
        cmd += ["-draw", "movenumber=40", "movecount=8", "score=10", "-resign", "movecount=3", "score=600", "twosided=true"]
    if a.sprt:
        cmd += ["-sprt", f"elo0={a.sprt[0]}", f"elo1={a.sprt[1]}", "alpha=0.05", "beta=0.05"]

    meta = {
        "label": a.label, "date": datetime.datetime.now().strftime("%Y-%m-%d %H:%M"), "dir": rel_dir, "note": a.note,
        "limit": limit.replace("tc=", ""), "threads": a.threads, "hash": a.hash, "concurrency": a.concurrency,
        "rounds_requested": a.rounds, "book": os.path.basename(book), "book_sha": sha256(book), "seed": a.seed,
        "adjudication": not a.no_adjudication, "sprt": a.sprt,
        "hero": {"name": hero["name"], "id": uci_id(hero["cmd"]), "sha": sha256(hero["cmd"], 12), "cmd": os.path.relpath(hero["cmd"], ROOT)},
        "opponents": {o["name"]: {"id": uci_id(o["cmd"]), "sha": sha256(o["cmd"], 12), "cmd": os.path.relpath(o["cmd"], ROOT),
                                  "list_rating": o["list_rating"]} for o in opps},
        "git": git_state(),
        "host": {"cores": os.cpu_count(), "mem_gb": round(os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES") / 2**30, 1), "cpu": next((l.split(":", 1)[1].strip() for l in open("/proc/cpuinfo") if l.startswith("model name")), "?"),
                 "fastchess": subprocess.run([FASTCHESS, "--version"], capture_output=True, text=True).stdout.strip()},
        "command": " ".join(os.path.relpath(c, ROOT) if c.startswith(ROOT) else c for c in cmd),
    }

    print(f"[match] {a.label}: {hero['name']} vs {', '.join(o['name'] for o in opps)} | {limit} | "
          f"{a.rounds} pairs/opponent | concurrency {a.concurrency}", flush=True)
    sprt_result, llr = None, None
    with CpuLock(f"match:{a.label}"):
        meta["host"]["loadavg_start"] = open("/proc/loadavg").read().split()[:3]
        status("RUNNING")
        t0 = time.time()
        with open(os.path.join(out, "fastchess.log"), "w") as log:
            p = subprocess.Popen(cmd, cwd=out, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors="replace")
            noisy = ("Warning; PV", "Info; ", "Position; ", "Moves; ")
            for line in p.stdout:
                if line.startswith(noisy[1:]):
                    continue                       # fastchess echoes context for each warning: skip the bulk
                log.write(line)
                if line.startswith("Finished game"):
                    log.flush()
                if line.startswith(noisy[0]):
                    continue
                m = re.search(r"LLR: (-?[\d.]+) (?:\([^)]*%\) )?\((-?[\d.]+), (-?[\d.]+)\)", line)
                if m:
                    llr = [float(m.group(i)) for i in (1, 2, 3)]
                if line.startswith(("Elo:", "LLR", "Games:", "Results of", "Warning", "Error", "Fatal")) or "disconnect" in line or "timeout" in line.lower():
                    print("  " + line.rstrip(), flush=True)
            rc = p.wait()
            log.flush()
            os.fsync(log.fileno())
        meta["wall_seconds"] = round(time.time() - t0)
        meta["host"]["loadavg_end"] = open("/proc/loadavg").read().split()[:3]
    meta["fastchess_exit"] = rc

    if not os.path.exists(pgn):
        sys.exit(f"no PGN produced (fastchess exit {rc}); see {rel_dir}/fastchess.log")
    res = analyse(pgn, hero["name"], [o["name"] for o in opps])
    if a.sprt and llr:
        sprt_result = (f"H1 accepted (LLR {llr[0]:.2f} ≥ {llr[2]:.2f})" if llr[0] >= llr[2] else
                       f"H0 accepted (LLR {llr[0]:.2f} ≤ {llr[1]:.2f})" if llr[0] <= llr[1] else
                       f"inconclusive (LLR {llr[0]:.2f} in ({llr[1]:.2f}, {llr[2]:.2f}))") + f" [{a.sprt[0]:g}, {a.sprt[1]:g}]"
    meta["sprt_result"] = sprt_result
    meta["results"] = res
    meta["valid"] = True
    # Durability order: compressed PGN on disk and verified BEFORE the raw PGN is removed,
    # result.json before the ledger line, ledger line fsynced before HISTORY is regenerated.
    with open(pgn, "rb") as fi, open(pgn + ".gz.tmp", "wb") as raw:
        with gzip.GzipFile(fileobj=raw, mode="wb") as fo:
            shutil.copyfileobj(fi, fo)
        raw.flush()
        os.fsync(raw.fileno())
    os.replace(pgn + ".gz.tmp", pgn + ".gz")
    fsync_dir(out)
    with gzip.open(pgn + ".gz", "rb") as chk:
        if chk.read() != open(pgn, "rb").read():
            sys.exit("compressed PGN does not match the raw PGN - raw file kept, nothing recorded")
    os.remove(pgn)
    for junk in ("config.json",):
        try:
            os.remove(os.path.join(out, junk))
        except OSError:
            pass
    write_durable(os.path.join(out, "result.json"), json.dumps(meta, indent=1))
    if not a.no_ledger:
        with open(os.path.join(BENCH, "ledger.jsonl"), "a") as f:
            f.write(json.dumps(meta) + "\n")
            f.flush()
            os.fsync(f.fileno())
        fsync_dir(BENCH)
        regenerate_history()
    status("COMPLETE" + ("" if not a.no_ledger else " (scratch, not in ledger)"))

    print(f"\n=== {a.label} ({meta['wall_seconds']} s, load {meta['host']['loadavg_start'][0]}→{meta['host']['loadavg_end'][0]}) ===")
    for opp, o in res["per_opponent"].items():
        print(f"{hero['name']} vs {opp}: +{o['wins']} ={o['draws']} -{o['losses']}  ({o['games']} games, {100 * o.get('score', 0):.1f}%)  "
              f"Elo {o.get('elo')} [{o.get('elo_lo')}, {o.get('elo_hi')}] 95% {o['ci_model']}" + (f"  penta {o['penta']}" if o.get("penta") else ""))
    if sprt_result:
        print("SPRT:", sprt_result)
    for n, e in res["engine_stats"].items():
        print(f"  {n}: avg depth {e['avg_depth']}, avg {e['avg_move_s']} s/move, median nps {e.get('median_nps', e.get('avg_nps'))}")
    if res["abnormal_terminations"]:
        print("  !! abnormal terminations (loser):", json.dumps(res["abnormal_terminations"]))
    print(f"results: {rel_dir}/result.json" + ("" if a.no_ledger else "  (ledger + HISTORY.md updated)"))


if __name__ == "__main__":
    main()
