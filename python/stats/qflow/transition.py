"""
transition.py -- does what is observable up to time `a` predict the MID move
after `a`?  Measured, not modelled.

    python -m qflow.transition bars  --symbols RGTI
    python -m qflow.transition ticks --symbols RGTI        (needs data/raw)

QUESTION
--------
bars   decision at a minute close. Is the next 1/2/5-minute MID change (cents)
       predicted by (A) OHLCV, (B) + bar-level quote/flow, (C) + tick features
       of the closed minute (ib_, ibp15/30/45)?
ticks  decision at T-30s, T-15s, T-5s, T (T = a minute boundary). Is the next
       5/15/30/60-second MID change predicted by the last 60 s summarised as
       one window (what a closed bar gives) vs. the same plus 5/15/30 s
       windows (what the seconds give)?

TARGET = MID, NOT TRADE PRICE. Trade-to-trade and close-to-close changes carry
bid-ask bounce: a print at the ask followed by one at the bid is a -1c "move"
with no change in value. Bounce produces predictability that cannot be traded.
The descriptive section measures how large it is here.

STATISTICS, per feature x horizon
  ic       Spearman rank IC over all (feature, target) pairs.
  p_perm   day-permutation null: feature day d is paired with target day
           pi(d) at the SAME minute of the session. Preserves time-of-day
           structure and within-day autocorrelation of both series; destroys
           only the same-day link. Two-sided, (1 + #{|null| >= |obs|})/(P+1).
  ci       2.5/97.5 percentiles of a session bootstrap (resample days).
  q_bh     Benjamini-Hochberg over every test in the run.
  blocks   IC in 5 chronological blocks of sessions; how many share the sign.
  resid    same statistics after removing what set A (OHLCV) already explains
           (OLS residual of the target). Isolates increment over OHLCV.

OUT OF SAMPLE, walk-forward over 6 chronological session blocks, 1-session
embargo, Ridge and gradient boosting (no early stopping -- its validation split
is random, which leaks inside the training block):
  r2_oos   1 - SSE / SSE(training mean)
  ic_oos   rank IC of prediction vs realised
  top/bot  realised mean cents when prediction >= train q90 / <= train q10
           (cut points from TRAINING predictions only)
  paired   per-session mean squared-error difference between two feature
           sets on identical rows; t over sessions and session-bootstrap CI.

Set U (forward, ibf_) is the upper bound: it contains the minute the target
covers. It is reported only to show the machinery can see information.

No costs are applied anywhere. Moves are reported in cents next to the
measured median spread so the reader applies their own execution model.
"""
from __future__ import annotations

import argparse
import time

import numpy as np
import pandas as pd

from . import io as qio
from .config import BARS_DIR, REPORTS
# raw_trades_path_v2: intrabar.py writes --keep-raw prints to its OWN
# RAW_DIR (data/raw_trades), not config.RAW_DIR (data/raw). Read from there.
from .intrabar import RAW_DIR
from .session import in_rth, session_minutes, to_exchange

RNG_SEED = 20260916


# ============================================================================
# statistics engine
# ============================================================================
def _rank_center(a: np.ndarray) -> np.ndarray:
    """Column-wise pct rank centred on 0; NaN -> 0 (contributes nothing)."""
    df = pd.DataFrame(a)
    r = df.rank(pct=True).to_numpy(dtype=np.float32) - 0.5
    return np.nan_to_num(r, nan=0.0)


def _to_grid(v: np.ndarray, day: np.ndarray, slot: np.ndarray, D: int, S: int):
    g = np.zeros((D, S), dtype=np.float32)
    g[day, slot] = v
    return g


def bh(p: np.ndarray) -> np.ndarray:
    """Benjamini-Hochberg; NaN p (untestable) stays NaN and is not counted."""
    p = np.asarray(p, float)
    fin = np.isfinite(p)
    res = np.full(len(p), np.nan)
    if fin.any():
        res[fin] = _bh(p[fin])
    return res


def _bh(p: np.ndarray) -> np.ndarray:
    n = len(p)
    o = np.argsort(p)
    q = p[o] * n / (np.arange(n) + 1)
    q = np.minimum.accumulate(q[::-1])[::-1]
    out = np.empty(n)
    out[o] = np.minimum(q, 1.0)
    return out


def _z_center(a: np.ndarray, clip=5.0) -> np.ndarray:
    """Column-wise z-score, winsorised at +-clip sd; NaN -> 0."""
    mu = np.nanmean(a, axis=0)
    sd = np.nanstd(a, axis=0)
    sd = np.where(sd > 0, sd, 1.0)
    z = np.clip((a - mu) / sd, -clip, clip).astype(np.float32)
    return np.nan_to_num(z, nan=0.0)


