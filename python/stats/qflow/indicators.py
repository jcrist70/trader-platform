"""indicators_v1 -- every causal indicator at ENTRY and at EXIT, correlated with
outcomes, plus redundancy among indicators.

    python -m qflow.indicators --symbol RGTI

Times from reports/episode_bands_<SYM>.csv. At time t (click or flatten), side s:
BAR indicators use the last 1-min bar CLOSED before t (session-reset, no
lookahead); PRINT indicators use prints strictly before t. Signed so + = your side.
Outcomes: win, dollars_per_share_c, entry60_c (mid 60 s after first fill).
Stats: Spearman rho, session-bootstrap 95% CI (500 draws, vectorised), BH q
over ALL tests, rho in each half. PASS = q<0.10, CI excludes 0, same sign both
halves, |rho|>=0.10. Redundancy: for each passing indicator, its most
correlated other indicators (so one finding is not counted as many).
"""
import argparse
import numpy as np
import pandas as pd
from scipy.stats import rankdata
from . import io as qio
from .config import BARS_DIR
from .intrabar import RAW_DIR
from .session import in_rth, to_exchange
from .transition import bh

NS = 1_000_000_000


def bar_indicators(sym):
    b = qio.load_symbol(BARS_DIR, sym)
    b = b[in_rth(b.index - pd.Timedelta(minutes=1))].sort_index()
    b["date"] = pd.Index(to_exchange(b.index).date).astype(str)
    out = []
    for _, g in b.groupby("date"):
        c, h, l, o, v = g.close, g.high, g.low, g.open, g.volume.astype(float)
        pc = c.shift()
        tr = pd.concat([h - l, (h - pc).abs(), (l - pc).abs()], axis=1).max(axis=1)
        atr = tr.rolling(14).mean()
        f = pd.DataFrame(index=g.index)
        d = c.diff(); up, dn = d.clip(lower=0).rolling(14).mean(), (-d.clip(upper=0)).rolling(14).mean()
        f["rsi14"] = 100 - 100 / (1 + up / dn.replace(0, np.nan))
        ll, hh = l.rolling(14).min(), h.rolling(14).max()
        f["stoch14"] = 100 * (c - ll) / (hh - ll).replace(0, np.nan)
        tp = (h + l + c) / 3
        f["cci20"] = (tp - tp.rolling(20).mean()) / (0.015 * tp.rolling(20).std())
        e12, e26 = c.ewm(span=12, adjust=False).mean(), c.ewm(span=26, adjust=False).mean()
        macd = e12 - e26; sig = macd.ewm(span=9, adjust=False).mean()
        f["macd_hist_atr"] = (macd - sig) / atr
        f["macd_hist_slope_atr"] = (macd - sig).diff(3) / atr
        f["roc5_atr"] = c.diff(5) / atr; f["roc10_atr"] = c.diff(10) / atr
        pdm = (h.diff()).where((h.diff() > -l.diff()) & (h.diff() > 0), 0.0)
        ndm = (-l.diff()).where((-l.diff() > h.diff()) & (-l.diff() > 0), 0.0)
        pdi = 100 * pdm.rolling(14).mean() / atr; ndi = 100 * ndm.rolling(14).mean() / atr
        dx = 100 * (pdi - ndi).abs() / (pdi + ndi).replace(0, np.nan)
        f["adx14_u"] = dx.rolling(14).mean(); f["di_diff"] = pdi - ndi
        f["atr14_c_u"] = 100 * atr
        f["atr5_20_u"] = tr.rolling(5).mean() / tr.rolling(20).mean()
        m20, s20 = c.rolling(20).mean(), c.rolling(20).std()
        f["bb_width_atr_u"] = 4 * s20 / atr
        f["bb_pctb"] = (c - (m20 - 2 * s20)) / (4 * s20).replace(0, np.nan) - 0.5
        e20 = c.ewm(span=20, adjust=False).mean(); e9 = c.ewm(span=9, adjust=False).mean(); e50 = c.ewm(span=50, adjust=False).mean()
        f["keltner_pos"] = (c - e20) / (1.5 * atr)
        for n_, e in (("ema9", e9), ("ema20", e20), ("ema50", e50)):
            f[f"{n_}_dist_atr"] = (c - e) / atr; f[f"{n_}_slope_atr"] = e.diff(3) / atr
        vw = (c * v).cumsum() / v.cumsum().replace(0, np.nan)
        f["vwap_dist_atr"] = (c - vw) / atr
        f["vol_z20_u"] = (v - v.rolling(20).mean()) / v.rolling(20).std()
        obv = (np.sign(d).fillna(0) * v).cumsum()
        f["obv_slope10"] = obv.diff(10) / v.rolling(10).sum().replace(0, np.nan)
        mf = tp * v; pos = mf.where(tp.diff() > 0, 0).rolling(14).sum(); neg = mf.where(tp.diff() < 0, 0).rolling(14).sum()
        f["mfi14"] = 100 - 100 / (1 + pos / neg.replace(0, np.nan))
        dh, dl = h.rolling(20).max(), l.rolling(20).min()
        f["donchian_pos"] = (c - dl) / (dh - dl).replace(0, np.nan) - 0.5
        rng = (h - l).replace(0, np.nan)
        f["body_frac"] = (c - o) / rng
        f["upper_wick_frac_u"] = (h - np.maximum(c, o)) / rng; f["lower_wick_frac_u"] = (np.minimum(c, o) - l) / rng
        sgn = np.sign(c - o)
        f["run_bars"] = sgn.groupby((sgn != sgn.shift()).cumsum()).cumcount().add(1) * sgn
        f["inside_bar_u"] = ((h <= h.shift()) & (l >= l.shift())).astype(float)
        f["range_atr_u"] = (h - l) / atr
        hac = (o + h + l + c) / 4; hao = ((o + c) / 2).shift()
        f["ha_dir"] = np.sign(hac - hao)
        f["touch_up10"] = (h >= m20 + 2 * s20).astype(float).rolling(10).sum()
        f["touch_dn10"] = (l <= m20 - 2 * s20).astype(float).rolling(10).sum()
        f["minute_u"] = np.arange(1, len(g) + 1)
        out.append(f.assign(date=g.date, stamp=g.index.as_unit("ns").asi8))
    return pd.concat(out)


