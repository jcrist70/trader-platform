"""
When to cut a loser: the stopping surface.

    python -m qflow.stopping
    python -m qflow.stopping --ledger          # your own entries only
    python -m qflow.stopping --average-down    # does adding help or hurt?

THE QUESTION
------------
Not "where should the stop be at entry" -- the MAE study already answered that
badly for RGTI: winners and losers draw down identically at the median (1.20 vs
1.19 ATR), so no entry-time stop separates them.

This is a different question, and a better-posed one. You are ALREADY in, you
are ALREADY down, and some number of bars have passed. Given that state, is
holding worth more than cutting right now?

That is an optimal-stopping problem and it has a concrete answer per state.

METHOD
------
For every position, walk the path and record the state at each bar:

    age        bars held so far
    drawdown   current unrealised loss, in ATR
    then       what actually happened from there

At each (age, drawdown) cell:

    P(recover)     share that got back to breakeven before the horizon
    E[hold]        mean final outcome if you hold to the barrier or timeout
    cut now        the loss you lock by cutting, which is just the drawdown
    edge           E[hold] - cut_now

Positive edge means holding is worth more than the certain loss. Negative edge
means the average outcome of holding is worse than taking it now -- and that is
the boundary you want.

AVERAGING DOWN
--------------
--average-down compares three policies from the same entries: hold single, add
once at -X ATR, add twice. Doubling halves the distance to breakeven, which
feels like progress; whether it pays is an empirical question and the answer is
reported in the same units as everything else.
"""
from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np
import pandas as pd

from . import io as qio
from .config import BARS_DIR, CFG, PRIMARY
from .features import atr

NOTIONAL = 16000.0


