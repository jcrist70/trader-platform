"""
Does stepping away reset you?

    python -m qflow.reset
    python -m qflow.reset --exclude 2026-08-24

"Stop after the first loss" is not an option. So the operative questions are
different:

  1. Does a BREAK restore the pre-loss quality? You observe returning "more or
     less fresh" around 13:00-13:30 and 14:30-15:30. If trades after a long gap
     perform like first-trades, the rule is "break after a loss", not "stop".
     And a break is something you can actually do.

  2. How long must the break be? If 15 minutes works, that is a coffee. If it
     takes 60, that is a different session plan.

  3. What precedes the FIRST loss? If first losses cluster on identifiable
     bars, delaying the first loss is a filtering problem and therefore
     solvable. If they look like every other trade, it is variance and the
     lever is sizing instead.

  4. Do your self-identified fresh windows actually show it? 13:00-13:30 and
     14:30-15:30 versus their neighbours.

Runs on reports/contrarian.csv.
"""
from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np
import pandas as pd

LOG = Path("reports") / "contrarian.csv"
ET = "America/New_York"


def load(exclude=None):
    d = pd.read_csv(LOG, parse_dates=["entry"])
    d["entry"] = pd.to_datetime(d["entry"], utc=True)
    d["et"] = d["entry"].dt.tz_convert(ET)
    d["date"] = d["et"].dt.date
    if exclude:
        drop = {pd.Timestamp(x).date() for x in exclude.split(",")}
        n0 = len(d)
        d = d[~d["date"].isin(drop)]
        print(f"  excluded {n0 - len(d)} trades")
    d = d.sort_values("entry").reset_index(drop=True)
    d["seq"] = d.groupby("date").cumcount() + 1
    d["gap"] = d.groupby("date")["entry"].diff().dt.total_seconds() / 60
    d["blocked"] = (d["range_z"] > 1) | (d["bbpos"].abs() > 0.8)

    streak, run, last = [], 0, None
    for _, r in d.iterrows():
        if r["date"] != last:
            run, last = 0, r["date"]
        streak.append(run)
        run = run + 1 if r["taken_bps"] < 0 else 0
    d["streak"] = streak
    d["after_loss"] = d["streak"] > 0
    return d


def fmt(x):
    return f"{x:+7.2f}"


def q1_break(d):
    print("\n" + "=" * 70)
    print("Q1 - DOES A BREAK RESTORE QUALITY AFTER A LOSS?")
    print("=" * 70)
    base_clean = d.loc[~d["after_loss"], "taken_bps"].mean()
    base_after = d.loc[d["after_loss"], "taken_bps"].mean()
    print(f"\n  no prior loss:  {fmt(base_clean)} bps")
    print(f"  after a loss:   {fmt(base_after)} bps   "
          f"(penalty {base_after - base_clean:+.2f})\n")

    print(f"  {'gap since previous trade':<30}{'n':>5}{'bps':>9}"
          f"{'vs no-loss baseline':>22}")
    bins = [(0, 5), (5, 15), (15, 30), (30, 60), (60, 10 ** 6)]
    names = ["under 5 min", "5-15 min", "15-30 min", "30-60 min", "over 60 min"]
    for (lo, hi), nm in zip(bins, names):
        m = d["after_loss"] & (d["gap"] >= lo) & (d["gap"] < hi)
        if m.sum() < 5:
            continue
        v = d.loc[m, "taken_bps"].mean()
        print(f"  after loss, {nm:<18}{int(m.sum()):>5}{fmt(v)}"
              f"{v - base_clean:>+22.2f}")
    print("\n  If the longer-gap rows climb back toward the no-prior-loss")
    print("  baseline, the break works and the rule is 'pause', not 'stop'.")


def q2_gap_general(d):
    print("\n" + "=" * 70)
    print("Q2 - GAP EFFECT REGARDLESS OF PRIOR OUTCOME")
    print("=" * 70)
    print(f"\n  {'gap since previous trade':<30}{'n':>5}{'bps':>9}{'win':>8}")
    bins = [(0, 2), (2, 5), (5, 15), (15, 30), (30, 60), (60, 10 ** 6)]
    names = ["under 2 min", "2-5 min", "5-15 min", "15-30 min",
             "30-60 min", "over 60 min"]
    for (lo, hi), nm in zip(bins, names):
        m = (d["gap"] >= lo) & (d["gap"] < hi)
        if m.sum() < 5:
            continue
        g = d.loc[m, "taken_bps"]
        print(f"  {nm:<30}{int(m.sum()):>5}{fmt(g.mean())}"
              f"{(g > 0).mean():>8.0%}")
    first = d.loc[d["seq"] == 1, "taken_bps"]
    print(f"  {'first trade of session':<30}{len(first):>5}"
          f"{fmt(first.mean())}{(first > 0).mean():>8.0%}")
    print("\n  Rapid re-entry under 2 minutes is the signature of chasing.")


