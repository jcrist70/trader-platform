"""setup_split_v1 -- walk fade vs bounce fade in your own episodes.

    python -m qflow.setup_split --symbol RGTI

At the first entry (last CLOSED bar before the click), per episode:
  WALK    >= 3 of the last 10 bars touched the outer band against your side
  BOUNCE  a bar 1-3 bars back touched the outer band against your side, and the
          last closed bar moved your way (close vs open and vs prior close):
          the 2nd candle off the band
Classes: walk only / bounce only / both / neither. Per class: episodes, $ per
episode (session-bootstrap CI), win rate, and your exit behaviour at flatten
(from reports/exit_study_<SYM>.csv): minutes held, P&L, best so far, giveback,
seconds since best; plus the share whose best point reached EMA9 and the
opposite band before the flatten (bounce target).
Exploratory, one record: classes were defined after seeing your description.
"""
import argparse
import numpy as np
import pandas as pd
from .edge_source import bar_frame, boot


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("--symbol", default="RGTI"); a = ap.parse_args()
    E = pd.read_csv(f"reports/episode_bands_{a.symbol}.csv")
    X = pd.read_csv(f"reports/exit_study_{a.symbol}.csv"); X = X[X.kind == "EXIT"]
    b = bar_frame(a.symbol); b["mid"] = (b.up + b.lo) / 2
    rows = []
    for _, e in E.iterrows():
        s = 1 if e.side == "long" else -1
        t0 = pd.Timestamp(f"{e.date} {e.start_et}", tz="America/New_York")
        bd = b[b.date == e.date]
        k = np.searchsorted(bd.index.as_unit("ns").asi8, t0.as_unit("ns").value, side="right") - 1
        if k < 3:
            continue
        w = bd.iloc[max(0, k - 9):k + 1]
        tch = (w.low <= w.lo) if s > 0 else (w.high >= w.up)
        walk = int(tch.sum()) >= 3
        last3 = tch.iloc[-4:-1] if len(tch) >= 4 else tch.iloc[:-1]
        lb, pb = bd.iloc[k], bd.iloc[k - 1]
        bounce = bool(last3.any()) and s * (lb.close - lb.open) > 0 and s * (lb.close - pb.close) > 0
        t1 = t0 + pd.Timedelta(minutes=float(e.minutes))
        path = bd[(bd.index > t0.floor("min")) & (bd.index <= t1.ceil("min"))]
        if len(path):
            best = path.high.max() if s > 0 else path.low.min()
            reach_ema9 = s * (best - lb.ema9) >= 0
            reach_opp = s * (best - (lb.up if s > 0 else lb.lo)) >= 0
        else:
            reach_ema9 = reach_opp = np.nan
        cls = "both" if walk and bounce else "walk only" if walk else "bounce only" if bounce else "neither"
        rows.append({"episode": f"{e.date} {e.start_et}", "date": e.date, "side": e.side, "cls": cls,
                     "realized_$": e["realized_$"], "win": e["realized_$"] > 0,
                     "reached_ema9": reach_ema9, "reached_opposite_band": reach_opp})
    C = pd.DataFrame(rows).merge(X[["episode", "elapsed_min", "pnl_c", "mfe_c", "giveback_c", "sec_since_mfe"]],
                                 on="episode", how="left")
    pd.set_option("display.width", 220)
    out = []
    for cls, g in C.groupby("cls"):
        m = boot(g["realized_$"], g.date)
        out.append({"class": cls, "episodes": len(g), "sessions": g.date.nunique(),
                    "$_per_episode": m[0], "lo": m[1], "hi": m[2], "total_$": g["realized_$"].sum(),
                    "win_rate": g.win.mean(), "short_share": (g.side == "short").mean(),
                    "exit_min_med": g.elapsed_min.median(), "exit_pnl_c_med": g.pnl_c.median(),
                    "mfe_c_med": g.mfe_c.median(), "giveback_c_med": g.giveback_c.median(),
                    "sec_since_best_med": g.sec_since_mfe.median(),
                    "best_reached_ema9": g.reached_ema9.mean(), "best_reached_opp_band": g.reached_opposite_band.mean()})
    print(f"== {a.symbol}: {len(C)} episodes classified ==")
    print(pd.DataFrame(out).to_string(index=False, float_format=lambda v: f"{v:.2f}"))
    print("\n-- winners vs losers inside each class (medians at exit) --")
    print(C.groupby(["cls", "win"]).agg(n=("realized_$", "size"), dollars=("realized_$", "mean"),
          exit_min=("elapsed_min", "median"), giveback_c=("giveback_c", "median"),
          sec_since_best=("sec_since_mfe", "median")).to_string(float_format=lambda v: f"{v:.2f}"))
    C.to_csv(f"reports/setup_split_{a.symbol}.csv", index=False)
    print(f"\n  CSV: reports/setup_split_{a.symbol}.csv")


if __name__ == "__main__":
    main()
