"""
Find where the edge actually lives.

    python -m qflow.sweep threshold     # how selective should the rule be?
    python -m qflow.sweep time          # which part of the session pays?
    python -m qflow.sweep barriers      # what holding period should you target?
    python -m qflow.sweep all

EVERYTHING IS REPORTED IN DOLLARS PER DAY AT YOUR SIZE, not just bps.

The walk-forward said +2 bps excess at 88% coverage. At 1000 shares of a $16
stock that is $3.20 a trade and needs 109 trades a day to clear $350. Your own
ledger averaged 17 bps on 7 trades. The gap is not features -- it is SELECTION.
These sweeps test the three knobs that have never been tuned: how confident the
model must be before it fires, when in the session it fires, and how long it
holds.

Trains cohort -> tests RGTI, because cross-symbol was the strongest and most
honest configuration in the walk-forward (t_excess 3.61, the only t-stat above
2 anywhere). HMM features are off by default: they never cracked the top 15 and
they dominate runtime.
"""
from __future__ import annotations

import argparse
import itertools

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingClassifier

from . import io as qio
from .build import BASE_GROUPS, build_symbol
from .config import BARS_DIR, CFG, DATA, LabelCfg, PRIMARY, SYMBOLS
from .train import META, evaluate, feature_cols, load_dataset

SHARES = 1000          # your max position
TARGET = 350.0         # your daily goal


def _model(seed=0):
    return HistGradientBoostingClassifier(
        max_iter=300, learning_rate=0.05, max_depth=4,
        min_samples_leaf=60, l2_regularization=1.0, random_state=seed)


def _fit_cohort(cols=None, drop_flow=True):
    """Fit on the cohort, return (model, cols, test_dataset)."""
    cohort = [s for s in SYMBOLS if s != PRIMARY]
    tr = load_dataset(cohort)
    te = load_dataset([PRIMARY])
    cols = cols or feature_cols(tr, drop_flow=drop_flow, drop_hmm=True)
    Xtr = tr[cols].to_numpy(float)
    keep = np.array([np.unique(c[np.isfinite(c)]).size >= 2 for c in Xtr.T])
    cols = [c for c, k in zip(cols, keep) if k]
    m = _model()
    m.fit(tr[cols].to_numpy(float), tr["y"].to_numpy(),
          sample_weight=tr["w"].to_numpy())
    return m, cols, te


def _dollars(res, n_days, price=16.0):
    """Convert bps-per-trade into dollars per day at SHARES size."""
    notional = SHARES * price
    per_trade = res["ev_excess_bps"] / 1e4 * notional
    trades_day = res["n_trades"] / max(n_days, 1)
    return per_trade, trades_day, per_trade * trades_day


# ----------------------------------------------------------------------------
def sweep_threshold(te=None, m=None, cols=None):
    """How selective should the rule be? This is the untested knob."""
    if m is None:
        m, cols, te = _fit_cohort()
    proba = m.predict_proba(te[cols].to_numpy(float))
    y, ret = te["y"].to_numpy(), te["ret"].to_numpy()
    n_days = te.index.normalize().nunique()
    classes = list(m.classes_)

    rows = []
    for th in [0.50, 0.55, 0.60, 0.65, 0.70, 0.75, 0.80, 0.85, 0.90]:
        r = evaluate(y, proba, ret, classes, th, train_y=y)
        if r["n_trades"] < 20:
            continue
        pt, tpd, dpd = _dollars(r, n_days)
        rows.append({"thresh": th, "coverage": r["coverage"],
                     "trades": r["n_trades"], "trades_day": tpd,
                     "hit": r["hit"], "ev_excess_bps": r["ev_excess_bps"],
                     "$_trade": pt, "$_day": dpd, "t": r["t_excess"]})
    df = pd.DataFrame(rows)
    print("\n=== THRESHOLD SWEEP  (cohort -> RGTI, "
          f"{SHARES} sh, {n_days} test days) ===")
    print(df.to_string(index=False, float_format=lambda x: f"{x:,.2f}"))
    print(f"\n  target ${TARGET:.0f}/day. Read the $_day column.")
    print("  Rising $_day with falling coverage = real selectivity.")
    print("  Flat or falling $_day = the model cannot rank its own signals,")
    print("  and no threshold will save it.")
    return df


