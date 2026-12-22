"""
transition2.py (transition2_v1) -- two tests on raw prints.

    python -m qflow.transition2 open --symbols RGTI
    python -m qflow.transition2 grid --symbols RGTI

OPEN  "the first N seconds of a minute predicting that minute's close and the
      next candle".
      Minute M covers [T0, T0+60). For N in 5,10,15,20,30,45 the decision
      point is a = T0+N. Features use ONLY prints in [T0, a) plus the mid of
      the last print before T0 (the reference). Targets:
        rest     mid(close of M)      - mid(a)      remainder of this minute
        next     mid(close of M+1)    - mid(close of M)   the next candle
        rest+next mid(close of M+1)   - mid(a)
        rest_px  trade close of M     - last trade price before a
      "close of M" = last print before T0+60, the same print that closes the
      1-minute bar. The whole-minute change close(M) - open(M) is NOT tested:
      it contains the first N seconds, so any correlation with them is
      arithmetic, not prediction.
      Controls ("prior"): what was known at T0 -- mid change, signed-volume
      imbalance and print count over [T0-60, T0), spread at T0. resid rows
      measure what the first N seconds add beyond the previous minute.

GRID  "a rolling 5-second grid". Decision points every 5 s from 09:31:00 to
      15:59:00. Features: trailing 5/15/30/60 s windows ending strictly before
      the point, last-print position vs its quote, seconds since last print.
      Targets: next 5/15/30/60 s mid change. Adds a breakdown by the point's
      second within the minute (:00, :05, ... :55).

Mid = NBBO mid attached to each print (quote changes without a print are not
observed). Every feature uses prints strictly before the decision point
(searchsorted side='left'). Statistics come from transition.py's engine,
validated on null and planted data; see CLAIMS.md 3.4.
"""
from __future__ import annotations

import argparse
import time

import numpy as np
import pandas as pd

from . import io as qio
from .config import REPORTS
from .intrabar import RAW_DIR
from .session import in_rth, session_minutes
from .transition import (bh, ic_engine, oos_report, paired_test, residualize,
                         walk_forward)

NS = 1_000_000_000
OPEN_N = (5, 10, 15, 20, 30, 45)
GRID_WINDOWS = (5, 15, 30, 60)
GRID_H = (5, 15, 30, 60)


# ----------------------------------------------------------------------------
# print arrays and vectorised window features
# ----------------------------------------------------------------------------
class Prints:
    def __init__(self, raw: pd.DataFrame):
        self.t = raw.index.as_unit("ns").asi8.astype(np.int64)
        self.px = raw["price"].to_numpy(float)
        self.mid = raw["mid"].to_numpy(float)
        self.spr = raw["spread"].to_numpy(float)
        sz = raw["size"].to_numpy(float)
        ssz = raw["signed_size"].to_numpy(float)
        n = len(self.t)
        self.n = n
        self.csz = np.r_[0.0, np.cumsum(sz)]
        self.cssz = np.r_[0.0, np.cumsum(ssz)]
        sgn = np.sign(np.diff(self.px))
        nzk = np.flatnonzero(sgn != 0)
        flip = np.zeros(n)
        if len(nzk) > 1:
            chg = nzk[1:][sgn[nzk[1:]] != sgn[nzk[:-1]]]
            flip[chg + 1] = 1.0
        self.cflip = np.r_[0.0, np.cumsum(flip)]
        self.mchg = np.flatnonzero(np.r_[False, np.diff(self.mid) != 0])

    def last_before(self, x):
        """index of the last print strictly before x (-1 if none)"""
        return np.searchsorted(self.t, x, side="left") - 1

    def at(self, arr, j):
        out = np.full(len(j), np.nan)
        ok = j >= 0
        out[ok] = arr[j[ok]]
        return out

    def span(self, a, b, extremes=False):
        """features of prints in [a, b) for arrays of a, b (ns).
        extremes=True requires NON-OVERLAPPING, sorted windows (reduceat)."""
        ia = np.searchsorted(self.t, a, side="left")
        ib = np.searchsorted(self.t, b, side="left")
        vol = self.csz[ib] - self.csz[ia]
        imb = np.where(vol > 0, (self.cssz[ib] - self.cssz[ia])
                       / np.where(vol > 0, vol, 1), 0.0)
        cnt = ib - ia
        flips = self.cflip[ib] - self.cflip[ia]
        hi = np.full(len(a), np.nan)
        lo = np.full(len(a), np.nan)
        ne = cnt > 0
        if extremes and ne.any():
            if np.any(np.diff(np.column_stack([ia[ne], ib[ne]]).ravel()) < 0):
                raise ValueError("extremes need non-overlapping sorted windows")
            idx = np.column_stack([ia[ne], ib[ne]]).ravel()
            last = idx[-1] == self.n
            pxp = np.r_[self.px, np.nan] if last else self.px
            hi[ne] = np.maximum.reduceat(pxp, idx)[::2]
            lo[ne] = np.minimum.reduceat(pxp, idx)[::2]
        return imb, np.log1p(cnt), flips, hi, lo, cnt


