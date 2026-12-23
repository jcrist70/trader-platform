"""profit_source_v1 -- where your profit comes from, and the entry states behind it.

    python -m qflow.profit_source --symbol RGTI

Reads reports/episode_bands_<SYM>.csv (entry state from closed bars/prints at
the first click) and reports/exit_study_<SYM>.csv (state at flatten).
1 CONCENTRATION  share of total $ from the top 10/20/30% of episodes, and how
                 much the losers give back.
2 WHERE THE $ ARE  total $, episodes, $/episode (session-bootstrap CI) by
                 entry-state bins that are KNOWN AT THE CLICK: side, time of
                 day, price vs EMA9, EMA9 slope, band position, chase before
                 entry, band walk against, first-entry size.
3 TOP EPISODES   top-20% $ episodes vs the rest: entry state (known at click)
                 and exit state, Mann-Whitney. Exit features are outcomes of
                 the trade -- they describe HOW the money was taken, not a
                 selection rule.
Exploratory on one record; bins are many, so a single strong bin is a lead.
"""
import argparse
import numpy as np
import pandas as pd
from .edge_source import boot, mw


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("--symbol", default="RGTI"); a = ap.parse_args()
    E = pd.read_csv(f"reports/episode_bands_{a.symbol}.csv")
    E["episode"] = E.date + " " + E.start_et
    X = pd.read_csv(f"reports/exit_study_{a.symbol}.csv"); X = X[X.kind == "EXIT"]
    D = E.merge(X[["episode", "elapsed_min", "pnl_c", "mfe_c", "giveback_c", "sec_since_mfe", "mom30_c",
                   "ema9_dist_atr", "mid_dist_atr"]].rename(columns=lambda c: c if c == "episode" else "exit_" + c),
                on="episode", how="left")
    pl = D["realized_$"]; tot = pl.sum()
    pd.set_option("display.width", 220)
    s = pl.sort_values(ascending=False)
    print(f"== {a.symbol}: {len(D)} episodes, {D.date.nunique()} sessions, total ${tot:.0f} "
          f"(winners +${pl[pl > 0].sum():.0f}, losers ${pl[pl < 0].sum():.0f}) ==")
    for q in (0.1, 0.2, 0.3):
        k = int(round(q * len(s)))
        print(f"  top {int(q*100)}% of episodes ({k}) = ${s.iloc[:k].sum():.0f}  ({100 * s.iloc[:k].sum() / tot:.0f}% of total)")
    k = int(round(0.2 * len(s)))
    print(f"  bottom 20% ({k}) = ${s.iloc[-k:].sum():.0f}")

    et = pd.to_datetime(D.start_et, format="%H:%M:%S")
    mins = et.dt.hour * 60 + et.dt.minute
    bins = {
        "side": D.side,
        "time": pd.cut(mins, [0, 600, 630, 690, 720, 780, 840, 960],
                       labels=["09:30-10:00", "10:00-10:30", "10:30-11:30", "11:30-12:00", "12:00-13:00", "13:00-14:00", "14:00-16:00"]),
        "price vs EMA9 (your side +)": pd.cut(-D.below_ema9, [-99, -0.25, 0.25, 0.75, 99],
                                             labels=["against <-0.25", "at EMA9 ±0.25", "with 0.25-0.75", "with >0.75 ATR"]),
        "EMA9 slope (your side +)": pd.cut(-D.slope9_against, [-99, -0.2, 0.2, 0.5, 99],
                                          labels=["against", "flat", "with", "strongly with"]),
        "band position (your side +)": pd.cut(-D.bbpos_against, [-9, -0.25, 0, 0.25, 9],
                                             labels=["deep against", "against half", "your half", "near your band"]),
        "chase last 30s (c)": pd.cut(D.chase_30s_c, [-99, 0, 2, 4, 99], labels=["<=0", "0-2", "2-4", ">4"]),
        "walk touches against": pd.cut(D.walk_against_10, [-1, 0, 2, 10], labels=["0", "1-2", "3+"]),
        "first size / adds": np.where(D.fills > 1, "added", "single fill"),
    }
    print("\n-- WHERE THE $ ARE, by state known at the click --")
    for name, bcol in bins.items():
        rows = []
        for lab, g in D.groupby(pd.Series(bcol, index=D.index), observed=True):
            m = boot(g["realized_$"], g.date)
            rows.append({name: lab, "episodes": len(g), "total_$": g["realized_$"].sum(),
                         "share_of_total": g["realized_$"].sum() / tot, "$_per_ep": m[0], "lo": m[1], "hi": m[2],
                         "win": (g["realized_$"] > 0).mean()})
        print(pd.DataFrame(rows).to_string(index=False, float_format=lambda v: f"{v:.2f}")); print()

    D["top20"] = D["realized_$"] >= s.iloc[k - 1]
    ent = ["chase_30s_c", "chase_60s_c", "fill_vs_mid_c", "spread_c", "hour", "sec_in_min", "below_ema9",
           "slope9_against", "ema9_20_against", "bbpos_against", "walk_against_10", "max_qty", "fills"]
    ext = ["exit_elapsed_min", "exit_pnl_c", "exit_mfe_c", "exit_giveback_c", "exit_sec_since_mfe", "exit_mom30_c",
           "exit_ema9_dist_atr", "exit_mid_dist_atr", "first_mae_c"]
    T, R = D[D.top20], D[~D.top20]
    rows = [{"feature": f, "kind": "ENTRY (known at click)" if f in ent else "EXIT/path (outcome)",
             "top20_median": T[f].median(), "rest_median": R[f].median(), "mw_p": mw(T[f], R[f])} for f in ent + ext if f in D]
    print(f"-- TOP 20% episodes ({len(T)}, ${T['realized_$'].sum():.0f}) vs the rest ({len(R)}, ${R['realized_$'].sum():.0f}) --")
    print(pd.DataFrame(rows).sort_values(["kind", "mw_p"]).to_string(index=False, float_format=lambda v: f"{v:.3f}"))
    print(f"   {len(ent)} entry features: Bonferroni p < {0.05 / len(ent):.4f}")
    D.to_csv(f"reports/profit_source_{a.symbol}.csv", index=False)


if __name__ == "__main__":
    main()
