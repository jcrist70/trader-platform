"""entry_study_v1 -- what your WINNING entries looked like at the click.

    python -m qflow.entry_study --symbol RGTI

Episodes from reports/episode_bands_<SYM>.csv. At the first click t, using
prints strictly before t and the last CLOSED bar (all signed + = your side):
  bars:   below_ema9 (neg = price on your side), slope9_against, ema9_20_against,
          bbpos_against, walk_against_10, hour, sec_in_min, spread_c
  prints: mom5/15/30/60_c (mid move into the click), burst (prints last 5 s vs
          the 60 s before, as a rate ratio), imb5/imb15 (signed volume
          imbalance), px_vs_mid_sp (last print vs quote), fill_vs_mid_c,
          range60_c, pos60 (fill position in the last-60 s mid range, 0 = your
          worst side, 1 = your best), sec_since_mid_chg
OUTCOMES
  win          realized $ > 0 (includes your adds and exit)
  entry60_c    mid 60 s after the FIRST fill vs the fill, signed: entry quality
               alone, independent of adds and exits
Stats: winners vs losers (Mann-Whitney), Spearman with entry60_c, BH q over
all tests, and whether the sign repeats in both halves of the record.
Quintile table of entry60_c for the three strongest features.
Exploratory: features chosen after many studies of this record.
"""
import argparse
import numpy as np
import pandas as pd
from . import io as qio
from .intrabar import RAW_DIR
from .session import in_rth
from .edge_source import mw
from .transition import bh

NS = 1_000_000_000


def at(t, v, x):
    j = np.searchsorted(t, x, side="left") - 1
    return v[j] if j >= 0 else np.nan


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("--symbol", default="RGTI"); a = ap.parse_args()
    E = pd.read_csv(f"reports/episode_bands_{a.symbol}.csv")
    have = {p.name.split(".")[0] for p in (RAW_DIR / a.symbol).glob("*")}
    rows = []
    for d, g in E.groupby("date"):
        if d not in have:
            continue
        raw = qio.read_df(RAW_DIR / a.symbol / d).sort_index(); raw = raw[in_rth(raw.index)]
        t = raw.index.as_unit("ns").asi8.astype(np.int64); mid = raw.mid.to_numpy(float)
        px, spr = raw.price.to_numpy(float), raw.spread.to_numpy(float)
        csz = np.r_[0, np.cumsum(raw["size"].to_numpy(float))]; cssz = np.r_[0, np.cumsum(raw.signed_size.to_numpy(float))]
        chg = np.flatnonzero(np.r_[False, np.diff(mid) != 0])
        for _, e in g.iterrows():
            s = 1 if e.side == "long" else -1
            t0 = pd.Timestamp(f"{d} {e.start_et}", tz="America/New_York").as_unit("ns").value
            j = np.searchsorted(t, t0, side="left") - 1
            if j < 0:
                continue
            m0 = mid[j]
            r = {"date": d, "win": e["realized_$"] > 0, "realized_$": e["realized_$"],
                 "entry60_c": 100 * s * (at(t, mid, t0 + 60 * NS) - e.first_fill)}
            for w in (5, 15, 30, 60):
                r[f"mom{w}_c"] = 100 * s * (m0 - at(t, mid, t0 - w * NS))
            i5, i65, i0 = (np.searchsorted(t, t0 - x * NS, side="left") for x in (5, 65, 0))
            n5, n60 = i0 - i5, i5 - i65
            r["burst"] = (n5 / 5) / (n60 / 60) if n60 > 0 else np.nan
            for w in (5, 15):
                iw = np.searchsorted(t, t0 - w * NS, side="left"); vol = csz[i0] - csz[iw]
                r[f"imb{w}"] = s * (cssz[i0] - cssz[iw]) / vol if vol > 0 else 0.0
            r["px_vs_mid_sp"] = s * (px[j] - m0) / spr[j] if spr[j] > 0 else 0.0
            seg = mid[i65:i0] if i0 > i65 else np.array([m0])
            lo_, hi_ = seg.min(), seg.max()
            r["range60_c"] = 100 * (hi_ - lo_)
            pos = (e.first_fill - lo_) / (hi_ - lo_) if hi_ > lo_ else 0.5
            r["pos60"] = pos if s > 0 else 1 - pos
            k = np.searchsorted(chg, j + 1, side="left") - 1
            r["sec_since_mid_chg"] = (t0 - t[chg[k]]) / NS if k >= 0 else np.nan
            for c in ("below_ema9", "slope9_against", "ema9_20_against", "bbpos_against", "walk_against_10",
                      "hour", "sec_in_min", "spread_c", "fill_vs_mid_c", "chase_30s_c"):
                r[c] = e[c]
            rows.append(r)
    D = pd.DataFrame(rows)
    feats = [c for c in D.columns if c not in ("date", "win", "realized_$", "entry60_c")]
    dates = sorted(D.date.unique()); H1 = D.date.isin(dates[: len(dates) // 2])
    out = []
    for f in feats:
        W, L = D[D.win], D[~D.win]
        rho = D[[f, "entry60_c"]].corr(method="spearman").iloc[0, 1]
        try:
            from scipy.stats import spearmanr
            p_rho = spearmanr(D[f], D.entry60_c, nan_policy="omit").pvalue
        except ImportError:
            p_rho = np.nan
        r1 = D[H1][[f, "entry60_c"]].corr(method="spearman").iloc[0, 1]
        r2 = D[~H1][[f, "entry60_c"]].corr(method="spearman").iloc[0, 1]
        out.append({"feature": f, "winner_median": W[f].median(), "loser_median": L[f].median(),
                    "p_win_vs_loss": mw(W[f], L[f]), "rho_entry60": rho, "p_rho": p_rho,
                    "rho_H1": r1, "rho_H2": r2, "same_sign_halves": np.sign(r1) == np.sign(r2)})
    T = pd.DataFrame(out)
    T["q_win"] = bh(T.p_win_vs_loss.to_numpy()); T["q_rho"] = bh(T.p_rho.to_numpy())
    pd.set_option("display.width", 230)
    print(f"== {a.symbol}: {len(D)} episodes ({int(D.win.sum())} winners) with prints at the click; "
          f"entry60 mean {D.entry60_c.mean():.2f} c ==")
    print(T.sort_values("p_rho").to_string(index=False, float_format=lambda v: f"{v:.3f}"))
    print(f"   {len(feats)} features x 2 tests; q = Benjamini-Hochberg. Signed + = your side.")
    for f in T.sort_values("p_rho").feature.head(3):
        v = D[[f, "entry60_c", "win"]].dropna()
        if v[f].nunique() < 5:
            continue
        v["q"] = pd.qcut(v[f].rank(method="first"), 5, labels=["q1", "q2", "q3", "q4", "q5"])
        print(f"\n  {f}: entry60_c and win rate by quintile")
        print(v.groupby("q", observed=True).agg(lo=(f, "min"), hi=(f, "max"), n=(f, "size"),
              entry60_mean=("entry60_c", "mean"), win_rate=("win", "mean")).to_string(float_format=lambda x: f"{x:.3f}"))
    D.to_csv(f"reports/entry_study_{a.symbol}.csv", index=False)


if __name__ == "__main__":
    main()
