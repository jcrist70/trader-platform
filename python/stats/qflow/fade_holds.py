"""fade_holds_v1 -- every band walk >= 3 touches, fade it, hold H bars.

    python -m qflow.fade_holds --symbol RGTI

Bars: 1-min, RTH only, right-edge stamped. BB(20,2) on close.
SIGNAL at bar t (known at t's close): of the last 10 bars (t-9..t),
  >= 3 had low <= lower band  -> LONG  (fade a walk down)
  >= 3 had high >= upper band -> SHORT (fade a walk up)
Only the bar where the count FIRST reaches 3 (from < 3) is an event, so one
walk gives one trade. Entry = close of t. Exit = close of t+H, same session.
H = 1, 2, 3, 5, 8, 10, 15, 20, 30, 45, 60 bars.

Reported per H, cents per share:
  gross       side * (close[t+H] - close[t])
  net         gross - bar mean spread at t (half spread in + half out)
  baseline    the same side and H from EVERY bar (drift of just being long/short)
  excess      gross - baseline
Session-bootstrap 95% CIs. HOLD-TIME SELECTION IS A SEARCH over 11 values:
H is chosen on the first half of sessions (DISCOVERY) and reported on the
second half (CONFIRM), so the reported best is not tuned on the data it is
scored on. Entry at the signal bar's close assumes a fill at that print.
"""
import argparse
import numpy as np
import pandas as pd
from . import io as qio
from .config import BARS_DIR
from .session import in_rth, to_exchange

HS = (1, 2, 3, 5, 8, 10, 15, 20, 30, 45, 60)
rng = np.random.default_rng(20260916)


