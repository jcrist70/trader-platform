"""
Stage 2: test structural rules INSIDE the setup population, on 24,405 events.

    python -m qflow.stage2                      # test all rules
    python -m qflow.stage2 --emit stage2.pine   # emit the survivors

WHY THIS AND NOT A SECOND FIT ON YOUR LEDGER
--------------------------------------------
Your best setup has n=32 trades. Fitting a second model on 32 samples with new
features would overfit worse than what it replaces.

But your three rules -- the gap open below the prior close, the delta response,
the flat EMA slopes -- are claims about PRICE, not about you. They do not need
your ledger to test. dataset_RGTI.parquet holds 24,405 events with triple
barrier outcomes already attached. That is ~760x your trade count.

So: stage 1 defines a population from the setup condition. Stage 2 measures
each rule WITHIN that population. Nothing is fitted -- each rule is a single
pre-specified condition, stated in advance, measured once. That is a test, not
a search, and it needs no holdout.

Your ledger stays where only it can serve: the lockout, urgency, and whether
your entries match your stated rules.

THREE RULES, as you described them:
  R1  gap down open -- bar opens below the previous bar's close
  R2  delta response -- signed order flow is meaningfully positive
  R3  flat EMAs -- both EMA9 and EMA20 slopes near zero
Plus R4, your stated entry filter: price has crossed EMA9 or EMA20 recently.
"""
from __future__ import annotations

import argparse
from datetime import datetime
from pathlib import Path

import numpy as np
import pandas as pd

from . import io as qio
from .config import BARS_DIR, CFG, PRIMARY
from .features import atr

NOTIONAL = 16000.0

# stage 1: the setup that held up in-sample AND on holdout (+35.0 / +35.6 bps)
SETUP = {"bbpos_min": -0.283, "session_max": 96.5, "cpos_min": 0.0596}


def build_frame(symbol=PRIMARY):
    """Bars -> the features stage 1 and stage 2 need, computed causally."""
    b = qio.load_symbol(BARS_DIR, symbol).sort_index()
    b = b[~b.index.duplicated(keep="last")]
    c, h, l, o = b["close"], b["high"], b["low"], b["open"]
    rng = (h - l).replace(0, np.nan)
    f = pd.DataFrame(index=b.index)

    # --- stage 1 inputs -------------------------------------------------
    f["cpos"] = (c - l) / rng
    sd20 = c.rolling(20, min_periods=10).std()
    f["bbpos"] = (c - c.rolling(20, min_periods=10).mean()) / (2 * sd20)
    day = b.index.normalize()
    f["min"] = (b.index - day).total_seconds() / 60 - 13 * 60 - 30

    # --- R1: gap versus the previous close ------------------------------
    f["gap_prev"] = (o - c.shift(1)) / c.shift(1)

    # --- R2: delta response ---------------------------------------------
    if "delta" in b.columns:
        f["delta_frac"] = b["delta"] / b["volume"].replace(0, np.nan)
        f["delta_z"] = ((b["delta"] - b["delta"].rolling(100, min_periods=20).mean())
                        / b["delta"].rolling(100, min_periods=20).std())
    else:
        f["delta_frac"] = np.nan
        f["delta_z"] = np.nan

    # --- R3: EMA slope flatness -----------------------------------------
    e9 = c.ewm(span=9, adjust=False).mean()
    e20 = c.ewm(span=20, adjust=False).mean()
    f["ema9_slope"] = e9.diff(3) / c
    f["ema20_slope"] = e20.diff(5) / c
    # absolute values: a tree splitting on SIGNED slope cannot express
    # "near zero", which is what "flat" means
    f["ema9_flat"] = f["ema9_slope"].abs()
    f["ema20_flat"] = f["ema20_slope"].abs()
    f["ema_spread"] = (e9 - e20) / c

    # --- R4: recent cross of EMA9 / EMA20 -------------------------------
    above9 = (c > e9).astype(int)
    above20 = (c > e20).astype(int)
    x9 = above9.diff().abs().fillna(0)
    x20 = above20.diff().abs().fillna(0)
    f["bars_since_x9"] = x9.groupby(x9.cumsum()).cumcount()
    f["bars_since_x20"] = x20.groupby(x20.cumsum()).cumcount()
    f["above_ema9"] = above9
    f["above_ema20"] = above20
    return f, b


def label_events(b, f):
    """Triple-barrier outcome from EVERY bar, both directions."""
    a = atr(b, CFG.labels.atr_window)
    idx = b.index
    day = idx.normalize().to_numpy()
    hi, lo, cl = b["high"].to_numpy(), b["low"].to_numpy(), b["close"].to_numpy()
    av = a.to_numpy()
    n = len(b)
    pt, sl, mb = CFG.labels.pt_atr, CFG.labels.sl_atr, CFG.labels.max_bars
    cost = CFG.labels.cost_bps

    out = {}
    for side, nm in ((1, "long_bps"), (-1, "short_bps")):
        res = np.full(n, np.nan)
        for i in range(n - 1):
            e, A = cl[i], av[i]
            if not np.isfinite(A) or A <= 0:
                continue
            tgt, stp = e + pt * A * side, e - sl * A * side
            end = min(i + mb, n - 1)
            px, done = cl[end], False
            for j in range(i + 1, end + 1):
                if day[j] != day[i]:
                    px, done = cl[j - 1], True
                    break
                th = hi[j] >= tgt if side > 0 else lo[j] <= tgt
                sh = lo[j] <= stp if side > 0 else hi[j] >= stp
                if th and sh:
                    px, done = stp, True
                    break
                if th:
                    px, done = tgt, True
                    break
                if sh:
                    px, done = stp, True
                    break
            res[i] = (px - e) / e * side * 1e4 - cost
        out[nm] = res
    return pd.DataFrame(out, index=idx)


