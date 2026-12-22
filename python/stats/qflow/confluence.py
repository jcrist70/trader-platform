"""
Cross-indicator confluence probe: VWAP, EMAs, HMM, MACD, DualVol (flow delta),
EntryEdge, ExitValue, WalkState/Hold, and price action — segmented by
ENTRY / HOLD / EXIT decision phase.

    python -m qflow.confluence
    python -m qflow.confluence --symbol RGTI --phase entry
    python -m qflow.confluence --matrix --top 20
    python -m qflow.confluence --cross edge_signal hmm_state

THE QUESTION
------------
Your chart stacks many independent-looking signals. Several are arithmetic
functions of the same closes (EMA distance, BB position, close-in-range).
This probe measures which combinations actually co-occur at the moments your
Pine scripts say ENTER, HOLD, or EXIT — and whether they add independent
information or repeat the same fact.

WHAT IS MEASURED
----------------
Per bar, causal features at bar close plus reproduced Pine states:

    EntryEdge     score, go_long, go_short, vetoed (+ reason)
    ExitValue     live, green, get_out, usd_left, age, dd
    WalkHold      live walk, departure count, warning
    Chart layer   px_dist_vwap, EMA slopes/parallel, mac_*, hmm_*, flow_*

Reports:
    1. Phase profiles  — mean indicator values when each script fires
    2. Correlation     — rank matrix on decision-relevant columns, by phase
    3. Cross-tabs      — e.g. HMM state × EntryEdge signal → forward ATR move
    4. Independence    — how many unique observation groups agree

DualVol note: the chart aggregates intrabar; qflow uses per-bar quote-rule
delta (flow_delta_frac). Treat correlation as directional, not pixel-perfect.
"""
from __future__ import annotations

import argparse
import math

import numpy as np
import pandas as pd

from . import io as qio
from .config import BARS_DIR, PRIMARY
from .features import atr, build_features
from .greenprobe import exitvalue_state
from .registry import CORRELATION_GROUPS, independent_count
from .session import session_minutes
from .walks import indicators as walk_indicators

# EntryEdge distillation weights (Pine defaults)
EDGE_W = {
    "f1": -0.4147,  # ema20 slope z
    "f2": -0.3417,  # close position z
    "f3": -0.2408,  # bb position z
    "f4": +0.2041,  # ema9 over 20 z
    "f5": +0.1745,  # macd hist z
    "f6": +0.1271,  # macd z
    "f7": +0.1121,  # dist ema100 z
    "f8": +0.0385,  # 3-bar change z
}
UP_BAND = 0.07
# Pine EntryEdge ships dnBand=-0.97 (n≈65 fires on RGTI). Probe shows score is
# nearly symmetric; symmetric ±0.07 yields ~70k short fires. Confluence grading
# uses SYM_DN_BAND; entryedge_state() keeps DN_BAND for Pine parity unless overridden.
DN_BAND = -0.97
SYM_DN_BAND = -UP_BAND
Z_LEN = 100
SMOOTH = 3

# Columns for correlation / profile (chart + scripts)
PROBE_COLS = [
    "edge_score", "edge_raw",
    "usd_left", "ev_age", "ev_dd",
    "walk_dep", "walk_age", "walk_dd",
    "px_dist_vwap", "px_ema9_slope", "px_ema20_slope", "px_ema9_over_20",
    "ema_parallel", "above_vwap",
    "vol_bb_pos", "mac_hist", "mac_macd", "mac_phase", "mac_hist_decay",
    "hmm_state", "hmm_conf", "hmm_dwell", "hmm_p_up_minus_dn",
    "flow_delta_frac", "flow_delta_z", "d_vwap", "bb_pos", "delta_frac",
    "tsi", "rsi", "macd_hist_rising",
    "fwd_atr5",
]


