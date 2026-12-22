"""
Train and evaluate.

    python -m qflow.train                      # RGTI, walk-forward
    python -m qflow.train --no-delta           # ablation: what does flow buy?
    python -m qflow.train --cross-symbol       # fit on cohort, test on RGTI
    python -m qflow.train --shuffle            # null test: MUST come out flat

WHAT TO LOOK AT
---------------
Not accuracy. Accuracy is nearly meaningless with imbalanced barriers.

Look at EV_per_trade at a decision threshold, and at coverage. A model that
fires on 8% of events with +14bps expected value is a business. A model with
61% accuracy that fires on everything at -2bps is not.

Then look at fold dispersion. If EV is +30bps in two folds and -25bps in three,
you do not have an edge, you have variance. That is exactly the "works, a
little profit, most not all of the time" symptom -- and it is diagnosable here
rather than after two more months of screen time.

Then run --cross-symbol. If it fits RGTI and dies on QBTS, it was RGTI's noise.
"""
from __future__ import annotations

import argparse
import warnings

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.metrics import roc_auc_score

from . import io as qio
from .config import CFG, DATA, PRIMARY, SYMBOLS
from .cv import make_cv
from .features import f_hmm, hmm_observations
from . import io as _io
from .config import BARS_DIR
from .hmm import GaussianHMM

warnings.filterwarnings("ignore")

META = {"y", "t1", "ret", "hold_bars", "w", "symbol"}


# ----------------------------------------------------------------------------
def load_dataset(symbols) -> pd.DataFrame:
    frames = []
    for s in symbols:
        try:
            frames.append(qio.read_df(DATA / f"dataset_{s}"))
        except FileNotFoundError:
            print(f"  (no dataset for {s})")
    if not frames:
        raise SystemExit("no datasets -- run `python -m qflow.build`")
    df = pd.concat(frames).sort_index()
    return df


def load_bars(symbol):
    return _io.load_symbol(BARS_DIR, symbol)


def feature_cols(df, drop_flow=False, drop_hmm=False, drop_ib=False):
    cols = [c for c in df.columns if c not in META]
    if drop_flow:
        cols = [c for c in cols if not c.startswith("flow_")]
    if drop_hmm:
        cols = [c for c in cols if not c.startswith("hmm_")]
    if drop_ib:
        # --no-ib removes every tick-derived feature, leaving only what
        # 1-minute OHLCV can see. The difference between runs is what the
        # tick stream is worth.
        cols = [c for c in cols if not c.startswith(("ib_", "ibp", "ibf_"))]
    return cols


def strip_forward(cols, allow=False):
    """
    ibf_* are the NEXT minute's ticks. At bar close they do not exist.

    They are excluded by default and including them requires an explicit flag,
    because a one-minute-ahead feature produces AUC 0.761 on this instrument
    and looks exactly like a discovery.
    """
    if allow:
        return cols
    return [c for c in cols if not c.startswith("ibf_")]


# ----------------------------------------------------------------------------
def attach_hmm(ds: pd.DataFrame, bars_by_sym: dict, train_mask: np.ndarray,
               cfg=CFG.hmm) -> pd.DataFrame:
    """
    Fit one HMM per symbol on TRAINING BARS ONLY, then forward-filter over the
    full series. Filtering is causal, so applying a train-fitted model across
    the whole index is legitimate; fitting on the whole index would not be.
    """
    out = []
    for sym, bars in bars_by_sym.items():
        sub = ds[ds["symbol"] == sym]
        if sub.empty:
            continue
        tr_times = sub.index[train_mask[ds["symbol"].to_numpy() == sym]]
        if len(tr_times) < 200:
            continue
        cutoff = tr_times.max()
        fit_bars = bars.loc[:cutoff]
        model = GaussianHMM(n_states=cfg.n_states, n_iter=cfg.n_iter,
                            seed=cfg.seed,
                            min_self_transition=cfg.min_self_transition)
        model.fit(hmm_observations(fit_bars))
        h, _ = f_hmm(bars, model)
        out.append(h.reindex(sub.index))
    if not out:
        return pd.DataFrame(index=ds.index)
    return pd.concat(out).reindex(ds.index)


