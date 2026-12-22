"""episode_bands_v1 (armed_v2) -- band/EMA state at the first entry of each episode, and a
CAUSAL reversed trade that exits on an EMA9 close-cross.

    python -m qflow.episode_bands --symbol RGTI

Reads reports/ledger_episodes_<SYM>.csv (run ledger_episodes first) and 1-min
bars (BB 20/2, EMA9, EMA20, ATR14 from bar data). Bars are right-edge stamped:
the last bar CLOSED before an entry at hh:mm:ss is the bar stamped hh:mm.
Features use only that bar and earlier, signed so POSITIVE = market trending
AGAINST the side taken:
  slope9_against    -side * (EMA9 - EMA9[3 bars ago]) / ATR
  below_ema9        -side * (close - EMA9) / ATR
  ema9_20_against   -side * (EMA9 - EMA20) / ATR
  walk_against_10   bars of the last 10 whose extreme reached the outer band
                    against the side (long: low <= lower BB; short: high >= upper)
  bbpos_against     -side * (bb_pos - 0.5)
REVERSED-EMA9 rule (no hindsight): take the opposite side at the first fill;
exit at the close of the first bar that closes back across EMA9 against that
reversed position (reversed short exits on close > EMA9), cap 60 bars.
Reported for ALL episodes and split by wrong-way; $ at the episode's average fill size (max_qty / fills).
"""
import argparse
import numpy as np
import pandas as pd
from . import io as qio
from .config import BARS_DIR
from .session import in_rth

rng = np.random.default_rng(20260916)


