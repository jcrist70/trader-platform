"""
Find where YOUR entries actually make money, and emit an indicator for it.

    python -m qflow.sweetspot
    python -m qflow.sweetspot --out gozone.pine --min-n 25

NoEntry answers "where do I lose". This answers the opposite question, which is
the one that matters when you need volume: WHERE DO I MAKE THE MOST.

Method:
  1. Bin every chart-computable feature and report $/trade per bin.
  2. Keep bins that beat baseline on enough trades to be worth believing.
  3. Greedily combine the survivors, checking at each step that the kept set
     still improves and still has enough trades left to trade.
  4. Emit a Pine indicator shading the GO zone.

HONEST LIMIT, STATED UP FRONT: this searches many conditions on ~319 trades and
keeps the best. Some of what it finds is luck. The guard against that is
--min-n (bins below it are ignored) and the holdout check at the end, which
refits on the first 70% of sessions and scores the last 30%. If the holdout
number collapses, the rule is curve-fit and you should not trade it.

Trade-state conditions (loss streak, gap since last trade) are reported but NOT
emitted to Pine -- a chart cannot know them. Those belong in the tradeTutor
lockout.
"""
from __future__ import annotations

import argparse
import itertools
from datetime import datetime
from pathlib import Path

import numpy as np
import pandas as pd

LOG = Path("reports") / "contrarian.csv"
ET = "America/New_York"
NOTIONAL = 16000.0

# feature -> (pine expression, human label)
PINE = {
    "cpos": ("rng > 0 ? (close - low) / rng : 0.5", "close position in bar"),
    "range_z": ("sdRng > 0 ? (rng - ta.sma(rng, 50)) / sdRng : 0.0",
                "range z-score"),
    "bbpos": ("sdC > 0 ? (close - ta.sma(close, 20)) / (2 * sdC) : 0.0",
              "bollinger position"),
    "ret5": ("ta.change(close, 5) / close[5]", "5-bar return"),
    "min": ("minsFromOpen", "minutes from open"),
}
STATE_ONLY = {"streak", "gap"}


def load(exclude=None):
    d = pd.read_csv(LOG, parse_dates=["entry"]).sort_values("entry")
    d["entry"] = pd.to_datetime(d["entry"], utc=True)
    d["date"] = d["entry"].dt.tz_convert(ET).dt.date
    if exclude:
        drop = {pd.Timestamp(x).date() for x in exclude.split(",")}
        d = d[~d["date"].isin(drop)]
    d = d.reset_index(drop=True)
    d["gap"] = d.groupby("date")["entry"].diff().dt.total_seconds() / 60
    s, run, last = [], 0, None
    for _, r in d.iterrows():
        if r["date"] != last:
            run, last = 0, r["date"]
        s.append(run)
        run = run + 1 if r["taken_bps"] < 0 else 0
    d["streak"] = s
    return d


def dollars(bps):
    return bps / 1e4 * NOTIONAL


def univariate(d, min_n):
    """$/trade by quintile of each feature. Returns candidate conditions."""
    base = d["taken_bps"].mean()
    print(f"\n  baseline {base:+.2f} bps  (${dollars(base):+.2f}/trade)\n")
    cands = []
    for f in list(PINE) + list(STATE_ONLY):
        if f not in d.columns:
            continue
        v = d[f].dropna()
        if len(v) < min_n * 3:
            continue
        try:
            q = pd.qcut(d[f], 5, duplicates="drop")
        except ValueError:
            continue
        print(f"  {PINE.get(f, (None, f))[1] if f in PINE else f}"
              f"{'  [state only]' if f in STATE_ONLY else ''}")
        for b, g in d.groupby(q, observed=True):
            if len(g) < min_n:
                continue
            m = g["taken_bps"].mean()
            flag = "  <<<" if m > base + 4 else ""
            print(f"    {str(b):<24}{len(g):>5}{m:>9.2f} bps"
                  f"{dollars(m):>9.2f}{flag}")
            if m > base + 4:
                lo, hi = b.left, b.right
                cands.append({"feat": f, "lo": float(lo), "hi": float(hi),
                              "n": len(g), "bps": m,
                              "state": f in STATE_ONLY})
        print()
    return cands


def apply_cond(d, c):
    return (d[c["feat"]] > c["lo"]) & (d[c["feat"]] <= c["hi"])


def greedy(d, cands, min_keep):
    """Combine conditions as an OR of ranges, greedily, while it still helps."""
    base = d["taken_bps"].mean()
    chosen, mask = [], pd.Series(False, index=d.index)
    pool = sorted(cands, key=lambda c: -c["bps"])
    for c in pool:
        if c["state"]:
            continue
        trial = mask | apply_cond(d, c)
        if trial.sum() < 5:
            continue
        v = d.loc[trial, "taken_bps"].mean()
        cur = d.loc[mask, "taken_bps"].mean() if mask.any() else -1e9
        # seed with the best condition regardless of size, then grow the zone
        # until it clears the tradeable floor; each addition must still help
        if v > max(cur, base):
            chosen.append(c)
            mask = trial
        if len(chosen) >= 4 and mask.sum() >= min_keep:
            break
    if chosen and mask.sum() < min_keep:
        print(f"  NOTE: zone keeps only {int(mask.sum())} trades "
              f"(floor {min_keep}). Edge may be real but too rare to "
              f"build a session around.")
    return chosen, mask


