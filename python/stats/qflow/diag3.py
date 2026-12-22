"""
Three tests that need no new sessions. Answers tonight, not in six weeks.

    python -m qflow.diag3

TEST 1 - MINIMUM TARGET DISTANCE
    The live log showed signals like "px 15.30 tgt 15.29 stop 15.32": one cent
    to target on a stock whose spread IS one cent. The whole trade is inside
    the bid-ask. Barriers are ATR-scaled, so when ATR compresses in the quiet
    afternoon the model happily emits untradeable trades -- and the backtest
    counted them as winners because it deducted a flat 6 bps instead of a real
    spread. This filters them and re-measures.

TEST 2 - REALISTIC COSTS
    cost_bps=6.0 has been deducted from every result so far. Measured slippage
    from your fills is 0.06 CENTS, about 0.4 bps. Every number to date is
    penalized ~15x too heavily. But see test 1: the flat-bps model is wrong in
    BOTH directions -- too harsh on normal trades, far too generous on
    sub-spread ones. This compares flat-bps against a spread-aware model.

TEST 3 - DOES IT EVER GO LONG?
    Live, the model emitted 100+ consecutive shorts while RGTI rose. If it
    never takes the long side above threshold, it is an elaborate expression of
    the 59%-down base rate and the excess-EV number is measuring something
    other than what we think.

All three run on the 434 sessions already on disk.
"""
from __future__ import annotations

import argparse

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingClassifier

from . import io as qio
from .config import BARS_DIR, CFG, PRIMARY, SYMBOLS
from .cv import ChronologicalPurged, make_cv
from .train import META, evaluate, feature_cols, load_dataset

SHARES = 1000


def _model(seed=0):
    return HistGradientBoostingClassifier(
        max_iter=300, learning_rate=0.05, max_depth=4, min_samples_leaf=60,
        l2_regularization=1.0, random_state=seed)


def fit_cohort():
    """Cohort -> primary, the configuration that validated strongest."""
    cohort = [s for s in SYMBOLS if s != PRIMARY]
    tr = load_dataset(cohort)
    te = load_dataset([PRIMARY]).sort_index()
    cols = feature_cols(tr, drop_flow=True, drop_hmm=True)
    X = tr[cols].to_numpy(float)
    keep = np.array([np.unique(c[np.isfinite(c)]).size >= 2 for c in X.T])
    cols = [c for c, k in zip(cols, keep) if k]
    m = _model()
    m.fit(tr[cols].to_numpy(float), tr["y"].to_numpy(),
          sample_weight=tr["w"].to_numpy())
    proba = m.predict_proba(te[cols].to_numpy(float))
    return m, te, proba, tr["y"].to_numpy()


def attach_context(te):
    """Bring ATR and spread onto the event frame, for barrier-distance work."""
    bars = qio.load_symbol(BARS_DIR, PRIMARY).sort_index()
    bars = bars[~bars.index.duplicated(keep="last")]
    out = te.copy()
    out["price"] = bars["close"].reindex(out.index)
    out["spread"] = bars["spread_mean"].reindex(out.index)
    # target distance in cents implied by the labeling geometry
    out["tgt_cents"] = out["atr_at_entry"] * CFG.labels.pt_atr * 100 \
        if "atr_at_entry" in out.columns else np.nan
    return out


# ----------------------------------------------------------------------------
def test1_min_target(te, proba, classes, train_y, threshold=0.60):
    """Filter signals whose target is too close to be tradeable."""
    print("\n" + "=" * 70)
    print("TEST 1 - MINIMUM TARGET DISTANCE")
    print("=" * 70)

    bars = qio.load_symbol(BARS_DIR, PRIMARY).sort_index()
    bars = bars[~bars.index.duplicated(keep="last")]
    from .features import atr
    a = atr(bars, CFG.labels.atr_window).reindex(te.index)
    price = bars["close"].reindex(te.index)
    spread = bars["spread_mean"].reindex(te.index)

    tgt_cents = (a * CFG.labels.pt_atr * 100)
    spread_c = spread * 100
    ratio = tgt_cents / spread_c.replace(0, np.nan)

    print(f"\n  target distance (cents): median {tgt_cents.median():.1f}  "
          f"p10 {tgt_cents.quantile(.10):.1f}  p25 {tgt_cents.quantile(.25):.1f}")
    print(f"  spread (cents):          median {spread_c.median():.1f}")
    print(f"  target / spread ratio:   median {ratio.median():.1f}  "
          f"p10 {ratio.quantile(.10):.1f}")
    sub = (tgt_cents <= spread_c).mean()
    print(f"\n  signals with target INSIDE the spread: {sub:.1%}")
    print(f"  signals with target < 2x spread:       "
          f"{(ratio < 2).mean():.1%}")

    y, ret = te["y"].to_numpy(), te["ret"].to_numpy()
    n_days = te.index.normalize().nunique()
    rows = []
    for min_c in [0, 2, 3, 4, 5, 6, 8, 10]:
        m = (tgt_cents >= min_c).to_numpy()
        if m.sum() < 200:
            continue
        r = evaluate(y[m], proba[m], ret[m], classes, threshold,
                     train_y=train_y)
        per = r["ev_excess_bps"] / 1e4 * SHARES * 16
        tpd = r["n_trades"] / n_days
        rows.append({"min_cents": min_c, "kept": f"{m.mean():.0%}",
                     "trades": r["n_trades"], "trades_day": tpd,
                     "hit": r["hit"], "ev_excess_bps": r["ev_excess_bps"],
                     "$_trade": per, "$_day": per * tpd, "t": r["t_excess"]})
    df = pd.DataFrame(rows)
    print("\n" + df.to_string(index=False, float_format=lambda x: f"{x:,.2f}"))
    print("\n  If $_day rises as min_cents rises, sub-spread trades were")
    print("  diluting the edge and should be filtered in live use.")
    return df


