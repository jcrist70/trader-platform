"""
Run this BEFORE trusting anything downstream.

    python -m qflow.validate

Checks the things that silently poison this kind of project:

1. Are Alpaca's SIP quotes actually NBBO, or per-venue quotes? The historical
   quotes endpoint carries per-exchange updates. If you as-of join per-venue
   quotes you will classify against the wrong reference price and your delta
   will be garbage in a way that LOOKS fine. Tell: median spread far wider than
   a penny or two on a $16 name, or a high crossed-quote rate.

2. What fraction of volume fell through to the tick rule? That is your inferred
   -- not observed -- share. If it is large, delta features carry less signal
   than you think and the --no-delta ablation will show it.

3. Is the buy/sell split plausible, or pinned near 0/1 (a classification bug)?

4. Do you actually have enough usable days, and are they concentrated in one
   regime?
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd

from . import io as qio
from .config import BARS_DIR, SYMBOLS


def check_symbol(symbol: str) -> dict | None:
    try:
        df = qio.load_symbol(BARS_DIR, symbol)
    except FileNotFoundError as exc:
        print(f"  {symbol}: {exc}")
        return None

    px = df["close"]
    spread_c = df["spread_mean"] * 100
    rel_spread = df["spread_mean"] / df["close"]

    out = {
        "symbol": symbol,
        "bars": len(df),
        "days": df.index.normalize().nunique(),
        "first": str(df.index.min())[:10],
        "last": str(df.index.max())[:10],
        "px_min": float(px.min()),
        "px_med": float(px.median()),
        "px_max": float(px.max()),
        "spread_med_cents": float(spread_c.median()),
        "spread_p95_cents": float(spread_c.quantile(0.95)),
        "rel_spread_med_bps": float(rel_spread.median() * 1e4),
        "at_mid_frac": float(df["at_mid_frac"].mean()),
        "buy_share": float(df["buy_vol"].sum()
                           / max(df["volume"].sum(), 1)),
        "delta_frac_std": float(df["delta_frac"].std()),
        "zero_vol_bars": float((df["volume"] == 0).mean()),
    }
    return out


def verdicts(row: dict) -> list[str]:
    v = []
    if row["spread_med_cents"] > 5:
        v.append("SPREAD WIDE -- quotes may be per-venue, not NBBO. "
                 "Investigate before trusting delta.")
    if row["at_mid_frac"] > 0.45:
        v.append(f"AT-MID {row['at_mid_frac']:.0%} -- large share of volume "
                 "classified by tick rule, not quote rule. Delta is weak here.")
    if not (0.35 < row["buy_share"] < 0.65):
        v.append(f"BUY SHARE {row['buy_share']:.0%} -- implausibly skewed; "
                 "suspect a classification bug or bad quote join.")
    if row["delta_frac_std"] < 0.05:
        v.append("DELTA NEARLY CONSTANT -- classification is likely degenerate.")
    if row["days"] < 200:
        v.append(f"ONLY {row['days']} days -- thin for the sample size you need.")
    if row["px_min"] < 1.0:
        v.append("SUB-$1 BARS PRESENT -- different tick-size regime; "
                 "consider trimming the early window.")
    return v


def main():
    import sys as _sys
    rows = []
    for s in SYMBOLS:
        r = check_symbol(s)
        if r:
            rows.append(r)
    if not rows:
        sys.exit("no data -- run `python -m qflow.pull` first")

    df = pd.DataFrame(rows).set_index("symbol")
    pd.set_option("display.width", 200)
    print("\n=== COVERAGE / QUALITY ===")
    print(df.to_string(float_format=lambda x: f"{x:,.3f}"))

    print("\n=== VERDICTS ===")
    clean = True
    for r in rows:
        vs = verdicts(r)
        if vs:
            clean = False
            print(f"\n{r['symbol']}:")
            for v in vs:
                print(f"  - {v}")
    if clean:
        print("  no red flags. proceed to `python -m qflow.build`.")
    else:
        # PRIORITY 7: a printed warning does not stop a pipeline. A non-zero
        # exit status does, and shell `&&` chains honour it.
        print("\n  VALIDATION FAILED -- exiting non-zero so nothing "
              "downstream runs on this data.")
        _sys.exit(2)

    total_bars = int(df["bars"].sum())
    print(f"\ntotal bars across cohort: {total_bars:,}")
    print("rule of thumb: you want >= 20,000 LABELED EVENTS after CUSUM "
          "sampling, not 20,000 bars. build.py reports the real number.")


if __name__ == "__main__":
    main()
