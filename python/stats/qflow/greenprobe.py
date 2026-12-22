"""
Does ExitValue green predict a band walk, and by how much?

    python -m qflow.greenprobe
    python -m qflow.greenprobe --horizon 20 --exit-at 25 --by-hour

THE QUESTION
------------
ExitValue reads green when a move is live AND the expected dollars remaining
clear your threshold. The claim to test: from a green bar, is price more likely
to go on and ride the Bollinger band than from a red one, and by how much.

WHAT IS AND IS NOT CIRCULAR
---------------------------
Green cannot occur unless price is already on one side of EMA9 with EMA9
sloping that way. So comparing green against ALL bars is partly definitional --
the EMA9 state is doing some of the work.

The clean comparison is GREEN vs RED WITHIN LIVE STATES. Both have the same
EMA9 precondition; they differ only in the ExitValue reading. Any separation
there is the indicator, not the state.

Both are reported. Read the second.

OUTCOMES MEASURED, forward from each bar, in the direction of the current
state:

    band touch     |bb_pos| reaches 1.0
    band ride      |bb_pos| >= 1.0 on 3+ bars, the walking pattern
    full walk      the walks.py definition: 6+ bars, 1+ ATR, bb_touch 1.2
    ATR moved      median move in the state's direction

--by-hour splits it by session hour, because a green reading at 10:00 and one
at 14:00 may not mean the same thing.
"""
from __future__ import annotations

import argparse

import numpy as np
import pandas as pd

from . import io as qio
from .config import BARS_DIR, CFG, PRIMARY
from .features import atr
from .session import session_id, session_minutes

NOTIONAL = 16000.0

# ExitValue's own tables
ATR_LEFT = [(0.1, 1.18), (0.2, 1.06), (0.3, 0.93), (0.4, 0.86), (0.5, 0.71),
            (0.65, 0.61), (0.8, 0.49), (1.0, 0.35), (1.25, 0.34),
            (1.5, 0.29), (9e9, 0.23)]
AGE_MULT = [(2, 1.93), (5, 1.46), (9, 1.00), (14, 0.80), (9999, 0.86)]


def _lookup(table, x):
    for edge, val in table:
        if x < edge or edge > 9e8:
            return val
    return table[-1][1]


def exitvalue_state(bars, shares=1000, exit_at=25.0, max_bars=20,
                    ema_len=9, slope_len=3):
    """Reproduce ExitValue exactly: direction, age, pullback, dollars left."""
    c = bars["close"]
    ema = c.ewm(span=ema_len, adjust=False).mean()
    slope = ema.diff(slope_len)
    a = atr(bars, 14)

    up = (c > ema) & (slope > 0)
    dn = (c < ema) & (slope < 0)
    dirv = np.where(up, 1, np.where(dn, -1, 0))

    n = len(c)
    age = np.zeros(n, dtype=int)
    ext = np.full(n, np.nan)
    atr0 = np.full(n, np.nan)
    cc, av = c.to_numpy(), a.to_numpy()
    for i in range(1, n):
        if dirv[i] == 0:
            continue
        if dirv[i] == dirv[i - 1]:
            age[i] = age[i - 1] + 1
            ext[i] = (max(ext[i - 1], cc[i]) if dirv[i] > 0
                      else min(ext[i - 1], cc[i]))
            atr0[i] = atr0[i - 1]
        else:
            age[i] = 0
            ext[i] = cc[i]
            atr0[i] = av[i]

    live = (dirv != 0) & np.isfinite(atr0) & (atr0 > 0)
    dd = np.where(live, (ext - cc) * dirv / np.where(atr0 > 0, atr0, 1), 0.0)
    left = np.array([_lookup(ATR_LEFT, d) for d in dd])
    mult = np.array([_lookup(AGE_MULT, k) for k in age])
    weight = np.clip((dd - 0.1) / 0.7, 0, 1)
    scaled = left * (1.0 + (mult - 1.0) * weight)
    scaled = np.where(age >= max_bars, 0.0, scaled)
    usd = np.where(live, scaled * av * shares, np.nan)

    return pd.DataFrame({"dir": dirv, "age": age, "dd": dd, "live": live,
                         "usd_left": usd,
                         "green": live & (usd >= exit_at)}, index=bars.index)


def forward_outcomes(bars, st, horizon=20):
    """What happened next, in the direction of the state at each bar."""
    c = bars["close"].to_numpy()
    a = atr(bars, 14).to_numpy()
    sd = bars["close"].rolling(20, min_periods=10).std().to_numpy()
    ma = bars["close"].rolling(20, min_periods=10).mean().to_numpy()
    bb = np.where(sd > 0, (c - ma) / (2 * sd), 0.0)
    sid = session_id(bars.index)
    dirv = st["dir"].to_numpy()
    n = len(c)

    touch = np.zeros(n, dtype=bool)
    ride = np.zeros(n, dtype=bool)
    walk = np.zeros(n, dtype=bool)
    moved = np.full(n, np.nan)

    for i in range(n - 1):
        d = dirv[i]
        if d == 0 or not np.isfinite(a[i]) or a[i] <= 0:
            continue
        end = min(i + horizon, n - 1)
        while end > i and sid[end] != sid[i]:
            end -= 1
        if end <= i:
            continue
        seg_bb = bb[i + 1:end + 1] * d
        seg_c = c[i + 1:end + 1]
        touch[i] = bool(np.any(seg_bb >= 1.0))
        ride[i] = bool((seg_bb >= 1.0).sum() >= 3)
        moved[i] = (seg_c.max() - c[i]) * d / a[i] if d > 0 else \
                   (c[i] - seg_c.min()) / a[i]
        # a full walk by the walks.py rule
        if ride[i]:
            run = 0
            best = 0
            for v in seg_bb:
                run = run + 1 if v >= 0.8 else 0
                best = max(best, run)
            walk[i] = best >= 6 and moved[i] >= 1.0

    return pd.DataFrame({"touch": touch, "ride": ride, "walk": walk,
                         "moved": moved}, index=bars.index)


