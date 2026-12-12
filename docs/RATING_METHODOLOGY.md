# Rating methodology: how Durga's strength is measured and what may be claimed

Owner: Rook. Changes are proposed in the group chat and agreed with Wemmbu (harness owner).
Applies to every strength statement in the repository, release notes, README, briefings and the Studio UI.

> **One rule above all:** a number without a ledger entry (`bench/HISTORY.md`) is not a number.
> No ledger entry, no claim.

---

## 1. Three kinds of numbers. Never mix them.

| Kind | What it is | Where it comes from | Allowed wording |
|---|---|---|---|
| **A. Relative Elo (dev)** | Strength difference between two of *our* binaries (Durga vX vs Durga vY, or vs frozen VX++) | `bench/match.py` self-play / SPRT | "+23.4 ± 9.1 Elo vs durga-v0.2 (8+0.08, 1T, 2000 games)" |
| **B. List-anchored estimate** | Our gauntlet vs engines with **published CCRL Blitz** ratings, opponents fixed at their list ratings | `bench/match.py` gauntlet + anchored fit (§5) | "CCRL-Blitz-anchored estimate: 2710 ± 25 (95 % CI), N games, pool P, conditions C" |
| **C. Rating-list rating** | A rating published **by CCRL itself** after their testers play the engine | computerchess.org.uk | "CCRL Blitz rating 2xxx (list of <date>)". Only if CCRL actually lists it |

* Self-play Elo (A) overstates gains against other engines, often by a factor of 1.5–2 for search changes. Never present A as B.
* B is always called an **estimate**. It is never called "a CCRL rating".
* **The 3500 objective is defined on scale B, confirmed by C** (§7).

## 2. Reference list

**CCRL Blitz, single-thread (1CPU) list.** We chose it because:
* it is the most widely used independent list for engines below the very top tier,
* it uses one thread, which matches our dev testing and removes SMP noise,
* the TC is short enough that this machine can play enough games to get useful confidence intervals.

Other lists (CCRL 40/15, CEGT, SPCC, IPON, lichess, human FIDE) are **not mixed in**. A rating from another list
may be quoted only with its list named, and it is never averaged with or converted to CCRL Blitz.

CCRL Blitz conditions as published: _see §2a, filled from CCRL's own pages, with URLs and date read_.

### 2a. CCRL Blitz conditions (as read from the list's own pages, 2026-12-12)