def ic_engine(X: np.ndarray, y: np.ndarray, day: np.ndarray, slot: np.ndarray,
              names, perms=5000, boot=2000, blocks=5, seed=RNG_SEED,
              chunk=250, rank=True) -> pd.DataFrame:
    """
    rank=True   Spearman. Use on RAW targets.
    rank=False  winsorised Pearson. REQUIRED on residualised targets: a
                discrete target (cents) has large tie groups, and ranking a
                residual orders each tie group by the fitted values -- a
                function of the controls -- which manufactures correlation
                with any feature related to the controls. Measured on
                synthetic null data before this was changed.
    """
    """
    X (n, F) features, y (n,) target, day (n,) 0..D-1 chronological,
    slot (n,) 0..S-1 position within the session. Rows with NaN y dropped.
    """
    ok = np.isfinite(y)
    X, y, day, slot = X[ok], y[ok], day[ok], slot[ok]
    if np.unique(y).size < 2:
        raise ValueError("target is constant: nothing can be tested")
    D, S = int(day.max()) + 1, int(slot.max()) + 1
    F = X.shape[1]
    n_obs = np.isfinite(X).sum(0)

    tf = _rank_center if rank else _z_center
    xr = tf(X)                                            # (n, F)
    yr = tf(y[:, None])[:, 0]                             # (n,)

    Yg = _to_grid(yr, day, slot, D, S)                    # (D, S)
    Xg = np.zeros((F, D, S), dtype=np.float32)
    for f in range(F):
        Xg[f, day, slot] = xr[:, f]

    # G[f, d, e] = sum over session slots of x_f(day d) * y(day e)
    G = (Xg.reshape(F * D, S) @ Yg.T).reshape(F, D, D)
    xx = (Xg ** 2).sum(2)                                 # (F, D)
    yy = (Yg ** 2).sum(1)                                 # (D,)
    del Xg

    diag = G[:, np.arange(D), np.arange(D)]               # (F, D)
    den = np.sqrt(xx.sum(1) * yy.sum())
    ic = diag.sum(1) / den

    rng = np.random.default_rng(seed)
    ar = np.arange(D)
    exceed = np.zeros(F)
    for s0 in range(0, perms, chunk):
        m = min(chunk, perms - s0)
        for _ in range(m):
            pi = rng.permutation(D)
            null = G[:, ar, pi].sum(1) / den
            exceed += np.abs(null) >= np.abs(ic)
    p = (1 + exceed) / (perms + 1)
    nuniq = np.array([np.unique(X[np.isfinite(X[:, f]), f]).size
                      for f in range(F)])
    degenerate = ~np.isfinite(ic) | (den <= 0) | (nuniq < 2)
    ic = np.where(degenerate, np.nan, ic)
    p = np.where(degenerate, np.nan, p)       # a constant column is untestable

    W = rng.multinomial(D, np.full(D, 1.0 / D), size=boot).astype(np.float32)
    num_b = diag @ W.T                                    # (F, B)
    den_b = np.sqrt((xx @ W.T) * (W @ yy)[None, :])
    ic_b = num_b / np.where(den_b > 0, den_b, np.nan)
    lo, hi = np.nanpercentile(ic_b, [2.5, 97.5], axis=1)

    edges = np.linspace(0, D, blocks + 1).astype(int)
    blk = np.zeros((F, blocks))
    for b in range(blocks):
        s, e = edges[b], edges[b + 1]
        blk[:, b] = diag[:, s:e].sum(1) / np.sqrt(xx[:, s:e].sum(1)
                                                  * yy[s:e].sum())
    same = (np.sign(blk) == np.sign(ic)[:, None]).sum(1)

    out = pd.DataFrame({"feature": names, "n": n_obs, "ic": ic,
                        "ci_lo": lo, "ci_hi": hi, "p_perm": p,
                        "blocks_same_sign": same})
    for b in range(blocks):
        out[f"ic_b{b + 1}"] = blk[:, b]
    return out


def residualize(M: np.ndarray, B: np.ndarray, rows: np.ndarray | None = None):
    """
    OLS residuals of every column of M (or a 1-D target) on B + intercept,
    fitted on `rows`. NaN in B -> column median; NaN in M stays NaN.
    Residualising BOTH target and features gives the partial correlation
    given B.
    """
    one = M.ndim == 1
    M2 = M[:, None] if one else M
    n = len(M2)
    rows = np.ones(n, bool) if rows is None else rows
    Bm = B.astype(float).copy()
    med = np.nanmedian(Bm[rows], axis=0)
    med = np.where(np.isfinite(med), med, 0.0)
    bad = ~np.isfinite(Bm)
    Bm[bad] = np.take(med, np.where(bad)[1])
    Z = np.column_stack([np.ones(n), Bm])
    out = np.full(M2.shape, np.nan)
    for j in range(M2.shape[1]):
        ok = rows & np.isfinite(M2[:, j])
        if ok.sum() <= Z.shape[1]:
            continue
        beta, *_ = np.linalg.lstsq(Z[ok], M2[ok, j], rcond=None)
        out[ok, j] = M2[ok, j] - Z[ok] @ beta
    return out[:, 0] if one else out


