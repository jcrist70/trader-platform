"""
Assemble the modeling dataset.

    python -m qflow.build

For each symbol: load bars -> sample events (CUSUM) -> build causal features
-> triple-barrier label -> uniqueness weights -> write dataset.

HMM features are NOT built here. They are fitted per-fold inside train.py on
training data only, because fitting a regime model on the full sample and then
using its states as features leaks the future through the parameters.
"""
from __future__ import annotations

import argparse

import numpy as np
import pandas as pd

from . import io as qio
from .config import BARS_DIR, CFG, DATA, SYMBOLS
from .features import GROUPS, build_features
from .session import in_rth, validate_bars
from .labels import label_report, select_events, triple_barrier, uniqueness_weights

BASE_GROUPS = [g for g in GROUPS if g != "hmm"]
# ib_* only exists if the bars were produced by qflow.intrabar. build_symbol
# reports how many were found so a silent absence is visible.
# columns kept so train.py can refit the HMM per fold
BAR_COLS = ["open", "high", "low", "close", "volume", "trades",
            "delta", "spread_mean", "at_mid_frac"]


def build_symbol(symbol: str, groups=None) -> tuple[pd.DataFrame, dict] | None:
    groups = groups or BASE_GROUPS
    try:
        bars = qio.load_symbol(BARS_DIR, symbol)
    except FileNotFoundError as exc:
        print(f"  {symbol}: {exc}")
        return None

    bars = bars[~bars.index.duplicated(keep="last")].sort_index()
    # Bars are stamped at their RIGHT edge (to_bars: label="right"), but
    # session.py counts minutes from the LEFT edge. Pass left edges, or the
    # 16:00 bar is dropped daily and the 13:00 bar on every half day.
    left = bars.index - pd.Timedelta(minutes=1)
    rth = in_rth(left)
    if (~rth).any():
        print(f"    dropped {int((~rth).sum()):,} bars outside RTH "
              f"(half-day post-close prints)")
    bars = bars[rth]
    validate_bars(bars.index - pd.Timedelta(minutes=1), strict=True)
    X, _ = build_features(bars, groups=groups, hmm_model=None)
    n_ib = sum(1 for c in X.columns if c.startswith("ib_"))
    if n_ib == 0 and "ib" in groups:
        print(f"    NOTE: no ib_* columns in {symbol} bars. Run "
              f"`python -m qflow.intrabar pull` to add them.")
    else:
        print(f"    {n_ib} intrabar features")

    events = select_events(bars, CFG.events)
    # warmup: drop the first 120 bars of each day-block equivalent
    warm = bars.index[:120]
    events = events.difference(warm)

    lab = triple_barrier(bars, events, CFG.labels)
    if lab.empty:
        print(f"  {symbol}: no labels produced")
        return None

    w = uniqueness_weights(lab, bars.index)
    rep = label_report(lab, w)
    rep["symbol"] = symbol

    Xe = X.reindex(lab.index)
    keep = Xe.notna().mean(axis=1) > 0.6
    Xe, lab, w = Xe[keep], lab[keep], w[keep]

    ds = Xe.copy()
    ds["y"] = lab["label"].astype(int)
    ds["t1"] = lab["t1"]
    ds["ret"] = lab["ret"]
    ds["hold_bars"] = lab["bars"]
    ds["w"] = w
    ds["symbol"] = symbol

    rep["n_final"] = len(ds)
    rep["n_features"] = Xe.shape[1]
    return ds, rep


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--symbols", nargs="+", default=SYMBOLS)
    args = ap.parse_args()

    reports = []
    for s in args.symbols:
        print(f"== {s}")
        r = build_symbol(s)
        if not r:
            continue
        ds, rep = r
        qio.write_df(ds, DATA / f"dataset_{s}")
        reports.append(rep)
        print(f"  events={rep['n_final']:,}  "
              f"up={rep['p_up']:.1%} dn={rep['p_dn']:.1%} "
              f"timeout={rep['p_timeout']:.1%}  "
              f"eff_n={rep.get('effective_n', 0):,.0f}  "
              f"mean_hold={rep['mean_bars']:.1f} bars")

    if reports:
        rp = pd.DataFrame(reports).set_index("symbol")
        print("\n=== LABEL SUMMARY ===")
        print(rp.to_string(float_format=lambda x: f"{x:,.3f}"))
        eff = rp.get("effective_n", pd.Series(dtype=float)).sum()
        print(f"\ntotal events: {int(rp['n_final'].sum()):,}   "
              f"EFFECTIVE (uniqueness-weighted): {eff:,.0f}")
        print("The second number is the one that bounds what you can learn. "
              "If it is under ~5,000, widen the window or add cohort symbols "
              "before adding features.")


if __name__ == "__main__":
    main()