# ----------------------------------------------------------------------------
def test2_costs(te, proba, classes, train_y, threshold=0.60):
    """Flat-bps cost vs a spread-aware cost model."""
    print("\n" + "=" * 70)
    print("TEST 2 - COST MODEL")
    print("=" * 70)

    bars = qio.load_symbol(BARS_DIR, PRIMARY).sort_index()
    bars = bars[~bars.index.duplicated(keep="last")]
    price = bars["close"].reindex(te.index).to_numpy()
    spread = bars["spread_mean"].reindex(te.index).to_numpy()

    y = te["y"].to_numpy()
    gross = te["ret"].to_numpy() + CFG.labels.cost_bps / 1e4   # undo old cost
    n_days = te.index.normalize().nunique()

    models = {
        "flat 6.0 bps (used so far)": np.full(len(te), 6.0),
        "flat 2.0 bps": np.full(len(te), 2.0),
        "flat 0.4 bps (your measured slip)": np.full(len(te), 0.4),
        "half-spread each way + 0.4": (spread / price) * 1e4 + 0.4,
    }
    rows = []
    for name, cost_bps in models.items():
        ret = gross - np.nan_to_num(cost_bps, nan=6.0) / 1e4
        r = evaluate(y, proba, ret, classes, threshold, train_y=train_y)
        per = r["ev_excess_bps"] / 1e4 * SHARES * 16
        tpd = r["n_trades"] / n_days
        rows.append({"cost model": name,
                     "mean_cost_bps": float(np.nanmean(cost_bps)),
                     "ev_excess_bps": r["ev_excess_bps"],
                     "$_trade": per, "$_day": per * tpd, "t": r["t_excess"]})
    df = pd.DataFrame(rows)
    print("\n" + df.to_string(index=False, float_format=lambda x: f"{x:,.2f}"))
    print("\n  The spread-aware row is the honest one: it charges the real")
    print("  cost of crossing, which is brutal on the sub-spread signals")
    print("  test 1 identified and mild on everything else.")
    return df


# ----------------------------------------------------------------------------
def test3_sides(te, proba, classes, train_y):
    """Does the model ever take the long side?"""
    print("\n" + "=" * 70)
    print("TEST 3 - LONG / SHORT BALANCE")
    print("=" * 70)

    ci = {c: i for i, c in enumerate(classes)}
    p_up = proba[:, ci[1]] if 1 in ci else np.zeros(len(proba))
    p_dn = proba[:, ci[-1]] if -1 in ci else np.zeros(len(proba))

    print(f"\n  p_up:  max {p_up.max():.3f}  p95 {np.quantile(p_up,.95):.3f}  "
          f"mean {p_up.mean():.3f}")
    print(f"  p_dn:  max {p_dn.max():.3f}  p95 {np.quantile(p_dn,.95):.3f}  "
          f"mean {p_dn.mean():.3f}")

    y, ret = te["y"].to_numpy(), te["ret"].to_numpy()
    n_days = te.index.normalize().nunique()
    print(f"\n  {'thresh':>7} {'longs':>7} {'shorts':>7} {'long%':>7} "
          f"{'long bps':>9} {'short bps':>10}")
    for th in [0.55, 0.60, 0.65, 0.70, 0.75, 0.80]:
        lm, sm = p_up >= th, p_dn >= th
        both = lm & sm
        lm, sm = lm & ~both, sm & ~both
        lb = ret[lm].mean() * 1e4 if lm.sum() else np.nan
        sb = -ret[sm].mean() * 1e4 if sm.sum() else np.nan
        tot = lm.sum() + sm.sum()
        print(f"  {th:>7.2f} {lm.sum():>7} {sm.sum():>7} "
              f"{(lm.sum()/max(tot,1)):>6.1%} {lb:>9.2f} {sb:>10.2f}")

    lm = p_up >= 0.60
    if lm.sum() == 0:
        print("\n  ** THE MODEL NEVER GOES LONG at threshold 0.60. **")
        print("  It is expressing the base rate, not discriminating direction.")
    else:
        print(f"\n  Model takes the long side on {lm.mean():.1%} of events at")
        print("  threshold 0.60. It is not purely a base-rate expression.")
        print("  Today's all-short live log reflects that session, not the model.")

    # per-session side mix, to see whether one-sidedness is a daily phenomenon
    d = pd.DataFrame({"day": te.index.normalize(),
                      "long": p_up >= 0.60, "short": p_dn >= 0.60})
    g = d.groupby("day")[["long", "short"]].sum()
    g["frac_long"] = g["long"] / (g["long"] + g["short"]).replace(0, np.nan)
    allshort = (g["frac_long"].fillna(0) == 0).mean()
    print(f"\n  sessions with ZERO long signals: {allshort:.1%} of "
          f"{len(g)} sessions")
    print(f"  median session long fraction:    "
          f"{g['frac_long'].median():.1%}")
    return g


# ----------------------------------------------------------------------------
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--threshold", type=float, default=0.60)
    a = ap.parse_args()

    print("fitting cohort -> RGTI ...")
    m, te, proba, train_y = fit_cohort()
    classes = list(m.classes_)
    print(f"  {len(te):,} events over "
          f"{te.index.normalize().nunique()} sessions")

    test1_min_target(te, proba, classes, train_y, a.threshold)
    test2_costs(te, proba, classes, train_y, a.threshold)
    test3_sides(te, proba, classes, train_y)

    print("\n" + "=" * 70)
    print("These are in-sample on the RGTI test set for speed. If a filter")
    print("looks decisive, confirm it through the purged walk-forward before")
    print("changing anything in live use.")
    print("=" * 70)


if __name__ == "__main__":
    main()
