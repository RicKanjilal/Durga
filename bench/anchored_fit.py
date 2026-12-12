#!/usr/bin/env python3
"""List-anchored rating estimate (kind B in docs/RATING_METHODOLOGY.md §5).

    bench/anchored_fit.py --hero vxpp --labels 'g0-vxpp-*' --name vxpp-baseline-stc [--record]

Pools every ledger run whose label matches --labels and whose engine under test is --hero,
keeps the opponents that have a verified `list_rating` in bench/engines.json, and fits ONE
rating R for the hero with all opponents fixed at their list ratings:

    solve   sum_i N_i * ( s_i - E(R - R_i) ) = 0 ,   E(d) = 1 / (1 + 10^(-d/400))

(the maximum-likelihood condition of the logistic model). Uncertainty:
  * score part : delta method on the per-opponent score standard errors (pentanomial when the
                 run has complete opening pairs, trinomial otherwise);
  * anchor part: each opponent's own list error (its published +/-) propagated with the weight
                 that opponent has in the fit.
The result is an ESTIMATE on that list's scale under OUR conditions, never "a rating".
With --record it is written to bench/anchored/<name>.json and shown in bench/HISTORY.md.
"""
import argparse, fnmatch, json, math, os, sys

BENCH = os.path.dirname(os.path.abspath(__file__))
LN10_400 = math.log(10) / 400.0


def expected(d):
    return 1.0 / (1.0 + 10 ** (-d / 400.0))


