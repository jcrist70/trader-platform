"""
PROBE B -- how deep does a pullback go before the walk is over?

    python -m qflow.pullback --bb-touch 1.2
    python -m qflow.pullback --bb-touch 1.2 --by-age --by-side

This is fade-or-continue in its most literal form, and it produces a number
you are currently guessing: the stop distance.

The bbtouch sweep tests stops of 0.4 / 0.6 / 0.8 ATR because I picked those.
This measures the retracement distribution directly, so the stop can be set
where continuers and enders actually separate.

METHOD
------
Inside each walk, track the running extreme. At every bar compute the drawdown
from that extreme in ATR. Then ask whether the walk later exceeds the old
extreme (CONTINUED) or not (ENDED there).

That gives a survival curve: for a pullback of depth X, what share of walks
carry on? The stop belongs where the curve falls off -- deep enough that normal
retracements survive it, shallow enough that dead walks are cut.

TWO NUMBERS THAT MATTER
-----------------------
  P(continue | depth)   sets the stop
  cost of a wide stop   how much a survivor gives back before resuming

A stop at the 80th percentile of survivor depth keeps 80% of good trades. What
that costs is the other half of the trade-off and is reported alongside.
"""
from __future__ import annotations

import argparse

import numpy as np
import pandas as pd

from . import io as qio
from .config import BARS_DIR, PRIMARY
from .walks import find_walks, indicators


def pullbacks(f, walks):
    """Every bar inside every walk, with its drawdown and what followed."""
    c = f["_close"].to_numpy()
    hi = f["high"].to_numpy() if "high" in f else c
    lo = f["low"].to_numpy() if "low" in f else c
    atr_ = f["_atr"].to_numpy()
    rows = []
    for w in walks:
        i0, i1 = w["i0"], w["i1"]
        sgn = 1 if w["side"] == "up" else -1
        a0 = atr_[i0]
        if not np.isfinite(a0) or a0 <= 0:
            continue
        ext = c[i0]
        for k, i in enumerate(range(i0, i1 + 1)):
            ext = max(ext, c[i]) if sgn > 0 else min(ext, c[i])
            dd = (ext - c[i]) * sgn / a0          # drawdown from the extreme
            # did the walk later beat this extreme?
            fwd = c[i + 1:i1 + 1]
            if len(fwd) == 0:
                cont = 0
            else:
                cont = int((fwd.max() > ext) if sgn > 0 else (fwd.min() < ext))
            # how much further did it run, from here
            run = (c[i1] - c[i]) * sgn / a0
            rows.append({"side": w["side"], "age": k, "dd": dd,
                         "cont": cont, "run_left": run,
                         "bars_left": i1 - i, "walk_bars": w["bars"]})
    return pd.DataFrame(rows)


def survival(d, label=""):
    bins = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.65, 0.8, 1.0, 1.25, 1.5, 99]
    names = ["<0.1", "0.1-0.2", "0.2-0.3", "0.3-0.4", "0.4-0.5", "0.5-0.65",
             "0.65-0.8", "0.8-1.0", "1.0-1.25", "1.25-1.5", ">1.5"]
    d = d.copy()
    d["band"] = pd.cut(d["dd"], bins, labels=names)
    if label:
        print(f"\n  {label}")
    print(f"    {'drawdown (ATR)':<16}{'bars':>9}{'P(continue)':>13}"
          f"{'ATR left':>10}{'bars left':>11}")
    for b, g in d.groupby("band", observed=True):
        if len(g) < 50:
            continue
        print(f"    {str(b):<16}{len(g):>9,}{g['cont'].mean():>13.1%}"
              f"{g['run_left'].median():>10.2f}{g['bars_left'].median():>11.0f}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--symbol", default=PRIMARY)
    ap.add_argument("--bb-touch", type=float, default=1.2)
    ap.add_argument("--min-len", type=int, default=6)
    ap.add_argument("--min-atr", type=float, default=1.0)
    ap.add_argument("--by-side", action="store_true")
    ap.add_argument("--by-age", action="store_true")
    a = ap.parse_args()

    b = qio.load_symbol(BARS_DIR, a.symbol).sort_index()
    b = b[~b.index.duplicated(keep="last")]
    f = indicators(b)
    f["high"], f["low"] = b["high"], b["low"]
    walks = find_walks(f, a.min_len, a.min_atr, "both", a.bb_touch)
    print(f"{len(b):,} bars, {len(walks)} walks")

    d = pullbacks(f, walks)
    print(f"{len(d):,} in-walk bars")

    print(f"\n{'=' * 74}")
    print("SURVIVAL BY PULLBACK DEPTH")
    print("=" * 74)
    survival(d, "ALL WALKS")
    if a.by_side:
        for s, g in d.groupby("side"):
            survival(g, s.upper())

    # where does the curve break?
    print(f"\n{'=' * 74}")
    print("STOP PLACEMENT")
    print("=" * 74)
    surv = d[d["cont"] == 1]
    print(f"\n  drawdown distribution among pullbacks that CONTINUED:")
    for q in (0.5, 0.7, 0.8, 0.9, 0.95):
        print(f"    {q:.0%} of survivors stayed within "
              f"{surv['dd'].quantile(q):.2f} ATR")
    print(f"\n  {'stop at':>9}{'survivors kept':>17}{'enders cut':>13}"
          f"{'ATR left if kept':>19}")
    end = d[d["cont"] == 0]
    for stop in (0.2, 0.3, 0.4, 0.5, 0.6, 0.8, 1.0, 1.25):
        kept = (surv["dd"] <= stop).mean()
        cut = (end["dd"] > stop).mean()
        left = surv.loc[surv["dd"] <= stop, "run_left"].median()
        print(f"  {stop:>9.2f}{kept:>17.1%}{cut:>13.1%}{left:>19.2f}")
    print("\n  'survivors kept' is what a stop there does NOT interrupt.")
    print("  'enders cut' is what it saves you from. The two rise together;")
    print("  the useful stop is where kept stays high and cut is worthwhile.")

    if a.by_age:
        print(f"\n{'=' * 74}")
        print("DOES TOLERANCE CHANGE WITH AGE?")
        print("=" * 74)
        d["ageband"] = pd.cut(d["age"], [-1, 2, 5, 9, 14, 999],
                              labels=["0-2", "3-5", "6-9", "10-14", "15+"])
        print(f"\n  {'age':<8}{'bars':>9}{'median dd':>12}"
              f"{'P(cont) at dd<0.3':>20}{'P(cont) at dd>0.6':>20}")
        for b_, g in d.groupby("ageband", observed=True):
            if len(g) < 100:
                continue
            shallow = g[g["dd"] < 0.3]["cont"].mean() if (g["dd"] < 0.3).sum() > 20 else np.nan
            deep = g[g["dd"] > 0.6]["cont"].mean() if (g["dd"] > 0.6).sum() > 20 else np.nan
            print(f"  {str(b_):<8}{len(g):>9,}{g['dd'].median():>12.2f}"
                  f"{shallow:>20.1%}{deep:>20.1%}")
        print("\n  If deep pullbacks survive early but not late, the stop")
        print("  should TIGHTEN as the walk ages rather than stay fixed.")


if __name__ == "__main__":
    main()