def decile_spread(x: np.ndarray, y: np.ndarray, day: np.ndarray, boot=2000,
                  seed=RNG_SEED):
    """Descriptive: mean target (cents) by global decile of x, with a session
    bootstrap CI on top-minus-bottom. Bins use the full sample -- this
    describes shape, it is not a tradable rule."""
    ok = np.isfinite(x) & np.isfinite(y)
    if ok.sum() < 1000 or np.unique(x[ok]).size < 10:
        return None
    x, y, day = x[ok], y[ok], day[ok]
    pr = pd.Series(x).rank(pct=True, method="average").to_numpy()
    k = np.clip(np.ceil(pr * 10).astype(int) - 1, 0, 9)
    share = np.bincount(k, minlength=10) / len(k)
    if share.min() < 0.05:          # heavy ties: deciles are not deciles
        return None
    D = int(day.max()) + 1
    cnt = np.zeros((D, 10))
    sm = np.zeros((D, 10))
    np.add.at(cnt, (day, k), 1)
    np.add.at(sm, (day, k), y)
    means = sm.sum(0) / np.maximum(cnt.sum(0), 1)
    rng = np.random.default_rng(seed)
    W = rng.multinomial(D, np.full(D, 1.0 / D), size=boot)
    c_b, s_b = W @ cnt, W @ sm
    m_b = s_b / np.maximum(c_b, 1)
    spr = m_b[:, 9] - m_b[:, 0]
    return means, float(means[9] - means[0]), np.percentile(spr, [2.5, 97.5])


# ============================================================================
# out-of-sample
# ============================================================================
def walk_forward(sets: dict, y: np.ndarray, day: np.ndarray, n_blocks=6,
                 embargo=1, models=("ridge", "gbm")):
    from sklearn.ensemble import HistGradientBoostingRegressor
    from sklearn.linear_model import Ridge

    ok = np.isfinite(y)
    D = int(day.max()) + 1
    edges = np.linspace(0, D, n_blocks + 1).astype(int)
    preds = {(s, m): np.full(len(y), np.nan) for s in sets for m in models}
    cuts = {(s, m): np.full((len(y), 2), np.nan) for s in sets for m in models}
    for b in range(1, n_blocks):
        te = ok & (day >= edges[b]) & (day < edges[b + 1])
        tr = ok & (day < edges[b] - embargo)
        if tr.sum() < 5000 or te.sum() == 0:
            continue
        for s, X in sets.items():
            Xtr, Xte = X[tr], X[te]
            for m in models:
                if m == "ridge":
                    med = np.nanmedian(Xtr, axis=0)
                    med = np.where(np.isfinite(med), med, 0.0)
                    a = np.where(np.isfinite(Xtr), Xtr, med)
                    c = np.where(np.isfinite(Xte), Xte, med)
                    mu, sd = a.mean(0), a.std(0)
                    sd = np.where(sd > 0, sd, 1.0)
                    mdl = Ridge(alpha=10.0).fit((a - mu) / sd, y[tr])
                    ptr = mdl.predict((a - mu) / sd)
                    pte = mdl.predict((c - mu) / sd)
                else:
                    mdl = HistGradientBoostingRegressor(
                        max_iter=200, learning_rate=0.05, max_leaf_nodes=31,
                        min_samples_leaf=200, l2_regularization=1.0,
                        early_stopping=False, random_state=0)
                    mdl.fit(Xtr, y[tr])
                    ptr = mdl.predict(Xtr)
                    pte = mdl.predict(Xte)
                preds[(s, m)][te] = pte
                cuts[(s, m)][te] = np.quantile(ptr, [0.10, 0.90])
            ymean = y[tr].mean()
            preds[("__mean__", s)] = preds.get(("__mean__", s),
                                               np.full(len(y), np.nan))
            preds[("__mean__", s)][te] = ymean
    return preds, cuts