def trailing_features(P: Prints, a: np.ndarray) -> pd.DataFrame:
    """Same definitions as transition.tick_features_day, vectorised."""
    j = P.last_before(a)
    f = {}
    for w in GRID_WINDOWS:
        jw = P.last_before(a - w * NS)
        f[f"dmid_{w}s_c"] = np.where(jw >= 0, 100 * (P.at(P.mid, j) - P.at(P.mid, jw)), np.nan)
        f[f"dpx_{w}s_c"] = np.where(jw >= 0, 100 * (P.at(P.px, j) - P.at(P.px, jw)), np.nan)
        imb, lcnt, flips, _, _, _ = P.span(a - w * NS, a)
        f[f"imb_{w}s"] = imb
        f[f"logn_{w}s"] = lcnt
        f[f"flips_{w}s"] = flips
    spr = P.at(P.spr, j)
    f["spread_c"] = 100 * spr
    f["px_vs_mid_sp"] = np.where(spr > 0, (P.at(P.px, j) - P.at(P.mid, j)) / np.where(spr > 0, spr, 1), 0.0)
    k = np.searchsorted(P.mchg, np.maximum(j + 1, 0), side="left") - 1
    f["sec_since_mid_chg"] = np.where(k >= 0, (a - P.t[P.mchg[np.maximum(k, 0)]]) / NS, np.nan)
    f["sec_since_print"] = np.where(j >= 0, (a - P.at(P.t.astype(float), j)) / NS, np.nan)
    return pd.DataFrame(f)


def mid_change(P: Prints, x0, x1):
    j0, j1 = P.last_before(x0), P.last_before(x1)
    out = 100 * (P.at(P.mid, j1) - P.at(P.mid, j0))
    return np.where((j0 >= 0) & (j1 >= 0), out, np.nan)


def load_days(symbol, start=None, end=None):
    d = RAW_DIR / symbol
    files = [f for f in d.glob("*") if f.suffix in (".parquet", ".gz")]
    if not files:
        raise SystemExit(f"no raw prints in {d}")
    for ds in sorted({f.name.split(".")[0] for f in files}):
        if (start and ds < start) or (end and ds > end):
            continue
        raw = qio.read_df(d / ds).sort_index()
        raw = raw[in_rth(raw.index)]
        if len(raw) < 100:
            continue
        open_ns = pd.Timestamp(f"{ds} 09:30", tz="America/New_York").tz_convert("UTC").as_unit("ns").value
        n_min = min(int(session_minutes(raw.index).max()) + 1, 390)
        P = Prints(raw)
        if not (P.t[0] - 3600 * NS <= open_ns <= P.t[-1]):
            raise ValueError(f"{ds}: session open outside print range (unit mismatch?)")
        yield ds, P, open_ns, n_min


