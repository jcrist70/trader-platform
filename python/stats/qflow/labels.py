"""
Event sampling, triple-barrier labeling, and label-overlap weights.

This is the module that converts your question from something you eyeball into
something with a ground truth and a sample size.

"Will this pullback fade or continue?" has no answer at bar t. It has an answer
over the next N bars: does price reach +pt*ATR before -sl*ATR? That is a
mechanical, reproducible target. Computing it requires future bars -- which is
correct and required. Lookahead is forbidden in FEATURES, mandatory in LABELS.

The pivot question resolves the same way. You are not asking "is this the top",
which is only knowable in hindsight by definition. You are asking "is the
forward distribution from here asymmetric enough to act on", which is
estimable.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from .config import CFG
from .features import atr


# ----------------------------------------------------------------------------
# event sampling
# ----------------------------------------------------------------------------
def cusum_events(close: pd.Series, h_sigma: float = 2.0, sigma_window: int = 100,
                 min_gap: int = 3) -> pd.DatetimeIndex:
    """
    Symmetric CUSUM filter. Fires when cumulative signed log-return since the
    last event exceeds h * rolling sigma.

    Why not label every bar: adjacent bars share almost all of their forward
    window, so their labels are near-duplicates. Ten thousand overlapping labels
    is not ten thousand observations, and treating it as such is a direct cause
    of results that will not repeat.
    """
    r = np.log(close).diff().fillna(0.0)
    # PRIORITY 1: bfill() pulled FUTURE volatility backwards into the warmup,
    # and .fillna(r.std()) used the whole-sample standard deviation. Both make
    # early events depend on data that did not exist yet. Warmup bars are now
    # simply not eligible to be events.
    sigma = r.rolling(sigma_window, min_periods=sigma_window).std()

    sp = sn = 0.0
    events, last_i = [], -10 ** 9
    rv, sv = r.to_numpy(), (sigma * h_sigma).to_numpy()
    idx = close.index
    for i in range(len(rv)):
        thr = sv[i]
        if not np.isfinite(thr) or thr <= 0:
            # warmup, or a flat window: not eligible, and the accumulator is
            # not advanced either
            continue
        sp = max(0.0, sp + rv[i])
        sn = min(0.0, sn + rv[i])
        if sp > thr or sn < -thr:
            if i - last_i >= min_gap:
                events.append(idx[i])
                last_i = i
            sp = sn = 0.0
    return pd.DatetimeIndex(events)


def select_events(df: pd.DataFrame, cfg=CFG.events) -> pd.DatetimeIndex:
    if cfg.method == "all":
        return df.index
    return cusum_events(df["close"], cfg.h_sigma, cfg.sigma_window,
                        cfg.min_bars_between)


# ----------------------------------------------------------------------------
# triple barrier
# ----------------------------------------------------------------------------
def triple_barrier(df: pd.DataFrame, events: pd.DatetimeIndex,
                   cfg=CFG.labels) -> pd.DataFrame:
    """
    For each event, walk forward until the first barrier touch.

    Returns per event:
      label   +1 upper first, -1 lower first, 0 vertical (timeout)
      t1      touch timestamp
      bars    bars held
      ret     realized return to touch, net of cost_bps
      side_up whether the upper barrier was hit (for asymmetry analysis)

    Ambiguity: when one bar's high and low both cross, intrabar order is
    unknowable from bar data. cfg.ambiguous="loss" is the conservative default
    and the only honest one. "optimistic" will hand you a beautiful equity
    curve that does not exist.
    """
    a = atr(df, cfg.atr_window)
    close = df["close"]
    high, low = df["high"], df["low"]
    idx = df.index
    pos = {ts: i for i, ts in enumerate(idx)}

    c_arr, h_arr, l_arr, a_arr = (close.to_numpy(), high.to_numpy(),
                                  low.to_numpy(), a.to_numpy())
    day = idx.normalize()
    day_arr = day.to_numpy()

    rows = []
    for ts in events:
        i = pos.get(ts)
        if i is None or i + 1 >= len(idx):
            continue
        entry = c_arr[i]
        av = a_arr[i]
        if not np.isfinite(av) or av <= 0 or not np.isfinite(entry):
            continue

        up = entry + cfg.pt_atr * av
        dn = entry - cfg.sl_atr * av
        end = min(i + cfg.max_bars, len(idx) - 1)

        label, t1_i, ambiguous = 0, end, False
        for j in range(i + 1, end + 1):
            if day_arr[j] != day_arr[i]:      # never hold across the close
                t1_i = j - 1
                break
            hit_up = h_arr[j] >= up
            hit_dn = l_arr[j] <= dn
            if hit_up and hit_dn:
                ambiguous = True
                label = 1 if cfg.ambiguous == "optimistic" else -1
                t1_i = j
                break
            if hit_up:
                label, t1_i = 1, j
                break
            if hit_dn:
                label, t1_i = -1, j
                break

        if ambiguous and cfg.ambiguous == "drop":
            continue

        exit_px = (up if label == 1 else dn if label == -1 else c_arr[t1_i])
        gross = (exit_px - entry) / entry
        # PRIORITY 2: costs are NOT applied here in v4. A directional label
        # must stay a label. Costs belong to a POSITION and are applied by
        # qflow.accounting, which charges them once, against the position, on
        # both sides. Baking them in here is what let `-ret` credit shorts.
        net = gross
        rows.append({
            "t0": ts, "t1": idx[t1_i], "label": label,
            "bars": t1_i - i, "entry": entry, "exit": exit_px,
            "ret": net, "ret_gross": gross, "atr": av,
            "cost_applied": 0.0,
            "ambiguous": ambiguous,
        })

    out = pd.DataFrame(rows)
    if not out.empty:
        out = out.set_index("t0").sort_index()
    return out


# ----------------------------------------------------------------------------
# overlap weights
# ----------------------------------------------------------------------------
def uniqueness_weights(labels: pd.DataFrame, index: pd.DatetimeIndex) -> pd.Series:
    """
    Average uniqueness (Lopez de Prado). A label whose [t0, t1] window overlaps
    many other labels carries less independent information; weighting by
    uniqueness stops the model from being dominated by redundant clusters.

    The mean of this series is a far better estimate of your EFFECTIVE sample
    size than the row count is.
    """
    if labels.empty:
        return pd.Series(dtype=float)
    pos = {ts: i for i, ts in enumerate(index)}
    conc = np.zeros(len(index))
    spans = []
    for t0, r in labels.iterrows():
        i, j = pos.get(t0), pos.get(r["t1"])
        if i is None or j is None or j < i:
            spans.append(None)
            continue
        conc[i:j + 1] += 1
        spans.append((i, j))

    w = []
    for sp in spans:
        if sp is None:
            w.append(0.0)
            continue
        i, j = sp
        c = conc[i:j + 1]
        w.append(float(np.mean(1.0 / np.maximum(c, 1))))
    return pd.Series(w, index=labels.index, name="w")


def label_report(labels: pd.DataFrame, w: pd.Series | None = None) -> dict:
    if labels.empty:
        return {"n": 0}
    vc = labels["label"].value_counts(normalize=True)
    d = {
        "n": len(labels),
        "p_up": float(vc.get(1, 0.0)),
        "p_dn": float(vc.get(-1, 0.0)),
        "p_timeout": float(vc.get(0, 0.0)),
        "mean_bars": float(labels["bars"].mean()),
        "ambiguous_frac": float(labels["ambiguous"].mean()),
        "mean_ret_up": float(labels.loc[labels.label == 1, "ret"].mean() or 0),
        "mean_ret_dn": float(labels.loc[labels.label == -1, "ret"].mean() or 0),
    }
    if w is not None and len(w):
        d["mean_uniqueness"] = float(w.mean())
        d["effective_n"] = float(w.sum())
    return d
