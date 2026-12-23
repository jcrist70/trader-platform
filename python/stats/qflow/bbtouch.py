"""
PROBE C -- band-touch entry, walk-state hold, warning exit.

    python -m qflow.bbtouch
    python -m qflow.bbtouch --sweep
    python -m qflow.bbtouch --touch 1.0 --warn-at 3 --min-age 5 --detail

THE CHANGE THAT MATTERS
-----------------------
Every walk result so far conditioned on walks that HAPPENED. That is
survivorship: it answers "given a walk, how did it go", not "given I entered,
how did it go". The inception probe showed the walk itself cannot be predicted
at bar 0 -- the best signature reached 8% precision at 1.5 fires a session.

But you do not need to predict it. You enter on the band touch, which is
always available and needs no forecast. The system's job is then narrow and
answerable: HOLD or GET OUT.

So this counts EVERY touch, including the ones that go nowhere, and measures
what the walk-state hold plus warning exit actually returns.

    entry    bar where |bb_pos| crosses up through the touch level
    hold     while the walk state survives
    exit     the FIRST of:
               warning     warn-at conditions with min-age bars since ENTRY
               state break close crosses back through EMA9
               timeout     max_bars
               session end
    result   ATR captured, measured from the entry price

WHAT TO OPTIMISE
----------------
Not capture share -- that number always favours waiting longer and ignores the
trades you never reach. The table reports ATR per trade, trades per session,
ATR per session, and win rate together. Max profit and max repeatability pull
against each other and you can see the trade-off directly.
"""
from __future__ import annotations

import argparse

import numpy as np
import pandas as pd

from . import io as qio
from .config import BARS_DIR, PRIMARY
from .inception import score_bars
from .walks import indicators

NOTIONAL = 16000.0


def run(f, touch=1.0, warn_at=3, min_age=5, max_bars=40, ema_break=True,
        min_hold=1, min_score=0, stop_atr=0.0, scores=None):
    """Every band touch, held under the walk state, exited on the warning."""
    bb = f["bb_pos"].to_numpy()
    rz = f["range_z"].to_numpy()
    ins = f["inside"].to_numpy()
    body = f["body"].to_numpy()
    tsi = f["tsi"].to_numpy()
    c = f["_close"].to_numpy()
    ema = f["ema9"].to_numpy()
    atr_ = f["_atr"].to_numpy()
    day = f["_day"].to_numpy()
    n = len(f)

    # inception-signature gate: take the touch only when the bar also carries
    # the walk-start signature. Touches alone are net negative; this is the
    # filter the inception work exists to supply.
    if scores is None:
        scores = {"up": score_bars(f, "up")[0].to_numpy(),
                  "down": score_bars(f, "down")[0].to_numpy()}
    trades = []
    i = 1
    while i < n - 1:
        up_touch = bb[i] >= touch and bb[i - 1] < touch
        dn_touch = bb[i] <= -touch and bb[i - 1] > -touch
        if not (up_touch or dn_touch) or not np.isfinite(atr_[i]) or atr_[i] <= 0:
            i += 1
            continue
        sgn = 1 if up_touch else -1
        sc = scores["up"][i] if sgn > 0 else scores["down"][i]
        if min_score and sc < min_score:
            i += 1
            continue
        entry, a0, i0 = c[i], atr_[i], i
        best = bb[i]
        why, j = "eod", i
        for k in range(1, max_bars + 1):
            j = i0 + k
            if j >= n or day[j] != day[i0]:
                j = min(j, n - 1) - 1
                why = "eod"
                break
            best = max(best, bb[j]) if sgn > 0 else min(best, bb[j])
            # hard stop first -- the EMA9 cross is a slow stop and gave back
            # 1.12 ATR per loser in the ungated run
            if stop_atr > 0 and (c[j] - entry) * sgn / a0 <= -stop_atr:
                why = "stop"
                break
            if ema_break and ((c[j] < ema[j]) if sgn > 0 else (c[j] > ema[j])):
                why = "state"
                break
            if k >= max(min_age, min_hold):
                cnt = 0
                cnt += 1 if (bb[j] < best - 0.10 if sgn > 0
                             else bb[j] > best + 0.10) else 0
                cnt += 1 if rz[j] < 0 else 0
                cnt += 1 if ins[j] > 0 else 0
                cnt += 1 if (body[j] < 0 if sgn > 0 else body[j] > 0) else 0
                cnt += 1 if (tsi[j] > 20 if sgn > 0 else tsi[j] < -20) else 0
                if cnt >= warn_at:
                    why = "warning"
                    break
            if k == max_bars:
                why = "timeout"
        atr_gain = (c[j] - entry) * sgn / a0
        trades.append({"i": i0, "side": "up" if sgn > 0 else "down",
                       "bars": j - i0, "atr": atr_gain, "why": why,
                       "score": sc, "price": entry, "day": day[i0]})
        i = j + 1
    return pd.DataFrame(trades)