def q3_first_loss(d):
    print("\n" + "=" * 70)
    print("Q3 - WHAT PRECEDES THE FIRST LOSS?")
    print("=" * 70)
    rows = []
    for dt, g in d.groupby("date"):
        g = g.sort_values("entry")
        losses = g[g["taken_bps"] < 0]
        if losses.empty:
            rows.append({"date": dt, "n_before": len(g), "mins": np.nan,
                         "blocked": np.nan, "day_bps": g["taken_bps"].sum()})
            continue
        fl = losses.iloc[0]
        before = g[g["entry"] < fl["entry"]]
        rows.append({"date": dt, "n_before": len(before),
                     "mins": fl["min"], "blocked": bool(fl["blocked"]),
                     "day_bps": g["taken_bps"].sum()})
    r = pd.DataFrame(rows)
    ok = r["mins"].notna()
    print(f"\n  sessions: {len(r)}   with at least one loss: {int(ok.sum())}")
    print(f"  trades before the first loss:  median "
          f"{r.loc[ok, 'n_before'].median():.0f}   "
          f"mean {r.loc[ok, 'n_before'].mean():.1f}")
    t = r.loc[ok, "mins"]
    print(f"  first loss at minute-of-session: median {t.median():.0f} "
          f"(~{570 + t.median():.0f} = "
          f"{int((570+t.median())//60):02d}:{int((570+t.median())%60):02d} ET)")
    if r.loc[ok, "blocked"].notna().any():
        fb = r.loc[ok, "blocked"].mean()
        base = d["blocked"].mean()
        print(f"\n  first losses occurring on a BLOCKED bar: {fb:.0%}")
        print(f"  blocked share of all your entries:       {base:.0%}")
        if fb > base * 1.3:
            print("  -> first losses are disproportionately on filtered bars.")
            print("     The NoEntry filter should DELAY the first loss.")
        else:
            print("  -> first losses look like ordinary entries. Filtering")
            print("     will not delay them much; sizing is the lever.")

    print(f"\n  {'trades before first loss':<28}{'sessions':>9}{'day bps':>10}")
    for lo, hi, nm in [(0, 1, "loss was trade #1"),
                       (1, 3, "1-2 clean first"),
                       (3, 6, "3-5 clean first"),
                       (6, 100, "6+ clean first")]:
        m = ok & (r["n_before"] >= lo) & (r["n_before"] < hi)
        if m.sum() < 2:
            continue
        print(f"  {nm:<28}{int(m.sum()):>9}{r.loc[m, 'day_bps'].mean():>10.1f}")
    print("\n  If sessions that survive longer before the first loss end")
    print("  better, then delaying it is worth real money.")


def q4_fresh(d):
    print("\n" + "=" * 70)
    print("Q4 - YOUR SELF-IDENTIFIED 'FRESH' WINDOWS")
    print("=" * 70)
    wins = [(0, 60, "09:30-10:30  open"),
            (60, 150, "10:30-12:00"),
            (150, 210, "12:00-13:00"),
            (210, 240, "13:00-13:30  you say fresh"),
            (240, 300, "13:30-14:30"),
            (300, 360, "14:30-15:30  you say fresh"),
            (360, 390, "15:30-16:00")]
    print(f"\n  {'window':<30}{'n':>5}{'bps':>9}{'win':>8}{'med gap':>10}")
    for lo, hi, nm in wins:
        m = (d["min"] >= lo) & (d["min"] < hi)
        if m.sum() < 4:
            continue
        g = d.loc[m]
        print(f"  {nm:<30}{int(m.sum()):>5}{fmt(g['taken_bps'].mean())}"
              f"{(g['taken_bps'] > 0).mean():>8.0%}"
              f"{g['gap'].median():>10.0f}m")
    print("\n  'med gap' is the median wait before those entries. If the fresh")
    print("  windows show BOTH better results and longer gaps, the freshness")
    print("  is the break -- which you can schedule, rather than wait for.")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--exclude", default=None)
    a = ap.parse_args()
    if not LOG.exists():
        raise SystemExit(f"{LOG} not found -- run qflow.contrarian first")
    d = load(a.exclude)
    print(f"\n  {len(d)} trades over {d['date'].nunique()} sessions")
    q1_break(d)
    q2_gap_general(d)
    q3_first_loss(d)
    q4_fresh(d)
    print("\n" + "=" * 70)
    print("One month, in-sample. Hypotheses for next month, not settings.")
    print("=" * 70)


if __name__ == "__main__":
    main()