# ----------------------------------------------------------------------------
def evaluate(y_true, proba, ret, classes, threshold=0.55, train_y=None,
             cost_bps=None):
    """
    Directional decision rule: go long when P(up) is high, short when P(down)
    is high, otherwise stand aside. `ret` is GROSS: labels.py (v4) applies no
    costs. ev_net_bps charges cost_bps once per trade, on both sides.

    ev_excess_bps = dir_bps + sel_bps, exactly:
      dir_bps  the taken trades at the model's side minus the SAME trades at
               the base side. Pure direction.
      sel_bps  the base side on the taken trades minus the base side on all
               events. Pure choice of which events to trade. A shuffled model
               that only ever takes the base side has dir_bps == 0 and all of
               its "excess" is here.

    ev_excess_bps is the number that matters. Triple barriers are asymmetric by
    construction (pt_atr != sl_atr), so one side resolves more often than the
    other and a model trained on PURE NOISE will learn the base rate, take that
    side on everything, and post a positive raw EV. Measured against zero, that
    looks like an edge. Measured against the always-take-the-majority-side
    baseline, it is correctly zero.

    The baseline side comes from TRAINING labels only -- deriving it from the
    test block would be peeking.
    """
    ci = {c: i for i, c in enumerate(classes)}
    p_up = proba[:, ci[1]] if 1 in ci else np.zeros(len(proba))
    p_dn = proba[:, ci[-1]] if -1 in ci else np.zeros(len(proba))

    long_m = p_up >= threshold
    short_m = p_dn >= threshold
    both = long_m & short_m
    long_m &= ~both
    short_m &= ~both

    pnl = np.concatenate([ret[long_m], -ret[short_m]])
    n = len(pnl)
    res = {
        "coverage": (long_m.sum() + short_m.sum()) / max(len(ret), 1),
        "n_trades": int(n),
        "ev_bps": float(np.mean(pnl) * 1e4) if n else 0.0,
        "hit": float(np.mean(pnl > 0)) if n else 0.0,
        "total_bps": float(np.sum(pnl) * 1e4) if n else 0.0,
    }
    if n > 1 and np.std(pnl) > 0:
        res["t_stat"] = float(np.mean(pnl) / (np.std(pnl) / np.sqrt(n)))
    else:
        res["t_stat"] = 0.0

    # --- base-rate benchmark -------------------------------------------------
    if train_y is not None and len(train_y):
        vals, cnts = np.unique(train_y[train_y != 0], return_counts=True)
        base_side = int(vals[np.argmax(cnts)]) if len(vals) else 1
    else:
        base_side = 1
    base_pnl = ret * base_side
    res["ev_base_bps"] = float(np.mean(base_pnl) * 1e4) if len(ret) else 0.0
    res["ev_excess_bps"] = res["ev_bps"] - res["ev_base_bps"]
    cost = CFG.labels.cost_bps if cost_bps is None else cost_bps
    res["cost_bps"] = float(cost)
    res["ev_net_bps"] = res["ev_bps"] - cost if n else 0.0
    res["ev_base_net_bps"] = res["ev_base_bps"] - cost
    if n:
        taken_ = long_m | short_m
        side_ = np.where(long_m, 1, np.where(short_m, -1, 0))[taken_]
        rt = ret[taken_]
        res["dir_bps"] = float(np.mean((side_ - base_side) * rt) * 1e4)
        res["sel_bps"] = float((np.mean(base_side * rt)
                                - np.mean(base_side * ret)) * 1e4)
        res["frac_off_base"] = float(np.mean(side_ != base_side))
    else:
        res["dir_bps"] = res["sel_bps"] = res["frac_off_base"] = 0.0

    # paired t-stat: model trades vs the same trades taken at the base side
    if n > 1:
        taken = long_m | short_m
        side = np.where(long_m, 1, np.where(short_m, -1, 0))[taken]
        diff = ret[taken] * side - ret[taken] * base_side
        sd = np.std(diff)
        res["t_excess"] = (float(np.mean(diff) / (sd / np.sqrt(n)))
                           if sd > 0 else 0.0)
    else:
        res["t_excess"] = 0.0
    try:
        if 1 in ci:
            res["auc_up"] = float(roc_auc_score((y_true == 1).astype(int),
                                                p_up))
    except ValueError:
        res["auc_up"] = np.nan
    return res