# ----------------------------------------------------------------------------
def build_paths(bars, horizon=40, step=3, sides=(1, -1), max_samples=60000):
    """
    Every (entry, age, drawdown) state and what followed.

    Entries are sampled across all bars and both sides, so the surface
    describes the instrument rather than one strategy.
    """
    c = bars["close"].to_numpy()
    hi = bars["high"].to_numpy()
    lo = bars["low"].to_numpy()
    a = atr(bars, CFG.labels.atr_window).to_numpy()
    day = bars.index.normalize().to_numpy()
    n = len(c)

    rows = []
    stride = max(1, (n // max_samples) * len(sides) or 1)
    for i in range(0, n - horizon - 1, max(step, stride)):
        if not np.isfinite(a[i]) or a[i] <= 0:
            continue
        if day[i + horizon] != day[i]:
            continue
        for side in sides:
            entry = c[i]
            # final outcome if held to the horizon
            final = (c[i + horizon] - entry) * side / a[i]
            worst = 0.0
            recovered_at = None
            for k in range(1, horizon + 1):
                j = i + k
                pnl = (c[j] - entry) * side / a[i]
                worst = min(worst, pnl)
                if recovered_at is None and worst < -0.05 and pnl >= 0:
                    recovered_at = k
                # only record states where we are DOWN -- this is about losers
                if pnl < -0.05:
                    fwd = (c[i + horizon] - c[j]) * side / a[i]
                    best_ahead = ((np.max(c[j:i + horizon + 1]) - c[j])
                                  * side / a[i] if side > 0 else
                                  (c[j] - np.min(c[j:i + horizon + 1]))
                                  / a[i])
                    ever_bk = bool(
                        np.any(((c[j:i + horizon + 1] - entry) * side) >= 0))
                    rows.append({
                        "age": k, "dd": pnl,
                        "final_from_here": fwd,
                        "final_total": final,
                        "best_ahead": best_ahead,
                        "recovered": int(ever_bk),
                        "side": side,
                    })
    return pd.DataFrame(rows)


DD_BINS = [-99, -2.0, -1.5, -1.25, -1.0, -0.8, -0.6, -0.45, -0.3, -0.15, 0]
DD_NAMES = ["<-2.0", "-2.0..-1.5", "-1.5..-1.25", "-1.25..-1.0", "-1.0..-0.8",
            "-0.8..-0.6", "-0.6..-0.45", "-0.45..-0.3", "-0.3..-0.15",
            "-0.15..0"]
AGE_BINS = [0, 2, 5, 10, 20, 999]
AGE_NAMES = ["1-2", "3-5", "6-10", "11-20", "21+"]


def surface(d, min_n=200):
    d = d.copy()
    d["ddb"] = pd.cut(d["dd"], DD_BINS, labels=DD_NAMES)
    d["ageb"] = pd.cut(d["age"], AGE_BINS, labels=AGE_NAMES)

    print("\n" + "=" * 92)
    print("P(RECOVER TO BREAKEVEN)  --  rows: bars held, cols: current loss")
    print("=" * 92)
    piv = d.pivot_table(index="ageb", columns="ddb", values="recovered",
                        aggfunc="mean", observed=True)
    cnt = d.pivot_table(index="ageb", columns="ddb", values="recovered",
                        aggfunc="size", observed=True)
    piv = piv.where(cnt >= min_n)
    print((piv * 100).round(0).to_string(na_rep="  -"))

    print("\n" + "=" * 92)
    print("EDGE OF HOLDING  =  E[final] - cut_now, in ATR")
    print("  positive: holding beats taking the loss now")
    print("  negative: the average outcome of holding is WORSE than cutting")
    print("=" * 92)
    d["edge"] = d["final_from_here"]        # cutting now realises dd; holding
    #                                         adds final_from_here on top
    piv2 = d.pivot_table(index="ageb", columns="ddb", values="edge",
                         aggfunc="mean", observed=True)
    piv2 = piv2.where(cnt >= min_n)
    print(piv2.round(3).to_string(na_rep="   -"))

    print("\n" + "=" * 92)
    print("SAMPLE COUNTS")
    print("=" * 92)
    print(cnt.to_string(na_rep="-"))
    return piv, piv2, cnt


def boundary(d, min_n=200):
    """The first drawdown at each age where holding stops paying."""
    d = d.copy()
    d["ddb"] = pd.cut(d["dd"], DD_BINS, labels=DD_NAMES)
    d["ageb"] = pd.cut(d["age"], AGE_BINS, labels=AGE_NAMES)
    print("\n" + "=" * 92)
    print("CUT BOUNDARY  --  where E[hold] turns negative")
    print("=" * 92)
    print(f"\n  {'bars held':<12}{'cut at a loss beyond':<24}"
          f"{'P(recover) there':>18}{'n':>10}")
    for ab in AGE_NAMES:
        g = d[d["ageb"] == ab]
        if len(g) < min_n:
            continue
        found = None
        for db in DD_NAMES:
            cell = g[g["ddb"] == db]
            if len(cell) < min_n // 4:
                continue
            if cell["final_from_here"].mean() < 0:
                found = (db, cell["recovered"].mean(), len(cell))
                break
        if found:
            print(f"  {ab:<12}{found[0]:<24}{found[1]:>17.0%}{found[2]:>10,}")
        else:
            print(f"  {ab:<12}{'holding pays at every depth':<24}"
                  f"{'':>18}{len(g):>10,}")
    print("\n  Read this as: once you are this many bars in AND down this "
          "much,")
    print("  the average outcome of holding is worse than the loss you would")
    print("  lock by cutting. It is not a prediction about one trade.")


# ----------------------------------------------------------------------------
def average_down(bars, horizon=40, add_at=-0.5, step=7, max_adds=2):
    """
    Three policies from identical entries: hold single, add once, add twice.

    Doubling at -X halves the distance to breakeven, which feels like
    progress. Whether it pays is measurable.
    """
    c = bars["close"].to_numpy()
    a = atr(bars, CFG.labels.atr_window).to_numpy()
    day = bars.index.normalize().to_numpy()
    n = len(c)
    rows = []
    for i in range(0, n - horizon - 1, step):
        if not np.isfinite(a[i]) or a[i] <= 0 or day[i + horizon] != day[i]:
            continue
        for side in (1, -1):
            entry = c[i]
            qty, cost_basis, adds = 1.0, entry, 0
            single_final = (c[i + horizon] - entry) * side / a[i]
            for k in range(1, horizon + 1):
                j = i + k
                if adds < max_adds:
                    pnl = (c[j] - cost_basis) * side / a[i]
                    if pnl <= add_at:
                        cost_basis = (cost_basis * qty + c[j]) / (qty + 1)
                        qty += 1
                        adds += 1
            avg_final = (c[i + horizon] - cost_basis) * side / a[i] * qty
            rows.append({"side": side, "adds": adds,
                         "single": single_final, "averaged": avg_final,
                         "exposure": qty})
    d = pd.DataFrame(rows)
    print("\n" + "=" * 78)
    print(f"AVERAGING DOWN  --  add 1 unit each time the position is "
          f"{add_at} ATR under its basis")
    print("=" * 78)
    print(f"\n  {len(d):,} simulated entries, horizon {horizon} bars\n")
    print(f"  {'policy':<22}{'mean ATR':>11}{'median':>10}{'win':>8}"
          f"{'worst 5%':>11}{'exposure':>11}")
    print(f"  {'hold single':<22}{d['single'].mean():>11.3f}"
          f"{d['single'].median():>10.3f}{(d['single'] > 0).mean():>8.1%}"
          f"{d['single'].quantile(.05):>11.3f}{1.0:>11.2f}")
    print(f"  {'average down':<22}{d['averaged'].mean():>11.3f}"
          f"{d['averaged'].median():>10.3f}{(d['averaged'] > 0).mean():>8.1%}"
          f"{d['averaged'].quantile(.05):>11.3f}"
          f"{d['exposure'].mean():>11.2f}")
    added = d[d["adds"] > 0]
    if len(added):
        print(f"\n  of the {len(added):,} that actually added "
              f"({len(added)/len(d):.0%}):")
        print(f"  {'hold single':<22}{added['single'].mean():>11.3f}"
              f"{added['single'].median():>10.3f}"
              f"{(added['single'] > 0).mean():>8.1%}"
              f"{added['single'].quantile(.05):>11.3f}")
        print(f"  {'average down':<22}{added['averaged'].mean():>11.3f}"
              f"{added['averaged'].median():>10.3f}"
              f"{(added['averaged'] > 0).mean():>8.1%}"
              f"{added['averaged'].quantile(.05):>11.3f}")
        lift = added["averaged"].mean() - added["single"].mean()
        tail = added["averaged"].quantile(.05) - added["single"].quantile(.05)
        print(f"\n  mean effect  {lift:+.3f} ATR per entry")
        print(f"  5% tail      {tail:+.3f} ATR  <-- the number that matters")
        if lift > 0 and tail < 0:
            print("\n  Averaging raises the MEAN and worsens the TAIL. That is")
            print("  the classic shape: it converts many small losses into")
            print("  fewer large ones, at higher exposure. Win rate improves")
            print("  while ruin risk rises.")
        elif lift <= 0:
            print("\n  Averaging does not even raise the mean here. It costs")
            print("  more exposure for a worse expected outcome.")
    return d


# ----------------------------------------------------------------------------
def from_ledger(bars, trades, horizon=40):
    """The same surface, restricted to YOUR entries."""
    c = bars["close"].to_numpy()
    a = atr(bars, CFG.labels.atr_window).to_numpy()
    pos = {t: i for i, t in enumerate(bars.index)}
    day = bars.index.normalize().to_numpy()
    rows = []
    for _, r in trades.iterrows():
        ts = pd.Timestamp(r["entry"]).tz_convert("UTC").floor("min")
        i = pos.get(ts)
        if i is None or i + horizon >= len(c) or a[i] <= 0:
            continue
        side = 1 if r["side"] == "long" else -1
        entry = c[i]
        for k in range(1, horizon + 1):
            j = i + k
            if day[j] != day[i]:
                break
            pnl = (c[j] - entry) * side / a[i]
            if pnl < -0.05:
                end = min(i + horizon, len(c) - 1)
                rows.append({"age": k, "dd": pnl,
                             "final_from_here": (c[end] - c[j]) * side / a[i],
                             "recovered": int(np.any(
                                 ((c[j:end + 1] - entry) * side) >= 0)),
                             "side": side})
    return pd.DataFrame(rows)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--symbol", default=PRIMARY)
    ap.add_argument("--horizon", type=int, default=40)
    ap.add_argument("--ledger", action="store_true")
    ap.add_argument("--average-down", action="store_true")
    ap.add_argument("--add-at", type=float, default=-0.5)
    ap.add_argument("--min-n", type=int, default=200)
    a = ap.parse_args()

    bars = qio.load_symbol(BARS_DIR, a.symbol).sort_index()
    bars = bars[~bars.index.duplicated(keep="last")]
    print(f"{len(bars):,} bars of {a.symbol}, horizon {a.horizon}")

    if a.ledger:
        from .ledgers import collect
        tr = collect(symbol=a.symbol, sources=("trader",), quiet=True)
        if tr.empty:
            raise SystemExit("no ledger trades found")
        tr = tr.rename(columns={"entry": "entry"})
        d = from_ledger(bars, tr, a.horizon)
        print(f"{len(d):,} losing states from {len(tr)} of your entries")
    else:
        d = build_paths(bars, a.horizon)
        print(f"{len(d):,} losing states sampled")

    if d.empty:
        raise SystemExit("no losing states found")
    surface(d, a.min_n)
    boundary(d, a.min_n)

    if a.average_down:
        average_down(bars, a.horizon, a.add_at)


if __name__ == "__main__":
    main()
