"""
PROBE B -- can the inception signature be used as a bar-0 trigger?

    python -m qflow.inception --bb-touch 1.2
    python -m qflow.inception --bb-touch 1.2 --cost-of-waiting
    python -m qflow.inception --bb-touch 1.2 --emit tv_inception.pine

THE ERROR THIS EXISTS TO FIX
----------------------------
walks.py profiled the INCEPTION bar -- gap +1.08 sigma, body 0.52, cpos 0.78,
MACD turning, delta supporting. But the Pine indicator cannot mark that bar: it
requires age >= minBars and covered >= minATR, so the triangle lands 6+ bars
later. Everything reported about inception described a bar the chart never
marks.

A profile is not a predictor. "Walks start on bars like this" says nothing
about how often bars like this start walks. A bar with a big directional gap
and a strong body is COMMON; most are not walks. The profile only measured
P(features | walk). What matters for a trigger is P(walk | features).

So this measures the other direction: score every bar on the signature, sweep
the threshold, and report at each level

    fires/session      how often you would act
    precision          share of those bars that actually begin a walk
    ATR from here      median move from that bar to the walk's end

That is a precision/recall curve for entry timing, and it answers whether
bar-0 entry is possible at a tolerable false-positive rate or whether waiting
is unavoidable.

--cost-of-waiting answers the other half: how much ATR is already gone by the
time confirmation arrives. If confirmation costs most of the move, early
detection is mandatory. If it costs little, the delay is fine and the late
triangle is not the problem it looks like.
"""
from __future__ import annotations

import argparse
from datetime import datetime
from pathlib import Path

import numpy as np
import pandas as pd

from . import io as qio
from .config import BARS_DIR, PRIMARY
from .walks import find_walks, indicators

# The inception signature, measured at --bb-touch 1.2. Each entry is
# (column, direction, threshold) where direction +1 means "high is bullish".
SIGNATURE = [
    ("gap_prev", +1, 0.0005),      # strongest at tight thresholds: +1.08 sigma
    ("body", +1, 0.35),            # +1.00
    ("bb_pos", +1, 0.30),          # +0.86
    ("cpos", +1, 0.65),            # +0.86  (uses 1-cpos for shorts)
    ("macd_hist_rising", +1, 0.5), # +0.81
    ("d_ema9", +1, 0.0),           # +0.79
    ("delta_frac", +1, 0.05),      # +0.55
    ("range_z", +1, 0.30),         # +0.47  (unsigned: expansion either way)
]
UNSIGNED = {"range_z"}


def score_bars(f, side):
    """How many signature conditions does each bar satisfy, for this side?"""
    sgn = 1 if side == "up" else -1
    n = pd.Series(0, index=f.index, dtype=float)
    parts = {}
    for col, d, thr in SIGNATURE:
        if col not in f:
            continue
        v = f[col]
        if col in UNSIGNED:
            hit = v > thr
        elif col == "cpos":
            hit = (v > thr) if sgn > 0 else (v < 1 - thr)
        elif col == "macd_hist_rising":
            hit = (v > thr) if sgn > 0 else (v < thr)
        else:
            hit = (v * sgn * d) > thr
        hit = hit.fillna(False)
        parts[col] = hit
        n += hit.astype(float)
    return n, parts


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--symbol", default=PRIMARY)
    ap.add_argument("--bb-touch", type=float, default=1.2)
    ap.add_argument("--min-len", type=int, default=6)
    ap.add_argument("--min-atr", type=float, default=1.0)
    ap.add_argument("--cost-of-waiting", action="store_true")
    ap.add_argument("--emit", default=None)
    a = ap.parse_args()

    b = qio.load_symbol(BARS_DIR, a.symbol).sort_index()
    b = b[~b.index.duplicated(keep="last")]
    f = indicators(b)
    walks = find_walks(f, a.min_len, a.min_atr, "both", a.bb_touch)
    print(f"{len(b):,} bars, {len(walks)} walks "
          f"(bb_touch {a.bb_touch}, min_len {a.min_len})")

    sessions = f["_day"].nunique()
    atr_ = f["_atr"].to_numpy()
    c = f["_close"].to_numpy()

    for side in ("up", "down"):
        w = [x for x in walks if x["side"] == side]
        if not w:
            continue
        sgn = 1 if side == "up" else -1
        starts = np.zeros(len(f), dtype=bool)
        end_of = {}
        for x in w:
            starts[x["i0"]] = True
            end_of[x["i0"]] = x["i1"]

        n, parts = score_bars(f, side)
        nv = n.to_numpy()

        print(f"\n{'=' * 76}")
        print(f"{side.upper()}  -- signature score as a bar-0 trigger "
              f"({len(w)} walks)")
        print("=" * 76)
        print(f"\n  {'score':>6}{'bars':>9}{'per session':>13}"
              f"{'precision':>11}{'walks caught':>14}{'recall':>8}"
              f"{'ATR from here':>15}")
        for k in range(3, len(SIGNATURE) + 1):
            m = nv >= k
            if m.sum() < 20:
                continue
            hits = m & starts
            prec = hits.sum() / m.sum()
            rec = hits.sum() / len(w)
            gains = [(c[end_of[i]] - c[i]) * sgn / atr_[i]
                     for i in np.where(hits)[0] if atr_[i] > 0]
            med = np.median(gains) if gains else np.nan
            print(f"  {k:>6}{int(m.sum()):>9,}{m.sum()/sessions:>13.1f}"
                  f"{prec:>11.1%}{int(hits.sum()):>14}{rec:>8.1%}"
                  f"{med:>15.2f}")
        base = starts.sum() / len(f)
        print(f"\n  base rate: {base:.2%} of all bars begin a walk")
        print("  precision must beat that to be worth anything. Lift is what")
        print("  matters, not the raw number.")

        # which single conditions carry the trigger
        print(f"\n  {'condition':<20}{'fires':>9}{'precision':>11}{'lift':>8}")
        for col, hit in parts.items():
            hv = hit.to_numpy()
            if hv.sum() < 50:
                continue
            p = (hv & starts).sum() / hv.sum()
            print(f"  {col:<20}{int(hv.sum()):>9,}{p:>11.2%}"
                  f"{p/base:>8.2f}x")

    if a.cost_of_waiting:
        print(f"\n{'=' * 76}")
        print("COST OF WAITING -- what confirmation costs you")
        print("=" * 76)
        print(f"\n  {'confirm at bar':>15}{'walks reached':>15}"
              f"{'ATR already gone':>19}{'ATR left':>11}{'share left':>12}")
        for wait in (0, 1, 2, 3, 4, 6, 8):
            rows = []
            for x in walks:
                i0, i1 = x["i0"], x["i1"]
                if i1 - i0 < wait or atr_[i0] <= 0:
                    continue
                sgn = 1 if x["side"] == "up" else -1
                j = i0 + wait
                total = (c[i1] - c[i0]) * sgn / atr_[i0]
                gone = (c[j] - c[i0]) * sgn / atr_[i0]
                rows.append((total, gone, total - gone))
            if len(rows) < 50:
                continue
            r = np.array(rows)
            tot, gone, left = np.median(r[:, 0]), np.median(r[:, 1]), np.median(r[:, 2])
            print(f"  {wait:>15}{len(r):>15,}{gone:>19.2f}{left:>11.2f}"
                  f"{left/tot if tot else 0:>11.0%}")
        print("\n  The Pine indicator confirms at bar 6 by default. Read that")
        print("  row: if the share left is small, the triangle is arriving")
        print("  after the move and early detection is the only fix.")


if __name__ == "__main__":
    main()
