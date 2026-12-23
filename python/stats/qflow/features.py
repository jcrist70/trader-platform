"""
Feature construction. EVERY feature here is computed strictly from information
available at the close of bar t. No centering, no forward fills from the
future, no smoothed HMM states, no full-sample normalisation.

The rule that matters: lookahead in LABELS is required and fine. Lookahead in
FEATURES is the bug that makes results unrepeatable.

Feature groups (each individually toggleable, so ablations are one flag):
  px_    price / trend / position
  vol_   volatility and range
  flow_  order flow -- the quote-rule delta family
  cdl_   candle morphology, matching your Tw / IB / BE / Ha / Doji vocabulary
  mac_   MACD level, slope, phase, bars-since-cross
  hmm_   causal regime posteriors + dwell
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from .config import CFG
from .hmm import GaussianHMM

GROUPS = ["px", "vol", "flow", "cdl", "mac", "hmm", "ib"]


# ----------------------------------------------------------------------------
# helpers
# ----------------------------------------------------------------------------
def _ema(s: pd.Series, n: int) -> pd.Series:
    return s.ewm(span=n, adjust=False).mean()


def true_range(df: pd.DataFrame) -> pd.Series:
    pc = df["close"].shift(1)
    return pd.concat([
        df["high"] - df["low"],
        (df["high"] - pc).abs(),
        (df["low"] - pc).abs(),
    ], axis=1).max(axis=1)


def atr(df: pd.DataFrame, n: int = 14) -> pd.Series:
    return true_range(df).ewm(alpha=1 / n, adjust=False).mean()


def _zroll(s: pd.Series, n: int) -> pd.Series:
    m = s.rolling(n, min_periods=max(5, n // 4)).mean()
    sd = s.rolling(n, min_periods=max(5, n // 4)).std()
    return (s - m) / sd.replace(0, np.nan)


# ----------------------------------------------------------------------------
# groups
# ----------------------------------------------------------------------------
def f_price(df: pd.DataFrame) -> pd.DataFrame:
    c = df["close"]
    out = pd.DataFrame(index=df.index)
    for n in (1, 3, 5, 10, 20):
        out[f"px_ret{n}"] = c.pct_change(n)
    for n in (9, 20, 50, 100):
        e = _ema(c, n)
        out[f"px_dist_ema{n}"] = (c - e) / e
    out["px_ema9_slope"] = _ema(c, 9).diff(3) / c
    out["px_ema20_slope"] = _ema(c, 20).diff(5) / c
    out["px_ema9_over_20"] = (_ema(c, 9) - _ema(c, 20)) / c
    out["px_ema20_over_50"] = (_ema(c, 20) - _ema(c, 50)) / c

    # session VWAP (causal, resets daily)
    day = df.index.normalize()
    pv = (df["close"] * df["volume"]).groupby(day).cumsum()
    vv = df["volume"].groupby(day).cumsum().replace(0, np.nan)
    out["px_dist_vwap"] = (c - pv / vv) / c

    # position within recent range -- the "pullback depth" primitive
    for n in (20, 60):
        hi = df["high"].rolling(n, min_periods=n // 2).max()
        lo = df["low"].rolling(n, min_periods=n // 2).min()
        out[f"px_rangepos{n}"] = (c - lo) / (hi - lo).replace(0, np.nan)
        out[f"px_dist_hi{n}"] = (c - hi) / c
        out[f"px_dist_lo{n}"] = (c - lo) / c

    # bars since the running extreme -- how mature is this leg
    out["px_bars_since_hi20"] = (
        df["high"].rolling(20, min_periods=5)
        .apply(lambda a: len(a) - 1 - int(np.argmax(a)), raw=True))
    out["px_bars_since_lo20"] = (
        df["low"].rolling(20, min_periods=5)
        .apply(lambda a: len(a) - 1 - int(np.argmin(a)), raw=True))

    # minutes into session -- open/close behave differently, model should know
    # Exchange-local, DST-correct. The old (index - UTC midnight) put 09:31 at
    # 811 in summer and 871 in winter, so the feature also encoded the season.
    from .session import session_minutes
    out["px_session_min"] = session_minutes(df.index).astype(float)
    return out


def f_vol(df: pd.DataFrame) -> pd.DataFrame:
    out = pd.DataFrame(index=df.index)
    a = atr(df, 14)
    c = df["close"]
    out["vol_atr_frac"] = a / c
    out["vol_atr_z"] = _zroll(a, 100)
    out["vol_atr_ratio"] = a / a.rolling(100, min_periods=20).mean()
    r = c.pct_change()
    for n in (10, 30):
        out[f"vol_rv{n}"] = r.rolling(n, min_periods=n // 2).std()
    out["vol_rv_ratio"] = (out["vol_rv10"]
                           / out["vol_rv30"].replace(0, np.nan))
    out["vol_range_frac"] = (df["high"] - df["low"]) / c
    if "spread_mean" in df:
        out["vol_spread_frac"] = df["spread_mean"] / c
        out["vol_spread_z"] = _zroll(df["spread_mean"], 100)

    # Bollinger geometry -- your BB walk states in numeric form
    ma = c.rolling(20, min_periods=10).mean()
    sd = c.rolling(20, min_periods=10).std()
    out["vol_bb_pos"] = (c - ma) / (2 * sd).replace(0, np.nan)
    out["vol_bb_width"] = (4 * sd) / ma
    out["vol_bb_width_z"] = _zroll(out["vol_bb_width"], 100)
    out["vol_bb_squeeze"] = (out["vol_bb_width"]
                             / out["vol_bb_width"].rolling(100, min_periods=20).mean())
    return out


def f_flow(df: pd.DataFrame) -> pd.DataFrame:
    """The quote-rule order-flow family. Ablate with --no-delta."""
    out = pd.DataFrame(index=df.index)
    if "delta" not in df:
        return out
    v = df["volume"].replace(0, np.nan)
    out["flow_delta_frac"] = df["delta"] / v
    for n in (3, 5, 10, 20):
        out[f"flow_cumdelta{n}"] = (df["delta"].rolling(n, min_periods=1).sum()
                                    / v.rolling(n, min_periods=1).sum())
    out["flow_delta_z"] = _zroll(df["delta"], 100)

    # session cumulative delta, causal, resets daily
    day = df.index.normalize()
    out["flow_cumdelta_sess"] = (df["delta"].groupby(day).cumsum()
                                 / df["volume"].groupby(day).cumsum().replace(0, np.nan))

    # divergence: price up while flow down (or vice versa) is the classic
    # pre-turn tell. Worth its own explicit feature rather than hoping the
    # model finds the interaction.
    pr = df["close"].pct_change(5)
    fl = out["flow_cumdelta5"]
    out["flow_div5"] = np.sign(pr) * np.sign(fl) * np.minimum(pr.abs() * 100,
                                                              5.0)
    out["flow_div5"] = np.where(np.sign(pr) != np.sign(fl),
                                -out["flow_div5"].abs(), out["flow_div5"].abs())

    out["flow_vol_z"] = _zroll(df["volume"], 100)
    out["flow_trades_z"] = _zroll(df["trades"], 100)
    out["flow_avg_trade"] = df["volume"] / df["trades"].replace(0, np.nan)
    out["flow_avg_trade_z"] = _zroll(out["flow_avg_trade"], 100)
    if "trade_size_p90" in df:
        out["flow_size_p90_z"] = _zroll(df["trade_size_p90"], 100)
        out["flow_size_skew"] = (df["trade_size_p90"]
                                 / df["trade_size_med"].replace(0, np.nan))
    if "at_mid_frac" in df:
        # not predictive per se -- it is a confidence weight on the delta family
        out["flow_at_mid_frac"] = df["at_mid_frac"]
    if "rel_pos_mean" in df:
        out["flow_rel_pos"] = df["rel_pos_mean"]
    return out


def f_candle(df: pd.DataFrame) -> pd.DataFrame:
    """
    Numeric encodings of the patterns your overlays name. Continuous where
    possible: a hard binary throws away the magnitude that carries the signal.
    """
    o, h, l, c = df["open"], df["high"], df["low"], df["close"]
    rng = (h - l).replace(0, np.nan)
    body = (c - o)
    out = pd.DataFrame(index=df.index)
    out["cdl_body_frac"] = body / rng
    out["cdl_body_abs"] = body.abs() / rng
    out["cdl_upper_wick"] = (h - np.maximum(o, c)) / rng
    out["cdl_lower_wick"] = (np.minimum(o, c) - l) / rng
    out["cdl_wick_skew"] = out["cdl_upper_wick"] - out["cdl_lower_wick"]
    out["cdl_close_pos"] = (c - l) / rng
    out["cdl_range_z"] = _zroll(rng, 50)

    # doji
    out["cdl_doji"] = (out["cdl_body_abs"] < 0.1).astype(float)

    # inside / outside bar (IB)
    ph, pl = h.shift(1), l.shift(1)
    out["cdl_inside"] = ((h <= ph) & (l >= pl)).astype(float)
    out["cdl_outside"] = ((h > ph) & (l < pl)).astype(float)

    # engulfing (BE) -- signed
    po, pc = o.shift(1), c.shift(1)
    bull_e = (c > o) & (pc < po) & (c >= po) & (o <= pc)
    bear_e = (c < o) & (pc > po) & (c <= po) & (o >= pc)
    out["cdl_engulf"] = bull_e.astype(float) - bear_e.astype(float)

    # tweezer (Tw) -- matching extremes within a tick fraction of ATR
    a = atr(df, 14)
    tol = (0.1 * a).replace(0, np.nan)
    out["cdl_tweezer_top"] = ((h - ph).abs() < tol).astype(float)
    out["cdl_tweezer_bot"] = ((l - pl).abs() < tol).astype(float)

    # hammer / shooting star (Ha / SS)
    out["cdl_hammer"] = ((out["cdl_lower_wick"] > 0.55)
                         & (out["cdl_body_abs"] < 0.35)).astype(float)
    out["cdl_shooting"] = ((out["cdl_upper_wick"] > 0.55)
                           & (out["cdl_body_abs"] < 0.35)).astype(float)

    # streaks -- "how many up candles in a row" as a scalar
    up = (c > o).astype(int) * 2 - 1
    grp = (up != up.shift(1)).cumsum()
    out["cdl_streak"] = up.groupby(grp).cumsum()

    # consecutive higher highs / lower lows: pullback structure
    hh = (h > ph).astype(int)
    ll = (l < pl).astype(int)
    out["cdl_hh5"] = hh.rolling(5, min_periods=1).sum()
    out["cdl_ll5"] = ll.rolling(5, min_periods=1).sum()
    return out


def f_macd(df: pd.DataFrame, fast=12, slow=26, sig=9) -> pd.DataFrame:
    c = df["close"]
    macd = _ema(c, fast) - _ema(c, slow)
    signal = _ema(macd, sig)
    hist = macd - signal
    out = pd.DataFrame(index=df.index)
    out["mac_macd"] = macd / c
    out["mac_signal"] = signal / c
    out["mac_hist"] = hist / c
    out["mac_hist_slope"] = hist.diff(1) / c
    out["mac_hist_slope3"] = hist.diff(3) / c
    out["mac_above_zero"] = (macd > 0).astype(float)
    out["mac_hist_pos"] = (hist > 0).astype(float)

    # bars since last signal cross -- "place in MACD transition", quantified
    cross = (np.sign(hist) != np.sign(hist.shift(1))).astype(int)
    grp = cross.cumsum()
    out["mac_bars_since_cross"] = hist.groupby(grp).cumcount()

    # four-phase encoding: hist sign x hist direction
    out["mac_phase"] = (out["mac_hist_pos"] * 2
                        + (out["mac_hist_slope"] > 0).astype(float))
    # histogram peak decay: how far off its extreme this impulse is
    ext = hist.abs().groupby(grp).cummax()
    out["mac_hist_decay"] = hist.abs() / ext.replace(0, np.nan)
    return out


def f_hmm(df: pd.DataFrame, model: GaussianHMM | None,
          cfg=CFG.hmm) -> tuple[pd.DataFrame, GaussianHMM]:
    """
    Causal regime posteriors. `model` is fitted on TRAIN ONLY and passed in;
    if None, one is fitted here (use only for whole-sample diagnosis).
    """
    obs = hmm_observations(df)
    if model is None:
        model = GaussianHMM(n_states=cfg.n_states, n_iter=cfg.n_iter,
                            seed=cfg.seed,
                            min_self_transition=cfg.min_self_transition)
        model.fit(obs)

    post = model.filter(obs)                    # forward-only. causal.
    out = pd.DataFrame(index=df.index)
    for k in range(post.shape[1]):
        out[f"hmm_p{k}"] = post[:, k]
    state = post.argmax(axis=1)
    out["hmm_state"] = state.astype(float)
    out["hmm_conf"] = post.max(axis=1)

    s = pd.Series(state, index=df.index)
    chg = (s != s.shift(1)).cumsum()
    out["hmm_dwell"] = s.groupby(chg).cumcount()
    out["hmm_just_flipped"] = (s != s.shift(1)).astype(float)
    out["hmm_p_up_minus_dn"] = out[f"hmm_p{post.shape[1]-1}"] - out["hmm_p0"]
    return out, model


def hmm_observations(df: pd.DataFrame) -> np.ndarray:
    """Observation vector for the regime model: return, |return|, flow, range."""
    c = df["close"]
    r = c.pct_change().fillna(0.0)
    a = (atr(df, 14) / c).fillna(0.0)
    if "delta" in df:
        d = (df["delta"] / df["volume"].replace(0, np.nan)).fillna(0.0)
    else:
        d = pd.Series(0.0, index=df.index)
    obs = np.column_stack([
        (r * 100).to_numpy(),
        (r.abs() * 100).to_numpy(),
        (a * 100).to_numpy(),
        d.to_numpy(),
    ])
    return np.nan_to_num(obs, nan=0.0, posinf=0.0, neginf=0.0)


# ----------------------------------------------------------------------------
# assembly
# ----------------------------------------------------------------------------
def f_intrabar(df: pd.DataFrame) -> pd.DataFrame:
    """
    Intrabar features, computed during the pull from raw prints and quotes.

    These are passed through rather than derived here: they need the tick
    stream, which is gone by the time a bar exists. Causal by construction --
    every one is a property of ticks inside a bar that has already closed.
    """
    # ib_ = the closed bar; ibp15_/ibp30_/ibp45_ = the first N seconds of that
    # same closed bar. ibf_ (next minute) is NEVER passed through here.
    cols = [c for c in df.columns
            if c.startswith(("ib_", "ibp")) and not c.startswith("ibf_")]
    if not cols:
        return pd.DataFrame(index=df.index)
    out = df[cols].copy()
    # a few are better as deviations from their own recent norm
    for c in ("ib_path_eff", "ib_retraces", "ib_burst", "ib_n_trades",
              "ib_q_updates", "ib_time_at_mode"):
        if c in out:
            m = out[c].rolling(100, min_periods=20).mean()
            s_ = out[c].rolling(100, min_periods=20).std()
            out[c + "_z"] = (out[c] - m) / s_.replace(0, np.nan)
    return out


def build_features(df: pd.DataFrame, groups=None,
                   hmm_model: GaussianHMM | None = None):
    groups = groups or GROUPS
    parts = []
    if "px" in groups:
        parts.append(f_price(df))
    if "vol" in groups:
        parts.append(f_vol(df))
    if "flow" in groups:
        parts.append(f_flow(df))
    if "cdl" in groups:
        parts.append(f_candle(df))
    if "mac" in groups:
        parts.append(f_macd(df))
    if "ib" in groups:
        parts.append(f_intrabar(df))
    model = hmm_model
    if "hmm" in groups:
        h, model = f_hmm(df, hmm_model)
        parts.append(h)
    X = pd.concat(parts, axis=1)
    X = X.replace([np.inf, -np.inf], np.nan)
    return X, model