# ----------------------------------------------------------------------------
def sweep_time(te=None, m=None, cols=None, thresh=0.60):
    """Which part of the session actually pays? px_session_min ranked #1."""
    if m is None:
        m, cols, te = _fit_cohort()
    proba = m.predict_proba(te[cols].to_numpy(float))
    y, ret = te["y"].to_numpy(), te["ret"].to_numpy()
    classes = list(m.classes_)
    n_days = te.index.normalize().nunique()

    mins = ((te.index - te.index.normalize()).total_seconds() / 60
            - 13 * 60 - 30)   # minutes since 09:30 ET (index is UTC)
    buckets = [(0, 30, "09:30-10:00"), (30, 60, "10:00-10:30"),
               (60, 90, "10:30-11:00"), (90, 120, "11:00-11:30"),
               (120, 180, "11:30-12:30"), (180, 240, "12:30-13:30"),
               (240, 300, "13:30-14:30"), (300, 390, "14:30-16:00")]
    rows = []
    for lo, hi, label in buckets:
        msk = (mins >= lo) & (mins < hi)
        if msk.sum() < 50:
            continue
        r = evaluate(y[msk], proba[msk], ret[msk], classes, thresh,
                     train_y=y)
        pt, tpd, dpd = _dollars(r, n_days)
        rows.append({"window": label, "events": int(msk.sum()),
                     "trades": r["n_trades"], "trades_day": tpd,
                     "hit": r["hit"], "auc": r.get("auc_up", np.nan),
                     "ev_excess_bps": r["ev_excess_bps"],
                     "$_day": dpd, "t": r["t_excess"]})
    df = pd.DataFrame(rows)
    print(f"\n=== TIME-OF-DAY  (threshold {thresh}, {SHARES} sh) ===")
    print(df.to_string(index=False, float_format=lambda x: f"{x:,.2f}"))
    print("\n  Your claim: 8-9 days in 10 decay after 10:30.")
    print("  If excess EV concentrates in the first two rows, that is")
    print("  confirmation -- and it means trading less of the day, not more.")
    return df


# ----------------------------------------------------------------------------
def sweep_barriers(grid=None):
    """
    What holding period should you TARGET?

    max_bars=30 was my guess and you already said it is wrong. This relabels
    from the bars and refits for each barrier geometry, so it answers the
    question with data instead of assumption. Slow -- it rebuilds labels per
    configuration.
    """
    grid = grid or list(itertools.product(
        [1.0, 1.5, 2.0],      # pt_atr
        [0.75, 1.0],          # sl_atr
        [3, 5, 10, 20],       # max_bars
    ))
    rows = []
    print(f"\n=== BARRIER SWEEP ({len(grid)} configs) ===")
    for pt, sl, mb in grid:
        cfg = LabelCfg(pt_atr=pt, sl_atr=sl, max_bars=mb,
                       cost_bps=CFG.labels.cost_bps)
        old = CFG.labels
        CFG.labels = cfg
        try:
            dsets = {}
            for s in SYMBOLS:
                r = build_symbol(s, groups=BASE_GROUPS)
                if r:
                    dsets[s] = r[0]
            if PRIMARY not in dsets or len(dsets) < 2:
                continue
            tr = pd.concat([d for s, d in dsets.items() if s != PRIMARY])
            te = dsets[PRIMARY]
            cols = feature_cols(tr, drop_flow=True, drop_hmm=True)
            Xtr = tr[cols].to_numpy(float)
            keep = np.array([np.unique(c[np.isfinite(c)]).size >= 2
                             for c in Xtr.T])
            cols = [c for c, k in zip(cols, keep) if k]
            m = _model()
            m.fit(tr[cols].to_numpy(float), tr["y"].to_numpy(),
                  sample_weight=tr["w"].to_numpy())
            proba = m.predict_proba(te[cols].to_numpy(float))
            n_days = te.index.normalize().nunique()
            best = None
            for th in (0.55, 0.60, 0.65, 0.70, 0.75):
                r = evaluate(te["y"].to_numpy(), proba, te["ret"].to_numpy(),
                             list(m.classes_), th, train_y=tr["y"].to_numpy())
                if r["n_trades"] < 100:
                    continue
                per_tr, tpd, dpd = _dollars(r, n_days)
                if best is None or dpd > best["$_day"]:
                    best = {"pt": pt, "sl": sl, "bars": mb, "thresh": th,
                            "events": len(te), "trades_day": tpd,
                            "hit": r["hit"], "auc": r.get("auc_up", np.nan),
                            "ev_excess_bps": r["ev_excess_bps"],
                            "$_day": dpd, "t": r["t_excess"]}
            if best:
                rows.append(best)
                print(f"  pt={pt} sl={sl} bars={mb:2d} -> "
                      f"${best['$_day']:7.0f}/day  "
                      f"{best['ev_excess_bps']:+6.1f}bps @ th={best['thresh']}")
        finally:
            CFG.labels = old

    df = pd.DataFrame(rows).sort_values("$_day", ascending=False)
    print("\n=== BARRIER SWEEP RESULTS (best threshold per geometry) ===")
    print(df.to_string(index=False, float_format=lambda x: f"{x:,.2f}"))
    return df


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["threshold", "time", "barriers", "all"])
    ap.add_argument("--thresh", type=float, default=0.60)
    args = ap.parse_args()

    if args.mode in ("threshold", "time", "all"):
        m, cols, te = _fit_cohort()
        if args.mode in ("threshold", "all"):
            sweep_threshold(te, m, cols)
        if args.mode in ("time", "all"):
            sweep_time(te, m, cols, args.thresh)
    if args.mode in ("barriers", "all"):
        sweep_barriers()


if __name__ == "__main__":
    main()