# ----------------------------------------------------------------------------
# frames
# ----------------------------------------------------------------------------
def open_frame_day(P: Prints, open_ns: int, n_min: int) -> pd.DataFrame:
    rows = []
    m = np.arange(1, n_min - 1)            # skip the first minute (no prior); need M+1
    T0 = open_ns + m * 60 * NS
    prior_imb, prior_lcnt, _, _, _, _ = P.span(T0 - 60 * NS, T0)
    prior = {
        "prior_dmid_60s_c": mid_change(P, T0 - 60 * NS, T0),
        "prior_imb_60s": prior_imb,
        "prior_logn_60s": prior_lcnt,
        "prior_spread_c": 100 * P.at(P.spr, P.last_before(T0)),
    }
    close_m = T0 + 60 * NS
    close_m1 = T0 + 120 * NS
    y_next = mid_change(P, close_m, close_m1)
    for N in OPEN_N:
        a = T0 + N * NS
        j = P.last_before(a)
        jref = P.last_before(T0)
        imb, lcnt, flips, hi, lo, cnt = P.span(T0, a, extremes=True)
        spr = P.at(P.spr, j)
        f = {
            "minute": m, "N": N,
            "first_dmid_c": np.where((j >= 0) & (jref >= 0),
                                     100 * (P.at(P.mid, j) - P.at(P.mid, jref)), np.nan),
            "first_dpx_c": np.where((j >= 0) & (jref >= 0),
                                    100 * (P.at(P.px, j) - P.at(P.px, jref)), np.nan),
            "first_imb": imb,
            "first_logn": lcnt,
            "first_flips": flips,
            "first_range_c": 100 * (hi - lo),
            "first_pos_in_range": np.where(hi > lo, (P.at(P.px, j) - lo) / np.where(hi > lo, hi - lo, 1), np.nan),
            "first_px_vs_mid_sp": np.where(spr > 0, (P.at(P.px, j) - P.at(P.mid, j)) / np.where(spr > 0, spr, 1), np.nan),
            "first_empty": (cnt == 0).astype(float),
        }
        f.update(prior)
        f["y_rest_c"] = mid_change(P, a, close_m)
        f["y_next_c"] = y_next
        f["y_restnext_c"] = mid_change(P, a, close_m1)
        jc = P.last_before(close_m)
        f["y_rest_px_c"] = np.where((j >= 0) & (jc >= 0), 100 * (P.at(P.px, jc) - P.at(P.px, j)), np.nan)
        rows.append(pd.DataFrame(f))
    return pd.concat(rows, ignore_index=True)


def grid_frame_day(P: Prints, open_ns: int, n_min: int) -> pd.DataFrame:
    k = np.arange(12, (n_min - 1) * 12 + 1)    # 09:31:00 .. last minute boundary - 60s
    a = open_ns + k * 5 * NS
    f = trailing_features(P, a)
    f.insert(0, "slot", k - 12)
    f.insert(1, "sec_in_min", (k * 5) % 60)
    for h in GRID_H:
        y = mid_change(P, a, a + h * NS)
        y[(a + h * NS) > open_ns + n_min * 60 * NS] = np.nan
        f[f"y_{h}s_c"] = y
    return f


# ----------------------------------------------------------------------------
# reporting helpers
# ----------------------------------------------------------------------------
def sanity(df, cols):
    for c in cols:
        nz = float((df[c].fillna(0) != 0).mean())
        print(f"  sanity {c:22s} nonzero {nz:.3f}  unique {df[c].nunique():,}  "
              f"nan {df[c].isna().mean():.4f}")
        if nz < 0.01:
            raise SystemExit(f"{c} ~all zero: degenerate run. Do not read any statistic.")


def target_table(df, group, ycols):
    rows = []
    for g, s in df.groupby(group):
        for y in ycols:
            v = s[y].dropna()
            rows.append({group: g, "target": y, "n": len(v), "mean_c": v.mean(),
                         "sd_c": v.std(), "mean_abs_c": v.abs().mean(),
                         "nonzero": (v != 0).mean(), "p05_c": v.quantile(.05),
                         "p95_c": v.quantile(.95)})
    return pd.DataFrame(rows)


def fmt(v):
    return f"{v:.4f}"


