"""exit_study_v1 -- what your exits have in common, and what separates the
moment you exit from the moments you kept holding.

    python -m qflow.exit_study --symbol RGTI

Needs reports/episode_bands_<SYM>.csv (episodes with start, minutes, side,
first fill, realized) plus raw prints and 1-min bars.
Samples per episode, all signed so POSITIVE = in the trade's favour:
  EXIT   at the flatten timestamp
  HOLD   every 60 s after the first entry, before the flatten
Features at a sample time t (prints strictly before t; bar = last CLOSED bar):
  elapsed_min, pnl_c (mid vs first fill), mfe_c (best so far), giveback_c
  (mfe - pnl), sec_since_mfe, mom5/15/30_c (mid change into t), px_vs_mid_sp,
  sec_in_min, bb_pos_fav (bb_pos - 0.5), mid_dist_atr, ema9_dist_atr,
  ema9_slope_fav, bar_dir_atr (last bar close-open), outer_touch_fav (last bar
  reached the outer band in the trade's favour), bars_since_outer_fav.
Output: exit vs hold medians (Mann-Whitney), winners vs losers at exit, and
exit HAZARD by quintile for the strongest separators = share of samples in
that quintile that were the exit. Descriptive; this is your behaviour, not a
tested rule.
"""
import argparse
import numpy as np
import pandas as pd
from . import io as qio
from .intrabar import RAW_DIR
from .session import in_rth
from .edge_source import bar_frame, mw