def score_se(o):
    """standard error of the mean score for one opponent block of result.json"""
    n = o["games"]
    penta = o.get("penta")
    if penta and sum(penta) * 2 == n:
        pairs = sum(penta)
        xs = [0.0, 0.25, 0.5, 0.75, 1.0]
        mean = sum(c * x for c, x in zip(penta, xs)) / pairs
        var = sum(c * (x - mean) ** 2 for c, x in zip(penta, xs)) / pairs
        return math.sqrt(var / pairs)
    s = (o["wins"] + 0.5 * o["draws"]) / n
    var = (o["wins"] * (1 - s) ** 2 + o["draws"] * (0.5 - s) ** 2 + o["losses"] * s ** 2) / n
    return math.sqrt(var / n)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--hero", required=True, help="engine-under-test alias as used in the runs")
    ap.add_argument("--labels", required=True, help="glob over run labels, e.g. 'g0-vxpp-*'")
    ap.add_argument("--name", required=True, help="name of this estimate")
    ap.add_argument("--record", action="store_true", help="store in bench/anchored/ and show in HISTORY.md")
    a = ap.parse_args()

    ratings = {k: v.get("list_rating") for k, v in json.load(open(os.path.join(BENCH, "engines.json")))["engines"].items()}
    sys.path.insert(0, BENCH)
    from match import read_jsonl
    rows = read_jsonl(os.path.join(BENCH, "ledger.jsonl"))
    rows = [r for r in rows if r.get("valid", True) and r["hero"]["name"] == a.hero and fnmatch.fnmatch(r["label"], a.labels)]
    if not rows:
        sys.exit("no matching valid ledger runs")
    conds = {(r["limit"], r["threads"], r["hash"], r["book"], r["hero"]["sha"]) for r in rows}
    if len(conds) > 1:
        sys.exit("runs do not share one condition set (limit, threads, hash, book, hero binary):\n  " + "\n  ".join(map(str, sorted(conds))))

    pool, skipped = {}, []
    for r in rows:
        for opp, o in r["results"]["per_opponent"].items():
            lr = ratings.get(opp)
            if not lr or lr.get("value") is None:
                skipped.append(opp); continue
            p = pool.setdefault(opp, {"games": 0, "points": 0.0, "var_sum": 0.0, "w": 0, "d": 0, "l": 0, "rating": lr})
            n = o["games"]
            p["games"] += n; p["points"] += o["wins"] + 0.5 * o["draws"]
            p["w"] += o["wins"]; p["d"] += o["draws"]; p["l"] += o["losses"]
            p["var_sum"] += (n * score_se(o)) ** 2          # variance of the points total of this block
    if len(pool) < 1:
        sys.exit("no opponent in these runs has a verified list_rating in bench/engines.json (skipped: %s)" % sorted(set(skipped)))

    tot_points = sum(p["points"] for p in pool.values())
    tot_games = sum(p["games"] for p in pool.values())
    if tot_points <= 0 or tot_points >= tot_games:
        sys.exit(f"hero scored {tot_points}/{tot_games} against the rated pool: a 0% or 100% score has no finite "
                 "maximum-likelihood rating. Re-centre the pool (methodology §5) - nothing recorded.")

    def resid(R):
        return sum(p["points"] - p["games"] * expected(R - p["rating"]["value"]) for p in pool.values())
    lo, hi = 0.0, 5000.0
    for _ in range(80):
        mid = (lo + hi) / 2
        lo, hi = (mid, hi) if resid(mid) > 0 else (lo, mid)
    R = (lo + hi) / 2
    slope = sum(p["games"] * LN10_400 * expected(R - p["rating"]["value"]) * (1 - expected(R - p["rating"]["value"])) for p in pool.values())
    se_score = math.sqrt(sum(p["var_sum"] for p in pool.values())) / slope
    var_anchor = 0.0
    for p in pool.values():
        e = expected(R - p["rating"]["value"])
        wgt = p["games"] * LN10_400 * e * (1 - e) / slope
        err = max(abs(p["rating"].get("plus", 0) or 0), abs(p["rating"].get("minus", 0) or 0))   # list's 95% half-width
        var_anchor += (wgt * err / 1.96) ** 2
    se_total = math.sqrt(se_score ** 2 + var_anchor)
    total_games = sum(p["games"] for p in pool.values())

    out = {
        "name": a.name, "hero": a.hero, "hero_id": rows[0]["hero"]["id"], "hero_sha": rows[0]["hero"]["sha"],
        "labels": sorted({r["label"] for r in rows}), "limit": rows[0]["limit"], "threads": rows[0]["threads"],
        "hash": rows[0]["hash"], "book": rows[0]["book"], "host": rows[0]["host"].get("cpu"),
        "estimate": round(R), "ci95_score_only": [round(R - 1.96 * se_score), round(R + 1.96 * se_score)],
        "ci95_with_anchor_error": [round(R - 1.96 * se_total), round(R + 1.96 * se_total)],
        "games": total_games, "opponents_used": len(pool), "opponents_skipped_unrated": sorted(set(skipped)),
        "pool": {k: {"list_rating": p["rating"], "games": p["games"], "w": p["w"], "d": p["d"], "l": p["l"],
                     "score": round(p["points"] / p["games"], 4),
                     "perf_vs_this_opponent": None if p["points"] in (0, p["games"]) else round(p["rating"]["value"] - 400 * math.log10(p["games"] / p["points"] - 1))}
                 for k, p in sorted(pool.items(), key=lambda kv: kv[1]["rating"]["value"])},
        "meets_methodology_s5": {"opponents>=4": len(pool) >= 4, "games>=1000": total_games >= 1000,
                                 "each>=200": all(p["games"] >= 200 for p in pool.values()),
                                 "one_opponent>=100_above": any(p["rating"]["value"] >= R + 100 for p in pool.values()),
                                 "one_opponent>=100_below": any(p["rating"]["value"] <= R - 100 for p in pool.values()),
                                 "none_more_than_300_away": all(abs(p["rating"]["value"] - R) <= 300 for p in pool.values())},
    }
    out["warnings"] = [f"score vs {k} is {100 * p['points'] / p['games']:.1f}% (outside 15-85%: carries little information)"
                       for k, p in pool.items() if not 0.15 <= p["points"] / p["games"] <= 0.85]
    print(json.dumps(out, indent=1))
    lists = {p["rating"].get("list") for p in pool.values()}
    print(f"\n{a.hero}: anchored estimate {out['estimate']}  95% CI {out['ci95_with_anchor_error']} "
          f"(score-only {out['ci95_score_only']}), {total_games} games vs {len(pool)} opponents, scale: {', '.join(map(str, lists))}, at {out['limit']}")
    for w in out["warnings"]:
        print("WARNING:", w)
    if not all(out["meets_methodology_s5"].values()):
        print("NOTE: does not meet methodology §5 minimums -> may not be quoted as an estimate:", out["meets_methodology_s5"])
    if a.record:
        d = os.path.join(BENCH, "anchored")
        os.makedirs(d, exist_ok=True)
        json.dump(out, open(os.path.join(d, a.name + ".json"), "w"), indent=1)
        import subprocess
        subprocess.run([sys.executable, os.path.join(BENCH, "match.py"), "--regen-history"], check=True)
        print("recorded: bench/anchored/%s.json (HISTORY.md regenerated)" % a.name)


if __name__ == "__main__":
    main()