SIGNED_FROM_50 = {"rsi14", "stoch14", "mfi14"}


def bar_row(B, t, s):
    k = np.searchsorted(B.stamp.to_numpy(), t, side="right") - 1
    if k < 0:
        return {}
    r = B.iloc[k]; out = {}
    for c in B.columns:
        if c in ("date", "stamp"):
            continue
        v = r[c]
        if c in ("touch_up10", "touch_dn10"):
            continue
        if c.endswith("_u"):
            out["B_" + c] = v
        elif c in SIGNED_FROM_50:
            out["B_" + c] = s * (v - 50)
        else:
            out["B_" + c] = s * v
    out["B_touch_fav10_u"] = r.touch_up10 if s > 0 else r.touch_dn10
    out["B_touch_against10_u"] = r.touch_dn10 if s > 0 else r.touch_up10
    return out


def print_row(t_, mid, px, spr, sz, ssz, t, s):
    j = np.searchsorted(t_, t, side="left") - 1
    if j < 0:
        return {}
    def i(x): return np.searchsorted(t_, x, side="left")
    def m(x):
        jj = i(x) - 1
        return mid[jj] if jj >= 0 else np.nan
    o = {}
    for w in (5, 15, 30, 60):
        o[f"P_mom{w}_c"] = 100 * s * (mid[j] - m(t - w * NS))
    i0 = i(t)
    for w in (5, 15, 60):
        iw = i(t - w * NS); vol = sz[i0] - sz[iw]
        o[f"P_imb{w}"] = s * (ssz[i0] - ssz[iw]) / vol if vol > 0 else 0.0
    i5, i65, i60 = i(t - 5 * NS), i(t - 65 * NS), i(t - 60 * NS)
    o["P_burst_u"] = (i0 - i5) / 5 / ((i5 - i65) / 60) if i5 > i65 else np.nan
    seg = mid[i60:i0]
    o["P_range60_c_u"] = 100 * (seg.max() - seg.min()) if len(seg) else 0.0
    o["P_pos60"] = s * ((mid[j] - seg.min()) / (seg.max() - seg.min()) - 0.5) if len(seg) and seg.max() > seg.min() else 0.0
    o["P_rv60_c_u"] = 100 * np.std(np.diff(seg)) * np.sqrt(len(seg)) if len(seg) > 2 else 0.0
    o["P_prints60_u"] = i0 - i60
    o["P_avg_size60_u"] = (sz[i0] - sz[i60]) / max(i0 - i60, 1)
    dd = np.sign(np.diff(mid[i(t - 30 * NS):i0])); dd = dd[dd != 0]
    o["P_flips30_u"] = float((dd[1:] != dd[:-1]).sum()) if len(dd) > 1 else 0.0
    o["P_px_vs_mid_sp"] = s * (px[j] - mid[j]) / spr[j] if spr[j] > 0 else 0.0
    o["P_spread_c_u"] = 100 * spr[j]
    ch = np.flatnonzero(np.diff(mid[:j + 1]) != 0)
    o["P_sec_since_mid_chg_u"] = (t - t_[ch[-1] + 1]) / NS if len(ch) else np.nan
    o["P_sec_since_print_u"] = (t - t_[j]) / NS
    o["P_sec_in_min_u"] = (t // NS) % 60
    return o


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("--symbol", default="RGTI"); a = ap.parse_args()
    E = pd.read_csv(f"reports/episode_bands_{a.symbol}.csv")
    B = bar_indicators(a.symbol)
    have = {p.name.split(".")[0] for p in (RAW_DIR / a.symbol).glob("*")}
    rows = []
    for d, g in E.groupby("date"):
        if d not in have:
            continue
        raw = qio.read_df(RAW_DIR / a.symbol / d).sort_index(); raw = raw[in_rth(raw.index)]
        t_ = raw.index.as_unit("ns").asi8.astype(np.int64); mid = raw.mid.to_numpy(float)
        px, spr = raw.price.to_numpy(float), raw.spread.to_numpy(float)
        sz = np.r_[0, np.cumsum(raw["size"].to_numpy(float))]; ssz = np.r_[0, np.cumsum(raw.signed_size.to_numpy(float))]
        Bd = B[B.date == d]
        for _, e in g.iterrows():
            s = 1 if e.side == "long" else -1
            t0 = pd.Timestamp(f"{d} {e.start_et}", tz="America/New_York").as_unit("ns").value
            t1 = t0 + int(round(e.minutes * 60 * NS))
            j60 = np.searchsorted(t_, t0 + 60 * NS, side="left") - 1
            r = {"date": d, "win": float(e["realized_$"] > 0), "dollars_per_share_c": 100 * e["realized_$"] / e.max_qty,
                 "entry60_c": 100 * s * (mid[j60] - e.first_fill)}
            for tag, t in (("ENTRY", t0), ("EXIT", t1)):
                for k_, v in {**bar_row(Bd, t, s), **print_row(t_, mid, px, spr, sz, ssz, t, s)}.items():
                    r[f"{tag}:{k_}"] = v
            rows.append(r)
    D = pd.DataFrame(rows)
    feats = [c for c in D.columns if ":" in c and D[c].notna().sum() > min(100, 0.5 * len(D)) and D[c].nunique() >= min(3, len(D))]
    outs = ["win", "dollars_per_share_c", "entry60_c"]
    dates = np.array(sorted(D.date.unique())); H1 = D.date.isin(dates[: len(dates) // 2]).to_numpy()
    F = D[feats].to_numpy(float); Y = D[outs].to_numpy(float)
    def rho_matrix(Fm, Ym):
        Rf = np.column_stack([rankdata(np.nan_to_num(col, nan=np.nanmedian(col))) for col in Fm.T])
        Ry = np.column_stack([rankdata(col) for col in Ym.T])
        Rf = (Rf - Rf.mean(0)) / Rf.std(0); Ry = (Ry - Ry.mean(0)) / Ry.std(0)
        return (Rf.T @ Ry) / len(Rf)
    rho = rho_matrix(F, Y); r1 = rho_matrix(F[H1], Y[H1]); r2 = rho_matrix(F[~H1], Y[~H1])
    rng = np.random.default_rng(20260917); idx = {d: np.flatnonzero(D.date.to_numpy() == d) for d in dates}
    bs = []
    for _ in range(500):
        p = np.concatenate([idx[d] for d in rng.choice(dates, len(dates))])
        with np.errstate(invalid="ignore"):
            bs.append(rho_matrix(F[p], Y[p]))
    bs = np.array(bs)
    lo, hi = np.nanpercentile(bs, 2.5, axis=0), np.nanpercentile(bs, 97.5, axis=0)
    pb = 2 * np.minimum((bs <= 0).mean(0), (bs >= 0).mean(0)); pb = np.maximum(pb, 1 / 500)
    T = pd.DataFrame([{"indicator": f, "when": f.split(":")[0], "outcome": o, "rho": rho[i, k], "ci_lo": lo[i, k], "ci_hi": hi[i, k],
                       "p": pb[i, k], "rho_H1": r1[i, k], "rho_H2": r2[i, k]} for i, f in enumerate(feats) for k, o in enumerate(outs)])
    T["q"] = bh(T.p.to_numpy()); T["replicates"] = np.sign(T.rho_H1) == np.sign(T.rho_H2)
    T["PASS"] = (T.q < 0.10) & ((T.ci_lo > 0) | (T.ci_hi < 0)) & T.replicates & (T.rho.abs() >= 0.10)
    pd.set_option("display.width", 220); fm = lambda v: f"{v:.3f}"
    print(f"== {a.symbol}: {len(D)} episodes, {len(feats)} indicators (entry + exit), {len(T)} tests; BH q over all ==")
    for w in ("ENTRY", "EXIT"):
        P = T[(T.when == w) & T.PASS].sort_values("rho", key=abs, ascending=False)
        print(f"\n-- PASSING at {w} ({len(P)}) --")
        print(P.drop(columns=["when", "PASS"]).to_string(index=False, float_format=fm) if len(P) else "  none")
    C = pd.DataFrame(F, columns=feats).rank().corr()
    print("\n-- REDUNDANCY: for each passing indicator, its 3 most correlated other indicators (Spearman) --")
    for f in T[T.PASS].indicator.unique():
        top = C[f].drop(f).abs().sort_values(ascending=False).head(3)
        print(f"  {f:38s} " + "  ".join(f"{k} {C.loc[f, k]:+.2f}" for k in top.index))
    T.to_csv(f"reports/indicators_{a.symbol}.csv", index=False)
    C.to_csv(f"reports/indicator_corr_{a.symbol}.csv")
    print(f"\n  full table: reports/indicators_{a.symbol}.csv; indicator correlation matrix: reports/indicator_corr_{a.symbol}.csv")


if __name__ == "__main__":
    main()
