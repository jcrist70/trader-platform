"""
Green runs vs red runs, matched samples, run-level units.

    python -m qflow.runs
    python -m qflow.runs --min-run 5 --match

WHY THIS AND NOT greenprobe
---------------------------
greenprobe compared bars: 130,784 green against 16,675 red. An 89/11 split is
not a comparison, and bar-level flicker is not what the pane shows. What is
visible on the chart is SUSTAINED STRETCHES -- a tall green hump after the
open decaying into a long red floor.

So the unit here is the RUN: consecutive bars of one colour, minimum length
--min-run, with the larger group randomly subsampled to match the smaller.
Everything is then reported per run, not per bar.

WHAT IS MEASURED PER RUN
    duration          how long the state persisted
    net move          open to close of the run, in ATR
    path efficiency   |net| / total travel -- did price go somewhere or churn
    range             high to low across the run
    band ride         share of the run with |bb_pos| >= 1.0
    trend             |net| / range -- directional versus round trip
    time of day       when these runs happen

THE SHAPE QUESTION
------------------
"Price action shape is different when green vs red" is a claim about path
efficiency, trend fraction and band behaviour. Those are the columns to read.
Net move alone cannot answer it -- a big round trip and a small clean drift
can have the same net.
"""
from __future__ import annotations

import argparse

import numpy as np
import pandas as pd

from . import io as qio
from .config import BARS_DIR, PRIMARY
from .features import atr
from .greenprobe import exitvalue_state
from .session import session_id, session_minutes


def find_runs(state, min_run=5):
    """Consecutive stretches of the same colour. 'absent' is its own state."""
    lab = np.where(~state["live"].to_numpy(), "absent",
                   np.where(state["green"].to_numpy(), "green", "red"))
    sid = session_id(state.index)
    runs, i = [], 0
    n = len(lab)
    while i < n:
        j = i
        while j + 1 < n and lab[j + 1] == lab[i] and sid[j + 1] == sid[i]:
            j += 1
        if j - i + 1 >= min_run:
            runs.append({"kind": lab[i], "i0": i, "i1": j,
                         "bars": j - i + 1})
        i = j + 1
    return pd.DataFrame(runs)


