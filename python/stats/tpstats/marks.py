"""
trader-platform's own code (0.17.0), not trendstat's: trendstat's view of a day, for tradeStat's chart.

    python -m tpstats.marks --symbol RGTI [--day 2026-12-22] [--min-len 5] [--min-atr 1.0]

Loads the bars the way trendstat's studies do (QFLOW_DATA), computes trendstat's own indicators
(qflow.walks.indicators) and finds its walks and bounces (qflow.walks.find_walks / find_bounces), unchanged.
Prints a readable summary, then one line `RESULT {json}` with, per day: the bars, the indicator lines the
chart draws (EMA9/20/50, Bollinger bands, VWAP when present), and each walk and bounce with its first and
last bar. Descriptive only: a walk is a shape found after the fact, not a prediction.
"""
from __future__ import annotations

import argparse
import json
import math

import numpy as np
import pandas as pd

from qflow import io as qio
from qflow.config import BARS_DIR, PRIMARY
from qflow.walks import find_bounces, find_walks, indicators

LINES = ["ema9", "ema20", "ema50", "bb_up", "bb_mid", "bb_dn", "vwap"]


def clean(v):
    if v is None:
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return None if math.isnan(f) or math.isinf(f) else round(f, 4)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--symbol", default=PRIMARY, help="symbol")
    ap.add_argument("--day", default=None, help="one New York date (YYYY-MM-DD); default: every day built")
    ap.add_argument("--min-len", type=int, default=5, help="a walk lasts at least this many bars")
    ap.add_argument("--min-atr", type=float, default=1.0, help="and moves at least this many ATR")
    a = ap.parse_args()

    b = qio.load_symbol(BARS_DIR, a.symbol).sort_index()
    b = b[~b.index.duplicated(keep="last")]
    f = indicators(b)
    # trendstat keeps the Bollinger bands and VWAP as distances; the chart needs the levels. Recovered exactly
    # from its own columns: bb_width = 4sd/ma and bb_pos = (c - ma)/(2sd) give ma = c / (1 + bb_pos*bb_width/2);
    # d_vwap = (c - vwap)/c gives vwap = c(1 - d_vwap).
    c = f["_close"]
    ma = c / (1 + f["bb_pos"] * f["bb_width"] / 2)
    sd = f["bb_width"] * ma / 4
    f["bb_mid"], f["bb_up"], f["bb_dn"] = ma, ma + 2 * sd, ma - 2 * sd
    f["vwap"] = c * (1 - f["d_vwap"])
    walks = find_walks(f, a.min_len, a.min_atr, "both")
    bounces = find_bounces(f, a.min_len)
    idx = f.index
    dayof = f["_day"].astype(str).str.slice(0, 10).to_numpy()
    days = sorted(set(dayof))
    if a.day:
        days = [d for d in days if d == a.day]
    out = {"symbol": a.symbol, "options": {"min_len": a.min_len, "min_atr": a.min_atr}, "label": "minute start", "days": []}
    cols = {c: c for c in LINES if c in f.columns}
    for d in days:
        pos = np.where(dayof == d)[0]
        if not len(pos):
            continue
        p0, p1 = int(pos[0]), int(pos[-1])
        bars = []
        for i in pos:
            row = b.iloc[i]
            # trendstat labels a bar by the end of its minute; the platform's candles by the start.
            t = idx[i] - pd.Timedelta(seconds=60)
            bars.append({"t": t.tz_convert("UTC").strftime("%Y-%m-%dT%H:%M:%SZ") if t.tzinfo else t.strftime("%Y-%m-%dT%H:%M:%SZ"),
                         "o": clean(row.get("open")), "h": clean(row.get("high")), "l": clean(row.get("low")),
                         "c": clean(row.get("close")), "v": clean(row.get("volume")),
                         **{k: clean(f[c].iloc[i]) for k, c in cols.items()}})
        def span(r):
            return {"side": r["side"], "from": bars[r["i0"] - p0]["t"], "to": bars[r["i1"] - p0]["t"], "bars": int(r["bars"]),
                    "atr_move": clean(r["atr_move"]), "ret_pct": clean(r["ret"] * 100)}
        w = [span(r) for r in walks if p0 <= r["i0"] <= p1]
        bo = [span(r) for r in bounces if p0 <= r["i0"] <= p1]
        print(f"{a.symbol} {d}: {len(bars)} bars, {len(w)} walks "
              f"({sum(1 for x in w if x['side'] == 'up')} up, {sum(1 for x in w if x['side'] == 'down')} down), {len(bo)} bounces")
        for x in w:
            et = lambda t: pd.Timestamp(t).tz_convert("America/New_York").strftime("%H:%M")
            print(f"  walk {x['side']:<4} {et(x['from'])}-{et(x['to'])} ET  {x['bars']:>3} bars  {x['atr_move']:.2f} ATR  {x['ret_pct']:+.2f}%")
        out["days"].append({"day": d, "bars": bars, "walks": w, "bounces": bo, "lines": list(cols)})
    print("RESULT " + json.dumps(out))


if __name__ == "__main__":
    main()