def usable_columns(Xtr: np.ndarray) -> np.ndarray:
    """
    Boolean mask of columns with at least two distinct finite values in the
    TRAINING slice.

    A column that is all-NaN or constant carries no information, and sklearn
    >=1.9 raises on it during binning instead of ignoring it. Degenerate
    columns are legitimate -- a z-score of a constant is NaN, an indicator that
    never fires is constant -- so filter them per fold rather than globally,
    since a feature can be dead in one period and alive in another.
    """
    n = Xtr.shape[1]
    keep = np.zeros(n, dtype=bool)
    for j in range(n):
        col = Xtr[:, j]
        col = col[np.isfinite(col)]
        if col.size and np.unique(col).size >= 2:
            keep[j] = True
    return keep


def fit_fold(Xtr, ytr, wtr, Xte, seed=0):
    m = HistGradientBoostingClassifier(
        max_iter=300, learning_rate=0.05, max_depth=4,
        min_samples_leaf=60, l2_regularization=1.0,
        early_stopping=True, validation_fraction=0.15,
        random_state=seed)
    m.fit(Xtr, ytr, sample_weight=wtr)
    return m, m.predict_proba(Xte)


# ----------------------------------------------------------------------------
def walk_forward(ds, bars_by_sym, use_flow=True, use_hmm=True, use_ib=True,
                 threshold=0.55, shuffle=False, seed=0,
                 allow_forward=False, use_partial=True, cost_bps=None):
    cv = make_cv()
    idxs = [b.index for b in bars_by_sym.values()]
    bar_index = idxs[0]
    for ix in idxs[1:]:
        bar_index = bar_index.union(ix)
    bar_index = bar_index.sort_values()
    t1 = ds["t1"]
    rows, importances = [], []

    # ChronologicalPurged yields Fold objects and needs no bar index --
    # the embargo is a Timedelta, not a bar count.
    for _f in cv.split(ds.index, t1):
        k, tr, te = _f.k, _f.train, _f.test
        mask = np.zeros(len(ds), dtype=bool)
        mask[tr] = True

        work = ds
        if use_hmm:
            h = attach_hmm(ds, bars_by_sym, mask)
            work = pd.concat([ds, h], axis=1)

        cols = feature_cols(work, drop_flow=not use_flow,
                            drop_hmm=not use_hmm, drop_ib=not use_ib)
        cols = strip_forward(cols, allow_forward)
        if not use_partial:
            cols = [c for c in cols if not c.startswith("ibp")]
        X = work[cols].to_numpy(dtype=float)
        y = work["y"].to_numpy()
        w = work["w"].to_numpy()
        r = work["ret"].to_numpy()

        ytr = y[tr].copy()
        if shuffle:
            rng = np.random.default_rng(seed + k)
            rng.shuffle(ytr)

        if len(np.unique(ytr)) < 2:
            continue

        keep = usable_columns(X[tr])
        if keep.sum() == 0:
            continue
        if k == 0 and keep.sum() < len(cols):
            dead = [c for c, ok in zip(cols, keep) if not ok]
            print(f"  dropped {len(dead)} degenerate feature(s): "
                  f"{', '.join(dead[:8])}{' ...' if len(dead) > 8 else ''}")
        Xk = X[:, keep]
        cols_k = [c for c, ok in zip(cols, keep) if ok]

        model, proba = fit_fold(Xk[tr], ytr, w[tr], Xk[te], seed=seed)
        res = evaluate(y[te], proba, r[te], list(model.classes_), threshold,
                       train_y=ytr, cost_bps=cost_bps)
        res.update({"fold": k, "n_train": len(tr), "n_test": len(te),
                    "train_ends": str(_f.train_end)[:10],
                    "test_start": str(_f.test_start)[:10],
                    "test_end": str(_f.test_end)[:10],
                    "future_excluded": _f.n_dropped_future})
        rows.append(res)
        importances.append((cols_k, permutation_importance_light(
            model, Xk[te], y[te], cols_k)))
    return pd.DataFrame(rows), importances