def boot(v, day, B=2000):
    v = np.asarray(v, float); day = np.asarray(day); ok = np.isfinite(v); v, day = v[ok], day[ok]
    if len(v) < 5:
        return np.nan, np.nan, np.nan
    days = np.unique(day); idx = {d: np.flatnonzero(day == d) for d in days}
    m = [v[np.concatenate([idx[d] for d in rng.choice(days, len(days))])].mean() for _ in range(B)]
    return v.mean(), *np.percentile(m, [2.5, 97.5])


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("--symbol", default="RGTI"); a = ap.parse_args()
    E = pd.read_csv(f"reports/ledger_episodes_{a.symbol}.csv")
    b = qio.load_symbol(BARS_DIR, a.symbol)
    b = b[in_rth(b.index - pd.Timedelta(minutes=1))].sort_index()
    c = b["close"]
    mid = c.rolling(20).mean(); sd = c.rolling(20).std()
    b["up"], b["lo"] = mid + 2 * sd, mid - 2 * sd
    b["ema9"] = c.ewm(span=9, adjust=False).mean(); b["ema20"] = c.ewm(span=20, adjust=False).mean()
    tr = pd.concat([b.high - b.low, (b.high - c.shift()).abs(), (b.low - c.shift()).abs()], axis=1).max(axis=1)
    b["atr"] = tr.rolling(14).mean()
    b["bbpos"] = (c - b.lo) / (b.up - b.lo)
    rows = []
    for _, e in E.iterrows():
        s = 1 if e.side == "long" else -1
        t0 = pd.Timestamp(f"{e.date} {e.start_et}", tz="America/New_York").tz_convert("UTC")
        stamp = t0.floor("min")
        if stamp not in b.index:
            continue
        i = b.index.get_loc(stamp)
        r = b.iloc[i]
        if not np.isfinite(r.atr) or r.atr <= 0:
            continue
        w = b.iloc[max(0, i - 9): i + 1]
        walk = int(((w.low <= w.lo) if s > 0 else (w.high >= w.up)).sum())
        f = {"slope9_against": -s * (r.ema9 - b.ema9.iloc[i - 3]) / r.atr,
             "below_ema9": -s * (r.close - r.ema9) / r.atr,
             "ema9_20_against": -s * (r.ema9 - r.ema20) / r.atr,
             "walk_against_10": walk,
             "bbpos_against": -s * (r.bbpos - 0.5)}
        # reversed trade, exit on EMA9 close-cross against the reversed side
        rs = -s; day = stamp.tz_convert("America/New_York").date()
        fut = b.iloc[i + 1: i + 61]
        fut = fut[fut.index.tz_convert("America/New_York").date == day]
        # armed_v2: v1 exited on bar 1 because price already sat on the taken
        # side of EMA9 at entry (median below_ema9 < 0), so the reversed
        # position was "crossed" immediately -- a degenerate rule. Now the exit
        # ARMS only after the outer band is touched in the reversed side's
        # favour, then fires on the first close back across EMA9 (or mid BB).
        touch = fut[(fut.low <= fut.lo) if rs < 0 else (fut.high >= fut.up)]
        ex = exm = None
        if len(touch):
            after = fut.loc[touch.index[0]:]
            cr = after[(rs * (after.close - after.ema9)) < 0]
            midbb = (after.up + after.lo) / 2
            cm = after[(rs * (after.close - midbb)) < 0]
            ex = cr.iloc[0] if len(cr) else after.iloc[-1]
            exm = cm.iloc[0] if len(cm) else after.iloc[-1]
        elif len(fut):
            ex = exm = fut.iloc[-1]
        rev = rs * (ex.close - e.first_fill) * 100 if ex is not None else np.nan
        revm = rs * (exm.close - e.first_fill) * 100 if exm is not None else np.nan
        armed = bool(len(touch))
        rows.append({**e.to_dict(), **f, "rev_ema9_c": rev,
                     "rev_ema9_$": rev * e.max_qty / max(e.fills, 1) / 100 if np.isfinite(rev) else np.nan,
                     "rev_midbb_$": revm * e.max_qty / max(e.fills, 1) / 100 if np.isfinite(revm) else np.nan,
                     "armed": armed,
                     "rev_bars": (b.index.get_loc(ex.name) - i) if ex is not None else np.nan})
    d = pd.DataFrame(rows)
    pd.set_option("display.width", 220)
    print(f"== {a.symbol}: {len(d)} episodes with bar context (of {len(E)}) ==")
    try:
        from scipy.stats import mannwhitneyu
    except ImportError:
        mannwhitneyu = None
    feats = ["slope9_against", "below_ema9", "ema9_20_against", "walk_against_10", "bbpos_against"]
    out = []
    for f_ in feats:
        x, y = d.loc[d.wrong_way, f_], d.loc[~d.wrong_way, f_]
        out.append({"feature": f_, "wrong_way_median": x.median(), "other_median": y.median(),
                    "wrong_way_mean": x.mean(), "other_mean": y.mean(),
                    "mw_p": mannwhitneyu(x, y).pvalue if mannwhitneyu else np.nan})
    print("\n-- AT FIRST ENTRY (last closed bar): positive = trending against the side taken --")
    print(pd.DataFrame(out).to_string(index=False, float_format=lambda v: f"{v:.3f}"))
    print(f"   {len(feats)} features: Bonferroni bar p < {0.05/len(feats):.3f}")
    print("\n-- wrong-way share by walk_against_10 (bars touching the outer band against you) --")
    d["walk_bin"] = pd.cut(d.walk_against_10, [-1, 0, 2, 10], labels=["0", "1-2", "3+"])
    print(d.groupby("walk_bin", observed=True).agg(n=("wrong_way", "size"), wrong_way_share=("wrong_way", "mean"),
          realized_mean=("realized_$", "mean"), rev_ema9_mean=("rev_ema9_$", "mean")).to_string(float_format=lambda v: f"{v:.3f}"))
    print("\n-- REVERSED at first fill; exit arms on an outer-band touch in its favour, then first close back across EMA9 or mid BB (60-bar cap); $ at average fill size --")
    for lab, m in (("all episodes", d.index == d.index), ("wrong-way (HINDSIGHT split)", d.wrong_way),
                   ("walk_against_10 >= 3 (known at entry)", d.walk_against_10 >= 3),
                   ("walk_against_10 == 0 (known at entry)", d.walk_against_10 == 0)):
        s_ = d[m]
        rv = boot(s_["rev_ema9_$"], s_.date); rm = boot(s_["rev_midbb_$"], s_.date); ac = boot(s_["realized_$"], s_.date)
        print(f"  {lab:40s} n {len(s_):4d}  rev/EMA9 {rv[0]:7.2f} [{rv[1]:6.2f},{rv[2]:6.2f}]  rev/midBB {rm[0]:7.2f} [{rm[1]:6.2f},{rm[2]:6.2f}]  "
              f"yours {ac[0]:7.2f} [{ac[1]:6.2f},{ac[2]:6.2f}]  armed {s_.armed.mean():.2f}  med bars {s_.rev_bars.median():.0f}")
    d.to_csv(f"reports/episode_bands_{a.symbol}.csv", index=False)
    print(f"\n  CSV: reports/episode_bands_{a.symbol}.csv")


if __name__ == "__main__":
    main()