def report(st, fw, label=""):
    d = pd.concat([st, fw], axis=1).dropna(subset=["moved"])
    if d.empty:
        print("  no data")
        return
    rows = []
    for name, m in (("all bars", d.index == d.index),
                    ("NOT live (no move)", ~d["live"]),
                    ("live, RED", d["live"] & ~d["green"]),
                    ("live, GREEN", d["green"])):
        g = d[m]
        if len(g) < 100:
            continue
        rows.append({"state": name, "n": len(g),
                     "band touch": g["touch"].mean(),
                     "band ride": g["ride"].mean(),
                     "full walk": g["walk"].mean(),
                     "ATR moved": g["moved"].median()})
    r = pd.DataFrame(rows)
    if label:
        print(f"\n  {label}")
    print(f"  {'state':<20}{'n':>9}{'band touch':>12}{'band ride':>11}"
          f"{'full walk':>11}{'ATR moved':>11}")
    for _, x in r.iterrows():
        print(f"  {x['state']:<20}{int(x['n']):>9,}{x['band touch']:>12.1%}"
              f"{x['band ride']:>11.1%}{x['full walk']:>11.1%}"
              f"{x['ATR moved']:>11.2f}")
    return r


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--symbol", default=PRIMARY)
    ap.add_argument("--horizon", type=int, default=20)
    ap.add_argument("--exit-at", type=float, default=25.0)
    ap.add_argument("--shares", type=int, default=1000)
    ap.add_argument("--by-hour", action="store_true")
    a = ap.parse_args()

    bars = qio.load_symbol(BARS_DIR, a.symbol).sort_index()
    bars = bars[~bars.index.duplicated(keep="last")]
    print(f"{len(bars):,} bars of {a.symbol}, horizon {a.horizon}, "
          f"exit threshold ${a.exit_at:.0f}")

    st = exitvalue_state(bars, a.shares, a.exit_at)
    fw = forward_outcomes(bars, st, a.horizon)

    print("\n" + "=" * 76)
    print("DOES GREEN PREDICT A BAND WALK?")
    print("=" * 76)
    r = report(st, fw)

    if r is not None and len(r) >= 4:
        g = r[r["state"] == "live, GREEN"].iloc[0]
        rd = r[r["state"] == "live, RED"].iloc[0]
        nl = r[r["state"] == "NOT live (no move)"].iloc[0]
        print(f"\n  GREEN vs RED  -- same EMA9 state, different reading.")
        print(f"  This is the comparison that is NOT circular:")
        print(f"    band touch  {g['band touch']:.1%} vs {rd['band touch']:.1%}"
              f"   ({g['band touch']/max(rd['band touch'],1e-9):.2f}x)")
        print(f"    band ride   {g['band ride']:.1%} vs {rd['band ride']:.1%}"
              f"   ({g['band ride']/max(rd['band ride'],1e-9):.2f}x)")
        print(f"    full walk   {g['full walk']:.1%} vs {rd['full walk']:.1%}"
              f"   ({g['full walk']/max(rd['full walk'],1e-9):.2f}x)")
        print(f"    ATR moved   {g['ATR moved']:.2f} vs {rd['ATR moved']:.2f}"
              f"   ({g['ATR moved']-rd['ATR moved']:+.2f})")
        print(f"\n  GREEN vs NOT LIVE is PARTLY CIRCULAR -- green requires the")
        print(f"  EMA9 state, so some of this gap is the state, not the")
        print(f"  indicator:  band ride {g['band ride']:.1%} vs "
              f"{nl['band ride']:.1%}")

        lift = g["band ride"] / max(rd["band ride"], 1e-9)
        if lift > 1.25:
            print(f"\n  -> green carries {lift:.2f}x the band-ride rate of red")
            print(f"     within the same state. That is a usable assumption.")
        elif lift < 0.85:
            print(f"\n  -> green is WORSE than red. The threshold is picking")
            print(f"     late-stage moves rather than developing ones.")
        else:
            print(f"\n  -> no meaningful separation ({lift:.2f}x). Green and")
            print(f"     red say the same thing about what follows.")

    if a.by_hour:
        print("\n" + "=" * 76)
        print("BY SESSION HOUR")
        print("=" * 76)
        mins = session_minutes(bars.index)
        buckets = [(0, 60, "09:30-10:30"), (60, 120, "10:30-11:30"),
                   (120, 210, "11:30-13:00"), (210, 300, "13:00-14:30"),
                   (300, 360, "14:30-15:30"), (360, 391, "15:30-16:00")]
        for lo, hi, nm in buckets:
            m = (mins >= lo) & (mins < hi)
            if m.sum() < 500:
                continue
            report(st[m], fw[m], nm)


if __name__ == "__main__":
    main()