def oos_report(preds, cuts, sets, y, day, models, boot=2000, seed=RNG_SEED):
    rows = []
    base_mean = preds[("__mean__", next(iter(sets)))]
    ev = np.isfinite(base_mean) & np.isfinite(y)
    D = int(day.max()) + 1
    rng = np.random.default_rng(seed)
    W = rng.multinomial(D, np.full(D, 1.0 / D), size=boot)
    for (s, m), p in preds.items():
        if s == "__mean__":
            continue
        k = ev & np.isfinite(p)
        e2 = (y[k] - p[k]) ** 2
        e0 = (y[k] - base_mean[k]) ** 2
        r2 = 1 - e2.sum() / e0.sum()
        ic = pd.Series(p[k]).rank().corr(pd.Series(y[k]).rank())
        lo_c, hi_c = cuts[(s, m)][k, 0], cuts[(s, m)][k, 1]
        top, bot = p[k] >= hi_c, p[k] <= lo_c
        dk = day[k]

        def boot_mean(mask):
            cnt = np.bincount(dk[mask], minlength=D).astype(float)
            sm = np.bincount(dk[mask], weights=y[k][mask], minlength=D)
            mb = (W @ sm) / np.maximum(W @ cnt, 1)
            return y[k][mask].mean() if mask.any() else np.nan, \
                np.percentile(mb, [2.5, 97.5])

        tm, tci = boot_mean(top)
        bm, bci = boot_mean(bot)
        rows.append({"set": s, "model": m, "n": int(k.sum()), "r2_oos": r2,
                     "ic_oos": ic, "top_mean_c": tm, "top_ci": tci.round(3),
                     "n_top": int(top.sum()), "bot_mean_c": bm,
                     "bot_ci": bci.round(3), "n_bot": int(bot.sum())})
    return pd.DataFrame(rows)


def paired_test(preds, y, day, a, b, model, boot=2000, seed=RNG_SEED):
    """Per-session mean of (err_a^2 - err_b^2). Positive = set b better."""
    pa, pb = preds[(a, model)], preds[(b, model)]
    k = np.isfinite(pa) & np.isfinite(pb) & np.isfinite(y)
    d = (y[k] - pa[k]) ** 2 - (y[k] - pb[k]) ** 2
    dd = day[k]
    D = int(day.max()) + 1
    cnt = np.bincount(dd, minlength=D).astype(float)
    sm = np.bincount(dd, weights=d, minlength=D)
    use = cnt > 0
    per = sm[use] / cnt[use]
    t = per.mean() / (per.std(ddof=1) / np.sqrt(len(per)))
    rng = np.random.default_rng(seed)
    bm = [per[rng.integers(0, len(per), len(per))].mean() for _ in range(boot)]
    base = ((y[k] - pa[k]) ** 2).mean()
    return {"a": a, "b": b, "model": model, "sessions": int(use.sum()),
            "mse_a": base, "mse_gain_pct": 100 * per.mean() / base,
            "t_sessions": t, "ci_lo": np.percentile(bm, 2.5),
            "ci_hi": np.percentile(bm, 97.5),
            "b_better_sessions": float((per > 0).mean())}


# ============================================================================
# bars mode
# ============================================================================
def bar_frame(symbol: str):
    b = qio.load_symbol(BARS_DIR, symbol)
    b = b[in_rth(b.index - pd.Timedelta(minutes=1))]
    ex = to_exchange(b.index)
    dates = pd.Index(ex.date)
    day, uniq = pd.factorize(dates, sort=True)
    slot = session_minutes(b.index).astype(int) - 1
    g = pd.Series(day, index=b.index)

    def lag(s, k):
        return s.groupby(g.values).shift(k)

    c, mid = b["close"], b["mid_last"]
    A = pd.DataFrame(index=b.index)
    for k in (1, 2, 3, 5, 10):
        A[f"A_ret{k}_c"] = 100 * (c - lag(c, k))
    A["A_range_c"] = 100 * (b["high"] - b["low"])
    A["A_body_c"] = 100 * (c - b["open"])
    rngp = (b["high"] - b["low"]).replace(0, np.nan)
    A["A_close_pos"] = (c - b["low"]) / rngp
    lv = np.log1p(b["volume"])
    A["A_logvol"] = lv
    A["A_vol_z30"] = (lv - lv.rolling(30).mean()) / lv.rolling(30).std()
    A["A_logtrades"] = np.log1p(b["trades"])
    A["A_sess_min"] = slot + 1

    Bq = pd.DataFrame(index=b.index)
    Bq["B_spread_c"] = 100 * b["spread_mean"]
    Bq["B_close_vs_mid_sp"] = (c - mid) / b["spread_mean"].replace(0, np.nan)
    for k in (1, 5):
        Bq[f"B_midret{k}_c"] = 100 * (mid - lag(mid, k))
    Bq["B_vwap_dev_c"] = 100 * (c - b["vwap"])
    for col in ("delta_frac", "at_mid_frac", "rel_pos_mean"):
        if col in b:
            Bq[f"B_{col}"] = b[col]

    tick_cols = [x for x in b.columns if x.startswith(("ib_", "ibp"))
                 and not x.startswith("ibf_")]
    fwd_cols = [x for x in b.columns if x.startswith("ibf_")]
    C = b[tick_cols].astype(float)
    U = b[fwd_cols].astype(float)

    Y = {}
    for h in (1, 2, 5):
        Y[h] = (100 * (lag(mid, -h) - mid)).to_numpy()
    return b, day, slot, uniq, A, Bq, C, U, Y


