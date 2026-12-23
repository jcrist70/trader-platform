"""
Find walking runs, profile what lines up during them, and test what predicts
the departure.

    python -m qflow.walks                      # detect + profile
    python -m qflow.walks --min-len 6 --side up
    python -m qflow.walks --compare-bounce     # walking vs bouncing
    python -m qflow.walks --predict            # what ends a walk?

THREE QUESTIONS
---------------
1. INCEPTION. When a walk starts, what is true that is not usually true?
   Measured against all bars, so "EMA9 above EMA20" only counts if it is more
   common at inception than in general.

2. DEPARTURE. Given you are N bars into a walk, what distinguishes the bars
   where it continues from the bar where it ends? This is the fade-or-continue
   question stated precisely, and unlike the earlier work it conditions on
   being IN a move rather than treating every bar alike.

3. WALKING vs BOUNCING. The same indicator reading may mean opposite things in
   the two regimes. Bounce runs are detected with the mirror-image rule so the
   comparison is like for like.

WHAT COUNTS AS A WALK
---------------------
A run of >= min_len consecutive bars where price stays on one side of EMA9,
EMA9 is moving that way, and the run covers >= min_atr ATR. That captures the
"stepping along the band" shape without requiring every bar to be a new
extreme -- a single inside bar should not end a walk.

Bouncing is the opposite: >= min_len bars containing >= 3 EMA9 crossings and
net movement under 0.5 ATR. Oscillation without progress.

CAUSALITY: inception and departure PROFILES are descriptive and may use the
whole run. The --predict test is strictly causal -- only bars up to and
including the current one.
"""
from __future__ import annotations

import argparse

import numpy as np
import pandas as pd

from . import io as qio
from .config import BARS_DIR, PRIMARY
from .features import atr


# ----------------------------------------------------------------------------
def indicators(b: pd.DataFrame) -> pd.DataFrame:
    c, h, l, o = b["close"], b["high"], b["low"], b["open"]
    rng = (h - l).replace(0, np.nan)
    f = pd.DataFrame(index=b.index)

    for n in (9, 20, 50, 100):
        f[f"ema{n}"] = c.ewm(span=n, adjust=False).mean()
        f[f"d_ema{n}"] = (c - f[f"ema{n}"]) / c
        f[f"s_ema{n}"] = f[f"ema{n}"].diff(3) / c
    f["stack_up"] = ((f["ema9"] > f["ema20"]) & (f["ema20"] > f["ema50"])
                     & (f["ema50"] > f["ema100"])).astype(float)
    f["stack_dn"] = ((f["ema9"] < f["ema20"]) & (f["ema20"] < f["ema50"])
                     & (f["ema50"] < f["ema100"])).astype(float)

    macd = c.ewm(span=12, adjust=False).mean() - c.ewm(span=26, adjust=False).mean()
    sig = macd.ewm(span=9, adjust=False).mean()
    f["macd"] = macd / c
    f["macd_hist"] = (macd - sig) / c
    f["macd_above0"] = (macd > 0).astype(float)
    f["macd_hist_rising"] = ((macd - sig).diff() > 0).astype(float)

    ma20 = c.rolling(20, min_periods=10).mean()
    sd20 = c.rolling(20, min_periods=10).std()
    f["bb_pos"] = (c - ma20) / (2 * sd20).replace(0, np.nan)
    f["bb_width"] = (4 * sd20) / ma20
    f["bb_walk_up"] = (f["bb_pos"] > 0.8).astype(float)
    f["bb_walk_dn"] = (f["bb_pos"] < -0.8).astype(float)

    day = b.index.normalize()
    pv = (c * b["volume"]).groupby(day).cumsum()
    vv = b["volume"].groupby(day).cumsum().replace(0, np.nan)
    f["d_vwap"] = (c - pv / vv) / c

    if "delta" in b.columns:
        f["delta_frac"] = b["delta"] / b["volume"].replace(0, np.nan)
        f["delta_cum5"] = (b["delta"].rolling(5, min_periods=1).sum()
                           / b["volume"].rolling(5, min_periods=1).sum())
    else:
        f["delta_frac"] = np.nan
        f["delta_cum5"] = np.nan

    # RSI(14), Wilder
    d = c.diff()
    up = d.clip(lower=0).ewm(alpha=1 / 14, adjust=False).mean()
    dn = (-d.clip(upper=0)).ewm(alpha=1 / 14, adjust=False).mean()
    f["rsi"] = 100 - 100 / (1 + up / dn.replace(0, np.nan))

    # TSI(25,13)
    m = c.diff()
    f["tsi"] = 100 * (m.ewm(span=25, adjust=False).mean()
                      .ewm(span=13, adjust=False).mean()
                      / m.abs().ewm(span=25, adjust=False).mean()
                      .ewm(span=13, adjust=False).mean().replace(0, np.nan))

    a = atr(b, 14)
    f["atr_frac"] = a / c
    f["atr_z"] = ((a - a.rolling(100, min_periods=20).mean())
                  / a.rolling(100, min_periods=20).std())
    f["vol_z"] = ((b["volume"] - b["volume"].rolling(100, min_periods=20).mean())
                  / b["volume"].rolling(100, min_periods=20).std())

    # candle shape
    f["cpos"] = (c - l) / rng
    f["body"] = (c - o) / rng
    f["body_abs"] = (c - o).abs() / rng
    f["upper_wick"] = (h - np.maximum(o, c)) / rng
    f["lower_wick"] = (np.minimum(o, c) - l) / rng
    f["range_z"] = ((h - l) - (h - l).rolling(50, min_periods=10).mean()) \
        / (h - l).rolling(50, min_periods=10).std()
    f["gap_prev"] = (o - c.shift(1)) / c.shift(1)
    f["inside"] = ((h <= h.shift(1)) & (l >= l.shift(1))).astype(float)

    f["_atr"] = a
    f["_close"] = c
    f["_day"] = day
    return f


