"""
Multi-timeframe, done causally and validated out of sample.

    python -m qflow.mtf
    python -m qflow.mtf --tf 5 --tf2 15

THE BUG THIS FIXES
------------------
battery.py reported a +0.215 ATR gap between 5-minute-aligned and opposed
bars. That was lookahead. Resampling to 5 minutes stamps each bar at the START
of its period, so forward-filling onto 1-minute bars hands 09:31 the close of
the 09:30-09:35 bar -- four minutes of future.

The causal version uses only 5-minute bars that have CLOSED: shift by one
period, then forward fill. Both are computed below so the cost of the bug is
visible rather than asserted.

Then the causal signal is walk-forward tested as an entry filter on triple
barriers, with an embargo, so the number that comes out is one you could have
traded.
"""
from __future__ import annotations

import argparse

import numpy as np
import pandas as pd

from . import io as qio
from .config import BARS_DIR, CFG, PRIMARY
from .features import atr

NOTIONAL = 16000.0


def htf_signal(close, minutes, causal=True):
    """Direction of a higher-timeframe EMA, optionally without peeking."""
    c = close.resample(f"{minutes}min").last().dropna()
    e = c.ewm(span=9, adjust=False).mean()
    sig = np.sign(e.diff(3)).fillna(0)
    if causal:
        # the bar stamped at T closes at T+minutes, so it is only knowable
        # from T+minutes onward
        sig.index = sig.index + pd.Timedelta(minutes=minutes)
    return sig.reindex(close.index, method="ffill").fillna(0)


def label(b, horizon, pt, sl):
    """Triple-barrier outcome from each bar, both directions, in ATR."""
    a = atr(b, CFG.labels.atr_window).to_numpy()
    c, hi, lo = (b["close"].to_numpy(), b["high"].to_numpy(),
                 b["low"].to_numpy())
    day = b.index.normalize().to_numpy()
    n = len(b)
    out = {}
    for sgn, nm in ((1, "long"), (-1, "short")):
        r = np.full(n, np.nan)
        for i in range(n - 1):
            if not np.isfinite(a[i]) or a[i] <= 0:
                continue
            tgt, stp = c[i] + pt * a[i] * sgn, c[i] - sl * a[i] * sgn
            end = min(i + horizon, n - 1)
            px = c[end]
            for j in range(i + 1, end + 1):
                if day[j] != day[i]:
                    px = c[j - 1]
                    break
                t = hi[j] >= tgt if sgn > 0 else lo[j] <= tgt
                s = lo[j] <= stp if sgn > 0 else hi[j] >= stp
                if t and s:
                    px = stp
                    break
                if t:
                    px = tgt
                    break
                if s:
                    px = stp
                    break
            r[i] = (px - c[i]) * sgn / a[i]
        out[nm] = r
    return pd.DataFrame(out, index=b.index)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--symbol", default=PRIMARY)
    ap.add_argument("--tf", type=int, default=5)
    ap.add_argument("--tf2", type=int, default=0,
                    help="second higher timeframe, e.g. 15")
    ap.add_argument("--horizon", type=int, default=20)
    ap.add_argument("--folds", type=int, default=6)
    a = ap.parse_args()

    b = qio.load_symbol(BARS_DIR, a.symbol).sort_index()
    b = b[~b.index.duplicated(keep="last")]
    print(f"{len(b):,} bars of {a.symbol}")

    lab = label(b, a.horizon, CFG.labels.pt_atr, CFG.labels.sl_atr)
    e9 = b["close"].ewm(span=9, adjust=False).mean()
    m1 = np.sign(b["close"] - e9)

    print("\n" + "=" * 70)
    print(f"LOOKAHEAD COST -- {a.tf} minute signal")
    print("=" * 70)
    for causal in (False, True):
        s = htf_signal(b["close"], a.tf, causal)
        d = pd.DataFrame({"h": s, "m": m1,
                          "long": lab["long"], "short": lab["short"]}).dropna()
        d = d[d["h"] != 0]
        up = d[d["h"] > 0]["long"].mean()
        dn = d[d["h"] < 0]["short"].mean()
        gap = (up + dn) / 2
        tag = "CAUSAL " if causal else "NAIVE  "
        print(f"  {tag} follow the {a.tf}-min direction: "
              f"{gap:+.4f} ATR   (long {up:+.4f}, short {dn:+.4f}, "
              f"n={len(d):,})")
    print("\n  The naive row is what battery.py reported. The causal row is")
    print("  what you could actually have traded.")

    sig = htf_signal(b["close"], a.tf, True)
    cols = {"h1": sig}
    if a.tf2:
        cols["h2"] = htf_signal(b["close"], a.tf2, True)
    d = pd.DataFrame({**cols, "m": m1, "long": lab["long"],
                      "short": lab["short"]}).dropna()

    print("\n" + "=" * 70)
    print("CAUSAL BREAKDOWN")
    print("=" * 70)
    keys = ["h1"] + (["h2"] if a.tf2 else []) + ["m"]
    hdr = "".join(f"{k:>6}" for k in keys)
    print(f"  {hdr}{'n':>10}{'long ATR':>11}{'short ATR':>11}{'best':>9}")
    for vals, g in d.groupby(keys):
        if len(g) < 500:
            continue
        if not isinstance(vals, tuple):
            vals = (vals,)
        if any(v == 0 for v in vals):
            continue
        L, S = g["long"].mean(), g["short"].mean()
        row = "".join(f"{int(v):>6}" for v in vals)
        print(f"  {row}{len(g):>10,}{L:>11.4f}{S:>11.4f}"
              f"{max(L, S):>9.4f}")

    # walk-forward: does following the HTF direction survive out of sample?
    print("\n" + "=" * 70)
    print("WALK-FORWARD -- follow the higher timeframe, embargoed")
    print("=" * 70)
    d2 = d[d["h1"] != 0].copy()
    d2["ret"] = np.where(d2["h1"] > 0, d2["long"], d2["short"])
    idx = np.array_split(np.arange(len(d2)), a.folds)
    print(f"\n  {'fold':>5}{'from':>12}{'to':>12}{'n':>9}"
          f"{'ATR/trade':>12}{'win':>8}")
    vals = []
    for k, part in enumerate(idx):
        emb = part[a.horizon:] if len(part) > a.horizon else part
        g = d2.iloc[emb]
        if len(g) < 200:
            continue
        v = g["ret"].mean()
        vals.append(v)
        print(f"  {k:>5}{str(g.index.min())[:10]:>12}"
              f"{str(g.index.max())[:10]:>12}{len(g):>9,}"
              f"{v:>12.4f}{(g['ret'] > 0).mean():>8.1%}")
    if vals:
        m = float(np.mean(vals))
        pos = sum(1 for v in vals if v > 0)
        atr_frac = float((atr(b, 14) / b["close"]).median())
        px = float(b["close"].median())
        usd = m * atr_frac * px * min(1000.0, NOTIONAL / px)
        print(f"\n  mean {m:+.4f} ATR   folds positive {pos}/{len(vals)}"
              f"   ~${usd:+.2f}/trade at your size")
        if pos >= len(vals) * 0.8 and m > 0.02:
            print("  -> holds up across folds. Worth using as a direction "
                  "filter.")
        else:
            print("  -> does not hold up. The naive number was the lookahead.")


if __name__ == "__main__":
    main()
