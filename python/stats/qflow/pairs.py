"""
Backtest the mark-pairing rule: enter on one colour, exit on the other.

    python -m qflow.pairs
    python -m qflow.pairs --lockout 15 --max-losses 2
    python -m qflow.pairs --date 2026-09-08     # one session, bar by bar

WHY THIS IS NOT WHAT stage2 TESTED
----------------------------------
stage2 scored each setup bar against FIXED ATR barriers -- target, stop, 20-bar
timeout. It returned -4.32 bps and I reported that as the setup failing.

That was the wrong test for this rule. Here the exit is the OPPOSITE-COLOURED
MARK, not a barrier. Short on the first orange, cover on the first blue. A
trade can run 3 bars or 40. Completely different exit logic, and the barrier
result says nothing about it.

So this runs the actual state machine, bar by bar, across every session on
disk.

WHAT TO WATCH FOR
-----------------
The rule was traced by hand on 2026-09-08 -- the +416 bps session that flagged
as a 2.4-sigma outlier. Every strategy ever invented looked good on the day it
was invented on. The numbers that matter are the median session and the share
of sessions that are positive, not the mean, which one big day can carry.

The --date flag replays a single session with every entry and exit printed, so
you can check the machine against what you traced by eye.
"""
from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np
import pandas as pd

from . import io as qio
from .config import BARS_DIR, PRIMARY

SHARES = 1000
# Fixed-dollar sizing. 1000 shares of a $16 stock is $16k; 1000 shares of a $45
# stock is $45k -- more than double your cap. Without this, every extreme in
# the results is a sizing artifact from the months RGTI traded high.
NOTIONAL_CAP = 16000.0

# Conditions from the side-split run (--max-fire 1.0, depth 3).
# Edit these when you regenerate setups; they are the marks on your chart.
SHORT_SETUPS = [
    {"bbpos": (-0.283, np.inf), "min": (-np.inf, 96.5), "cpos": (0.0596, np.inf)},
]
LONG_SETUPS = [
    {"min": (-np.inf, 64.5), "range_z": (-np.inf, 0.0462)},
    {"bbpos": (-np.inf, 0.147), "range_z": (-np.inf, 0.0462), "min": (64.5, np.inf)},
]


def features(symbol=PRIMARY):
    b = qio.load_symbol(BARS_DIR, symbol).sort_index()
    b = b[~b.index.duplicated(keep="last")]
    c, h, l = b["close"], b["high"], b["low"]
    rng = (h - l).replace(0, np.nan)
    f = pd.DataFrame(index=b.index)
    f["cpos"] = (c - l) / rng
    r = h - l
    f["range_z"] = ((r - r.rolling(50, min_periods=10).mean())
                    / r.rolling(50, min_periods=10).std())
    sd = c.rolling(20, min_periods=10).std()
    f["bbpos"] = (c - c.rolling(20, min_periods=10).mean()) / (2 * sd)
    day = b.index.normalize()
    f["min"] = (b.index - day).total_seconds() / 60 - 13 * 60 - 30
    f["close"] = c
    f["date"] = day
    return f, b


def mask_any(f, defs):
    out = pd.Series(False, index=f.index)
    for d in defs:
        m = pd.Series(True, index=f.index)
        for k, (lo, hi) in d.items():
            v = f[k]
            if np.isfinite(lo):
                m &= v > lo
            if np.isfinite(hi):
                m &= v <= hi
        out |= m.fillna(False)
    return out & (f["min"] >= 0) & (f["min"] <= 390)


def size_for(price, fixed_shares=False):
    if fixed_shares:
        return SHARES
    return max(1.0, min(SHARES, NOTIONAL_CAP / max(price, 0.01)))