def descriptive(b, day):
    c, mid = b["close"], b["mid_last"]
    g = pd.Series(day, index=b.index)
    dc = (c - c.groupby(day).shift(1)) * 100
    dm = (mid - mid.groupby(day).shift(1)) * 100
    def ac1(s):
        return s.corr(s.groupby(day).shift(1))
    sp = b["spread_mean"] * 100
    pos = ((c - mid) / b["spread_mean"].replace(0, np.nan)).dropna()
    return {
        "median_spread_c": float(sp.median()),
        "lag1_autocorr_close_to_close": float(ac1(dc)),
        "lag1_autocorr_mid_to_mid": float(ac1(dm)),
        "close_at_or_above_ask_frac": float((pos >= 0.45).mean()),
        "close_at_or_below_bid_frac": float((pos <= -0.45).mean()),
        "close_inside_frac": float(((pos > -0.45) & (pos < 0.45)).mean()),
        "sd_1min_mid_change_c": float(dm.std()),
        "mean_abs_1min_mid_change_c": float(dm.abs().mean()),
        "zero_1min_mid_change_frac": float((dm == 0).mean()),
    }


def run_bars(symbol, perms, boot, gbm):
    t0 = time.time()
    b, day, slot, uniq, A, Bq, C, U, Y = bar_frame(symbol)
    print(f"== {symbol} bars: {len(b):,} rows, {day.max() + 1} sessions, "
          f"A={A.shape[1]} B={Bq.shape[1]} C(tick)={C.shape[1]} "
          f"U(forward)={U.shape[1]}")
    desc = descriptive(b, day)
    print("\n-- DESCRIPTIVE (what the close is, measured) --")
    for k, v in desc.items():
        print(f"  {k:34s} {v: .4f}")

    feats = pd.concat([A, Bq, C], axis=1)
    names = list(feats.columns)
    fam = np.array(["A" if n.startswith("A_") else "B" if n.startswith("B_")
                    else "C" for n in names])
    X = feats.to_numpy(dtype=float)
    Aonly = A.to_numpy(dtype=float)

    allres = []
    for h, y in Y.items():
        okr = np.isfinite(y)
        nonA = np.where(fam != "A")[0]
        for kind, yy, XX, cols, rk in (
                ("raw", y, X, np.arange(len(names)), True),
                ("resid_on_A", residualize(y, Aonly, okr),
                 None, nonA, False)):
            if XX is None:
                XX = np.full(X.shape, np.nan)
                XX[:, nonA] = residualize(X[:, nonA], Aonly, okr)
            r = ic_engine(XX[:, cols], yy, day, slot,
                          [names[i] for i in cols], perms=perms, boot=boot,
                          rank=rk)
            r.insert(0, "family", fam[cols])
            r.insert(0, "kind", kind)
            r.insert(0, "horizon_min", h)
            allres.append(r)
            print(f"  ic h={h} {kind}: {time.time() - t0:.0f}s")
    res = pd.concat(allres, ignore_index=True)
    res["q_bh"] = bh(res["p_perm"].to_numpy())
    REPORTS.mkdir(parents=True, exist_ok=True)
    res.to_csv(REPORTS / f"transition_bars_ic_{symbol}.csv", index=False)

    print("\n-- IC SUMMARY: tests with q_bh < 0.05 AND >= 4/5 blocks same sign --")
    sig = res[(res.q_bh < 0.05) & (res.blocks_same_sign >= 4)]
    tab = (res.assign(sig=res.index.isin(sig.index))
           .groupby(["horizon_min", "kind", "family"])
           .agg(tests=("ic", "size"), significant=("sig", "sum"),
                max_abs_ic=("ic", lambda s: s.abs().max()),
                median_abs_ic=("ic", lambda s: s.abs().median())))
    print(tab.to_string())
    for h in Y:
        top = sig[(sig.horizon_min == h) & (sig.kind == "resid_on_A")]
        top = top.loc[top.ic.abs().sort_values(ascending=False).index].head(15)
        if len(top):
            print(f"\n  h={h} min, increment over OHLCV, top by |ic|:")
            print(top[["feature", "family", "ic", "ci_lo", "ci_hi", "p_perm",
                       "q_bh", "blocks_same_sign"]].to_string(index=False))

    print("\n-- DECILE SHAPE (h=1, cents; bins from full sample, descriptive) --")
    y1 = Y[1]
    drows = []
    for i, n in enumerate(names):
        d = decile_spread(X[:, i], y1, day, boot=boot)
        if d is None:
            continue
        means, spr, ci = d
        drows.append({"feature": n, "family": fam[i], "top_minus_bot_c": spr,
                      "ci_lo": ci[0], "ci_hi": ci[1],
                      **{f"d{j + 1}": means[j] for j in range(10)}})
    dec = pd.DataFrame(drows)
    dec.to_csv(REPORTS / f"transition_bars_deciles_{symbol}.csv", index=False)
    excl = dec[(dec.ci_lo > 0) | (dec.ci_hi < 0)]
    print(f"  {len(excl)} of {len(dec)} features: top-minus-bottom CI excludes 0"
          f"  (uncorrected; ~{0.05 * len(dec):.0f} expected by chance)")
    print(excl.reindex(excl.top_minus_bot_c.abs().sort_values(ascending=False)
                       .index).head(15)[["feature", "family", "top_minus_bot_c",
                                         "ci_lo", "ci_hi", "d1", "d10"]]
          .to_string(index=False))

    print("\n-- OUT OF SAMPLE (walk-forward, 6 session blocks, 1-day embargo) --")
    sets = {"A": Aonly,
            "A+B": np.column_stack([Aonly, Bq.to_numpy(float)]),
            "A+B+C": np.column_stack([Aonly, Bq.to_numpy(float),
                                      C.to_numpy(float)])}
    if U.shape[1]:
        sets["A+B+C+U(FORWARD)"] = np.column_stack(
            [sets["A+B+C"], U.to_numpy(float)])
    oos_all, pair_all = [], []
    for h, y in Y.items():
        models = ("ridge", "gbm") if (gbm and h == 1) or gbm == "all" \
            else ("ridge",)
        preds, cuts = walk_forward(sets, y, day, models=models)
        o = oos_report(preds, cuts, sets, y, day, models, boot=boot)
        o.insert(0, "horizon_min", h)
        oos_all.append(o)
        for m in models:
            for a_, b_ in (("A", "A+B"), ("A+B", "A+B+C"), ("A", "A+B+C")):
                pt = paired_test(preds, y, day, a_, b_, m, boot=boot)
                pt["horizon_min"] = h
                pair_all.append(pt)
        print(f"  oos h={h}: {time.time() - t0:.0f}s")
    oos = pd.concat(oos_all, ignore_index=True)
    pairs = pd.DataFrame(pair_all)
    oos.to_csv(REPORTS / f"transition_bars_oos_{symbol}.csv", index=False)
    pairs.to_csv(REPORTS / f"transition_bars_paired_{symbol}.csv", index=False)
    pd.set_option("display.width", 220)
    print(oos.to_string(index=False, float_format=lambda v: f"{v:.4f}"))
    print("  top/bot CIs are per row and uncorrected across rows.")
    print("\n  paired MSE (positive gain = the larger set predicts better):")
    print(pairs[["horizon_min", "model", "a", "b", "sessions", "mse_gain_pct",
                 "t_sessions", "ci_lo", "ci_hi", "b_better_sessions"]]
          .to_string(index=False, float_format=lambda v: f"{v:.4f}"))
    print(f"\n  median spread {desc['median_spread_c']:.3f}c. "
          f"Reports in {REPORTS}/transition_bars_*_{symbol}.csv  "
          f"({time.time() - t0:.0f}s)")