NS = 1_000_000_000


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("--symbol", default="RGTI"); a = ap.parse_args()
    E = pd.read_csv(f"reports/episode_bands_{a.symbol}.csv")
    b = bar_frame(a.symbol)
    b["mid"] = (b.up + b.lo) / 2
    b["stamp_ns"] = b.index.as_unit("ns").asi8
    have = {p.name.split(".")[0] for p in (RAW_DIR / a.symbol).glob("*")}
    rows = []
    for d, ed in E.groupby("date"):
        if d not in have:
            continue
        raw = qio.read_df(RAW_DIR / a.symbol / d).sort_index(); raw = raw[in_rth(raw.index)]
        t = raw.index.as_unit("ns").asi8.astype(np.int64); mid = raw["mid"].to_numpy(float)
        px = raw["price"].to_numpy(float); spr = raw["spread"].to_numpy(float)
        bd = b[b.date == d]; bst = bd.stamp_ns.to_numpy()
        for _, e in ed.iterrows():
            s = 1 if e.side == "long" else -1
            t0 = pd.Timestamp(f"{d} {e.start_et}", tz="America/New_York").as_unit("ns").value
            t1 = t0 + int(round(e.minutes * 60 * NS))
            times = [(t0 + k * 60 * NS, "HOLD") for k in range(1, int((t1 - t0) // (60 * NS)) + 1) if t0 + k * 60 * NS < t1]
            times.append((t1, "EXIT"))
            i0 = np.searchsorted(t, t0, side="left")
            for ts, kind in times:
                j = np.searchsorted(t, ts, side="left") - 1
                if j < i0:
                    continue
                path = 100 * s * (mid[i0:j + 1] - e.first_fill)
                kbest = int(np.argmax(path)); pnl = path[-1]
                r = {"date": d, "episode": f"{d} {e.start_et}", "kind": kind, "win": e["realized_$"] > 0,
                     "fade3": e.walk_against_10 >= 3, "elapsed_min": (ts - t0) / NS / 60,
                     "pnl_c": pnl, "mfe_c": path.max(), "giveback_c": path.max() - pnl,
                     "sec_since_mfe": (ts - t[i0 + kbest]) / NS,
                     "px_vs_mid_sp": s * (px[j] - mid[j]) / spr[j] if spr[j] > 0 else 0.0,
                     "sec_in_min": pd.Timestamp(ts).second}
                for w in (5, 15, 30):
                    jw = np.searchsorted(t, ts - w * NS, side="left") - 1
                    r[f"mom{w}_c"] = 100 * s * (mid[j] - mid[jw]) if jw >= 0 else np.nan
                kb = np.searchsorted(bst, ts, side="right") - 1          # last bar stamped <= t has closed
                if kb >= 0:
                    br = bd.iloc[kb]
                    if np.isfinite(br.atr) and br.atr > 0 and np.isfinite(br.up):
                        r.update({"bb_pos_fav": s * ((br.close - br.lo) / (br.up - br.lo) - 0.5),
                                  "mid_dist_atr": s * (br.close - br.mid) / br.atr,
                                  "ema9_dist_atr": s * (br.close - br.ema9) / br.atr,
                                  "ema9_slope_fav": s * br.ema9_slope,
                                  "bar_dir_atr": s * (br.close - br.open) / br.atr,
                                  "outer_touch_fav": float(br.high >= br.up if s > 0 else br.low <= br.lo)})
                        back = bd.iloc[max(0, kb - 30):kb + 1]
                        fav = (back.high >= back.up) if s > 0 else (back.low <= back.lo)
                        r["bars_since_outer_fav"] = (kb - np.flatnonzero(fav.to_numpy())[-1] + max(0, kb - 30) - max(0, kb - 30)) if fav.any() else 31
                        if fav.any():
                            r["bars_since_outer_fav"] = len(back) - 1 - np.flatnonzero(fav.to_numpy())[-1]
                rows.append(r)
    S = pd.DataFrame(rows)
    feats = ["elapsed_min", "pnl_c", "mfe_c", "giveback_c", "sec_since_mfe", "mom5_c", "mom15_c", "mom30_c",
             "px_vs_mid_sp", "sec_in_min", "bb_pos_fav", "mid_dist_atr", "ema9_dist_atr", "ema9_slope_fav",
             "bar_dir_atr", "outer_touch_fav", "bars_since_outer_fav"]
    X, H = S[S.kind == "EXIT"], S[S.kind == "HOLD"]
    pd.set_option("display.width", 220); fm = lambda v: f"{v:.3f}"
    print(f"== {a.symbol}: {X.episode.nunique()} episodes; {len(X)} exits, {len(H)} hold samples ==")
    out = []
    for f in feats:
        out.append({"feature": f, "exit_median": X[f].median(), "exit_p25": X[f].quantile(.25), "exit_p75": X[f].quantile(.75),
                    "hold_median": H[f].median(), "mw_p_exit_vs_hold": mw(X[f], H[f]),
                    "winner_exit_median": X.loc[X.win, f].median(), "loser_exit_median": X.loc[~X.win, f].median(),
                    "mw_p_win_vs_loss": mw(X.loc[X.win, f], X.loc[~X.win, f]),
                    "fade3_exit_median": X.loc[X.fade3, f].median()})
    T = pd.DataFrame(out).sort_values("mw_p_exit_vs_hold")
    print("\n-- AT EXIT vs WHILE HOLDING (signed: + = in the trade's favour) --")
    print(T.to_string(index=False, float_format=fm))
    print(f"   {len(feats)} features: Bonferroni p < {0.05 / len(feats):.4f}. Hold samples come mostly from long episodes;")
    print("   elapsed_min is mechanically larger while holding long trades, so read it with care.")
    print("\n-- EXIT HAZARD by quintile: share of samples in the bin that were the exit (base rate "
          f"{len(X) / len(S):.3f}) --")
    for f in T.feature.head(6):
        v = S[[f, "kind"]].dropna()
        if v[f].nunique() < 5:
            print(f"\n  {f}"); print(v.groupby(f).kind.apply(lambda k: (k == 'EXIT').mean()).round(3).to_string()); continue
        v["q"] = pd.qcut(v[f].rank(method="first"), 5, labels=["q1", "q2", "q3", "q4", "q5"])
        g = v.groupby("q", observed=True).agg(lo=(f, "min"), hi=(f, "max"), exit_share=("kind", lambda k: (k == "EXIT").mean()), n=(f, "size"))
        print(f"\n  {f}"); print(g.to_string(float_format=fm))
    S.to_csv(f"reports/exit_study_{a.symbol}.csv", index=False)
    print(f"\n  CSV: reports/exit_study_{a.symbol}.csv")


if __name__ == "__main__":
    main()
