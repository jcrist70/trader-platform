"""walk_depth_v1 -- does waiting for more band touches improve a fade, and do
ladders (enter at touch a, add at touch b) beat single entries?

    python -m qflow.walk_depth --symbol RGTI

WALK (per side, per session, closed 1-min bars, BB 20/2 reset each session):
  down-walk touch = low <= lower band; up-walk touch = high >= upper band.
  A walk continues while touches keep coming; it ENDS at the first close back
  across the mid band, or after 10 bars with no touch. k = running touch count.
FADE at touch k: enter at that bar's close against the walk (long a down-walk).
EXITS, all causal:
  MID   first close back across the mid band after entry (the walk's end in the
        fade's favour), cap 60 bars / session end
  H15, H30   fixed holds
Per k = 1..10: n, gross and net cents (net = minus the bar's mean spread),
session-bootstrap CI, win share, mean worst adverse excursion before exit,
and SURVIVAL P(walk reaches k+1 | reached k).
LADDERS a->b (and 3->5->7): 1 unit at touch a; +1 unit at touch b if the walk
gets there; everything exits at MID. Compared per walk-reaching-a with single
entry at a (1 unit) and 2 units at a. $ at 1000 shares per unit.
All results split DISCOVERY (first half of sessions) / CONFIRM (second half).
"""
import argparse
import numpy as np
import pandas as pd
from . import io as qio
from .config import BARS_DIR
from .session import in_rth, to_exchange

rng = np.random.default_rng(20260916)
KMAX, CAP = 10, 60
LADDERS = [(3, 5), (3, 7), (4, 7), (5, 8), (3, 10), (3, 5, 7)]


def boot(v, day, B=2000):
    v = np.asarray(v, float); day = np.asarray(day); ok = np.isfinite(v); v, day = v[ok], day[ok]
    if len(v) < 10:
        return np.nan, np.nan, np.nan, len(v)
    u, day = np.unique(day, return_inverse=True); D = len(u)
    cnt = np.bincount(day, minlength=D).astype(float); sm = np.bincount(day, weights=v, minlength=D)
    W = rng.multinomial(D, np.full(D, 1 / D), size=B)
    mb = (W @ sm) / np.maximum(W @ cnt, 1)
    return v.mean(), *np.percentile(mb, [2.5, 97.5]), len(v)


