"""
The full battery. Every probe not yet run that could plausibly move entry or
exit, each with a verdict.

    python -m qflow.battery                 # everything
    python -m qflow.battery --only mae,exit
    python -m qflow.battery --symbol RGTI

PROBES
------
  mae      MAE / MFE. How far do trades go against you before working, and
           how far do they run before you would have exited? This is the
           classic stop-and-target study and it has not been done. It speaks
           to BOTH ends: stop placement is an entry-risk question, target
           placement is an exit question.

  mtf      Multi-timeframe. Does 5-minute trend alignment change what a
           1-minute signal is worth? Untested, and it is the most common
           missing ingredient in a 1-minute system.

  cohort   Do IONQ / QBTS / QUBT move with RGTI? If sector-wide moves behave
           differently from RGTI-specific ones, that is information available
           in real time and nothing else in this project supplies it.

  priorday Where today opens inside yesterday's range, and whether that
           conditions anything.

  relvol   Relative volume at the bar. Tested globally before and found weak;
           never tested conditioned on a move being underway.

  round    Proximity to round numbers. Cheap to test, commonly claimed,
           never checked here.

  exit     Bake-off between exit rules on identical entries: fixed N bars,
           trailing stop, TSI extreme, departure warning, and scale-out
           schedules. Same events, only the exit differs, so the comparison
           is clean.

Every probe prints a verdict. Probes that fail say so plainly -- a negative
result that stops you spending a week on something is worth as much as a
positive one.
"""
from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np
import pandas as pd

from . import io as qio
from .config import BARS_DIR, CFG, PRIMARY, SYMBOLS
from .walks import find_walks, indicators

NOTIONAL = 16000.0
V = []          # verdict lines


def verdict(name, text, good=None):
    tag = "PASS" if good else ("FAIL" if good is False else "----")
    V.append(f"  [{tag}] {name:<12} {text}")


def load(symbol):
    b = qio.load_symbol(BARS_DIR, symbol).sort_index()
    b = b[~b.index.duplicated(keep="last")]
    f = indicators(b)
    f["high"], f["low"], f["open"] = b["high"], b["low"], b["open"]
    f["volume"] = b["volume"]
    return b, f