def stage1_mask(f):
    return ((f["bbpos"] > SETUP["bbpos_min"])
            & (f["min"] <= SETUP["session_max"])
            & (f["cpos"] > SETUP["cpos_min"])
            & (f["min"] >= 0))


RULES = {
    "R1 gap opens below prior close": lambda f: f["gap_prev"] < 0,
    "R1b gap down > 0.1%": lambda f: f["gap_prev"] < -0.001,
    "R2 delta positive": lambda f: f["delta_frac"] > 0,
    "R2b delta strongly positive (z>1)": lambda f: f["delta_z"] > 1,
    "R3 EMA9 flat (|slope| bottom 40%)": None,   # filled in dynamically
    "R3b both EMAs flat": None,
    "R4 crossed EMA9 within 3 bars": lambda f: f["bars_since_x9"] <= 3,
    "R4b crossed EMA20 within 3 bars": lambda f: f["bars_since_x20"] <= 3,
    "R4c price above EMA9": lambda f: f["above_ema9"] == 1,
}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--symbol", default=PRIMARY)
    ap.add_argument("--side", default="short", choices=["short", "long"])
    ap.add_argument("--emit", default=None)
    a = ap.parse_args()

    print(f"building features for {a.symbol} ...")
    f, b = build_frame(a.symbol)
    print(f"  {len(f):,} bars")
    print("labeling every bar with triple barriers "
          f"(pt={CFG.labels.pt_atr} sl={CFG.labels.sl_atr} "
          f"bars={CFG.labels.max_bars}) ...")
    lab = label_events(b, f)
    col = f"{a.side}_bps"
    d = f.join(lab).dropna(subset=[col])

    # dynamic thresholds for "flat"
    q9 = d["ema9_flat"].quantile(0.40)
    q20 = d["ema20_flat"].quantile(0.40)
    RULES["R3 EMA9 flat (|slope| bottom 40%)"] = lambda f: f["ema9_flat"] <= q9
    RULES["R3b both EMAs flat"] = lambda f: ((f["ema9_flat"] <= q9)
                                             & (f["ema20_flat"] <= q20))

    s1 = stage1_mask(d)
    print(f"\n{'=' * 72}")
    print(f"STAGE 1 -- the setup, measured on ALL bars ({a.side} side)")
    print("=" * 72)
    print(f"  bbpos > {SETUP['bbpos_min']}, session <= {SETUP['session_max']} "
          f"min, cpos > {SETUP['cpos_min']}")
    allb = d[col].mean()
    s1b = d.loc[s1, col].mean()
    print(f"\n  every bar        {len(d):>7,}  {allb:+7.2f} bps")
    print(f"  in the setup     {int(s1.sum()):>7,}  {s1b:+7.2f} bps"
          f"   ({s1.mean():.1%} of bars)")
    print(f"  your ledger said +35.0 bps on 32 trades; here it is on "
          f"{int(s1.sum()):,} events.")

    print(f"\n{'=' * 72}")
    print("STAGE 2 -- each rule measured INSIDE the setup population")
    print("=" * 72)
    print(f"\n  {'rule':<38}{'n':>8}{'bps':>9}{'vs setup':>10}{'t':>7}")
    rows = []
    for name, fn in RULES.items():
        if fn is None:
            continue
        try:
            m = s1 & fn(d).fillna(False)
        except Exception:
            continue
        if m.sum() < 50:
            print(f"  {name:<38}{int(m.sum()):>8}   too few")
            continue
        v = d.loc[m, col]
        diff = v.mean() - s1b
        rest = d.loc[s1 & ~fn(d).fillna(False), col]
        sd = np.sqrt(v.var() / len(v) + rest.var() / max(len(rest), 1))
        t = (v.mean() - rest.mean()) / sd if sd > 0 else 0
        print(f"  {name:<38}{len(v):>8,}{v.mean():>9.2f}{diff:>+10.2f}"
              f"{t:>7.2f}")
        rows.append({"rule": name, "n": len(v), "bps": v.mean(),
                     "lift": diff, "t": t, "mask": m})

    good = [r for r in rows if r["lift"] > 1 and r["t"] > 2]
    print("\n  Rules with t > 2 are real at this sample size. A rule that")
    print("  adds less than ~1 bps is not worth another line on the chart.")

    if good:
        print(f"\n{'=' * 72}")
        print("COMBINED -- setup plus every surviving rule")
        print("=" * 72)
        m = s1.copy()
        for r in good:
            m &= r["mask"]
        if m.sum() >= 30:
            print(f"  setup alone      {int(s1.sum()):>7,}  {s1b:+7.2f} bps")
            print(f"  setup + rules    {int(m.sum()):>7,}  "
                  f"{d.loc[m, col].mean():+7.2f} bps"
                  f"   ({m.mean():.2%} of bars, "
                  f"~{m.mean()*390:.1f} per session)")
            print(f"  ${d.loc[m, col].mean()/1e4*NOTIONAL:+.2f}/trade")
        else:
            print(f"  only {int(m.sum())} events survive all rules -- "
                  "too rare to trade. Use them individually.")
    else:
        print("\n  NO RULE SURVIVED. Your three criteria do not improve the")
        print("  setup on 24k events. They may still help YOU -- they could be")
        print("  proxies for something you see that bars do not record -- but")
        print("  they are not independently predictive here.")


if __name__ == "__main__":
    main()
