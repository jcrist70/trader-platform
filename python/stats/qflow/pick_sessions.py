"""
Choose replay sessions for tradeTutor: recent-like, active, blind.

    python -m qflow.pick_sessions --n 40
    python -m qflow.pick_sessions --n 40 --reveal    # show the key

SELECTION CRITERIA
------------------
1. NOT TRADED, NOT MEMORABLE. Everything from --cutoff onward is excluded.
   You traded Aug 12 - Sep 11 and could plausibly recall the fortnight before
   that. Default cutoff 2026-08-01.

2. PRICE BAND LIKE TODAY. RGTI's microstructure at $3 is not its microstructure
   at $45. Sessions are kept only if the day's median price sits within
   --band of the current level, so the tape behaves like what you trade now.

3. NOT DEAD. Sessions below --min-range (as a fraction of price) are dropped.
   A flat session teaches nothing, and in real life you would have moved to
   another symbol.

4. STRATIFIED. The final set is spread across trend direction (down / flat /
   up) and volatility tercile, so you are not handed 40 downtrends and then
   surprised in live trading. Proportions follow the pool rather than forcing
   an even split -- if the pool is 45% down days, so is the sample.

5. SHUFFLED. Dates print in random order with no characteristics attached, so
   you cannot anticipate what kind of day you loaded. The key is written to
   reports/session_key.csv -- do NOT open it until the replays are done.
"""
from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np
import pandas as pd

from . import io as qio
from .config import BARS_DIR, PRIMARY


def summarise(symbol):
    b = qio.load_symbol(BARS_DIR, symbol).sort_index()
    b = b[~b.index.duplicated(keep="last")]
    rows = []
    for d, g in b.groupby(b.index.normalize()):
        if len(g) < 200:
            continue
        c = g["close"]
        med = float(c.median())
        rng = (float(g["high"].max()) - float(g["low"].min())) / med
        ret = (c.iloc[-1] - c.iloc[0]) / c.iloc[0]
        # intraday travel: sum of absolute bar moves, a better "was there
        # anything to trade" measure than open-to-close
        travel = float(c.diff().abs().sum() / med)
        rows.append({"date": str(d)[:10], "med_px": med, "range": rng,
                     "ret": ret, "travel": travel,
                     "vol": float(c.pct_change().std()),
                     "volume": float(g["volume"].sum())})
    return pd.DataFrame(rows)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--symbol", default=PRIMARY)
    ap.add_argument("--n", type=int, default=40)
    ap.add_argument("--cutoff", default="2026-08-01",
                    help="exclude this date onward (traded or memorable)")
    ap.add_argument("--band", type=float, default=0.45,
                    help="keep sessions whose median price is within this "
                         "fraction of the current level")
    ap.add_argument("--min-range", type=float, default=0.025,
                    help="drop sessions whose high-low range is below this "
                         "fraction of price")
    ap.add_argument("--seed", type=int, default=20260913)
    ap.add_argument("--reveal", action="store_true")
    a = ap.parse_args()

    s = summarise(a.symbol)
    if s.empty:
        raise SystemExit("no sessions found")
    current = float(s.iloc[-1]["med_px"])
    lo, hi = current * (1 - a.band), current * (1 + a.band)
    print(f"{len(s)} sessions on disk, most recent median price "
          f"${current:.2f}")
    print(f"price band kept: ${lo:.2f} - ${hi:.2f}")

    pool = s[(s["date"] < a.cutoff)
             & (s["med_px"].between(lo, hi))
             & (s["range"] >= a.min_range)].copy()
    print(f"\n  after cutoff {a.cutoff}:      "
          f"{int((s['date'] < a.cutoff).sum())}")
    print(f"  after price band:            "
          f"{int(((s['date'] < a.cutoff) & s['med_px'].between(lo, hi)).sum())}")
    print(f"  after dropping dead days:    {len(pool)}")
    if len(pool) < a.n:
        raise SystemExit(f"\nonly {len(pool)} sessions qualify. Widen --band, "
                         f"lower --min-range, or ask for fewer.")

    # strata: trend direction x volatility tercile
    pool["trend"] = pd.cut(pool["ret"], [-9, -0.005, 0.005, 9],
                           labels=["down", "flat", "up"])
    pool["vband"] = pd.qcut(pool["travel"], 3, labels=["calm", "mid", "busy"])
    pool["stratum"] = (pool["trend"].astype(str) + "/"
                       + pool["vband"].astype(str))

    rng = np.random.default_rng(a.seed)
    counts = pool["stratum"].value_counts(normalize=True)
    picks = []
    for st, frac in counts.items():
        k = int(round(frac * a.n))
        g = pool[pool["stratum"] == st]
        k = min(k, len(g))
        if k:
            picks.append(g.sample(k, random_state=int(rng.integers(1e6))))
    sel = pd.concat(picks) if picks else pool.sample(a.n)
    # top up or trim to exactly n
    if len(sel) < a.n:
        rest = pool[~pool["date"].isin(sel["date"])]
        sel = pd.concat([sel, rest.sample(min(a.n - len(sel), len(rest)),
                                          random_state=a.seed)])
    sel = sel.sample(frac=1, random_state=a.seed).head(a.n)

    print(f"\n  selected {len(sel)} sessions across "
          f"{sel['stratum'].nunique()} strata")
    print(f"  {'stratum':<14}{'n':>4}")
    for st, n in sel["stratum"].value_counts().items():
        print(f"  {st:<14}{n:>4}")

    out = Path("reports") / "session_key.csv"
    out.parent.mkdir(exist_ok=True)
    sel.sort_values("date").to_csv(out, index=False)

    order = sel["date"].tolist()
    print("\n" + "=" * 60)
    print(f"REPLAY THESE, IN THIS ORDER  ({a.symbol}, 5x, intra-ticks 60)")
    print("=" * 60)
    for i in range(0, len(order), 4):
        print("  " + "   ".join(order[i:i + 4]))
    print(f"\n  key written to {out} -- do not open it until you are done.")
    print("  Export the ledger after every session into ./ledgers")

    if a.reveal:
        print("\n" + "=" * 60)
        print("KEY")
        print("=" * 60)
        print(sel.sort_values("date")[
            ["date", "med_px", "ret", "range", "travel", "stratum"]
        ].to_string(index=False, float_format=lambda x: f"{x:,.4f}"))


if __name__ == "__main__":
    main()