def report(t, f, label=""):
    if t.empty:
        print("  no trades")
        return None
    sessions = pd.Series(f["_day"]).nunique()
    med_px = float(f["_close"].median())
    shares = min(1000.0, NOTIONAL / med_px)
    # ATR -> dollars, using each trade's own price
    atr_frac = float((f["_atr"] / f["_close"]).median())
    dollars = t["atr"] * atr_frac * med_px * shares
    out = {
        "trades": len(t), "per_session": len(t) / sessions,
        "atr_med": t["atr"].median(), "atr_mean": t["atr"].mean(),
        "win": (t["atr"] > 0).mean(),
        "atr_per_session": t["atr"].sum() / sessions,
        "usd_per_session": dollars.sum() / sessions,
        "usd_per_trade": dollars.mean(),
        "bars": t["bars"].median(),
    }
    if label:
        print(f"\n  {label}")
    print(f"    trades {out['trades']:,}  ({out['per_session']:.1f}/session, "
          f"median {out['bars']:.0f} bars)")
    print(f"    ATR   median {out['atr_med']:+.2f}  mean {out['atr_mean']:+.2f}"
          f"  win {out['win']:.1%}")
    print(f"    $/trade {out['usd_per_trade']:+.2f}   "
          f"$/session {out['usd_per_session']:+.2f}")
    print(f"    exits: "
          + "  ".join(f"{k} {v:.0%}" for k, v in
                      t['why'].value_counts(normalize=True).items()))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--symbol", default=PRIMARY)
    ap.add_argument("--touch", type=float, default=1.0)
    ap.add_argument("--warn-at", type=int, default=3)
    ap.add_argument("--min-age", type=int, default=5)
    ap.add_argument("--max-bars", type=int, default=40)
    ap.add_argument("--no-ema-break", action="store_true")
    ap.add_argument("--min-score", type=int, default=0,
                    help="require this many inception-signature conditions "
                         "at the touch bar (0-8). This is the gate.")
    ap.add_argument("--stop-atr", type=float, default=0.0,
                    help="hard stop in ATR from entry. 0 = EMA9 break only")
    ap.add_argument("--sweep", action="store_true")
    ap.add_argument("--sweep-gate", action="store_true",
                    help="grid the gate and the stop -- the tightening")
    ap.add_argument("--detail", action="store_true")
    a = ap.parse_args()

    b = qio.load_symbol(BARS_DIR, a.symbol).sort_index()
    b = b[~b.index.duplicated(keep="last")]
    f = indicators(b)
    sessions = pd.Series(f["_day"]).nunique()
    print(f"{len(b):,} bars, {sessions} sessions")


    if a.sweep_gate:
        sc = {"up": score_bars(f, "up")[0].to_numpy(),
              "down": score_bars(f, "down")[0].to_numpy()}
        med_px = float(f["_close"].median())
        shares = min(1000.0, NOTIONAL / med_px)
        atr_frac = float((f["_atr"] / f["_close"]).median())
        print(f"\n{'=' * 94}")
        print("TIGHTENING -- inception gate x hard stop  "
              f"(touch {a.touch}, warn-at {a.warn_at}, min-age {a.min_age})")
        print("=" * 94)
        print(f"\n  {'gate':>5}{'stop':>7}{'trades':>9}{'/sess':>7}"
              f"{'ATR med':>9}{'win':>7}{'ATR/sess':>10}{'$/sess':>10}"
              f"{'$/trade':>9}{'stopped':>9}")
        best = None
        for gmin in (0, 4, 5, 6, 7):
            for stop in (0.0, 0.4, 0.6, 0.8):
                t = run(f, a.touch, a.warn_at, a.min_age, a.max_bars,
                        not a.no_ema_break, min_score=gmin,
                        stop_atr=stop, scores=sc)
                if len(t) < 100:
                    continue
                usd = t["atr"] * atr_frac * med_px * shares
                o = {"gate": gmin, "stop": stop, "n": len(t),
                     "per": len(t) / sessions, "med": t["atr"].median(),
                     "win": (t["atr"] > 0).mean(),
                     "atr_s": t["atr"].sum() / sessions,
                     "usd_s": usd.sum() / sessions,
                     "usd_t": usd.mean(),
                     "stopped": (t["why"] == "stop").mean()}
                print(f"  {gmin:>5}{stop:>7.1f}{o['n']:>9,}{o['per']:>7.1f}"
                      f"{o['med']:>9.2f}{o['win']:>7.1%}{o['atr_s']:>10.2f}"
                      f"{o['usd_s']:>10.2f}{o['usd_t']:>9.2f}"
                      f"{o['stopped']:>9.0%}")
                if best is None or o["usd_s"] > best["usd_s"]:
                    best = o
        if best:
            print(f"\n  best $/session: gate {best['gate']}, "
                  f"stop {best['stop']} ATR  ->  ${best['usd_s']:,.2f} on "
                  f"{best['per']:.1f} trades, win {best['win']:.0%}")
            print("  gate 0 / stop 0.0 is the ungated baseline. If nothing")
            print("  beats it, the signature does not select better touches.")
        return

    if not a.sweep:
        t = run(f, a.touch, a.warn_at, a.min_age, a.max_bars,
                not a.no_ema_break, min_score=a.min_score,
                stop_atr=a.stop_atr)
        print(f"\n{'=' * 72}")
        print(f"BAND TOUCH {a.touch} -> walk hold -> warning "
              f"(warn-at {a.warn_at}, min-age {a.min_age})")
        print("=" * 72)
        report(t, f, "ALL TOUCHES")
        for s, g in t.groupby("side"):
            report(g, f, s.upper())
        if a.detail:
            print(f"\n  {'exit reason':<12}{'n':>7}{'ATR med':>10}{'win':>8}")
            for w, g in t.groupby("why"):
                print(f"  {w:<12}{len(g):>7}{g['atr'].median():>10.2f}"
                      f"{(g['atr'] > 0).mean():>8.1%}")
            print("\n  If 'state' exits dominate and lose, the EMA9 break is")
            print("  too tight. If 'timeout' dominates, raise --max-bars.")
        return

    print(f"\n{'=' * 92}")
    print("SWEEP -- profit and repeatability pull against each other")
    print("=" * 92)
    print(f"\n  {'touch':>6}{'warn':>6}{'age':>5}{'trades':>8}{'/sess':>7}"
          f"{'ATR med':>9}{'win':>7}{'ATR/sess':>10}{'$/sess':>10}"
          f"{'$/trade':>9}")
    rows = []
    for touch in (0.8, 1.0, 1.2):
        for wa in (2, 3, 4):
            for ma in (3, 5, 7, 9):
                t = run(f, touch, wa, ma, a.max_bars, not a.no_ema_break)
                if len(t) < 200:
                    continue
                o = {}
                sess = sessions
                med_px = float(f["_close"].median())
                shares = min(1000.0, NOTIONAL / med_px)
                atr_frac = float((f["_atr"] / f["_close"]).median())
                usd = t["atr"] * atr_frac * med_px * shares
                o = {"touch": touch, "warn": wa, "age": ma,
                     "trades": len(t), "per_sess": len(t) / sess,
                     "atr_med": t["atr"].median(),
                     "win": (t["atr"] > 0).mean(),
                     "atr_sess": t["atr"].sum() / sess,
                     "usd_sess": usd.sum() / sess,
                     "usd_trade": usd.mean()}
                rows.append(o)
                print(f"  {touch:>6.1f}{wa:>6}{ma:>5}{o['trades']:>8,}"
                      f"{o['per_sess']:>7.1f}{o['atr_med']:>9.2f}"
                      f"{o['win']:>7.1%}{o['atr_sess']:>10.2f}"
                      f"{o['usd_sess']:>10.2f}{o['usd_trade']:>9.2f}")
    if rows:
        r = pd.DataFrame(rows)
        best_tot = r.loc[r["usd_sess"].idxmax()]
        best_rep = r.loc[r["win"].idxmax()]
        best_pt = r.loc[r["usd_trade"].idxmax()]
        print(f"\n  most $/session   touch {best_tot['touch']} "
              f"warn {int(best_tot['warn'])} age {int(best_tot['age'])}  "
              f"${best_tot['usd_sess']:,.2f} on "
              f"{best_tot['per_sess']:.1f} trades, win {best_tot['win']:.0%}")
        print(f"  most repeatable  touch {best_rep['touch']} "
              f"warn {int(best_rep['warn'])} age {int(best_rep['age'])}  "
              f"win {best_rep['win']:.0%}, ${best_rep['usd_sess']:,.2f}/session")
        print(f"  most $/trade     touch {best_pt['touch']} "
              f"warn {int(best_pt['warn'])} age {int(best_pt['age'])}  "
              f"${best_pt['usd_trade']:,.2f} on "
              f"{best_pt['per_sess']:.1f} trades")
        print("\n  Pick from the trade-off, not from one column. A setting")
        print("  with 3 trades a session and a 40% win rate is unlivable even")
        print("  if the dollars look good.")


if __name__ == "__main__":
    main()