def session_events(c, h, l, up, lo, mid, spr, dayid):
    n = len(c); ev = []; walks = []
    for s, touch_arr in ((1, l <= lo), (-1, h >= up)):
        cnt, last, wid, entries = 0, -99, 0, []
        for i in range(n):
            if not np.isfinite(mid[i]):
                continue
            if cnt > 0 and ((s * (c[i] - mid[i]) >= 0) or (i - last > 10)):
                walks.append((dayid, s, cnt)); cnt = 0
            if touch_arr[i]:
                cnt += 1; last = i
                if cnt == 1:
                    wid += 1
                if cnt <= KMAX:
                    # exits
                    j = i + 1
                    while j < n and j - i <= CAP and s * (c[j] - mid[j]) < 0:
                        j += 1
                    j = min(j, n - 1)
                    seg = l[i + 1:j + 1] if s > 0 else h[i + 1:j + 1]
                    mae = (s * (seg.min() if s > 0 else seg.max()) - s * c[i]) * 100 if len(seg) else 0.0
                    rec = {"day": dayid, "side": s, "walk": f"{dayid}-{s}-{wid}", "k": cnt, "i": i,
                           "entry": c[i], "spread_c": 100 * spr[i],
                           "mid_exit": c[j] if j > i else np.nan, "mid_bars": j - i, "mae_c": mae}
                    for H in (15, 30):
                        rec[f"h{H}_exit"] = c[i + H] if i + H < n else np.nan
                    ev.append(rec)
        if cnt > 0:
            walks.append((dayid, s, cnt))
    return ev, walks


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("--symbol", default="RGTI"); a = ap.parse_args()
    b = qio.load_symbol(BARS_DIR, a.symbol)
    b = b[in_rth(b.index - pd.Timedelta(minutes=1))].sort_index()
    b["day"] = pd.factorize(pd.Index(to_exchange(b.index).date), sort=True)[0]
    spr = b["spread_mean"] if "spread_mean" in b else pd.Series(0.01, index=b.index)
    EV, WK = [], []
    for d, g in b.groupby("day"):
        c = g.close.to_numpy(float)
        m = pd.Series(c).rolling(20).mean().to_numpy(); sd = pd.Series(c).rolling(20).std().to_numpy()
        ev, wk = session_events(c, g.high.to_numpy(float), g.low.to_numpy(float), m + 2 * sd, m - 2 * sd, m,
                                spr.loc[g.index].to_numpy(float), d)
        EV += ev; WK += wk
    e = pd.DataFrame(EV); w = pd.DataFrame(WK, columns=["day", "side", "max_k"])
    D = b.day.max() + 1
    for x in ("mid", "h15", "h30"):
        e[f"{x}_gross_c"] = 100 * e.side * (e[f"{x}_exit"] - e.entry)
        e[f"{x}_net_c"] = e[f"{x}_gross_c"] - e.spread_c
    print(f"== {a.symbol}: {D} sessions, {len(w):,} walks, {len(e):,} touch events ==")
    fm = lambda v: f"{v:.3f}"
    pd.set_option("display.width", 230)
    for part, pm in (("DISCOVERY", e.day < D // 2), ("CONFIRM", e.day >= D // 2)):
        wp = w[(w.day < D // 2) if part == "DISCOVERY" else (w.day >= D // 2)]
        rows = []
        for k in range(1, KMAX + 1):
            s = e[pm & (e.k == k)]
            reach_k = (wp.max_k >= k).sum(); reach_k1 = (wp.max_k >= k + 1).sum()
            r = {"k": k, "n": len(s), "P(reach k+1|k)": reach_k1 / reach_k if reach_k else np.nan}
            for x in ("mid", "h15", "h30"):
                g_ = boot(s[f"{x}_net_c"], s.day)
                r.update({f"{x}_net": g_[0], f"{x}_lo": g_[1], f"{x}_hi": g_[2]})
            r["mid_gross"] = s.mid_gross_c.mean(); r["mid_win"] = (s.mid_gross_c > 0).mean()
            r["mid_bars_med"] = s.mid_bars.median(); r["mae_mean_c"] = s.mae_c.mean()
            rows.append(r)
        print(f"\n-- {part}: fade entered at touch k (cents/share; net = after spread) --")
        print(pd.DataFrame(rows).to_string(index=False, float_format=fm))

        lrows = []
        for lad in LADDERS:
            first = e[pm & (e.k == lad[0])].set_index("walk")
            tot = pd.Series(0.0, index=first.index); units = pd.Series(1.0, index=first.index)
            tot += first.mid_net_c
            for kk in lad[1:]:
                add = e[pm & (e.k == kk)].set_index("walk")
                add = add[add.index.isin(first.index)]
                # exit shared with the first entry (first close back across mid after it)
                exit_px = first.loc[add.index, "mid_exit"]
                tot.loc[add.index] += 100 * add.side * (exit_px - add.entry) - add.spread_c
                units.loc[add.index] += 1
            lb = boot(tot, first.day); sb = boot(first.mid_net_c, first.day)
            lrows.append({"ladder": "->".join(map(str, lad)), "walks": len(first),
                          "adds_filled_share": float((units > 1).mean()),
                          "ladder_$": lb[0] * 10, "l_lo": lb[1] * 10, "l_hi": lb[2] * 10,
                          "single_at_first_$": sb[0] * 10, "s_lo": sb[1] * 10, "s_hi": sb[2] * 10,
                          "two_units_at_first_$": sb[0] * 20})
        print(f"\n-- {part}: ladders, $ per walk reaching the first touch, 1000 shares per unit, net of spread, exit MID --")
        print(pd.DataFrame(lrows).to_string(index=False, float_format=lambda v: f"{v:.2f}"))
    e.to_csv(f"reports/walk_depth_{a.symbol}.csv", index=False)
    print(f"\n  CSV: reports/walk_depth_{a.symbol}.csv")


if __name__ == "__main__":
    main()