def permutation_importance_light(model, X, y, cols, n_top=15, seed=0):
    """Cheap permutation importance on the fold's test block."""
    rng = np.random.default_rng(seed)
    base = model.score(X, y)
    imp = np.zeros(X.shape[1])
    for j in range(X.shape[1]):
        Xp = X.copy()
        rng.shuffle(Xp[:, j])
        imp[j] = base - model.score(Xp, y)
    return pd.Series(imp, index=cols).sort_values(ascending=False).head(n_top)


# ----------------------------------------------------------------------------
def report(name, folds: pd.DataFrame):
    if folds.empty:
        print(f"\n[{name}] no usable folds")
        return
    print(f"\n=== {name} ===")
    show = ["fold", "train_ends", "test_start", "test_end", "n_test", "coverage",
            "n_trades", "hit", "auc_up", "ev_bps", "ev_base_bps",
            "ev_excess_bps", "dir_bps", "sel_bps", "frac_off_base",
            "t_excess", "ev_net_bps"]
    show = [c for c in show if c in folds.columns]
    print(folds[show].to_string(index=False,
                                float_format=lambda x: f"{x:,.3f}"))
    ev = folds["ev_excess_bps"]
    pos = int((ev > 0).sum())
    auc = folds["auc_up"].mean() if "auc_up" in folds else float("nan")
    print(f"\n  raw EV:    {folds['ev_bps'].mean():+.1f} bps"
          f"   (base-rate rule alone: {folds['ev_base_bps'].mean():+.1f} bps)")
    print(f"  EXCESS EV: {ev.mean():+.1f} bps   median {ev.median():+.1f}"
          f"   folds positive {pos}/{len(ev)}   sd {ev.std():.1f}"
          f"   mean AUC {auc:.3f}")
    if "dir_bps" in folds:
        c = folds["cost_bps"].iloc[0]
        print(f"    = direction {folds['dir_bps'].mean():+.1f}"
              f"  + selection {folds['sel_bps'].mean():+.1f}"
              f"   (trades off the base side: "
              f"{folds['frac_off_base'].mean():.0%})")
        print(f"  NET EV at {c:.2f} bps/trade: {folds['ev_net_bps'].mean():+.1f}"
              f" bps   folds positive {int((folds['ev_net_bps'] > 0).sum())}"
              f"/{len(folds)}   (base rule net: "
              f"{folds['ev_base_net_bps'].mean():+.1f})")
    print("  (excess = model minus always-take-the-majority-side. "
          "Raw EV is not evidence; asymmetric barriers pay the base rate.)")

    if pos < len(ev) * 0.7:
        print("  -> NOT AN EDGE. Fold-to-fold sign flips are variance, "
              "not signal. Do not trade this.")
    elif auc < 0.53:
        print("  -> NOT AN EDGE. AUC at chance: any EV here is base rate "
              "plus luck, not discrimination.")
    elif ev.mean() > 0 and folds["t_excess"].mean() > 2:
        print("  -> survives walk-forward with real discrimination. "
              "Next: --shuffle (must go flat), then --cross-symbol.")
    else:
        print("  -> marginal. Do not add features; widen the sample.")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--symbols", nargs="+", default=[PRIMARY])
    ap.add_argument("--no-delta", action="store_true",
                    help="ablate the quote-rule order-flow features")
    ap.add_argument("--no-hmm", action="store_true")
    ap.add_argument("--no-ib", action="store_true",
                    help="drop every tick-derived feature")
    ap.add_argument("--no-partial", action="store_true",
                    help="drop the ibp* part-way-through-the-bar features")
    ap.add_argument("--allow-forward", action="store_true",
                    help="INCLUDE ibf_* -- the NEXT minute's ticks. NOT "
                         "tradeable. Use only to bound what perfect intrabar "
                         "knowledge would be worth.")
    ap.add_argument("--threshold", type=float, default=0.55)
    ap.add_argument("--cost", type=float, default=None,
                    help="round-trip cost per trade in bps (default "
                         "CFG.labels.cost_bps; measured spread-aware 7.77)")
    ap.add_argument("--shuffle", action="store_true",
                    help="null test: shuffle training labels")
    ap.add_argument("--cross-symbol", action="store_true",
                    help="train on cohort, test on the primary symbol")
    args = ap.parse_args()

    if args.cross_symbol:
        cohort = [s for s in SYMBOLS if s != PRIMARY]
        tr_ds = load_dataset(cohort)
        te_ds = load_dataset([PRIMARY])
        cols = feature_cols(tr_ds, drop_flow=args.no_delta, drop_hmm=True)
        m = HistGradientBoostingClassifier(
            max_iter=300, learning_rate=0.05, max_depth=4,
            min_samples_leaf=60, l2_regularization=1.0, random_state=0)
        Xtr = tr_ds[cols].to_numpy(float)
        keep = usable_columns(Xtr)
        cols = [c for c, ok in zip(cols, keep) if ok]
        m.fit(Xtr[:, keep], tr_ds["y"].to_numpy(),
              sample_weight=tr_ds["w"].to_numpy())
        proba = m.predict_proba(te_ds[cols].to_numpy(float))
        res = evaluate(te_ds["y"].to_numpy(), proba,
                       te_ds["ret"].to_numpy(), list(m.classes_),
                       args.threshold, train_y=tr_ds["y"].to_numpy())
        print(f"\n=== CROSS-SYMBOL: fit {cohort} -> test {PRIMARY} ===")
        for k, v in res.items():
            print(f"  {k:12s} {v:,.4f}")
        print("\n  NOTE: read ev_excess_bps, not ev_bps. Raw EV includes "
              "the base-rate payout from asymmetric barriers.")
        print("\nThis is the honest test. If EV here is near zero while the "
              "in-symbol walk-forward looked good, the model learned RGTI's "
              "idiosyncratic noise.")
        return

    ds = load_dataset(args.symbols)
    bars = {}
    for s in args.symbols:
        try:
            bars[s] = load_bars(s)
        except FileNotFoundError:
            print(f"  (no bars for {s}; HMM features unavailable for it)")
    if not bars:
        raise SystemExit("no bar files -- run `python -m qflow.pull`")
    print(f"loaded {len(ds):,} events across {args.symbols}")

    n_ib = sum(1 for c in ds.columns if c.startswith("ib_"))
    n_p = sum(1 for c in ds.columns if c.startswith("ibp"))
    n_f = sum(1 for c in ds.columns if c.startswith("ibf_"))
    print(f"  {n_ib} causal intrabar, {n_p} partial-bar, {n_f} forward")
    if args.no_ib:
        print("  ALL tick features DROPPED by --no-ib")
    elif args.allow_forward and n_f:
        print("  ** ibf_ INCLUDED: these are the NEXT minute's ticks. "
              "Results are an upper bound, not a strategy. **")
    elif n_f:
        print("  ibf_ excluded (not causal at bar close)")
    folds, imps = walk_forward(ds, bars, use_flow=not args.no_delta,
                               use_hmm=not args.no_hmm,
                               use_ib=not args.no_ib,
                               threshold=args.threshold,
                               shuffle=args.shuffle,
                               allow_forward=args.allow_forward,
                               use_partial=not args.no_partial,
                               cost_bps=args.cost)
    tag = ("SHUFFLED NULL" if args.shuffle else
           "FORWARD-LEAK UPPER BOUND" if args.allow_forward else
           "NO-INTRABAR ABLATION" if args.no_ib else
           "NO-PARTIAL ABLATION" if args.no_partial else
           "NO-DELTA ABLATION" if args.no_delta else "WALK-FORWARD")
    report(tag, folds)

    if imps and not args.shuffle:
        agg = pd.concat([i[1] for i in imps], axis=1).mean(axis=1)
        print("\n=== MEAN PERMUTATION IMPORTANCE (top 15) ===")
        print(agg.sort_values(ascending=False).head(15)
              .to_string(float_format=lambda x: f"{x:,.4f}"))


if __name__ == "__main__":
    main()