def _z(s: pd.Series, n: int = Z_LEN, match_py: bool = True) -> pd.Series:
    adj = math.sqrt(n / max(n - 1, 1)) if match_py else 1.0
    sd = s.rolling(n, min_periods=max(20, n // 4)).std() * adj
    m = s.rolling(n, min_periods=max(20, n // 4)).mean()
    return (s - m) / sd.replace(0, np.nan)


def entryedge_state(bars: pd.DataFrame, match_py: bool = True) -> pd.DataFrame:
    """Reproduce EntryEdge score and signals (Pine parity)."""
    c = bars["close"]
    h, l = bars["high"], bars["low"]
    rng = (h - l).replace(0, np.nan)
    ema9 = c.ewm(span=9, adjust=False).mean()
    ema20 = c.ewm(span=20, adjust=False).mean()
    ema100 = c.ewm(span=100, adjust=False).mean()
    macd_line = c.ewm(span=12, adjust=False).mean() - c.ewm(span=26, adjust=False).mean()
    sig = macd_line.ewm(span=9, adjust=False).mean()
    sd20 = c.rolling(20, min_periods=10).std()
    if match_py:
        sd20 = sd20 * math.sqrt(20.0 / 19.0)

    f1 = ema20.diff(5) / c
    f2 = (c - l) / rng
    f3 = (c - c.rolling(20, min_periods=10).mean()) / (2 * sd20.replace(0, np.nan))
    f4 = (ema9 - ema20) / c
    f5 = (macd_line - sig) / c
    f6 = macd_line / c
    f7 = (c - ema100) / ema100
    f8 = c.diff(3) / c.shift(3)

    raw = sum(EDGE_W[k] * _z(v, Z_LEN, match_py)
              for k, v in zip(EDGE_W, [f1, f2, f3, f4, f5, f6, f7, f8]))
    score = raw.rolling(SMOOTH, min_periods=1).mean()

    mins = session_minutes(bars.index)
    bad_window = ((mins >= 120) & (mins < 150)) | ((mins >= 270) & (mins < 300))

    # late pulled-back move (ExitValue walk age on EMA9 state)
    slope9 = ema9.diff(3)
    dir_w = np.where((c > ema9) & (slope9 > 0), 1,
                     np.where((c < ema9) & (slope9 < 0), -1, 0))
    n = len(c)
    w_age = np.zeros(n, dtype=int)
    w_ext = np.full(n, np.nan)
    w_atr = np.full(n, np.nan)
    av = atr(bars, 14).to_numpy()
    cc = c.to_numpy()
    for i in range(1, n):
        if dir_w[i] == 0:
            continue
        if dir_w[i] == dir_w[i - 1]:
            w_age[i] = w_age[i - 1] + 1
            w_ext[i] = max(w_ext[i - 1], cc[i]) if dir_w[i] > 0 else min(w_ext[i - 1], cc[i])
            w_atr[i] = w_atr[i - 1]
        else:
            w_age[i] = 0
            w_ext[i] = cc[i]
            w_atr[i] = av[i]
    w_dd = np.where((dir_w != 0) & np.isfinite(w_atr) & (w_atr > 0),
                    (w_ext - cc) * dir_w / np.where(w_atr > 0, w_atr, 1), 0.0)
    late_move = (w_age >= 10) & (w_dd > 0.6)

    vetoed = bad_window | late_move  # lockout omitted (needs manual loss time)
    raw_long = score > UP_BAND
    raw_short = score < DN_BAND
    go_long = raw_long & ~vetoed
    go_short = raw_short & ~vetoed

    veto_why = np.where(late_move, "late move",
                        np.where(bad_window, "bad window", ""))

    edge_long = go_long & ~go_long.shift(1, fill_value=False)
    edge_short = go_short & ~go_short.shift(1, fill_value=False)

    return pd.DataFrame({
        "edge_raw": raw,
        "edge_score": score,
        "edge_go_long": go_long,
        "edge_go_short": go_short,
        "edge_vetoed": vetoed & (raw_long | raw_short),
        "edge_veto_why": veto_why,
        "edge_fire_long": edge_long,
        "edge_fire_short": edge_short,
    }, index=bars.index)


def walk_hold_state(bars: pd.DataFrame, warn_at: int = 3,
                    warn_min_age: int = 5, bb_drop: float = 0.10,
                    tsi_lvl: float = 20.0) -> pd.DataFrame:
    """Reproduce WalkHold / WalkState departure stack."""
    f = walk_indicators(bars)
    c = bars["close"]
    ema9 = f["ema9"]
    slope9 = f["s_ema9"]
    up_ok = (c > ema9) & (slope9 > 0)
    dn_ok = (c < ema9) & (slope9 < 0)
    dirv = np.where(up_ok, 1, np.where(dn_ok, -1, 0))

    n = len(c)
    age = np.zeros(n, dtype=int)
    extreme = np.full(n, np.nan)
    atr0 = np.full(n, np.nan)
    best_bb = np.full(n, np.nan)
    bb = f["bb_pos"].to_numpy()
    av = f["_atr"].to_numpy()
    cc = c.to_numpy()

    for i in range(1, n):
        if dirv[i] == 0:
            continue
        if dirv[i] == dirv[i - 1]:
            age[i] = age[i - 1] + 1
            extreme[i] = max(extreme[i - 1], cc[i]) if dirv[i] > 0 else min(extreme[i - 1], cc[i])
            atr0[i] = atr0[i - 1]
            best_bb[i] = max(best_bb[i - 1], bb[i]) if dirv[i] > 0 else min(best_bb[i - 1], bb[i])
        else:
            age[i] = 1
            extreme[i] = cc[i]
            atr0[i] = av[i]
            best_bb[i] = bb[i]

    live = dirv != 0
    dd = np.where(live & np.isfinite(atr0) & (atr0 > 0),
                  (extreme - cc) * dirv / np.where(atr0 > 0, atr0, 1), 0.0)

    body_frac = f["body"].to_numpy()
    range_z = f["range_z"].to_numpy()
    inside = f["inside"].to_numpy()
    tsi = f["tsi"].to_numpy()

    dep = np.zeros(n, dtype=int)
    for i in range(n):
        if not live[i]:
            continue
        cnt = 0
        if dirv[i] > 0:
            if bb[i] < best_bb[i] - bb_drop:
                cnt += 1
            if body_frac[i] < 0:
                cnt += 1
            if tsi[i] > tsi_lvl:
                cnt += 1
        else:
            if bb[i] > best_bb[i] + bb_drop:
                cnt += 1
            if body_frac[i] > 0:
                cnt += 1
            if tsi[i] < -tsi_lvl:
                cnt += 1
        if range_z[i] < 0:
            cnt += 1
        if inside[i]:
            cnt += 1
        dep[i] = cnt

    warning = live & (dep >= warn_at) & (age >= warn_min_age)
    warn_fire = warning & ~pd.Series(warning).shift(1, fill_value=False).to_numpy()

    return pd.DataFrame({
        "walk_live": live,
        "walk_dir": dirv,
        "walk_age": age,
        "walk_dd": dd,
        "walk_dep": dep,
        "walk_warning": warning,
        "walk_warn_fire": warn_fire,
    }, index=bars.index)


def build_panel(bars: pd.DataFrame) -> pd.DataFrame:
    """Full causal panel: features + Pine script states + forward move."""
    feat, _ = build_features(bars)
    w = walk_indicators(bars)
    ev = exitvalue_state(bars)
    edge = entryedge_state(bars)
    walk = walk_hold_state(bars)

    panel = pd.concat([feat, w[["d_vwap", "bb_pos", "delta_frac", "delta_cum5",
                                 "tsi", "rsi", "macd_hist_rising"]],
                       ev.rename(columns={"age": "ev_age", "dd": "ev_dd",
                                          "dir": "ev_dir"}),
                       edge, walk], axis=1)

    # Chart-style derived flags
    panel["ema_parallel"] = (
        (panel["px_ema9_slope"] > 0) & (panel["px_ema20_slope"] > 0)
        | (panel["px_ema9_slope"] < 0) & (panel["px_ema20_slope"] < 0)
    ).astype(float)
    panel["above_vwap"] = (panel["px_dist_vwap"] > 0).astype(float)

    # ExitValue get_out mirrors Pine
    panel["ev_get_out"] = panel["live"] & (panel["usd_left"] < 25.0)

    # DualVol alias (per-bar delta; chart uses intrabar aggregation)
    if "flow_delta_frac" in panel.columns:
        panel["dualvol_bar"] = panel["flow_delta_frac"]
    else:
        panel["dualvol_bar"] = panel.get("delta_frac", np.nan)

    # Forward 5-bar directional ATR move (causal label for cross-tabs)
    a = atr(bars, 14).to_numpy()
    c = bars["close"].to_numpy()
    fwd = np.full(len(c), np.nan)
    for i in range(len(c) - 5):
        if not np.isfinite(a[i]) or a[i] <= 0:
            continue
        fwd[i] = (c[i + 5] - c[i]) / a[i]
    panel["fwd_atr5"] = fwd

    return panel


def entry_grades(panel: pd.DataFrame, up: float = UP_BAND,
                 sym_short: bool = True) -> pd.DataFrame:
    """Long/short/trend entry cells + conflict flag (data-driven grading)."""
    dn = -up if sym_short else DN_BAND
    par = panel["ema_parallel"] == 1
    below = panel["above_vwap"] == 0
    above = panel["above_vwap"] == 1
    down = (panel["px_ema20_slope"] < 0) & (panel["px_ema9_slope"] < 0)
    sc = panel["edge_score"]
    go_long = sc > up
    go_short = sc < dn

    long_a = par & below & go_long
    long_b = par & above & go_long
    short_a = par & above & go_short
    short_b = par & below & go_short
    trend_short = par & down & below
    conflict = long_a & trend_short

    return pd.DataFrame({
        "grade_long_a": long_a,
        "grade_long_b": long_b & ~long_a,
        "grade_long_c": go_long & ~long_a & ~long_b,
        "grade_short_a": short_a,
        "grade_short_b": short_b & ~short_a,
        "grade_short_c": go_short & ~short_a & ~short_b,
        "grade_trend_short": trend_short,
        "grade_conflict": conflict,
        "grade_go_long_sym": go_long,
        "grade_go_short_sym": go_short,
    }, index=panel.index)


def band_calibration(panel: pd.DataFrame, symbol: str):
    """Score distribution and symmetric vs legacy short fire counts."""
    sc = panel["edge_score"]
    print(f"\n{symbol}  EDGE SCORE CALIBRATION  (n={len(sc):,})")
    print("  quantile     score")
    for q in (0.01, 0.05, 0.25, 0.50, 0.75, 0.95, 0.99):
        print(f"  p{int(q * 100):02d}        {sc.quantile(q):+.4f}")
    print(f"  min          {sc.min():+.4f}")
    print(f"  max          {sc.max():+.4f}")

    print("\n  threshold    long fires    short fires")
    for th in (0.07, 0.15, 0.20, 0.30):
        print(f"  ±{th:.2f}       {(sc > th).sum():>10,}    {(sc < -th).sum():>10,}")
    print(f"  dnBand={DN_BAND} (Pine legacy)  short={(sc < DN_BAND).sum():>10,}")
    print("\n  → dnBand=-0.97 is a threshold artifact, not absence of short edge.")
    print(f"  → symmetric ±{UP_BAND} gives balanced long/short mechanical fires.\n")


def short_entry_probe(panel: pd.DataFrame):
    """Mirror long cells + trend-short + conflict bars (short PnL = -fwd_atr5)."""
    g = entry_grades(panel)
    panel = panel.join(g)

    print("=" * 76)
    print("SHORT SIDE — mirrored cells, trend context, conflict vs long A")
    print("=" * 76)

    cells = [
        ("LONG A   par+below+edge>0.07", "grade_long_a", "long"),
        ("LONG B   par+above+edge>0.07", "grade_long_b", "long"),
        ("SHORT A  par+above+edge<-0.07", "grade_short_a", "short"),
        ("SHORT B  par+below+edge<-0.07", "grade_short_b", "short"),
        ("TREND    par+down+below (no edge)", "grade_trend_short", "short"),
        ("CONFLICT long A on trend selloff", "grade_conflict", "both"),
    ]
    print(f"\n  {'cell':<36}{'fwd':>10}{'short':>10}  {'n':>8}")
    for name, col, side in cells:
        sub = panel.loc[panel[col]]
        if len(sub) < 50:
            print(f"  {name:<36}  n={len(sub)} (skip)")
            continue
        fwd = sub["fwd_atr5"].mean()
        if side == "long":
            print(f"  {name:<36}{fwd:>+10.4f}{'—':>10}  {len(sub):>8,}")
        elif side == "short":
            print(f"  {name:<36}{fwd:>+10.4f}{-fwd:>+10.4f}  {len(sub):>8,}")
        else:
            print(f"  {name:<36}{fwd:>+10.4f}{-fwd:>+10.4f}  {len(sub):>8,}")

    c = panel.loc[panel["grade_conflict"]]
    if len(c) >= 50:
        print(f"\n  CONFLICT POINT: edge says reversion-long (+{c['fwd_atr5'].mean():.3f} ATR fwd)")
        print(f"                  trend read says short ({-c['fwd_atr5'].mean():+.3f} ATR on 5-bar short)")
        print("                  Panel must show BOTH — not A LONG alone on selloff bars.\n")


def _phase_mask(panel: pd.DataFrame, phase: str) -> pd.Series:
    if phase == "entry":
        return panel["edge_fire_long"] | panel["edge_fire_short"]
    if phase == "hold":
        return panel["walk_live"] & panel["green"] & ~panel["walk_warning"]
    if phase == "exit":
        return (panel["ev_get_out"] & ~panel["ev_get_out"].shift(1, fill_value=False)) \
            | panel["walk_warn_fire"]
    return pd.Series(True, index=panel.index)


def profile_phase(panel: pd.DataFrame, phase: str, cols: list[str] | None = None):
    """Mean indicator values when a decision phase is active."""
    cols = cols or [c for c in PROBE_COLS if c in panel.columns]
    m = _phase_mask(panel, phase)
    sub = panel.loc[m, cols].dropna(how="all")
    if len(sub) < 50:
        print(f"\n  {phase.upper()}: only {len(sub)} bars — skipping profile")
        return
    mu = sub.mean()
    base = panel[cols].mean()
    print(f"\n  {phase.upper()} PHASE  (n={len(sub):,} bars)")
    print(f"  {'indicator':<22}{'at phase':>12}{'baseline':>12}{'delta':>10}")
    rows = []
    for c in cols:
        if not np.isfinite(mu.get(c, np.nan)):
            continue
        d = mu[c] - base[c]
        rows.append((abs(d), c, mu[c], base[c], d))
    rows.sort(reverse=True)
    for _, c, v, b, d in rows[:18]:
        print(f"  {c:<22}{v:>12.4f}{b:>12.4f}{d:>+10.4f}")


def correlation_report(panel: pd.DataFrame, phase: str = "all", top: int = 15):
    """Spearman correlation among probe columns, filtered to phase."""
    cols = [c for c in PROBE_COLS if c in panel.columns]
    if phase != "all":
        m = _phase_mask(panel, phase)
        sub = panel.loc[m, cols]
    else:
        sub = panel[cols]
    sub = sub.dropna(thresh=len(cols) // 2)
    if len(sub) < 200:
        print(f"\n  CORRELATION ({phase}): insufficient data ({len(sub)} rows)")
        return

    corr = sub.corr(method="spearman")
    print(f"\n  SPEARMAN CORRELATIONS — {phase.upper()}  (n={len(sub):,})")
    print(f"  Strongest pairs (|r| > 0.35):")

    pairs = []
    for i, a in enumerate(cols):
        for j, b in enumerate(cols):
            if j <= i:
                continue
            r = corr.loc[a, b]
            if np.isfinite(r) and abs(r) >= 0.35:
                pairs.append((abs(r), a, b, r))
    pairs.sort(reverse=True)
    if not pairs:
        print("    (none above 0.35 — indicators mostly independent at this phase)")
    for _, a, b, r in pairs[:top]:
        print(f"    {a:<20} × {b:<20}  r={r:+.3f}")

    # Decision-relevant edges
    if "edge_score" in corr.columns:
        print(f"\n  edge_score correlations (same phase):")
        es = corr["edge_score"].drop("edge_score").abs().sort_values(ascending=False)
        for c, r in es.head(8).items():
            sign = corr.loc["edge_score", c]
            print(f"    {c:<22} r={sign:+.3f}")


def cross_tab(panel: pd.DataFrame, row: str, col: str, value: str = "fwd_atr5"):
    """Pivot: mean forward move by two categorical/discrete columns."""
    if row not in panel.columns or col not in panel.columns:
        print(f"  cross-tab: unknown column {row} or {col}")
        return
    d = panel[[row, col, value]].dropna()
    if len(d) < 200:
        print(f"  cross-tab: insufficient data ({len(d)} rows)")
        return

    # Bin continuous columns for readability
    def _bin(s: pd.Series, name: str) -> pd.Series:
        if name in ("hmm_state", "mac_phase"):
            return s.round().astype(int).astype(str)
        if name == "edge_score":
            return pd.cut(s, [-9, DN_BAND, 0, UP_BAND, 9],
                          labels=["short", "neutral_lo", "neutral_hi", "long"])
        if s.dtype.kind in "iufc" and s.nunique() > 8:
            return pd.qcut(s, 5, duplicates="drop").astype(str)
        return s.astype(str)

    d = d.copy()
    d["_r"] = _bin(d[row], row)
    d["_c"] = _bin(d[col], col)
    pt = d.pivot_table(value, index="_r", columns="_c", aggfunc="mean")
    cnt = d.pivot_table(value, index="_r", columns="_c", aggfunc="count")

    print(f"\n  CROSS-TAB: {row} × {col}  →  mean {value} (ATR units, 5-bar fwd)")
    print(f"  cell counts in parentheses where n < 500 shown as ·")
    for ri in pt.index:
        parts = []
        for ci in pt.columns:
            v = pt.loc[ri, ci]
            n = int(cnt.loc[ri, ci]) if np.isfinite(cnt.loc[ri, ci]) else 0
            if not np.isfinite(v):
                parts.append(f"{'—':>8}")
            elif n < 500:
                parts.append(f"{v:>6.2f}·")
            else:
                parts.append(f"{v:>8.2f}")
        print(f"  {str(ri):<14} " + " ".join(f"{x:>8}" for x in parts))
    print(f"  columns: {list(pt.columns)}")


def entry_confluence(panel: pd.DataFrame):
    """Entry-specific: what agrees when EntryEdge fires vs vetoes."""
    print("\n" + "=" * 76)
    print("ENTRY — EntryEdge fires vs vetoes vs silent")
    print("=" * 76)

    buckets = [
        ("FIRE LONG", panel["edge_fire_long"]),
        ("FIRE SHORT", panel["edge_fire_short"]),
        ("VETOED", panel["edge_vetoed"] & ~panel["edge_vetoed"].shift(1, fill_value=False)),
        ("RAW LONG (vetoed ok)", panel["edge_score"] > UP_BAND),
        ("RAW SHORT (vetoed ok)", panel["edge_score"] < DN_BAND),
    ]
    keys = ["px_dist_vwap", "px_ema9_slope", "px_ema20_slope", "vol_bb_pos",
            "mac_hist", "hmm_state", "flow_delta_frac", "dualvol_bar", "fwd_atr5"]
    keys = [k for k in keys if k in panel.columns]

    print(f"\n  {'bucket':<22}", end="")
    for k in keys:
        print(f"{k[:12]:>12}", end="")
    print()
    for name, m in buckets:
        g = panel.loc[m, keys]
        if len(g) < 20:
            continue
        print(f"  {name:<22}", end="")
        for k in keys:
            v = g[k].mean()
            print(f"{v:>12.3f}" if np.isfinite(v) else f"{'—':>12}", end="")
        print(f"  n={len(g):,}")

    # EMA parallel × VWAP side at entry fires
    fires = panel["edge_fire_long"] | panel["edge_fire_short"]
    if fires.sum() >= 50:
        sub = panel.loc[fires]
        par_vwap = sub.groupby(["ema_parallel", "above_vwap"])["fwd_atr5"].agg(["mean", "count"])
        print(f"\n  Entry fires by EMA-parallel × VWAP side → 5-bar fwd ATR:")
        print(par_vwap.to_string())


def hold_confluence(panel: pd.DataFrame):
    """Hold-specific: ExitValue GREEN vs RED within same walk; indicator separation."""
    print("\n" + "=" * 76)
    print("HOLD — ExitValue GREEN vs RED (same EMA9 walk state)")
    print("=" * 76)
    live = panel["walk_live"]
    g = panel["green"] & live
    r = live & ~panel["green"] & panel["live"]
    keys = ["px_dist_vwap", "vol_bb_pos", "mac_hist", "mac_hist_decay",
            "hmm_conf", "hmm_dwell", "flow_delta_frac", "dualvol_bar",
            "walk_dep", "walk_dd", "ev_age"]
    keys = [k for k in keys if k in panel.columns]
    print(f"\n  {'indicator':<22}{'GREEN':>12}{'RED':>12}{'delta':>10}")
    for k in keys:
        gv, rv = panel.loc[g, k].mean(), panel.loc[r, k].mean()
        if np.isfinite(gv) and np.isfinite(rv):
            print(f"  {k:<22}{gv:>12.4f}{rv:>12.4f}{gv - rv:>+10.4f}")
    print(f"\n  n GREEN={g.sum():,}  RED={r.sum():,}")

    # Departure warning vs continuing walk
    warn = panel["walk_warn_fire"]
    cont = panel["walk_live"] & ~panel["walk_warning"]
    if warn.sum() >= 30 and cont.sum() >= 500:
        print(f"\n  Departure WARNING vs continuing walk:")
        print(f"  {'indicator':<22}{'WARN':>12}{'CONT':>12}{'delta':>10}")
        for k in keys[:8]:
            wv, cv = panel.loc[warn, k].mean(), panel.loc[cont, k].mean()
            if np.isfinite(wv) and np.isfinite(cv):
                print(f"  {k:<22}{wv:>12.4f}{cv:>12.4f}{wv - cv:>+10.4f}")


def exit_confluence(panel: pd.DataFrame):
    """Exit-specific: ExitValue OUT and walk warnings — what indicators show."""
    print("\n" + "=" * 76)
    print("EXIT — ExitValue OUT and walk departure warnings")
    print("=" * 76)
    out_fire = panel["ev_get_out"] & ~panel["ev_get_out"].shift(1, fill_value=False)
    warn_fire = panel["walk_warn_fire"]
    keys = ["px_dist_vwap", "vol_bb_pos", "mac_hist", "hmm_state",
            "flow_delta_frac", "walk_dd", "ev_age", "usd_left"]
    keys = [k for k in keys if k in panel.columns]

    for name, m in [("ExitValue OUT", out_fire), ("Walk DEPARTURE", warn_fire)]:
        if m.sum() < 20:
            continue
        print(f"\n  {name}  (n={m.sum():,})")
        sub = panel.loc[m, keys].mean()
        base = panel.loc[panel["walk_live"], keys].mean()
        for k in keys:
            if np.isfinite(sub[k]):
                print(f"    {k:<22} at exit {sub[k]:+.4f}  vs in-walk {base[k]:+.4f}")


def independence_report(panel: pd.DataFrame):
    """How many independent observations a typical 'everything agrees' stack is."""
    agreeing = ["px_dist_ema9", "vol_bb_pos", "cdl_close_pos",
                "px_ema20_slope", "mac_macd", "flow_delta_frac"]
    present = [c for c in agreeing if c in panel.columns]
    n, groups = independent_count(present)
    print("\n" + "=" * 76)
    print("INDEPENDENCE — when EMA + BB + MACD + flow all 'agree'")
    print("=" * 76)
    print(f"  {len(present)} named indicators → {n} independent observation groups")
    for g, fs in groups.items():
        print(f"    {g:<18} {', '.join(fs)}")
    print("\n  Treating each line as a separate confirmation overstates consensus.")


# label → (definition, point) for compact output
_COMPACT_LEGEND = {
    "edge_score": (
        "EntryEdge 8-term logistic (+6bps/trade on 97k events)",
        "Confirm entry only when score > 0.07 — not a standalone trigger",
    ),
    "bb_pos": (
        "Bollinger position: 0=center, -1=lower band",
        "Long fires avg -0.21: buy dips in band, not extensions",
    ),
    "ema_parallel": (
        "EMA9 and EMA20 slopes same sign",
        "Required for A-grade entry; crossed EMAs → skip",
    ),
    "vwap_side": (
        "Price above (+) or below (-) session VWAP",
        "Below VWAP + parallel = +0.046 ATR; above VWAP cuts edge to +0.013",
    ),
    "entry_grade_A": (
        "parallel=YES, below VWAP, edge long (reversion)",
        "All bars +0.015 ATR fwd n=33k — not trend-short",
    ),
    "entry_short_A": (
        "parallel=YES, above VWAP, edge short (symmetric -0.07)",
        "Short fwd +0.006 ATR n=29k — weak but real",
    ),
    "entry_short_B": (
        "parallel=YES, below VWAP, edge short (symmetric -0.07)",
        "Short fwd -0.013 ATR — fighting reversion, avoid",
    ),
    "entry_trend_short": (
        "parallel down + below VWAP, no edge required",
        "Short fwd -0.012 ATR — selloff continuation loses on 5-bar",
    ),
    "entry_conflict": (
        "long A fires while par down + below VWAP (selloff)",
        "Show SPLIT not A LONG — edge long +0.016, short -0.016",
    ),
    "dn_band": (
        "Pine dnBand=-0.97 vs symmetric -0.07",
        "65 vs 70k short fires — fix confluence.pine to -0.07",
    ),
    "walk_age": (
        "Bars since EMA9 walk started",
        "GREEN avg 4.3 bars; RED avg 12.8 — age drives hold/exit",
    ),
    "pullback_dd": (
        "Drawdown from walk extreme in ATR units",
        "Hold while dd < 0.30; exit pressure when dd > 0.60",
    ),
    "usd_left": (
        "ExitValue: median ATR remaining × shares",
        "Exit when below $25; OUT bars avg $17",
    ),
    "walk_dep": (
        "WalkState departure conditions stacked (0-5)",
        "Scale out at 3/5; not a reversal signal",
    ),
    "flow_delta_frac": (
        "Per-bar quote-rule delta/volume (DualVol bar proxy)",
        "Does NOT separate GREEN vs RED hold (|Δ| < 0.01)",
    ),
    "indep_groups": (
        "Independent indicator groups after correlation collapse",
        "EMA+BB+close = 1 vote, not 3",
    ),
}


def _row(label, reading, define, point):
    print(f"  {label:<16} {reading:<14} {define}")
    print(f"  {'':16} {'':14} → {point}")


def compact_report(panel: pd.DataFrame, symbol: str, n_bars: int):
    """Labeled numeric summary: every metric has definition + point."""
    grades = entry_grades(panel)
    panel = panel.join(grades)
    sym_short = (panel["edge_score"] < SYM_DN_BAND).sum()
    g = panel["green"] & panel["walk_live"]
    r = panel["walk_live"] & ~panel["green"] & panel["live"]
    out = panel["ev_get_out"] & ~panel["ev_get_out"].shift(1, fill_value=False)

    print(f"\n{symbol}  {n_bars:,} bars")
    print("Columns: LABEL | READING | WHAT IT IS")
    print("         → POINT (action)\n")

    # ── ENTRY LONG ──
    print("── ENTRY LONG (reversion) ─────────────────────────────────────────")
    fl = panel.loc[panel["grade_go_long_sym"]]
    if len(fl):
        _row("bb_pos", f"{fl['vol_bb_pos'].mean():+.3f}",
             _COMPACT_LEGEND["bb_pos"][0], _COMPACT_LEGEND["bb_pos"][1])
        _row("vwap_side", f"{fl['px_dist_vwap'].mean():+.3f} dist",
             _COMPACT_LEGEND["vwap_side"][0], _COMPACT_LEGEND["vwap_side"][1])

    for col, label, leg in [
        ("grade_long_a", "long_A", "entry_grade_A"),
        ("grade_long_b", "long_B", "vwap_side"),
    ]:
        c = panel.loc[panel[col]]
        if len(c) < 100:
            continue
        defn, pt = _COMPACT_LEGEND.get(leg, (col, ""))
        if leg == "vwap_side":
            pt = "Parallel OK but above VWAP — +0.013 ATR"
        _row(label, f"fwd {c['fwd_atr5'].mean():+.3f} ATR  n={len(c):,}", defn, pt)

    # ── ENTRY SHORT ──
    print("\n── ENTRY SHORT (symmetric ±0.07) ──────────────────────────────────")
    _row("sym_short_fires", f"{sym_short:,} bars",
         _COMPACT_LEGEND["dn_band"][0], _COMPACT_LEGEND["dn_band"][1])
    for col, label, leg in [
        ("grade_short_a", "short_A", "entry_short_A"),
        ("grade_short_b", "short_B", "entry_short_B"),
        ("grade_trend_short", "trend_dn", "entry_trend_short"),
        ("grade_conflict", "CONFLICT", "entry_conflict"),
    ]:
        c = panel.loc[panel[col]]
        if len(c) < 100:
            continue
        fwd = c["fwd_atr5"].mean()
        defn, pt = _COMPACT_LEGEND[leg]
        if col.startswith("grade_short"):
            reading = f"short {-fwd:+.3f} ATR  n={len(c):,}"
        elif col == "grade_conflict":
            reading = f"long {fwd:+.3f} / short {-fwd:+.3f}  n={len(c):,}"
        else:
            reading = f"short {-fwd:+.3f} ATR  n={len(c):,}"
        _row(label, reading, defn, pt)

    print(f"\n  ENTRY POINT: long = reversion (edge>0.07 + par + below VWAP).")
    print(f"               short = symmetric edge<-0.07 + par + above VWAP.")
    print(f"               selloff A-long bars → label SPLIT, not blind A LONG.\n")

    # ── HOLD ──
    print("── HOLD ───────────────────────────────────────────────────────────")
    for k, key in [("ev_age", "walk_age"), ("walk_dd", "pullback_dd"),
                   ("walk_dep", "walk_dep"), ("flow_delta_frac", "flow_delta_frac")]:
        if k not in panel.columns:
            continue
        gv, rv = panel.loc[g, k].mean(), panel.loc[r, k].mean()
        defn, _ = _COMPACT_LEGEND.get(key, (k, ""))
        pt = f"GREEN {gv:.2f} vs RED {rv:.2f}" + (
            " — primary hold signal" if key in ("walk_age", "pullback_dd") else
            " — not actionable" if key == "flow_delta_frac" else "")
        _row(k, f"Δ {gv - rv:+.2f}", defn, pt)

    print(f"\n  HOLD POINT: watch age + pullback + $left.")
    print(f"              Ignore MACD/HMM/DualVol for hold vs exit.\n")

    # ── EXIT ──
    print("── EXIT ───────────────────────────────────────────────────────────")
    for name, m in [("EV_OUT", out), ("WALK_WARN", panel["walk_warn_fire"])]:
        s = panel.loc[m]
        if len(s) < 1:
            continue
        _row(name, f"n={len(s):,}  dd={s['walk_dd'].mean():.2f}  "
             f"age={s['ev_age'].mean():.1f}  ${s['usd_left'].mean():.0f}",
             "ExitValue OUT or walk dep≥3/5",
             "Exit spent moves — avg age 8.5 dd 0.71 $17")

    print(f"\n  EXIT POINT: $left<$25 OR dep≥3/5 OR age>8 with dd>0.6.\n")

    # ── INDEP ──
    n_ind, groups = independent_count(
        [c for c in ("px_dist_ema9", "vol_bb_pos", "cdl_close_pos",
                     "px_ema20_slope", "mac_macd", "flow_delta_frac")
         if c in panel.columns])
    _row("indep_groups", f"{n_ind} of 6",
         _COMPACT_LEGEND["indep_groups"][0], _COMPACT_LEGEND["indep_groups"][1])
    for gn, fs in groups.items():
        print(f"    {gn}: {', '.join(fs)}")

    print("\n  PINE   confluence.pine  (project root)")
    print("  DOC    docs/confluence-findings.md")


def session_barlog(panel: pd.DataFrame, date: str, start: str = "09:30",
                   end: str = "16:00", symbol: str = PRIMARY):
    """Bar-by-bar probe readout for one session — compare to TV replay."""
    grades = entry_grades(panel)
    panel = panel.join(grades)
    d0 = pd.Timestamp(date, tz="UTC")
    t0 = pd.Timestamp(f"{date} {start}", tz="UTC")
    t1 = pd.Timestamp(f"{date} {end}", tz="UTC")
    sub = panel.loc[(panel.index >= t0) & (panel.index <= t1)]
    if len(sub) < 5:
        print(f"No bars for {symbol} {date} {start}-{end} (got {len(sub)})")
        return

    def _cells(r) -> str:
        parts = []
        for col, name in [
            ("grade_long_a", "long_A"), ("grade_long_b", "long_B"),
            ("grade_short_a", "short_A"), ("grade_short_b", "short_B"),
        ]:
            if r.get(col, False):
                parts.append(name)
        if r.get("grade_long_a", False) and r.get("grade_trend_short", False):
            if "CONFLICT" not in parts:
                parts.append("CONFLICT")
        sb = r.get("grade_short_b", False) and r.get("grade_trend_short", False)
        if sb and "short_dn" not in parts:
            parts.append("short_dn")
        return " ".join(parts) if parts else "none"

    print(f"\n{symbol}  BAR LOG  {date}  {start}-{end}  n={len(sub)}")
    print(f"{'time':<8} {'regime':<5} {'edge':>6} {'cells':<28} {'walk':<12} {'ev':<8} {'fwd5':>6}")
    for ts, r in sub.iterrows():
        par = r.get("ema_parallel", 0) == 1
        av = r.get("above_vwap", 0) == 1
        s9 = r.get("px_ema9_slope", 0)
        s20 = r.get("px_ema20_slope", 0)
        dn = par and s9 < 0 and s20 < 0 and not av
        up = par and s9 > 0 and s20 > 0 and av
        regime = "DOWN" if dn else "UP" if up else "MIX"
        live = r.get("walk_live", False)
        wdir = "UP" if live and r.get("walk_dir", 0) > 0 else "DN" if live else "flat"
        ev = "OUT" if r.get("ev_get_out", False) else "GRN" if r.get("green", False) else "RED" if live else "idle"
        fwd = r.get("fwd_atr5", float("nan"))
        print(f"{ts.strftime('%H:%M'):<8} {regime:<5} {r.get('edge_score', float('nan')):>6.2f} "
              f"{_cells(r):<28} {wdir:<12} {ev:<8} {fwd:>+6.3f}")


def main():
    ap = argparse.ArgumentParser(description="Cross-indicator confluence probe")
    ap.add_argument("--symbol", default=PRIMARY)
    ap.add_argument("--barlog", action="store_true",
                    help="bar-by-bar session log (use with --date)")
    ap.add_argument("--date", default=None, help="session date YYYY-MM-DD")
    ap.add_argument("--start", default="09:30", help="session start HH:MM")
    ap.add_argument("--end", default="16:00", help="session end HH:MM")
    ap.add_argument("--phase", default="all",
                    choices=["all", "entry", "hold", "exit"])
    ap.add_argument("--compact", action="store_true",
                    help="one-screen numeric tables only")
    ap.add_argument("--calibrate", action="store_true",
                    help="edge score distribution + symmetric band counts")
    ap.add_argument("--short", action="store_true",
                    help="short-side cell probe (mirror + trend + conflict)")
    ap.add_argument("--matrix", action="store_true",
                    help="print correlation matrix for --phase")
    ap.add_argument("--cross", nargs=2, metavar=("ROW", "COL"),
                    help="cross-tab two columns vs fwd_atr5")
    ap.add_argument("--top", type=int, default=15)
    a = ap.parse_args()

    bars = qio.load_symbol(BARS_DIR, a.symbol).sort_index()
    bars = bars[~bars.index.duplicated(keep="last")]
    print(f"{len(bars):,} bars of {a.symbol}")

    panel = build_panel(bars)

    if a.barlog:
        if not a.date:
            print("--barlog requires --date YYYY-MM-DD")
            return
        session_barlog(panel, a.date, a.start, a.end, a.symbol)
        return

    if a.calibrate:
        band_calibration(panel, a.symbol)
    if a.short:
        short_entry_probe(panel)
        if not a.compact and not a.matrix and a.phase == "all" and not a.cross:
            return
    if a.compact:
        compact_report(panel, a.symbol, len(bars))
        return
    if a.calibrate and not a.short:
        return

    entry_confluence(panel)
    short_entry_probe(panel)
    hold_confluence(panel)
    exit_confluence(panel)
    independence_report(panel)

    if a.phase != "all" or a.matrix:
        profile_phase(panel, a.phase if a.phase != "all" else "hold")
        correlation_report(panel, a.phase if a.matrix else "all", top=a.top)

    if a.matrix:
        for ph in ("entry", "hold", "exit"):
            correlation_report(panel, ph, top=a.top)

    if a.cross:
        cross_tab(panel, a.cross[0], a.cross[1])

    # Default high-value cross-tabs
    if not a.cross:
        cross_tab(panel, "hmm_state", "edge_score")
        cross_tab(panel, "above_vwap", "mac_phase")


if __name__ == "__main__":
    main()