# ----------------------------------------------------------------------------
def find_walks(f, min_len=5, min_atr=1.0, side="both"):
    """Runs where price holds one side of EMA9 and EMA9 is moving that way."""
    up_ok = (f["_close"] > f["ema9"]) & (f["s_ema9"] > 0)
    dn_ok = (f["_close"] < f["ema9"]) & (f["s_ema9"] < 0)
    runs = []
    for tag, ok in (("up", up_ok), ("down", dn_ok)):
        if side != "both" and side != tag:
            continue
        v = ok.fillna(False).to_numpy()
        day = f["_day"].to_numpy()
        i = 0
        while i < len(v):
            if not v[i]:
                i += 1
                continue
            j = i
            while j + 1 < len(v) and v[j + 1] and day[j + 1] == day[i]:
                j += 1
            n = j - i + 1
            if n >= min_len:
                move = abs(f["_close"].iloc[j] - f["_close"].iloc[i])
                if f["_atr"].iloc[i] > 0 and move / f["_atr"].iloc[i] >= min_atr:
                    runs.append({"side": tag, "i0": i, "i1": j, "bars": n,
                                 "atr_move": move / f["_atr"].iloc[i],
                                 "ret": (f["_close"].iloc[j] - f["_close"].iloc[i])
                                 / f["_close"].iloc[i]})
            i = j + 1
    return sorted(runs, key=lambda r: r["i0"])


def find_bounces(f, min_len=5):
    """Oscillation without progress: >=3 EMA9 crossings, net move < 0.5 ATR."""
    above = (f["_close"] > f["ema9"]).astype(int)
    cross = above.diff().abs().fillna(0).to_numpy()
    day = f["_day"].to_numpy()
    runs = []
    for i in range(0, len(f) - min_len):
        j = i + min_len - 1
        if day[j] != day[i]:
            continue
        if cross[i:j + 1].sum() < 3:
            continue
        move = abs(f["_close"].iloc[j] - f["_close"].iloc[i])
        if f["_atr"].iloc[i] > 0 and move / f["_atr"].iloc[i] < 0.5:
            runs.append({"side": "bounce", "i0": i, "i1": j,
                         "bars": min_len, "atr_move": move / f["_atr"].iloc[i],
                         "ret": 0.0})
    # keep them non-overlapping
    out, last = [], -1
    for r in runs:
        if r["i0"] > last:
            out.append(r)
            last = r["i1"]
    return out


# ----------------------------------------------------------------------------
PROFILE = ["d_ema9", "d_ema20", "d_ema50", "d_ema100",
           "s_ema9", "s_ema20", "s_ema50", "stack_up", "stack_dn",
           "macd", "macd_hist", "macd_above0", "macd_hist_rising",
           "bb_pos", "bb_width", "bb_walk_up", "bb_walk_dn",
           "d_vwap", "delta_frac", "delta_cum5", "rsi", "tsi",
           "atr_frac", "atr_z", "vol_z",
           "cpos", "body", "body_abs", "upper_wick", "lower_wick",
           "range_z", "gap_prev", "inside"]