# ============================================================================
# ticks mode
# ============================================================================
WINDOWS = (5, 15, 30, 60)
OFFSETS = (-30, -15, -5, 0)
HORIZONS = (5, 15, 30, 60)


def tick_features_day(raw: pd.DataFrame, day_open_utc: pd.Timestamp,
                      n_minutes: int):
    """
    Anchors a = minute boundary + offset. Every feature uses prints with
    timestamp STRICTLY BEFORE a (searchsorted side='left'). Targets use the
    last print strictly before a+h. Mid = NBBO mid attached to each print.
    """
    # tick_unit_v3: pandas 3 keeps the parquet unit (often microseconds);
    # asi8 is in THAT unit. Force nanoseconds on both sides of every compare.
    t = raw.index.as_unit("ns").asi8.astype(np.int64)
    px = raw["price"].to_numpy(float)
    mid = raw["mid"].to_numpy(float)
    sz = raw["size"].to_numpy(float)
    ssz = raw["signed_size"].to_numpy(float)
    spr = raw["spread"].to_numpy(float)
    n = len(t)
    if n < 100:
        return None
    csz = np.r_[0.0, np.cumsum(sz)]
    cssz = np.r_[0.0, np.cumsum(ssz)]
    sgn = np.sign(np.diff(px))                 # sgn[k]: move into print k+1
    nzk = np.flatnonzero(sgn != 0)
    flip = np.zeros(n)
    if len(nzk) > 1:
        chg = nzk[1:][sgn[nzk[1:]] != sgn[nzk[:-1]]]
        flip[chg + 1] = 1.0                    # the print that reversed
    cflip = np.r_[0.0, np.cumsum(flip)]
    mchg = np.flatnonzero(np.r_[False, np.diff(mid) != 0])

    NS = 1_000_000_000
    rows = []
    open_ns = pd.Timestamp(day_open_utc).as_unit("ns").value
    if not (t[0] - 3600 * NS <= open_ns <= t[-1]):
        raise ValueError(f"session open {day_open_utc} outside print range "
                         f"{raw.index[0]} .. {raw.index[-1]}: unit mismatch?")
    for mi in range(1, n_minutes):             # boundaries 09:31 .. last-1
        T = open_ns + mi * 60 * NS
        for off in OFFSETS:
            a = T + off * NS
            ia = np.searchsorted(t, a, side="left")
            if ia < 2:
                continue
            j = ia - 1                          # last print strictly before a
            r = {"minute": mi, "offset": off}
            for w in WINDOWS:
                iw = np.searchsorted(t, a - w * NS, side="left")
                jw = iw - 1
                r[f"dmid_{w}s_c"] = 100 * (mid[j] - mid[jw]) if jw >= 0 else np.nan
                r[f"dpx_{w}s_c"] = 100 * (px[j] - px[jw]) if jw >= 0 else np.nan
                vol = csz[ia] - csz[iw]
                r[f"imb_{w}s"] = (cssz[ia] - cssz[iw]) / vol if vol > 0 else 0.0
                r[f"logn_{w}s"] = np.log1p(ia - iw)
                r[f"flips_{w}s"] = cflip[ia] - cflip[iw]
            r["spread_c"] = 100 * spr[j]
            r["px_vs_mid_sp"] = (px[j] - mid[j]) / spr[j] if spr[j] > 0 else 0.0
            k = np.searchsorted(mchg, ia, side="left") - 1
            r["sec_since_mid_chg"] = (a - t[mchg[k]]) / NS if k >= 0 else np.nan
            r["sec_since_print"] = (a - t[j]) / NS
            for h in HORIZONS:
                ih = np.searchsorted(t, a + h * NS, side="left") - 1
                r[f"y_{h}s_c"] = 100 * (mid[ih] - mid[j]) if ih > j else 0.0
            rows.append(r)
    return pd.DataFrame(rows)