# ----------------------------------------------------------------------------
# runs
# ----------------------------------------------------------------------------
def run_open(symbol, perms, boot, gbm, start, end):
    t0 = time.time()
    frames = []
    for ds, P, open_ns, n_min in load_days(symbol, start, end):
        fr = open_frame_day(P, open_ns, n_min)
        fr["date"] = ds
        frames.append(fr)
    df = pd.concat(frames, ignore_index=True)
    df["day"] = pd.factorize(df["date"], sort=True)[0]
    D = df["day"].max() + 1
    feats = [c for c in df.columns if c.startswith("first_")]
    prior = [c for c in df.columns if c.startswith("prior_")]
    ys = ["y_rest_px_c", "y_rest_c", "y_next_c", "y_restnext_c"]
    print(f"== {symbol} OPEN: {len(df):,} rows ({df.minute.nunique()} minutes x "
          f"{len(OPEN_N)} N x {D} sessions)")
    sanity(df[df.N == 30], ys + ["first_dmid_c", "prior_dmid_60s_c"])

    print("\n-- targets (cents) by N --")
    print(target_table(df, "N", ys).to_string(index=False, float_format=fmt))

    res_all, oos_all, pair_all, bounce_all = [], [], [], []
    for N in OPEN_N:
        s = df[df.N == N]
        X = s[feats].to_numpy(float)
        Xp = s[prior].to_numpy(float)
        dd = s["day"].to_numpy()
        sl = s["minute"].to_numpy() - 1
        for y in ys:
            yy = s[y].to_numpy(float)
            okr = np.isfinite(yy)
            r = ic_engine(X, yy, dd, sl, feats, perms=perms, boot=boot)
            r.insert(0, "kind", "raw")
            r.insert(0, "target", y)
            r.insert(0, "N", N)
            if y == "y_rest_px_c":
                # trade-price target: bid-ask bounce. On synthetic data with
                # ZERO mid predictability it produced IC -0.15 to -0.39 on
                # every price/flow feature. Reported apart, never pooled.
                bounce_all.append(r)
                continue
            res_all.append(r)
            Xr = residualize(X, Xp, okr)
            r = ic_engine(Xr, residualize(yy, Xp, okr), dd, sl, feats,
                          perms=perms, boot=boot, rank=False)
            r.insert(0, "kind", "resid_on_prior")
            r.insert(0, "target", y)
            r.insert(0, "N", N)
            res_all.append(r)
            sets = {"prior": Xp, "prior+first": np.column_stack([Xp, X])}
            models = ("ridge", "gbm") if gbm else ("ridge",)
            preds, cuts = walk_forward(sets, yy, dd, models=models)
            o = oos_report(preds, cuts, sets, yy, dd, models, boot=boot)
            o.insert(0, "target", y)
            o.insert(0, "N", N)
            oos_all.append(o)
            for mdl in models:
                pt = paired_test(preds, yy, dd, "prior", "prior+first", mdl, boot=boot)
                pt.update(N=N, target=y)
                pair_all.append(pt)
        print(f"  N={N}s done ({time.time() - t0:.0f}s)")
    bnc = pd.concat(bounce_all, ignore_index=True)
    bnc.to_csv(REPORTS / f"transition2_open_tradeclose_{symbol}.csv", index=False)
    mid_rest = pd.concat([r for r in res_all if (r["target"].iloc[0] == "y_rest_c")
                          and (r["kind"].iloc[0] == "raw")], ignore_index=True)
    cmp = bnc[["N", "feature", "ic"]].merge(mid_rest[["N", "feature", "ic"]],
                                            on=["N", "feature"], suffixes=("_tradeclose", "_midclose"))
    print("\n-- CLOSE PRINT vs MID CLOSE as the target (rest of minute), raw IC --")
    print("   the trade-price version carries bid-ask bounce; it is NOT evidence of prediction")
    print(cmp.pivot(index="feature", columns="N", values=["ic_tradeclose", "ic_midclose"])
          .to_string(float_format=fmt))
    finish("open", symbol, res_all, oos_all, pair_all, ["N", "target", "kind"])