def profile(f, idx, label, base_mu, base_sd, top=14):
    """How unusual is each indicator at these bars, in sigma from baseline."""
    if len(idx) < 10:
        print(f"  {label}: only {len(idx)} bars, skipping")
        return
    sub = f.iloc[idx]
    rows = []
    for c in PROFILE:
        if c not in sub or not np.isfinite(base_sd.get(c, np.nan)) or base_sd[c] == 0:
            continue
        v = sub[c].mean()
        if not np.isfinite(v):
            continue
        rows.append((c, v, (v - base_mu[c]) / base_sd[c]))
    rows.sort(key=lambda r: -abs(r[2]))
    print(f"\n  {label}   (n={len(idx)})")
    print(f"    {'indicator':<18}{'mean':>10}{'baseline':>11}{'sigma':>8}")
    for c, v, z in rows[:top]:
        print(f"    {c:<18}{v:>10.3f}{base_mu[c]:>11.3f}{z:>+8.2f}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--symbol", default=PRIMARY)
    ap.add_argument("--min-len", type=int, default=5)
    ap.add_argument("--min-atr", type=float, default=1.0)
    ap.add_argument("--side", default="both", choices=["both", "up", "down"])
    ap.add_argument("--compare-bounce", action="store_true")
    ap.add_argument("--predict", action="store_true")
    a = ap.parse_args()

    b = qio.load_symbol(BARS_DIR, a.symbol).sort_index()
    b = b[~b.index.duplicated(keep="last")]
    print(f"{len(b):,} bars of {a.symbol}")
    f = indicators(b)
    base_mu = f[PROFILE].mean()
    base_sd = f[PROFILE].std()

    walks = find_walks(f, a.min_len, a.min_atr, a.side)
    print(f"\nfound {len(walks)} walks "
          f"(>= {a.min_len} bars, >= {a.min_atr} ATR)")
    if not walks:
        raise SystemExit("none found -- loosen --min-len or --min-atr")
    w = pd.DataFrame(walks)
    print(f"  {'side':<8}{'n':>6}{'med bars':>10}{'med ATR move':>14}"
          f"{'med ret':>10}")
    for s, g in w.groupby("side"):
        print(f"  {s:<8}{len(g):>6}{g['bars'].median():>10.0f}"
              f"{g['atr_move'].median():>14.2f}{g['ret'].median():>10.3%}")

    for s, g in w.groupby("side"):
        incept = [r["i0"] for _, r in g.iterrows()]
        depart = [r["i1"] for _, r in g.iterrows()]
        middle = [i for _, r in g.iterrows()
                  for i in range(r["i0"] + 1, r["i1"])]
        print(f"\n{'=' * 70}")
        print(f"{s.upper()} WALKS")
        print("=" * 70)
        profile(f, incept, "INCEPTION bar", base_mu, base_sd)
        profile(f, middle, "DURING the walk", base_mu, base_sd)
        profile(f, depart, "DEPARTURE bar", base_mu, base_sd)

    if a.compare_bounce:
        bo = find_bounces(f, a.min_len)
        print(f"\n{'=' * 70}")
        print(f"BOUNCING  ({len(bo)} runs)")
        print("=" * 70)
        bidx = [i for r in bo for i in range(r["i0"], r["i1"] + 1)]
        profile(f, bidx, "inside a bounce", base_mu, base_sd)
        widx = [i for _, r in w.iterrows() for i in range(r["i0"], r["i1"] + 1)]
        print("\n  Compare against DURING above: indicators that differ in")
        print("  SIGN between the two regimes are the ones that tell you")
        print("  which regime you are in.")

    if a.predict:
        print(f"\n{'=' * 70}")
        print("DEPARTURE PREDICTION  (causal -- bar N of a live walk)")
        print("=" * 70)
        rows = []
        for _, r in w.iterrows():
            for k, i in enumerate(range(r["i0"], r["i1"] + 1)):
                rows.append({"i": i, "side": r["side"], "age": k,
                             "ends": int(i == r["i1"])})
        p = pd.DataFrame(rows)
        p = p[p["age"] >= 2]
        print(f"\n  {len(p):,} in-walk bars, {p['ends'].mean():.1%} are the last")
        print(f"\n  {'indicator':<18}{'ends':>10}{'continues':>12}{'t':>8}")
        cand = ["cpos", "body", "upper_wick", "lower_wick", "range_z",
                "delta_frac", "rsi", "tsi", "bb_pos", "macd_hist",
                "s_ema9", "atr_z", "vol_z", "inside", "d_ema9"]
        res = []
        for c in cand:
            v = f[c].to_numpy()
            e = v[p.loc[p["ends"] == 1, "i"].to_numpy()]
            n = v[p.loc[p["ends"] == 0, "i"].to_numpy()]
            e, n = e[np.isfinite(e)], n[np.isfinite(n)]
            if len(e) < 30 or len(n) < 30:
                continue
            sd = np.sqrt(e.var() / len(e) + n.var() / len(n))
            t = (e.mean() - n.mean()) / sd if sd > 0 else 0
            res.append((c, e.mean(), n.mean(), t))
        res.sort(key=lambda r: -abs(r[3]))
        for c, em, nm, t in res:
            print(f"  {c:<18}{em:>10.3f}{nm:>12.3f}{t:>+8.2f}")
        print("\n  |t| > 3 is meaningful at this sample size. These are the")
        print("  bars where the walk ENDS versus where it carries on -- the")
        print("  fade-or-continue question, conditioned on being in a move.")


if __name__ == "__main__":
    main()