def run_ticks(symbol, perms, boot, gbm, start=None, end=None):
    d = RAW_DIR / symbol
    files = sorted(p for p in d.glob("*") if p.suffix in (".parquet", ".gz"))
    if not files:
        raise SystemExit(f"no raw prints in {d}. Pull them first:\n"
                         f"  python -m qflow.intrabar pull --symbols {symbol} "
                         f"--start <date> --end <date> --keep-raw --force")
    frames = []
    stamps = sorted({f.name.split(".")[0] for f in files})
    for i, ds in enumerate(stamps):
        if (start and ds < start) or (end and ds > end):
            continue
        raw = qio.read_df(d / ds)
        raw = raw.sort_index()
        rth = in_rth(raw.index)
        raw = raw[rth]
        if raw.empty:
            continue
        day0 = pd.Timestamp(f"{ds} 09:30", tz="America/New_York").tz_convert("UTC")
        n_min = int(session_minutes(raw.index).max()) + 1
        fr = tick_features_day(raw, day0, min(n_min, 390))
        if fr is not None:
            fr["date"] = ds
            frames.append(fr)
        if (i + 1) % 25 == 0:
            print(f"  features {i + 1}/{len(stamps)} days")
    df = pd.concat(frames, ignore_index=True)
    day, _ = pd.factorize(df["date"], sort=True)
    df["day"] = day
    print(f"== {symbol} ticks: {len(df):,} anchors, {day.max() + 1} sessions")

    feat = [c for c in df.columns if c not in ("minute", "offset", "date", "day")
            and not c.startswith("y_")]
    for c in [c for c in df.columns if c.startswith("y_")] + ["dmid_60s_c"]:
        nz = float((df[c].fillna(0) != 0).mean())
        print(f"  sanity {c:12s} nonzero {nz:.3f}  unique {df[c].nunique():,}")
        if nz < 0.01:
            raise SystemExit(f"{c} is ~all zero: features/targets degenerate. "
                             f"Stop -- do not read any statistic from this run.")
    bar_like = [c for c in feat if c.endswith(("_60s_c", "_60s")) or
                c in ("spread_c", "px_vs_mid_sp")]
    res_all, oos_all, pair_all = [], [], []
    for off in OFFSETS:
        sub = df[df.offset == off]
        X = sub[feat].to_numpy(float)
        dd = sub["day"].to_numpy()
        sl = sub["minute"].to_numpy() - 1
        Xb = sub[bar_like].to_numpy(float)
        for h in HORIZONS:
            y = sub[f"y_{h}s_c"].to_numpy(float)
            okr = np.isfinite(y)
            nb = [i for i, c in enumerate(feat) if c not in bar_like]
            Xr = np.full(X.shape, np.nan)
            Xr[:, nb] = residualize(X[:, nb], Xb, okr)
            for kind, yy, XX, cols, rk in (
                    ("raw", y, X, list(range(len(feat))), True),
                    ("resid_on_60s", residualize(y, Xb, okr), Xr, nb, False)):
                r = ic_engine(XX[:, cols], yy, dd, sl, [feat[i] for i in cols],
                              perms=perms, boot=boot, rank=rk)
                r.insert(0, "kind", kind)
                r.insert(0, "horizon_s", h)
                r.insert(0, "offset_s", off)
                res_all.append(r)
            sets = {"60s": Xb, "all": X}
            models = ("ridge", "gbm") if gbm else ("ridge",)
            preds, cuts = walk_forward(sets, y, dd, models=models)
            o = oos_report(preds, cuts, sets, y, dd, models, boot=boot)
            o.insert(0, "horizon_s", h)
            o.insert(0, "offset_s", off)
            oos_all.append(o)
            for m in models:
                pt = paired_test(preds, y, dd, "60s", "all", m, boot=boot)
                pt.update(offset_s=off, horizon_s=h)
                pair_all.append(pt)
        print(f"  offset {off:+d}s done")
    res = pd.concat(res_all, ignore_index=True)
    res["q_bh"] = bh(res["p_perm"].to_numpy())
    oos = pd.concat(oos_all, ignore_index=True)
    pairs = pd.DataFrame(pair_all)
    REPORTS.mkdir(parents=True, exist_ok=True)
    res.to_csv(REPORTS / f"transition_ticks_ic_{symbol}.csv", index=False)
    oos.to_csv(REPORTS / f"transition_ticks_oos_{symbol}.csv", index=False)
    pairs.to_csv(REPORTS / f"transition_ticks_paired_{symbol}.csv", index=False)
    pd.set_option("display.width", 220)
    sig = res[(res.q_bh < 0.05) & (res.blocks_same_sign >= 4)]
    print("\n-- IC: significant (q<0.05, >=4/5 blocks) by offset/horizon/kind --")
    print(res.assign(sig=res.index.isin(sig.index))
          .groupby(["offset_s", "horizon_s", "kind"])
          .agg(tests=("ic", "size"), significant=("sig", "sum"),
               max_abs_ic=("ic", lambda s: s.abs().max())).to_string())
    print("\n-- OOS --")
    print(oos.to_string(index=False, float_format=lambda v: f"{v:.4f}"))
    print("\n-- paired MSE: 60s-window set vs all windows --")
    print(pairs[["offset_s", "horizon_s", "model", "sessions", "mse_gain_pct",
                 "t_sessions", "ci_lo", "ci_hi", "b_better_sessions"]]
          .to_string(index=False, float_format=lambda v: f"{v:.4f}"))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["bars", "ticks"])
    ap.add_argument("--symbols", nargs="+", default=["RGTI"])
    ap.add_argument("--perms", type=int, default=5000)
    ap.add_argument("--boot", type=int, default=2000)
    ap.add_argument("--gbm", choices=["h1", "all", "off"], default="h1")
    ap.add_argument("--start")
    ap.add_argument("--end")
    a = ap.parse_args()
    gbm = {"h1": True, "all": "all", "off": False}[a.gbm]
    for s in a.symbols:
        if a.mode == "bars":
            run_bars(s, a.perms, a.boot, gbm)
        else:
            run_ticks(s, a.perms, a.boot, gbm, a.start, a.end)


if __name__ == "__main__":
    main()