def describe_runs(bars, runs):
    c = bars["close"].to_numpy()
    hi = bars["high"].to_numpy()
    lo = bars["low"].to_numpy()
    a = atr(bars, 14).to_numpy()
    sd = bars["close"].rolling(20, min_periods=10).std().to_numpy()
    ma = bars["close"].rolling(20, min_periods=10).mean().to_numpy()
    bb = np.where(sd > 0, (c - ma) / (2 * sd), 0.0)
    mins = session_minutes(bars.index)

    out = []
    for _, r in runs.iterrows():
        i0, i1 = int(r["i0"]), int(r["i1"])
        if not np.isfinite(a[i0]) or a[i0] <= 0:
            continue
        seg = c[i0:i1 + 1]
        travel = np.abs(np.diff(seg)).sum()
        net = seg[-1] - seg[0]
        rng = hi[i0:i1 + 1].max() - lo[i0:i1 + 1].min()
        out.append({
            "kind": r["kind"], "bars": int(r["bars"]),
            "net_atr": net / a[i0],
            "abs_net_atr": abs(net) / a[i0],
            "range_atr": rng / a[i0],
            "path_eff": abs(net) / travel if travel > 0 else 0.0,
            "trend_frac": abs(net) / rng if rng > 0 else 0.0,
            "band_ride": float((np.abs(bb[i0:i1 + 1]) >= 1.0).mean()),
            "start_min": int(mins[i0]),
            "atr_frac": a[i0] / seg[0],
        })
    return pd.DataFrame(out)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--symbol", default=PRIMARY)
    ap.add_argument("--min-run", type=int, default=5)
    ap.add_argument("--exit-at", type=float, default=25.0)
    ap.add_argument("--shares", type=int, default=1000)
    ap.add_argument("--match", action="store_true", default=True)
    ap.add_argument("--seed", type=int, default=7)
    a = ap.parse_args()

    bars = qio.load_symbol(BARS_DIR, a.symbol).sort_index()
    bars = bars[~bars.index.duplicated(keep="last")]
    st = exitvalue_state(bars, a.shares, a.exit_at)
    runs = find_runs(st, a.min_run)
    d = describe_runs(bars, runs)
    if d.empty:
        raise SystemExit("no runs found")

    print(f"{len(bars):,} bars of {a.symbol}, "
          f"runs of {a.min_run}+ bars, threshold ${a.exit_at:.0f}\n")
    print("RUN INVENTORY")
    inv = d.groupby("kind").agg(runs=("bars", "size"),
                                total_bars=("bars", "sum"),
                                med_bars=("bars", "median"))
    inv["share_of_time"] = inv["total_bars"] / inv["total_bars"].sum()
    print(inv.to_string(float_format=lambda x: f"{x:,.2f}"))

    g = d[d["kind"] == "green"]
    r = d[d["kind"] == "red"]
    if len(g) < 30 or len(r) < 30:
        raise SystemExit("not enough runs of both colours")

    if a.match:
        k = min(len(g), len(r))
        rng = np.random.default_rng(a.seed)
        g = g.iloc[rng.choice(len(g), k, replace=False)]
        r = r.iloc[rng.choice(len(r), k, replace=False)]
        print(f"\n  matched to {k} runs each")

    print("\n" + "=" * 78)
    print("WHEN GREEN  vs  WHEN RED   (matched samples, per run)")
    print("=" * 78)
    cols = [("bars", "duration (bars)"), ("abs_net_atr", "|net move| ATR"),
            ("range_atr", "range ATR"), ("path_eff", "path efficiency"),
            ("trend_frac", "trend fraction"), ("band_ride", "band ride share"),
            ("atr_frac", "ATR as % of price")]
    print(f"\n  {'metric':<22}{'GREEN':>12}{'RED':>12}{'diff':>11}{'ratio':>9}")
    for c, nm in cols:
        gv, rv = g[c].median(), r[c].median()
        print(f"  {nm:<22}{gv:>12.3f}{rv:>12.3f}{gv-rv:>+11.3f}"
              f"{gv/rv if rv else np.nan:>9.2f}")

    print("\n  SHAPE -- the question asked. path efficiency and trend")
    print("  fraction are what separate 'went somewhere' from 'churned'.")

    print("\n" + "=" * 78)
    print("WHEN DO THEY HAPPEN")
    print("=" * 78)
    bucket = [(0, 60, "09:30-10:30"), (60, 120, "10:30-11:30"),
              (120, 210, "11:30-13:00"), (210, 300, "13:00-14:30"),
              (300, 360, "14:30-15:30"), (360, 391, "15:30-16:00")]
    allg = d[d["kind"] == "green"]
    allr = d[d["kind"] == "red"]
    print(f"\n  {'window':<16}{'green runs':>12}{'red runs':>11}"
          f"{'green share':>14}{'green med bars':>16}")
    for lo, hi, nm in bucket:
        ng = int(((allg["start_min"] >= lo) & (allg["start_min"] < hi)).sum())
        nr = int(((allr["start_min"] >= lo) & (allr["start_min"] < hi)).sum())
        if ng + nr < 20:
            continue
        mb = allg.loc[(allg["start_min"] >= lo) & (allg["start_min"] < hi),
                      "bars"].median()
        print(f"  {nm:<16}{ng:>12,}{nr:>11,}{ng/(ng+nr):>13.0%}"
              f"{mb:>16.0f}")
    print("\n  'green mornings, red afternoons' predicts the green share")
    print("  falling across the session. If it is flat, the pattern is a")
    print("  reading artefact rather than a property of the tape.")


if __name__ == "__main__":
    main()