def run_session(fd, short_m, long_m, lockout=0, max_losses=0,
                max_bars=0, verbose=False, fixed_shares=False):
    """
    State machine over one session.

      flat + first orange (short mark)  -> go short
      short + first blue (long mark)    -> cover
      flat + first blue                 -> go long   (if --both-sides)
      long + first orange               -> exit

    Exits at the session close regardless.
    """
    trades = []
    pos, entry, entry_i, entry_t = 0, 0.0, -1, None
    locked_until = -1
    losses = 0
    idx = fd.index
    px = fd["close"].to_numpy()
    sm = short_m.reindex(idx).fillna(False).to_numpy()
    lm = long_m.reindex(idx).fillna(False).to_numpy()

    for i in range(len(idx)):
        # --- exits ------------------------------------------------------
        if pos != 0:
            hit_exit = (lm[i] if pos < 0 else sm[i])
            timeout = max_bars and (i - entry_i) >= max_bars
            last = i == len(idx) - 1
            if hit_exit or timeout or last:
                qty = size_for(entry, fixed_shares)
                pl = (px[i] - entry) * pos * qty
                trades.append({"in": entry_t, "out": idx[i], "side":
                               "short" if pos < 0 else "long",
                               "entry": entry, "exit": px[i],
                               "bars": i - entry_i, "pl": pl, "qty": qty,
                               "why": "mark" if hit_exit else
                                      ("timeout" if timeout else "eod")})
                if verbose:
                    print(f"    {'SHORT' if pos<0 else 'LONG '} "
                          f"{entry_t:%H:%M} {entry:.2f} -> {idx[i]:%H:%M} "
                          f"{px[i]:.2f}  {i-entry_i:>3} bars  "
                          f"{qty:>5.0f}sh ${pl:+8.2f}  "
                          f"({trades[-1]['why']})")
                if pl < 0:
                    losses += 1
                    if lockout:
                        locked_until = i + lockout
                pos = 0
                if max_losses and losses >= max_losses:
                    if verbose:
                        print(f"    -- {losses} losses, stopping for the day")
                    break
                continue
        # --- entries ----------------------------------------------------
        if pos == 0 and i > locked_until:
            if sm[i]:
                pos, entry, entry_i, entry_t = -1, px[i], i, idx[i]
            elif lm[i]:
                pos, entry, entry_i, entry_t = 1, px[i], i, idx[i]
    return trades


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--symbol", default=PRIMARY)
    ap.add_argument("--date", default=None, help="replay one session verbosely")
    ap.add_argument("--lockout", type=int, default=0,
                    help="bars to block entry after a loss (15 = your rule)")
    ap.add_argument("--max-losses", type=int, default=0,
                    help="stop the session after this many losses (0 = never)")
    ap.add_argument("--max-bars", type=int, default=0,
                    help="hard time stop in bars (0 = only mark exits)")
    ap.add_argument("--shorts-only", action="store_true")
    ap.add_argument("--fixed-shares", action="store_true",
                    help="1000 shares regardless of price (unrealistic)")
    ap.add_argument("--trend", default="all",
                    choices=["all", "down", "up", "flat"],
                    help="only sessions whose trend window went this way")
    ap.add_argument("--trend-source", default="intraday",
                    choices=["intraday", "prior_day", "prior_close30",
                             "gap", "prior_2day"],
                    help="what classifies the day. prior_* and gap are known "
                         "BEFORE the open, so they impose no entry delay")
    ap.add_argument("--trend-window", type=int, default=30,
                    help="minutes used to classify the day's trend")
    ap.add_argument("--entry-after", type=int, default=None,
                    help="no entries before this minute. MUST be >= "
                         "--trend-window or the filter sees its own trades")
    ap.add_argument("--zones", default=None,
                    help="allowed entry windows in minutes from 09:30, "
                         "e.g. '0-60,180-240'")
    a = ap.parse_args()

    f, b = features(a.symbol)
    sm = mask_any(f, SHORT_SETUPS)
    lm = mask_any(f, LONG_SETUPS)
    print(f"{len(f):,} bars   short marks {sm.mean():.1%} of bars, "
          f"long marks {lm.mean():.1%}")

    gate = pd.Series(True, index=f.index)
    ea = a.entry_after if a.entry_after is not None else a.trend_window
    if a.trend != "all" or a.entry_after is not None:
        gate &= f["min"] >= ea
        print(f"  entries blocked before minute {ea} "
              f"(09:{30+ea if ea<30 else ea-30:02d} ET approx)")
    if a.zones:
        z = pd.Series(False, index=f.index)
        for part in a.zones.split(","):
            lo, hi = (float(x) for x in part.split("-"))
            z |= (f["min"] >= lo) & (f["min"] < hi)
        gate &= z
        print(f"  entries restricted to zones: {a.zones}")

    entry_short = sm & gate
    entry_long = (pd.Series(False, index=f.index) if a.shorts_only
                  else lm & gate)
    exit_for_short = lm          # blue closes a short
    exit_for_long = sm

    if a.date:
        d = pd.Timestamp(a.date, tz="UTC")
        fd = f[f["date"] == d]
        if fd.empty:
            raise SystemExit(f"no bars for {a.date}")
        print(f"\n=== {a.date} ===")
        tr = run_session(fd, entry_short, entry_long, a.lockout,
                         a.max_losses, a.max_bars, verbose=True,
                         fixed_shares=a.fixed_shares)
        tot = sum(t["pl"] for t in tr)
        print(f"\n  {len(tr)} trades   ${tot:+,.2f}")
        return

    # session trend, measured over the first 90 minutes only -- knowable
    # by 11:00 ET, so it can be used as a go/no-go for the day
    tw = a.trend_window
    # Prior-day and gap signals are fully known at 09:30, so they impose no
    # entry delay. Only the intraday window has the overlap problem.
    precomputed = a.trend_source != "intraday"
    entry_after = a.entry_after if a.entry_after is not None else (
        0 if precomputed else tw)
    if a.trend != "all" and not precomputed and entry_after < tw:
        raise SystemExit(
            f"\nLOOKAHEAD: --entry-after {entry_after} is inside the "
            f"{tw}-minute trend window.\nThe day would be classified using "
            f"the very bars you trade. Set --entry-after >= {tw}.")
    # --- session summaries, for the pre-open signals --------------------
    days = sorted(f["date"].unique())
    summ = {}
    for d, fd in f.groupby("date"):
        if len(fd) < 30:
            continue
        c = fd["close"]
        summ[d] = {"open": c.iloc[0], "close": c.iloc[-1],
                   "last30": (c.iloc[-1] - c.iloc[max(0, len(c) - 31)])
                   / c.iloc[max(0, len(c) - 31)],
                   "ret": (c.iloc[-1] - c.iloc[0]) / c.iloc[0]}

    def bucket(r, th=0.005):
        return "down" if r < -th else ("up" if r > th else "flat")

    trend = {}
    for i, d in enumerate(days):
        if d not in summ:
            continue
        prev = days[i - 1] if i >= 1 else None
        prev2 = days[i - 2] if i >= 2 else None
        src = a.trend_source
        if src == "intraday":
            fd = f[f["date"] == d]
            early = fd[fd["min"] <= tw]
            if len(early) < max(10, tw // 3):
                continue
            r = ((early["close"].iloc[-1] - early["close"].iloc[0])
                 / early["close"].iloc[0])
        elif src == "prior_day" and prev in summ:
            r = summ[prev]["ret"]
        elif src == "prior_close30" and prev in summ:
            r = summ[prev]["last30"]
        elif src == "gap" and prev in summ:
            r = (summ[d]["open"] - summ[prev]["close"]) / summ[prev]["close"]
        elif src == "prior_2day" and prev in summ and prev2 in summ:
            r = (summ[prev]["close"] - summ[prev2]["close"]) / summ[prev2]["close"]
        else:
            continue
        trend[d] = bucket(r)

    rows = []
    for d, fd in f.groupby("date"):
        if len(fd) < 30:
            continue
        if a.trend != "all" and trend.get(d) != a.trend:
            continue
        tr = run_session(fd, entry_short, entry_long, a.lockout,
                         a.max_losses, a.max_bars,
                         fixed_shares=a.fixed_shares)
        rows.append({"date": str(d)[:10], "trend": trend.get(d, "?"),
                     "n": len(tr),
                     "pl": sum(t["pl"] for t in tr),
                     "wins": sum(1 for t in tr if t["pl"] > 0),
                     "bars": np.mean([t["bars"] for t in tr]) if tr else 0})
    r = pd.DataFrame(rows)
    r = r[r["n"] > 0]
    if r.empty:
        raise SystemExit("no trades generated -- check the setup definitions")

    print(f"\n{'=' * 66}")
    print(f"ALL SESSIONS  (lockout={a.lockout} bars, "
          f"max_losses={a.max_losses or 'none'}, "
          f"max_bars={a.max_bars or 'mark exits only'})")
    print("=" * 66)
    print(f"  sessions            {len(r):>10,}")
    print(f"  trades/session      {r['n'].mean():>10.1f}")
    print(f"  mean bars held      {r['bars'].mean():>10.1f}")
    print(f"  win rate            "
          f"{r['wins'].sum()/max(r['n'].sum(),1):>10.1%}")
    print(f"\n  MEAN   $/session    {r['pl'].mean():>10,.2f}")
    print(f"  MEDIAN $/session    {r['pl'].median():>10,.2f}   <-- read this")
    print(f"  sessions positive   {(r['pl']>0).mean():>10.1%}")
    print(f"  worst session       {r['pl'].min():>10,.2f}")
    print(f"  best session        {r['pl'].max():>10,.2f}")
    tot = r["pl"].sum()
    print(f"\n  total over {len(r)} sessions  ${tot:+,.2f}")

    top = r.nlargest(3, "pl")["pl"].sum()
    print(f"  top 3 sessions contribute ${top:+,.2f} "
          f"({top/tot:.0%} of the total)" if tot else "")
    if tot and top / tot > 0.5:
        print("  -> more than half the profit is three days. That is not a")
        print("     strategy, it is three lucky sessions.")

    print(f"\n  {'best 5':<12}{'worst 5':>28}")
    bb = r.nlargest(5, "pl")[["date", "pl"]].values
    ww = r.nsmallest(5, "pl")[["date", "pl"]].values
    for i in range(5):
        print(f"  {bb[i][0]} {bb[i][1]:>10,.0f}        "
              f"{ww[i][0]} {ww[i][1]:>10,.0f}")

    if a.trend == "all" and "trend" in r.columns:
        print(f"\n  trend source: {a.trend_source}")
        print(f"  {'classification':<22}{'sessions':>9}{'median $':>11}"
              f"{'mean $':>10}{'% pos':>8}")
        for t in ("down", "flat", "up"):
            g = r[r["trend"] == t]
            if len(g) < 5:
                continue
            print(f"  {t:<22}{len(g):>9}{g['pl'].median():>11,.2f}"
                  f"{g['pl'].mean():>10,.2f}{(g['pl']>0).mean():>8.0%}")
        if precomputed:
            print("\n  This signal is known BEFORE the open -- no entry delay,")
            print("  no overlap with the bars being traded.")
        else:
            print(f"\n  Intraday window: classified on minutes 0-{tw}, "
                  f"entries from minute {entry_after}.")

    out = Path("reports") / "pairs_sessions.csv"
    out.parent.mkdir(exist_ok=True)
    r.to_csv(out, index=False)
    print(f"\nwrote {out}")


if __name__ == "__main__":
    main()