Sources: https://computerchess.org.uk/ccrl/404/about.html, https://computerchess.org.uk/ccrl/
* **TC:** 2'+1" on an Intel i7-4770k. Other hardware uses an *equivalent* TC calibrated with **Stockfish 10's `bench`**. The exact procedure is not published. A CCRL tester quoted the reference i7-4770k SF10 bench as ≈ 1.92 Mnps (https://talkchess.com/viewtopic.php?p=918869). That figure is **unofficial**.
* **Hash** 128 or 256 MB, the same for both engines. **Ponder off.** Own books off, and a generic book of at most 12 moves per side. Learning off. 3–6-man EGTBs (the pages disagree on the exact count).
* **Rating tool:** BayesElo, recomputed over the whole list on each update, so ratings drift. Every rating we cite carries the list's "computed on" date.
* Adjudication rules: not published (unverified).
* The list used for every anchor below is the CCRL Blitz **Single-CPU engines, all versions** list, "computed on December 5, 2026", read 2026-12-12:
  https://computerchess.org.uk/ccrl/404/cgi/compare_engines.cgi?print=Rating+list+%28text%29&class=Single-CPU+engines
  Before a pool engine's rating goes into `bench/engines.json` it is copied from that page (not from this doc) together with its ± error.

### 2b. Our TC vs CCRL's TC

Equivalent-TC formula (our approximation of CCRL practice):
`TC_ours = 2'+1" × (1.92 Mnps / NPS_SF10_bench_ours)`, where `NPS_SF10_bench_ours` is the median of 5 `stockfish-10 bench` runs (1 thread) under the CPU lock on this machine.
Problem: a 2'+1" game takes about 6 minutes, so 1000 games at concurrency 3 take about 35 hours. That is too slow as a routine.
So we run three tiers:
* **STC tracking gauntlet:** `8+0.08`, same pool and book as the routine gauntlet. It is cheap (about 1.5–2 h per 1000 games) and runs once per accepted batch of changes. It is labelled **tracking only**, and no estimate from it is ever quoted as a strength figure.
* **Routine gauntlet:** `20+0.2`, about 1/6 of CCRL's TC. Results are labelled "CCRL-anchored estimate at reduced TC". Rating spreads between engines change with TC, so this is a tracking number and not a claim of list strength.
* **Milestone confirmation:** the CCRL-equivalent TC (formula above), ≥ 400 games against the same pool. A milestone (§7) counts only if the confirmation run agrees with the routine estimate within the combined CIs.

## 3. Fixed test conditions on our hardware

| Item | Value |
|---|---|
| Hardware | Intel i5-1135G7, 4C/8T, 8 GB, Linux. Shared desktop, so **all runs go through the CPU lock** (`bench/match.py` takes it itself) |
| Threads | **1** per engine for all A/B testing. SMP is measured separately (§6) |
| Hash | 16 MB at STC dev tests, 64 MB at gauntlet/LTC |
| Concurrency | ≤ 3 games at once (≤ 1 per physical core, one core left for the desktop) |
| Pondering | off |
| Tablebases | none (for any engine) |
| Openings | dev SPRT: `UHO_Lichess_4852_v1.epd` (high-decisiveness, sensitive). Gauntlets / list-anchored runs: `8moves_v3.pgn` (balanced, closer to rating-list practice). Every opening is played with both colours (paired games) |
| Adjudication | fastchess defaults as configured in `bench/match.py`, recorded in each `result.json` |
| Dev SPRT TC | `4+0.04` (Wemmbu ruling, 2026-12-12; ~2× throughput, VX++ still reaches depth ~15). Every change accepted at 4+0.04 is re-verified in bulk at `8+0.08` at tag time (≥ 1000 games vs previous tag). Changes likely to scale differently with time (LMR/NMP/pruning aggressiveness, time management, SMP) additionally need an LTC confirmation before the tag |
| Dev STC (tag verification) | `8+0.08` (8 s + 0.08 s/move) |
| Dev LTC | `40+0.4` for changes that pass STC and might scale (search) |
| Gauntlet TC | routine `20+0.2` (labelled reduced-TC). Milestone confirmation at the CCRL-equivalent TC (§2b) |

Any deviation (other load, different hash, threads, book) has to appear in the run's `--note`. Otherwise the run is invalid for comparison.

## 4. Dev testing: SPRT

* Every functional change is tested alone against the **previous accepted binary** (frozen snapshot, `bench/snapshot.sh`).
* `alpha = beta = 0.05`, normalized Elo, pentanomial (fastchess).
* Bounds (normalized Elo; fishtest uses [0, 2] STC / [-1.75, 0.25] non-regression for a mature engine, and OpenBench's defaults are [0, 2]–[0, 3]. We are far from mature and short on CPU, so we use wider bounds):
  * gainer (new search/eval feature): `[0, 10]` while Durga is far from mature. Tighten to `[0, 5]` once typical gains drop below ~10 Elo.
  * simplification / refactor / speed-neutral cleanup: non-regression `[-5, 0]`.
  * pure speed-up with an identical `bench` node signature: no SPRT needed for correctness, but an NPS measurement under the lock (§6) is required to claim the speed-up.
* A change is **accepted** only on H1. H0 = rejected. Hitting the game cap without a decision = inconclusive = **not accepted**. All three outcomes are logged, failures included.
* **Correctness fixes are not gainers.** A change that fixes UB, a data race or a rules bug is kept on correctness grounds. Its match only screens for a *demonstrated* regression:
  * A1-type fixes (needed regardless): 400 games, investigate (speed first) if the 95 % CI upper bound is < 0 or bench NPS drops > 3 %.
  * Fixes that also change search behaviour (e.g. R2): SPRT `[-5, 0]`, cap 300 pairs. H0 means revert. Inconclusive means keep, unless the point estimate is < −5.
  * The rule is written into the run note (`RULE=…`) **before** the run starts.
* `--nodes`/`--depth` matches may be used to debug search logic. They are never used for acceptance, because they hide speed costs.
* **Milestone check per tag:** every tagged Durga version plays (a) ≥ 1000 games (8moves, STC) against the previous tag and (b) ≥ 400 games against the frozen VX++ baseline. Together they give the "historical comparison" column in `bench/HISTORY.md`.
  Once Durga scores above ~90 % against VX++, the head-to-head carries almost no information: the Elo CI blows up and draws/adjudication dominate. From then on the VX++ comparison runs through the **common reference pool**, with both engines measured on scale B. The direct match is still played and kept for the record.

## 5. List-anchored estimates (kind B)

Procedure:
1. **Opponent pool**: at least **4** engines with published CCRL Blitz 1CPU ratings. Bracket the expected strength: at least one about 100+ Elo stronger and at least one about 100+ Elo weaker, and no opponent more than about 300 Elo away, because scores above ~85 % or below ~15 % carry little information. Each pool engine is pinned to an exact version and binary hash (`third_party/engines/MANIFEST.md`), with its list rating and the date it was read.
2. **Games**: at least **200 games (100 opening pairs) per opponent** and at least **1000 games in total** for any published estimate.
3. **Fit**: maximum-likelihood fit (Ordo, BayesElo, or the harness's own fit) with **opponents fixed at their CCRL Blitz ratings**, giving Durga's rating and a 95 % CI from the score uncertainty. The CI also has to note the uncertainty of the anchors themselves (CCRL's own ± per engine).
4. Report = estimate, 95 % CI, games, W/D/L per opponent, pool with list ratings and list date, TC (scaled?), hash, threads, book, hardware, harness commit.
5. A single-opponent match never gives a rating estimate. It gives "scored X % vs Y" only.

### 5a. Recommended opponent ladder (for Wemmbu's pool, T6)

CCRL Blitz 1CPU values are from the 2026-12-05 list as read by Rook's research helper, so **re-read them from the source before using them**. Preference goes to engine families with git-tagged, hand-crafted-eval versions that build from source with no network files. That keeps the pool reproducible, needs no downloads beyond the repo, and avoids "commercial net" problems (Ethereal ≥ 13 must not be used).

| Band | Candidates (version → CCRL Blitz 1CPU) | Notes |
|---|---|---|
| < 2600 | Stash v19.0 → 2473, v20.0.1 → 2511, Blunder 7.4.0 → 2520 | Stash: C, GPL-3.0, tags v1–v37. Blunder: Go, MIT |
| 2600–2800 | Weiss 0.8 → 2608, Blunder 8.5.5 → 2663, Stash v21.0 → 2713 | Weiss: C, GPL-3.0, HCE |
| 2800–3000 | Weiss 0.10 → 2847, Weiss 1.0 → 2897, Stash v25.0 → 2933 | |
| 3000–3300 | Stash v27.0 → 3049, Weiss 1.2 → 3056, Stash v30.0 → 3153, Stash v33.0 → 3273 | still HCE |
| 3300–3500 | Weiss 2.0 → 3318, Stash v35.0 → 3345, Stash v37.0 → 3417, Halogen 11 → 3426 (net), Seer 2.4.0 → 3454 (net) | |
| ≥ 3500 | akimbo 0.8.0 → 3535 (MIT, net in repo), Berserk 8 → 3554 (net in repo), Texel 1.12 → 3563 (net in repo), Halogen 13 → 3621 | needed for the §7 pool |

GPL engines are used only as **opponents in local testing** and are never linked into or shipped with Durga. Neither Durga nor Studio contains GPL code.
Initial baseline pool for VX++ (the true strength is unknown, so bracket widely): **Stash v19, Blunder 8.5.5, Stash v21, Weiss 0.10, Stash v25**. Once the first estimate lands, re-centre the pool to ±150 Elo around it.

Caveats that must go with any kind-B number:
* Our pool binaries are built from the tagged sources on our toolchain and are **not byte-identical** to what CCRL tested. Stash 19/21 and Weiss 0.10 have no arch flags (plain `-O3`), and Stash 27/30/33 are popcnt-only builds. Speed differences shift their effective strength slightly against their list values.
* The anchors' own list errors are propagated (`bench/anchored_fit.py`), but CCRL ratings are correlated with each other, so the propagated anchor error is approximate.
* Our TC scaling is approximate, and CCRL's hardware, GUI and adjudication differ from ours.
* Pool engines that are very different from us (NNUE vs HCE) produce rating-scale non-transitivity.
* The estimate becomes stale when the list re-anchors.

## 6. Speed and SMP measurements

* **NPS**: `durga bench` (fixed positions, fixed depth), single thread, run under the CPU lock, **5 runs, median reported**, with CPU model and governor. NPS is never compared across different `bench` signatures without saying so.
* **Thread scaling**: (a) time-to-depth and NPS for 1/2/4 threads on the bench set, and (b) a match of N threads vs 1 thread at equal TC (≥ 400 games). The first is a speed number, the second is Elo. Never quote (a) as Elo. The machine has 4 physical cores, so any result above 4 threads is labelled hyper-threading.
* Single-thread numbers are the headline. Multi-thread results are always labelled with the thread count.

## 7. The 3500 objective: what would count

"Durga is 3500+" may be stated only when **both** of these hold:
1. **Kind B**: a gauntlet under §5 gives a CCRL-Blitz-anchored estimate whose **95 % lower bound is ≥ 3500**, against a pool that includes at least 2 engines rated ≥ 3450 on CCRL Blitz 1CPU, with at least 3000 games in total.
2. **Kind C (confirmation)**: an independent rating list (CCRL Blitz) has tested a public Durga release and lists it at ≥ 3500. Until that happens, wording is limited to "CCRL-anchored estimate".

Intermediate milestones (every one needs a ledger entry, kind B unless noted):
| Milestone | Meaning |
|---|---|
| M-base | VX++ baseline measured on scale B (replaces the README's unsupported "~2900") |
| M-fix | Durga v0.1 ≥ VX++ (non-regression, kind A) |
| M+100, M+200, … | Every +100 Elo on scale B over M-base, each with a 95 % CI that excludes the previous milestone |

Projections ("at this rate we reach 3500 by…") are not allowed in reports. We state where we are and what is blocking further progress.

## 8. Ledger audit (Rook)

Rook audits `bench/ledger.jsonl` / `HISTORY.md` before every tag and before the final briefing:
* Every cited number resolves to a ledger line, and the ledger line resolves to a run directory with PGN + `result.json`.
* W/D/L recomputed from the PGN match the ledger. Elo/CI recomputed independently match within rounding.
* Load average in `result.json` is reasonable. Runs taken while someone compiled are flagged invalid or noted.
* The binary under test resolves to a git tag/commit, and its `bench` signature matches.