def run_grid(symbol, perms, boot, gbm, start, end):
    t0 = time.time()
    frames = []
    for ds, P, open_ns, n_min in load_days(symbol, start, end):
        fr = grid_frame_day(P, open_ns, n_min)
        fr["date"] = ds
        frames.append(fr)
    df = pd.concat(frames, ignore_index=True)
    df["day"] = pd.factorize(df["date"], sort=True)[0]
    ys = [f"y_{h}s_c" for h in GRID_H]
    feats = [c for c in df.columns if c not in ("slot", "sec_in_min", "date", "day")
             and not c.startswith("y_")]
    bar_like = [c for c in feats if c.endswith(("_60s_c", "_60s"))
                or c in ("spread_c", "px_vs_mid_sp")]
    nb = [i for i, c in enumerate(feats) if c not in bar_like]
    print(f"== {symbol} GRID: {len(df):,} points every 5 s, {df.day.max() + 1} sessions")
    sanity(df, ys + ["dmid_5s_c", "px_vs_mid_sp"])

    print("\n-- activity by second within the minute (next-5s mid change, cents) --")
    act = target_table(df, "sec_in_min", ["y_5s_c"])
    print(act.to_string(index=False, float_format=fmt))

    X = df[feats].to_numpy(float)
    Xb = df[bar_like].to_numpy(float)
    dd = df["day"].to_numpy()
    sl = df["slot"].to_numpy()
    res_all, oos_all, pair_all = [], [], []
    for y in ys:
        yy = df[y].to_numpy(float)
        okr = np.isfinite(yy)
        r = ic_engine(X, yy, dd, sl, feats, perms=perms, boot=boot)
        r.insert(0, "kind", "raw")
        r.insert(0, "target", y)
        res_all.append(r)
        Xr = residualize(X[:, nb], Xb, okr)
        r = ic_engine(Xr, residualize(yy, Xb, okr), dd, sl,
                      [feats[i] for i in nb], perms=perms, boot=boot, rank=False)
        r.insert(0, "kind", "resid_on_60s")
        r.insert(0, "target", y)
        res_all.append(r)
        sets = {"60s": Xb, "all": X}
        models = ("ridge", "gbm") if (gbm and y == "y_5s_c") else ("ridge",)
        preds, cuts = walk_forward(sets, yy, dd, models=models)
        o = oos_report(preds, cuts, sets, yy, dd, models, boot=boot)
        o.insert(0, "target", y)
        oos_all.append(o)
        for mdl in models:
            pt = paired_test(preds, yy, dd, "60s", "all", mdl, boot=boot)
            pt["target"] = y
            pair_all.append(pt)
        print(f"  {y} done ({time.time() - t0:.0f}s)")

    print("\n-- by second within the minute: IC with next 5s / 15s mid change --")
    key = ["px_vs_mid_sp", "dmid_5s_c", "dmid_30s_c", "imb_5s"]
    byrows = []
    for sec, s in df.groupby("sec_in_min"):
        for y in ("y_5s_c", "y_15s_c"):
            r = ic_engine(s[key].to_numpy(float), s[y].to_numpy(float),
                          s["day"].to_numpy(), (s["slot"].to_numpy() // 12),
                          key, perms=perms, boot=boot)
            r.insert(0, "target", y)
            r.insert(0, "sec_in_min", sec)
            byrows.append(r)
    by = pd.concat(byrows, ignore_index=True)
    by["q_bh"] = bh(by["p_perm"].to_numpy())
    by.to_csv(REPORTS / f"transition2_grid_bysecond_{symbol}.csv", index=False)
    piv = by.pivot_table(index=["target", "sec_in_min"], columns="feature", values="ic")
    print(piv.to_string(float_format=fmt))
    print("  significant (q<0.05, >=4/5 blocks) per feature/target:")
    sig = by[(by.q_bh < 0.05) & (by.blocks_same_sign >= 4)]
    print(sig.groupby(["target", "feature"]).size().to_string())
    finish("grid", symbol, res_all, oos_all, pair_all, ["target", "kind"])


def finish(mode, symbol, res_all, oos_all, pair_all, keys):
    pd.set_option("display.width", 230)
    res = pd.concat(res_all, ignore_index=True)
    res["q_bh"] = bh(res["p_perm"].to_numpy())
    oos = pd.concat(oos_all, ignore_index=True)
    pairs = pd.DataFrame(pair_all)
    REPORTS.mkdir(parents=True, exist_ok=True)
    res.to_csv(REPORTS / f"transition2_{mode}_ic_{symbol}.csv", index=False)
    oos.to_csv(REPORTS / f"transition2_{mode}_oos_{symbol}.csv", index=False)
    pairs.to_csv(REPORTS / f"transition2_{mode}_paired_{symbol}.csv", index=False)
    sig = res[(res.q_bh < 0.05) & (res.blocks_same_sign >= 4)]
    print("\n-- IC summary: significant = q_bh<0.05 and >=4/5 blocks same sign --")
    print(res.assign(sig=res.index.isin(sig.index)).groupby(keys)
          .agg(tests=("ic", "size"), significant=("sig", "sum"),
               max_abs_ic=("ic", lambda v: v.abs().max())).to_string(float_format=fmt))
    print("\n-- every significant test --")
    cols = keys + ["feature", "ic", "ci_lo", "ci_hi", "q_bh", "blocks_same_sign"]
    print(sig.sort_values(keys + ["ic"])[cols].to_string(index=False, float_format=fmt)
          if len(sig) else "  none")
    print("\n-- out of sample --")
    print(oos.to_string(index=False, float_format=fmt))
    print("  top/bot CIs per row, uncorrected. top/bot are NOT relative to the target mean (see targets table).")
    print("\n-- paired MSE (positive = larger set better) --")
    pc = [c for c in ("N", "target", "model", "a", "b", "sessions", "mse_gain_pct",
                      "t_sessions", "ci_lo", "ci_hi", "b_better_sessions") if c in pairs]
    print(pairs[pc].to_string(index=False, float_format=fmt))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["open", "grid"])
    ap.add_argument("--symbols", nargs="+", default=["RGTI"])
    ap.add_argument("--perms", type=int, default=5000)
    ap.add_argument("--boot", type=int, default=2000)
    ap.add_argument("--gbm", choices=["on", "off"], default="on")
    ap.add_argument("--start")
    ap.add_argument("--end")
    a = ap.parse_args()
    for s in a.symbols:
        (run_open if a.mode == "open" else run_grid)(
            s, a.perms, a.boot, a.gbm == "on", a.start, a.end)


if __name__ == "__main__":
    main()