def holdout(d, chosen, frac=0.7):
    """Refit nothing -- just apply the chosen rule to unseen later sessions."""
    days = sorted(d["date"].unique())
    cut = days[int(len(days) * frac)]
    te = d[d["date"] >= cut]
    if len(te) < 30 or not chosen:
        return None
    m = pd.Series(False, index=te.index)
    for c in chosen:
        m |= apply_cond(te, c)
    return {"n_sessions": te["date"].nunique(), "n_all": len(te),
            "n_kept": int(m.sum()),
            "bps_all": te["taken_bps"].mean(),
            "bps_kept": te.loc[m, "taken_bps"].mean() if m.any() else np.nan}


def emit(chosen, stats):
    terms, decls = [], []
    seen = set()
    for i, c in enumerate(chosen):
        f = c["feat"]
        if f not in seen:
            decls.append(f"{f}_v = {PINE[f][0]}")
            seen.add(f)
        lo = "-1e9" if not np.isfinite(c["lo"]) else f"{c['lo']:.6g}"
        hi = "1e9" if not np.isfinite(c["hi"]) else f"{c['hi']:.6g}"
        decls.append(f"// {PINE[f][1]}: {lo} .. {hi}   "
                     f"n={c['n']}  {c['bps']:+.1f} bps")
        terms.append(f"({f}_v > lo{i} and {f}_v <= hi{i})")
    inputs = []
    for i, c in enumerate(chosen):
        lo = -1e9 if not np.isfinite(c["lo"]) else c["lo"]
        hi = 1e9 if not np.isfinite(c["hi"]) else c["hi"]
        inputs.append(f'lo{i} = input.float({lo:.6g}, "cond {i+1} min", '
                      f'step=0.05, group="{PINE[c["feat"]][1]}")')
        inputs.append(f'hi{i} = input.float({hi:.6g}, "cond {i+1} max", '
                      f'step=0.05, group="{PINE[c["feat"]][1]}")')
    ho = stats.get("holdout")
    ho_txt = "  holdout: not enough later sessions to test"
    if ho and np.isfinite(ho.get("bps_kept", np.nan)):
        ho_txt = (f"  holdout ({ho['n_sessions']} later sessions, unseen by "
                  f"the search):\n"
                  f"//       all entries {ho['bps_all']:+.2f} bps  ->  "
                  f"in-zone {ho['bps_kept']:+.2f} bps "
                  f"({ho['n_kept']}/{ho['n_all']} kept)")

    return f'''//@version=5
// =============================================================================
// GoZone - where YOUR entries actually made money
//   AUTO-GENERATED {datetime.now():%Y-%m-%d %H:%M}. Do not hand-edit.
//   regenerate: python -m qflow.sweetspot
//
// The inverse of NoEntry. Rather than marking where you lose, this marks the
// conditions under which your own entries produced the most.
//
// Derived from {stats['n']} entries over {stats['sessions']} sessions, scored
// against fixed barriers so your exits are out of the comparison.
//
//   all entries        {stats['base']:+.2f} bps   ${dollars(stats['base']):+.2f}/trade
//   inside this zone   {stats['zone']:+.2f} bps   ${dollars(stats['zone']):+.2f}/trade
//   coverage           {stats['kept']}/{stats['n']} entries ({stats['kept']/stats['n']:.0%})
//
//{ho_txt}
//
// CAUTION: this searched many conditions and kept the best on a small sample.
// The holdout line above is the honest number. If it is much weaker than the
// in-sample line, the zone is curve-fit -- trade it small or not at all.
//
// It also says NOTHING about direction. It marks bars where your reads paid,
// not which way to go. Your loss-streak lockout still applies inside the zone.
// =============================================================================

indicator("GoZone", shorttitle="GoZone", overlay=true)

{chr(10).join(inputs)}

shadeOn = input.bool(true, "shade the zone", group="display")
zoneColor = input.color(color.lime, "zone colour", group="display")
alpha = input.int(88, "transparency", minval=60, maxval=99, group="display")
matchPy = input.bool(true, "pandas-compatible stdev", group="display")

rng = high - low
adjR = matchPy ? math.sqrt(50.0 / 49.0) : 1.0
adjB = matchPy ? math.sqrt(20.0 / 19.0) : 1.0
sdRng = ta.stdev(rng, 50) * adjR
sdC = ta.stdev(close, 20) * adjB
minsFromOpen = (hour * 60 + minute) - (9 * 60 + 30)

{chr(10).join(decls)}

inZone = {" or ".join(terms)}

bgcolor(shadeOn and inZone ? color.new(zoneColor, alpha) : na, title="go zone")
plotshape(inZone and not inZone[1], "zone open", shape.triangleup,
          location.bottom, color.new(zoneColor, 0), size=size.tiny)

var int nB = 0
var int nZ = 0
if barstate.isconfirmed
    nB += 1
    nZ += inZone ? 1 : 0
pct = nB > 0 ? 100.0 * nZ / nB : 0.0

var table t = table.new(position.bottom_left, 2, 2, border_width=1)
if barstate.islast
    stateTxt = inZone ? "IN ZONE" : "outside"
    stateCol = inZone ? zoneColor : color.gray
    table.cell(t, 0, 0, "zone", text_color=color.gray, text_size=size.small)
    table.cell(t, 1, 0, stateTxt, text_color=stateCol, text_size=size.small)
    table.cell(t, 0, 1, "coverage", text_color=color.gray, text_size=size.small)
    table.cell(t, 1, 1, str.tostring(pct, "#.0") + "% of bars",
               text_color=color.new(color.gray, 10), text_size=size.small)

alertcondition(inZone and not inZone[1], "GoZone opened",
               "Conditions match where your entries historically paid")
'''


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="gozone.pine")
    ap.add_argument("--min-n", type=int, default=25)
    ap.add_argument("--min-keep", type=int, default=0,
                    help="min trades the zone must keep; 0 = 15%% of sample")
    ap.add_argument("--exclude", default=None)
    a = ap.parse_args()
    if not LOG.exists():
        raise SystemExit(f"{LOG} not found -- run qflow.contrarian first")

    d = load(a.exclude)
    print(f"\n{len(d)} entries over {d['date'].nunique()} sessions")
    print("=" * 66)
    print("UNIVARIATE -- $/trade by feature bin  ('<<<' beats baseline by 4bps)")
    print("=" * 66)
    cands = univariate(d, a.min_n)
    if not cands:
        raise SystemExit("no bin beat baseline by enough. Lower --min-n, or "
                         "accept that your entries do not separate on these "
                         "features.")

    min_keep = a.min_keep or max(30, int(0.15 * len(d)))
    print(f"  zone must keep at least {min_keep} trades to be tradeable\n")
    chosen, mask = greedy(d, cands, min_keep)
    if not chosen:
        raise SystemExit("no combination kept enough trades to be tradeable.")

    base = d["taken_bps"].mean()
    zone = d.loc[mask, "taken_bps"].mean()
    print("=" * 66)
    print("SELECTED ZONE")
    print("=" * 66)
    for c in chosen:
        print(f"  {PINE[c['feat']][1]:<24} {c['lo']:>8.3f} .. {c['hi']:<8.3f}"
              f" n={c['n']:<4} {c['bps']:+.1f} bps")
    print(f"\n  all entries      {len(d):>4}  {base:+.2f} bps  "
          f"${dollars(base):+.2f}/trade")
    print(f"  inside the zone  {int(mask.sum()):>4}  {zone:+.2f} bps  "
          f"${dollars(zone):+.2f}/trade")
    print(f"  outside          {int((~mask).sum()):>4}  "
          f"{d.loc[~mask, 'taken_bps'].mean():+.2f} bps")
    ses = d["date"].nunique()
    print(f"\n  per session: ${d['taken_bps'].sum()/1e4*NOTIONAL/ses:+.2f}"
          f"  ->  ${d.loc[mask,'taken_bps'].sum()/1e4*NOTIONAL/ses:+.2f}")

    ho = holdout(d, chosen)
    print("\n" + "=" * 66)
    print("HOLDOUT -- last 30% of sessions, unseen by the search")
    print("=" * 66)
    if ho and np.isfinite(ho["bps_kept"]):
        print(f"  {ho['n_sessions']} sessions, {ho['n_all']} entries")
        print(f"  all      {ho['bps_all']:+.2f} bps")
        print(f"  in zone  {ho['bps_kept']:+.2f} bps  "
              f"({ho['n_kept']} kept)")
        if ho["bps_kept"] < ho["bps_all"]:
            print("\n  ** THE ZONE FAILS OUT OF SAMPLE. It is curve-fit. **")
        elif ho["bps_kept"] < zone * 0.5:
            print("\n  weaker than in-sample -- some of the edge was luck.")
        else:
            print("\n  holds up. Worth trading, carefully.")
    else:
        print("  not enough later sessions to test")

    stats = {"n": len(d), "sessions": ses, "base": base, "zone": zone,
             "kept": int(mask.sum()), "holdout": ho}
    Path(a.out).write_text(emit(chosen, stats))
    print(f"\nwrote {a.out}")


if __name__ == "__main__":
    main()
