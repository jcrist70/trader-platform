"""
Is the decay in your sessions about the CLOCK or about YOU?

    python -m qflow.fatigue
    python -m qflow.fatigue --exclude 2026-08-24,2026-08-25   # drop experiments

Runs on reports/contrarian.csv, which already exists.

FOUR QUESTIONS
--------------
1. CONTAMINATION. Do trades taken shortly after a blocked-bar entry
   underperform, regardless of their own bar quality? If a bad entry degrades
   what follows, the cooldown should be much longer than 3 bars.

2. CLOCK vs SEQUENCE. You said "diminishing returns after 10:30", then revised
   it to "I hit exhaustion around 10:30 and feel the rest is shot". Those are
   different claims with different fingerprints:

       clock effect     -> degradation tracks TIME OF DAY
       fatigue effect   -> degradation tracks TRADE NUMBER

   A trader who starts at 13:00 and takes 12 trades should, under the fatigue
   hypothesis, look like one who started at 09:30 and took 12. Under the clock
   hypothesis they should not. Comparing the two gradients separates them.

3. DRAWDOWN STATE. "battling losses and losing confidence multiplies reaching
   exhaustion". Testable: performance conditional on being down for the session
   versus up.

4. LOSS STREAKS. Performance after 1, 2, 3 consecutive losers.

CAVEAT YOU RAISED: roughly 5-10% of the ledger is experimentation. Use
--exclude to drop those dates. If a result flips when you exclude them, it was
never a result.
"""
from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np
import pandas as pd

LOG = Path("reports") / "contrarian.csv"


def load(exclude=None):
    if not LOG.exists():
        raise SystemExit(f"{LOG} not found -- run qflow.contrarian first")
    d = pd.read_csv(LOG, parse_dates=["entry"])
    d["entry"] = pd.to_datetime(d["entry"], utc=True)
    d["date"] = d["entry"].dt.tz_convert("America/New_York").dt.date
    if exclude:
        drop = {pd.Timestamp(x).date() for x in exclude.split(",")}
        n0 = len(d)
        d = d[~d["date"].isin(drop)]
        print(f"  excluded {n0 - len(d)} trades on {len(drop)} date(s)")
    d = d.sort_values("entry").reset_index(drop=True)

    # per-session sequencing
    d["seq"] = d.groupby("date").cumcount() + 1
    d["blocked"] = (d["range_z"] > 1) | (d["bbpos"].abs() > 0.8)
    d["gap_min"] = (d.groupby("date")["entry"].diff().dt.total_seconds() / 60)
    d["prev_blocked"] = d.groupby("date")["blocked"].shift(1).fillna(False)
    d["prev_loss"] = (d.groupby("date")["taken_bps"].shift(1) < 0).fillna(False)

    # running session P/L BEFORE this trade
    d["cum_before"] = (d.groupby("date")["taken_bps"].cumsum()
                       - d["taken_bps"])
    # consecutive losses before this trade
    streak = []
    run = 0
    last_date = None
    for _, r in d.iterrows():
        if r["date"] != last_date:
            run, last_date = 0, r["date"]
        streak.append(run)
        run = run + 1 if r["taken_bps"] < 0 else 0
    d["loss_streak"] = streak
    return d


def band(x):
    return f"{x:+7.2f}"


def q1_contamination(d):
    print("\n" + "=" * 68)
    print("Q1 - CONTAMINATION: do trades AFTER a blocked entry suffer?")
    print("=" * 68)
    base = d["taken_bps"].mean()
    print(f"\n  baseline (all trades): {band(base)} bps\n")
    print(f"  {'window after a blocked entry':<36}{'n':>5}{'bps':>9}{'vs base':>10}")
    for mins in (5, 10, 20, 30, 60):
        # trades whose most recent blocked entry was <= mins ago
        m = []
        for _, g in d.groupby("date"):
            bt = g.loc[g["blocked"], "entry"]
            for i, r in g.iterrows():
                if len(bt) == 0:
                    m.append(False)
                    continue
                prior = bt[bt < r["entry"]]
                if len(prior) == 0:
                    m.append(False)
                    continue
                delta = (r["entry"] - prior.max()).total_seconds() / 60
                m.append(delta <= mins)
        m = np.array(m)
        # exclude the blocked trades themselves -- we want the AFTERMATH
        m = m & (~d["blocked"].to_numpy())
        if m.sum() < 8:
            continue
        v = d.loc[m, "taken_bps"].mean()
        print(f"  within {mins:>3} min of a blocked entry{'':<8}{int(m.sum()):>5}"
              f"{band(v)}{v - base:>+10.2f}")
    clean = d[~d["blocked"] & ~d["prev_blocked"]]["taken_bps"]
    print(f"\n  clean bars, no blocked entry immediately before: "
          f"{band(clean.mean())} bps  (n={len(clean)})")
    print("\n  A large negative 'vs base' means the aftermath is real and the")
    print("  cooldown in NoEntry should be much longer than 3 bars.")