def boot(v, day, B=2000):
    v = np.asarray(v, float); day = np.asarray(day); ok = np.isfinite(v); v, day = v[ok], day[ok]
    if len(v) < 10:
        return np.nan, np.nan, np.nan, len(v)
    D = int(day.max()) + 1
    cnt = np.bincount(day, minlength=D).astype(float); sm = np.bincount(day, weights=v, minlength=D)
    W = rng.multinomial(D, np.full(D, 1 / D), size=B)
    mb = (W @ sm) / np.maximum(W @ cnt, 1)
    return v.mean(), *np.percentile(mb, [2.5, 97.5]), len(v)


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("--symbol", default="RGTI"); a = ap.parse_args()
    b = qio.load_symbol(BARS_DIR, a.symbol)
    b = b[in_rth(b.index - pd.Timedelta(minutes=1))].sort_index()
    day = pd.factorize(pd.Index(to_exchange(b.index).date), sort=True)[0]
    b["day"] = day
    g = b.groupby("day")
    c = b["close"]
    mid = g["close"].transform(lambda x: x.rolling(20).mean())   # bands reset each session
    sd = g["close"].transform(lambda x: x.rolling(20).std())
    up, lo = mid + 2 * sd, mid - 2 * sd
    tl = (b["low"] <= lo).astype(float).where(mid.notna())
    th = (b["high"] >= up).astype(float).where(mid.notna())
    nl = tl.groupby(day).transform(lambda x: x.rolling(10).sum())
    nh = th.groupby(day).transform(lambda x: x.rolling(10).sum())
    prev_l, prev_h = nl.groupby(day).shift(1), nh.groupby(day).shift(1)
    ev_long = (nl >= 3) & (prev_l < 3)
    ev_short = (nh >= 3) & (prev_h < 3)
    spread_c = 100 * b["spread_mean"] if "spread_mean" in b else pd.Series(1.0, index=b.index)
    D = day.max() + 1
    disc = day < D // 2
    print(f"== {a.symbol}: {len(b):,} bars, {D} sessions; events long {int(ev_long.sum())}, short {int(ev_short.sum())} "
          f"({(ev_long.sum() + ev_short.sum()) / D:.1f}/session)")

    rows = []
    for H in HS:
        fwd = g["close"].shift(-H) - c                               # NaN past session end
        for lab, ev, s in (("long (fade walk down)", ev_long, 1), ("short (fade walk up)", ev_short, -1)):
            m = ev & fwd.notna()
            gross = 100 * s * fwd[m]
            net = gross - spread_c[m]
            base_all = 100 * s * fwd[fwd.notna()]
            for part, pm in (("ALL", np.ones(len(b), bool)), ("DISCOVERY", disc), ("CONFIRM", ~disc)):
                pmm = pd.Series(pm, index=b.index)
                sel = m & pmm
                gv = 100 * s * fwd[sel]; nv = gv - spread_c[sel]
                bs = boot(base_all[pmm[fwd.notna()]], day[(fwd.notna() & pmm).to_numpy()])
                gb, nb = boot(gv, day[sel.to_numpy()]), boot(nv, day[sel.to_numpy()])
                rows.append({"part": part, "side": lab, "H": H, "n": gb[3],
                             "gross_c": gb[0], "g_lo": gb[1], "g_hi": gb[2],
                             "net_c": nb[0], "n_lo": nb[1], "n_hi": nb[2],
                             "baseline_c": bs[0], "excess_c": gb[0] - bs[0],
                             "win_gross": float((gv > 0).mean()) if len(gv) else np.nan})
        # both sides pooled
        fwdv = fwd
        gl = 100 * fwdv[ev_long & fwdv.notna()]; gs = -100 * fwdv[ev_short & fwdv.notna()]
        allg = pd.concat([gl, gs]).sort_index()
        alln = allg - spread_c[allg.index]
        dd = pd.Series(day, index=b.index)[allg.index].to_numpy()
        for part, pm in (("ALL", np.ones(len(allg), bool)), ("DISCOVERY", dd < D // 2), ("CONFIRM", dd >= D // 2)):
            gb, nb = boot(allg[pm], dd[pm]), boot(alln[pm], dd[pm])
            rows.append({"part": part, "side": "BOTH", "H": H, "n": gb[3], "gross_c": gb[0], "g_lo": gb[1], "g_hi": gb[2],
                         "net_c": nb[0], "n_lo": nb[1], "n_hi": nb[2], "baseline_c": np.nan, "excess_c": np.nan,
                         "win_gross": float((allg[pm] > 0).mean())})
    r = pd.DataFrame(rows)
    pd.set_option("display.width", 220)
    fm = lambda v: f"{v:.3f}"
    for part in ("DISCOVERY", "CONFIRM", "ALL"):
        print(f"\n-- {part} ({'sessions 1..' + str(D // 2) if part == 'DISCOVERY' else ('sessions ' + str(D // 2 + 1) + '..' + str(D) if part == 'CONFIRM' else 'all sessions')}) --")
        print(r[r.part == part].drop(columns="part").to_string(index=False, float_format=fm))
    print("\n-- HOLD TIME CHOSEN ON DISCOVERY, SCORED ON CONFIRM (net of spread) --")
    for side in ("long (fade walk down)", "short (fade walk up)", "BOTH"):
        dsc = r[(r.part == "DISCOVERY") & (r.side == side)]
        best = dsc.loc[dsc.net_c.idxmax()]
        cf = r[(r.part == "CONFIRM") & (r.side == side) & (r.H == best.H)].iloc[0]
        print(f"  {side:24s} best H on discovery {int(best.H):3d} (net {best.net_c:.3f} c)  ->  confirm net {cf.net_c:.3f} c "
              f"[{cf.n_lo:.3f}, {cf.n_hi:.3f}]  gross {cf.gross_c:.3f}  n {int(cf.n)}")
    r.to_csv(f"reports/fade_holds_{a.symbol}.csv", index=False)
    print(f"\n  CSV: reports/fade_holds_{a.symbol}.csv   (1000 shares: $ = cents x 10)")


if __name__ == "__main__":
    main()