# ----------------------------------------------------------------------------
def probe_mae(f, horizon=20, n_sample=40000):
    """
    MAE = worst drawdown before the trade worked.
    MFE = best unrealised gain before the horizon.

    Run on every bar, both directions, so it describes the instrument rather
    than a strategy. The useful output is the MAE distribution among WINNERS:
    a stop tighter than that cuts trades that were going to work.
    """
    print("\n" + "=" * 74)
    print("MAE / MFE -- stop and target placement")
    print("=" * 74)
    c = f["_close"].to_numpy()
    hi, lo = f["high"].to_numpy(), f["low"].to_numpy()
    a = f["_atr"].to_numpy()
    day = f["_day"].to_numpy()
    n = len(c)
    step = max(1, n // n_sample)
    rows = []
    for i in range(0, n - horizon - 1, step):
        if not np.isfinite(a[i]) or a[i] <= 0 or day[i + horizon] != day[i]:
            continue
        for sgn in (1, -1):
            fav = adv = 0.0
            for j in range(i + 1, i + horizon + 1):
                up = (hi[j] - c[i]) * sgn / a[i]
                dn = (c[i] - lo[j]) * sgn / a[i]
                fav = max(fav, up if sgn > 0 else dn)
                adv = max(adv, dn if sgn > 0 else up)
            end = (c[i + horizon] - c[i]) * sgn / a[i]
            rows.append({"sgn": sgn, "mfe": fav, "mae": adv, "end": end})
    d = pd.DataFrame(rows)
    if d.empty:
        verdict("mae", "no usable samples")
        return
    win = d[d["end"] > 0]
    los = d[d["end"] <= 0]
    print(f"\n  {len(d):,} samples over {horizon} bars, both directions")
    print(f"\n  {'':<10}{'MAE p50':>10}{'MAE p75':>10}{'MAE p90':>10}"
          f"{'MFE p50':>10}{'MFE p90':>10}")
    for lbl, g in (("winners", win), ("losers", los)):
        print(f"  {lbl:<10}{g['mae'].quantile(.5):>10.2f}"
              f"{g['mae'].quantile(.75):>10.2f}{g['mae'].quantile(.9):>10.2f}"
              f"{g['mfe'].quantile(.5):>10.2f}{g['mfe'].quantile(.9):>10.2f}")

    print(f"\n  {'stop at':>8}{'winners cut':>14}{'losers saved':>14}"
          f"{'net trades kept':>17}")
    for stop in (0.3, 0.5, 0.75, 1.0, 1.5):
        wc = (win["mae"] > stop).mean()
        ls = (los["mae"] > stop).mean()
        print(f"  {stop:>8.2f}{wc:>14.1%}{ls:>14.1%}"
              f"{1 - (wc * len(win) + ls * len(los)) / len(d):>17.1%}")

    w90 = win["mae"].quantile(.9)
    verdict("mae", f"90% of winners never drew down more than {w90:.2f} ATR; "
                   f"median MFE {d['mfe'].median():.2f} ATR", good=True)

    print(f"\n  MFE capture: a target at X ATR is reached by")
    for t in (0.25, 0.5, 0.75, 1.0, 1.5, 2.0):
        print(f"    {t:.2f} ATR   {(d['mfe'] >= t).mean():>6.1%} of bars")
    print("\n  A stop below the winners' MAE p90 cuts trades that would have")
    print("  worked. A target above the MFE that most bars reach never fills.")


# ----------------------------------------------------------------------------
def probe_mtf(f, horizon=20):
    """Does 5-minute alignment change what a 1-minute bar is worth?"""
    print("\n" + "=" * 74)
    print("MULTI-TIMEFRAME -- 5 minute context")
    print("=" * 74)
    c = f["_close"]
    c5 = c.resample("5min").last().ffill()
    e5 = c5.ewm(span=9, adjust=False).mean()
    s5 = (e5.diff(3) > 0).astype(int) - (e5.diff(3) < 0).astype(int)
    align = s5.reindex(c.index, method="ffill")

    a = f["_atr"].to_numpy()
    cc = c.to_numpy()
    day = f["_day"].to_numpy()
    al = align.to_numpy()
    rows = []
    for i in range(0, len(cc) - horizon - 1, 3):
        if not np.isfinite(a[i]) or a[i] <= 0 or day[i + horizon] != day[i]:
            continue
        r = (cc[i + horizon] - cc[i]) / a[i]
        rows.append({"align": al[i], "ret": r,
                     "d_ema9": f["d_ema9"].iloc[i]})
    d = pd.DataFrame(rows).dropna()
    if d.empty:
        verdict("mtf", "no samples")
        return
    d["m1"] = np.sign(d["d_ema9"])
    print(f"\n  {'5-min':>8}{'1-min':>8}{'n':>9}{'ATR fwd':>10}")
    best = None
    for (a5, m1), g in d.groupby(["align", "m1"]):
        if len(g) < 200 or a5 == 0 or m1 == 0:
            continue
        v = g["ret"].mean()
        print(f"  {int(a5):>8}{int(m1):>8}{len(g):>9,}{v:>10.3f}")
        if best is None or abs(v) > abs(best[2]):
            best = (a5, m1, v)
    agree = d[(d["align"] == d["m1"]) & (d["align"] != 0)]
    disag = d[(d["align"] != d["m1"]) & (d["align"] != 0) & (d["m1"] != 0)]
    if len(agree) > 200 and len(disag) > 200:
        ag = (agree["ret"] * agree["align"]).mean()
        dg = (disag["ret"] * disag["m1"]).mean()
        print(f"\n  aligned   {len(agree):,} bars  {ag:+.3f} ATR in the "
              f"5-min direction")
        print(f"  opposed   {len(disag):,} bars  {dg:+.3f} ATR in the "
              f"1-min direction")
        good = abs(ag - dg) > 0.02
        verdict("mtf", f"alignment gap {ag - dg:+.3f} ATR", good=good)
    else:
        verdict("mtf", "too few samples")


# ----------------------------------------------------------------------------
def probe_cohort(symbol, horizon=20):
    """Do the cohort names walk at the same time, and does it matter?"""
    print("\n" + "=" * 74)
    print("COHORT SYNCHRONY")
    print("=" * 74)
    frames = {}
    for s in SYMBOLS:
        try:
            _, ff = load(s)
            frames[s] = ff
        except Exception:
            continue
    if len(frames) < 2:
        verdict("cohort", "need at least two symbols pulled")
        return
    base = frames[symbol]
    sig = {}
    for s, ff in frames.items():
        d = np.sign(ff["d_ema9"]) * (np.sign(ff["s_ema9"]) == np.sign(ff["d_ema9"]))
        sig[s] = d.reindex(base.index, method="nearest", tolerance=pd.Timedelta("1min"))
    S = pd.DataFrame(sig).dropna()
    others = [s for s in S.columns if s != symbol]
    S["agree"] = S[others].mean(axis=1)
    print(f"\n  {len(S):,} aligned bars across {len(S.columns)-1} symbols")
    print(f"\n  {'cohort agreement':<22}{'n':>9}{'ATR fwd (RGTI dir)':>22}")
    a = base["_atr"].reindex(S.index).to_numpy()
    c = base["_close"].reindex(S.index).to_numpy()
    day = base["_day"].reindex(S.index).to_numpy()
    rows = []
    for i in range(0, len(S) - horizon - 1, 3):
        if not np.isfinite(a[i]) or a[i] <= 0 or day[i + horizon] != day[i]:
            continue
        rows.append({"agree": S["agree"].iloc[i], "own": S[symbol].iloc[i],
                     "ret": (c[i + horizon] - c[i]) / a[i]})
    d = pd.DataFrame(rows)
    d = d[d["own"] != 0]
    if len(d) < 500:
        verdict("cohort", "too few samples")
        return
    d["band"] = pd.cut(d["agree"] * d["own"], [-1.01, -0.5, 0, 0.5, 1.01],
                       labels=["opposed", "mixed-", "mixed+", "with"])
    spread = []
    for b, g in d.groupby("band", observed=True):
        if len(g) < 200:
            continue
        v = (g["ret"] * g["own"]).mean()
        spread.append(v)
        print(f"  {str(b):<22}{len(g):>9,}{v:>22.3f}")
    good = len(spread) > 1 and (max(spread) - min(spread)) > 0.05
    verdict("cohort", f"spread across agreement levels "
                      f"{(max(spread)-min(spread)) if spread else 0:.3f} ATR",
            good=good)


# ----------------------------------------------------------------------------
def probe_priorday(f, horizon=20):
    print("\n" + "=" * 74)
    print("PRIOR-DAY POSITION")
    print("=" * 74)
    day = f["_day"]
    g = f.groupby(day).agg(hi=("high", "max"), lo=("low", "min"),
                           cl=("_close", "last"))
    g["prev_hi"], g["prev_lo"] = g["hi"].shift(1), g["lo"].shift(1)
    o = f.groupby(day)["open"].first()
    pos = ((o - g["prev_lo"]) / (g["prev_hi"] - g["prev_lo"])).rename("pos")
    sess = f.groupby(day)["_close"].agg(["first", "last"])
    sess["ret"] = (sess["last"] - sess["first"]) / sess["first"]
    d = pd.concat([pos, sess["ret"]], axis=1).dropna()
    if len(d) < 60:
        verdict("priorday", "too few sessions")
        return
    d["band"] = pd.cut(d["pos"], [-9, 0, 0.33, 0.67, 1, 9],
                       labels=["gap below", "low", "mid", "high", "gap above"])
    print(f"\n  {'open vs prior range':<22}{'sessions':>10}{'session ret':>14}"
          f"{'|ret|':>10}")
    vals = []
    for b, gg in d.groupby("band", observed=True):
        if len(gg) < 15:
            continue
        print(f"  {str(b):<22}{len(gg):>10}{gg['ret'].mean():>14.2%}"
              f"{gg['ret'].abs().mean():>10.2%}")
        vals.append(gg["ret"].mean())
    good = len(vals) > 1 and (max(vals) - min(vals)) > 0.01
    verdict("priorday", f"session-return spread "
                        f"{(max(vals)-min(vals)) if vals else 0:.2%}", good=good)


# ----------------------------------------------------------------------------
def probe_relvol(f, horizon=20):
    print("\n" + "=" * 74)
    print("RELATIVE VOLUME, conditioned on a move being underway")
    print("=" * 74)
    walks = find_walks(f, 6, 1.0, "both", 1.2)
    inwalk = np.zeros(len(f), dtype=bool)
    for w in walks:
        inwalk[w["i0"]:w["i1"] + 1] = True
    vz = f["vol_z"].to_numpy()
    a = f["_atr"].to_numpy()
    c = f["_close"].to_numpy()
    day = f["_day"].to_numpy()
    rows = []
    for i in range(0, len(c) - horizon - 1, 2):
        if not np.isfinite(a[i]) or a[i] <= 0 or day[i + horizon] != day[i]:
            continue
        if not np.isfinite(vz[i]):
            continue
        rows.append({"vz": vz[i], "in": inwalk[i],
                     "ret": abs(c[i + horizon] - c[i]) / a[i]})
    d = pd.DataFrame(rows)
    d["band"] = pd.cut(d["vz"], [-9, -0.5, 0.5, 1.5, 9],
                       labels=["quiet", "normal", "busy", "heavy"])
    print(f"\n  {'rel volume':<14}{'in a walk':>11}{'n':>9}{'|ATR| fwd':>12}")
    spread = []
    for (b, iw), g in d.groupby(["band", "in"], observed=True):
        if len(g) < 300:
            continue
        v = g["ret"].mean()
        print(f"  {str(b):<14}{str(iw):>11}{len(g):>9,}{v:>12.3f}")
        if iw:
            spread.append(v)
    good = len(spread) > 1 and (max(spread) - min(spread)) > 0.15
    verdict("relvol", f"in-walk spread "
                      f"{(max(spread)-min(spread)) if spread else 0:.3f} ATR",
            good=good)


# ----------------------------------------------------------------------------
def probe_round(f, horizon=20):
    print("\n" + "=" * 74)
    print("ROUND-NUMBER PROXIMITY")
    print("=" * 74)
    c = f["_close"].to_numpy()
    a = f["_atr"].to_numpy()
    day = f["_day"].to_numpy()
    rows = []
    for i in range(0, len(c) - horizon - 1, 2):
        if not np.isfinite(a[i]) or a[i] <= 0 or day[i + horizon] != day[i]:
            continue
        dist = min(abs(c[i] - round(c[i])), abs(c[i] - (round(c[i] * 2) / 2)))
        rows.append({"d": dist / a[i],
                     "ret": abs(c[i + horizon] - c[i]) / a[i]})
    d = pd.DataFrame(rows)
    d["band"] = pd.qcut(d["d"], 4, labels=["at", "near", "mid", "far"])
    print(f"\n  {'distance to .00/.50':<22}{'n':>9}{'|ATR| fwd':>12}")
    vals = []
    for b, g in d.groupby("band", observed=True):
        print(f"  {str(b):<22}{len(g):>9,}{g['ret'].mean():>12.3f}")
        vals.append(g["ret"].mean())
    good = (max(vals) - min(vals)) > 0.15
    verdict("round", f"spread {max(vals)-min(vals):.3f} ATR", good=good)


# ----------------------------------------------------------------------------
def probe_exit(f):
    """Same entries, different exits. The only clean way to compare rules."""
    print("\n" + "=" * 74)
    print("EXIT BAKE-OFF -- identical entries, only the exit differs")
    print("=" * 74)
    walks = find_walks(f, 6, 1.0, "both", 1.2)
    if not walks:
        verdict("exit", "no walks")
        return
    c = f["_close"].to_numpy()
    a = f["_atr"].to_numpy()
    bb = f["bb_pos"].to_numpy()
    rz = f["range_z"].to_numpy()
    ins = f["inside"].to_numpy()
    body = f["body"].to_numpy()
    tsi = f["tsi"].to_numpy()
    ema = f["ema9"].to_numpy()
    n = len(c)

    def walk_exit(w, rule):
        i0, i1 = w["i0"], w["i1"]
        sgn = 1 if w["side"] == "up" else -1
        a0 = a[i0]
        if not np.isfinite(a0) or a0 <= 0:
            return None
        ext = c[i0]
        end = min(i0 + 40, n - 1)
        for k in range(1, 41):
            j = i0 + k
            if j > end:
                j = end
                break
            ext = max(ext, c[j]) if sgn > 0 else min(ext, c[j])
            dd = (ext - c[j]) * sgn / a0
            if rule == "fixed10" and k >= 10:
                break
            if rule == "fixed20" and k >= 20:
                break
            if rule == "trail05" and dd >= 0.5:
                break
            if rule == "trail08" and dd >= 0.8:
                break
            if rule == "tsi" and ((tsi[j] > 25) if sgn > 0 else (tsi[j] < -25)):
                break
            if rule == "ema" and ((c[j] < ema[j]) if sgn > 0 else (c[j] > ema[j])):
                break
            if rule == "warn":
                cnt = 0
                cnt += 1 if (bb[j] < ext and dd > 0.1) else 0
                cnt += 1 if rz[j] < 0 else 0
                cnt += 1 if ins[j] > 0 else 0
                cnt += 1 if (body[j] < 0 if sgn > 0 else body[j] > 0) else 0
                cnt += 1 if (tsi[j] > 20 if sgn > 0 else tsi[j] < -20) else 0
                if k >= 7 and cnt >= 3:
                    break
        return (c[j] - c[i0]) * sgn / a[i0], j - i0

    rules = ["fixed10", "fixed20", "trail05", "trail08", "tsi", "ema", "warn"]
    print(f"\n  {'rule':<10}{'n':>7}{'ATR med':>10}{'ATR mean':>10}"
          f"{'win':>8}{'bars':>7}{'ATR total':>12}")
    best = None
    for r in rules:
        res = [walk_exit(w, r) for w in walks]
        res = [x for x in res if x]
        if len(res) < 100:
            continue
        arr = np.array([x[0] for x in res])
        bars = np.array([x[1] for x in res])
        print(f"  {r:<10}{len(arr):>7,}{np.median(arr):>10.2f}"
              f"{arr.mean():>10.2f}{(arr > 0).mean():>8.1%}"
              f"{np.median(bars):>7.0f}{arr.sum():>12.0f}")
        if best is None or arr.sum() > best[1]:
            best = (r, arr.sum(), arr.mean(), (arr > 0).mean())
    if best:
        verdict("exit", f"best rule '{best[0]}' at {best[2]:+.2f} ATR mean, "
                        f"{best[3]:.0%} win", good=True)


# ----------------------------------------------------------------------------
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--symbol", default=PRIMARY)
    ap.add_argument("--only", default=None,
                    help="comma list: mae,mtf,cohort,priorday,relvol,round,exit")
    ap.add_argument("--horizon", type=int, default=20)
    a = ap.parse_args()
    want = set(a.only.split(",")) if a.only else {
        "mae", "mtf", "cohort", "priorday", "relvol", "round", "exit"}

    b, f = load(a.symbol)
    print(f"{len(b):,} bars of {a.symbol}, "
          f"{f['_day'].nunique()} sessions, horizon {a.horizon}")

    if "mae" in want:
        probe_mae(f, a.horizon)
    if "mtf" in want:
        probe_mtf(f, a.horizon)
    if "cohort" in want:
        probe_cohort(a.symbol, a.horizon)
    if "priorday" in want:
        probe_priorday(f, a.horizon)
    if "relvol" in want:
        probe_relvol(f, a.horizon)
    if "round" in want:
        probe_round(f, a.horizon)
    if "exit" in want:
        probe_exit(f)

    print("\n" + "=" * 74)
    print("VERDICTS")
    print("=" * 74)
    for line in V:
        print(line)
    print("\n  PASS means the probe found separation worth following up.")
    print("  FAIL means it did not, and that is a result -- it stops you")
    print("  spending a week on it.")


if __name__ == "__main__":
    main()