def q2_clock_vs_seq(d):
    print("\n" + "=" * 68)
    print("Q2 - CLOCK vs SEQUENCE: is the decay time, or is it you?")
    print("=" * 68)

    print(f"\n  by CLOCK (30-min buckets)")
    print(f"  {'window':>8}{'n':>5}{'bps':>9}")
    d["clk"] = (d["min"] // 30) * 30
    for b, g in d.groupby("clk"):
        if len(g) < 6:
            continue
        t = 570 + b
        print(f"  {t//60:02d}:{t%60:02d}   {len(g):>5}{band(g['taken_bps'].mean())}")

    print(f"\n  by SEQUENCE (nth trade of the session)")
    print(f"  {'trade #':>8}{'n':>5}{'bps':>9}")
    d["sb"] = pd.cut(d["seq"], [0, 2, 4, 6, 9, 12, 100],
                     labels=["1-2", "3-4", "5-6", "7-9", "10-12", "13+"])
    for b, g in d.groupby("sb", observed=True):
        if len(g) < 6:
            continue
        print(f"  {str(b):>8}{len(g):>5}{band(g['taken_bps'].mean())}")

    # which gradient is steeper, on comparable scales?
    c = d.groupby("clk")["taken_bps"].mean()
    s = d.groupby("sb", observed=True)["taken_bps"].mean()
    rc = np.corrcoef(d["min"], d["taken_bps"])[0, 1]
    rs = np.corrcoef(d["seq"], d["taken_bps"])[0, 1]
    print(f"\n  correlation with clock minute:  {rc:+.3f}")
    print(f"  correlation with trade number:  {rs:+.3f}")
    if abs(rs) > abs(rc) * 1.3:
        print("\n  -> SEQUENCE dominates. The decay is fatigue, not the market.")
        print("     Implication: fewer, better trades beats more trades, and")
        print("     a break mid-session may restore the early-trade quality.")
    elif abs(rc) > abs(rs) * 1.3:
        print("\n  -> CLOCK dominates. The decay is a property of the session,")
        print("     not of you. Trading later with fresh attention will not help.")
    else:
        print("\n  -> Neither dominates. They are confounded in this sample --")
        print("     you almost always start at the open, so trade number and")
        print("     clock time move together. Needs sessions where you start")
        print("     LATE to separate them.")


def q3_drawdown(d):
    print("\n" + "=" * 68)
    print("Q3 - DRAWDOWN STATE: does being down make it worse?")
    print("=" * 68)
    print(f"\n  {'session state entering the trade':<36}{'n':>5}{'bps':>9}")
    for lbl, m in [
        ("up on the session", d["cum_before"] > 0),
        ("flat (first trade)", d["seq"] == 1),
        ("down on the session", d["cum_before"] < 0),
        ("down more than 50 bps", d["cum_before"] < -50),
    ]:
        if m.sum() < 6:
            continue
        print(f"  {lbl:<36}{int(m.sum()):>5}"
              f"{band(d.loc[m, 'taken_bps'].mean())}")

    print("\n" + "=" * 68)
    print("Q4 - LOSS STREAKS")
    print("=" * 68)
    print(f"\n  {'consecutive losses before':<36}{'n':>5}{'bps':>9}")
    for k in (0, 1, 2, 3):
        m = d["loss_streak"] == k if k < 3 else d["loss_streak"] >= 3
        if m.sum() < 6:
            continue
        lbl = f"{k}" if k < 3 else "3 or more"
        print(f"  {lbl:<36}{int(m.sum()):>5}"
              f"{band(d.loc[m, 'taken_bps'].mean())}")
    print("\n  If quality collapses after 2-3 losses, a session stop-out is")
    print("  worth more than any entry filter.")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--exclude", default=None,
                    help="comma-separated dates to drop, e.g. experiments")
    a = ap.parse_args()
    d = load(a.exclude)
    print(f"\n  {len(d)} trades over {d['date'].nunique()} sessions")
    q1_contamination(d)
    q2_clock_vs_seq(d)
    q3_drawdown(d)
    print("\n" + "=" * 68)
    print("Every number here is in-sample on one month. Treat them as")
    print("hypotheses to check against the next month, not as settings.")
    print("=" * 68)


if __name__ == "__main__":
    main()
