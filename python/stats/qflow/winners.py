"""winners_v1 -- A: does waiting / trailing after your exit add money when the
run-into-burst signature is present?  B: the with-EMA9 scan with seconds-level
exits on raw prints.

    python -m qflow.winners wait --symbol RGTI
    python -m qflow.winners scan --symbol RGTI

A  For every exit (reports/exit_study_<SYM>.csv + episode_bands), at the exit
   click t, using prints strictly before t:
     SIGNATURE = mid moved >= 5 c your way over the last 60 s AND prints in the
                 last 5 s >= 2x the rate of the 60 s before that.
   Change vs exiting at t (mid, cents/share, + = waiting helped):
     wait15 / wait30 / wait45   mid at t+D minus mid at t
     trail1                     exit when mid is 1 c off its best since t (cap 120 s)
   Reported for SIGNATURE vs not, all exits, and each half of the record:
   mean, session-bootstrap CI, share of exits where waiting LOST, worst 5%.

B  Days with raw prints. Entry at a 1-min close 0.25-0.75 ATR on one side of
   EMA9 (prev bar outside), at the mid of the last print before that close,
   flat only. Exits on prints: NB10 / NB30 (no new best mid for 10 / 30 s),
   GB1 / GB2 (mid 1 / 2 c off its best), cap 300 s. Net = gross - spread at
   entry (a full spread). By zone; halves by date.
"""
import argparse
import numpy as np
import pandas as pd
from . import io as qio
from .intrabar import RAW_DIR
from .session import in_rth
from .edge_source import bar_frame, boot, mw
from .opportunity import ZONES

NS = 1_000_000_000


def load(sym, d):
    raw = qio.read_df(RAW_DIR / sym / d).sort_index(); raw = raw[in_rth(raw.index)]
    return raw.index.as_unit("ns").asi8.astype(np.int64), raw.mid.to_numpy(float), raw.spread.to_numpy(float)


def at(t, v, x):
    j = np.searchsorted(t, x, side="left") - 1
    return v[j] if j >= 0 else np.nan


def trail(t, mid, t0, s, X, cap):
    i0 = np.searchsorted(t, t0, side="left"); i1 = np.searchsorted(t, t0 + cap * NS, side="left")
    m0 = at(t, mid, t0)
    seg = np.round(100 * s * (mid[i0:i1] - m0), 6)
    if len(seg) == 0:
        return 0.0
    best = np.maximum.accumulate(np.maximum(seg, 0))
    hit = np.flatnonzero(best - seg >= X)
    return float(seg[hit[0]]) if len(hit) else float(seg[-1])


def nonewbest(t, mid, t0, s, N, cap):
    i0 = np.searchsorted(t, t0, side="left"); i1 = np.searchsorted(t, t0 + cap * NS, side="left")
    m0 = at(t, mid, t0)
    seg = np.round(100 * s * (mid[i0:i1] - m0), 6); tt = t[i0:i1]
    if len(seg) == 0:
        return 0.0
    run = np.maximum.accumulate(seg)
    newb = np.r_[True, seg[1:] > run[:-1]]
    lastb = np.maximum.accumulate(np.where(newb, np.arange(len(seg)), 0))
    stale = np.flatnonzero(tt - tt[lastb] >= N * NS)
    return float(seg[stale[0]]) if len(stale) else float(seg[-1])


def wait(a):
    X = pd.read_csv(f"reports/exit_study_{a.symbol}.csv"); X = X[X.kind == "EXIT"]
    E = pd.read_csv(f"reports/episode_bands_{a.symbol}.csv"); E["episode"] = E.date + " " + E.start_et
    X = X.merge(E[["episode", "side"]], on="episode")
    have = {p.name.split(".")[0] for p in (RAW_DIR / a.symbol).glob("*")}
    rows = []
    for d, g in X.groupby("date"):
        if d not in have:
            continue
        t, mid, _ = load(a.symbol, d)
        for _, x in g.iterrows():
            s = 1 if x.side == "long" else -1
            te = pd.Timestamp(x.episode, tz="America/New_York").as_unit("ns").value + int(round(x.elapsed_min * 60 * NS))
            me = at(t, mid, te)
            run60 = 100 * s * (me - at(t, mid, te - 60 * NS))
            n5 = np.searchsorted(t, te, "left") - np.searchsorted(t, te - 5 * NS, "left")
            n60 = np.searchsorted(t, te - 5 * NS, "left") - np.searchsorted(t, te - 65 * NS, "left")
            r = {"date": d, "win": x.pnl_c > 0, "sig": (run60 >= 5) and (n5 >= 2 * n60 / 12),
                 "trail1": trail(t, mid, te, s, 1, 120)}
            for D in (15, 30, 45):
                r[f"wait{D}"] = 100 * s * (at(t, mid, te + D * NS) - me)
            rows.append(r)
    R = pd.DataFrame(rows)
    dates = sorted(R.date.unique()); half = set(dates[: len(dates) // 2])
    out = []
    for lab, m in (("SIGNATURE", R.sig), ("no signature", ~R.sig), ("all exits", R.sig | ~R.sig), ("winning exits", R.win)):
        for part, pm in (("all", R.date.notna()), ("H1", R.date.isin(half)), ("H2", ~R.date.isin(half))):
            g = R[m & pm]
            for c in ("wait15", "wait30", "wait45", "trail1"):
                b_ = boot(g[c], g.date)
                out.append({"group": lab, "half": part, "rule": c, "n": b_[3], "mean_c": b_[0], "lo": b_[1], "hi": b_[2],
                            "share_lost": (g[c] < 0).mean(), "worst5pct_c": g[c].quantile(.05)})
    pd.set_option("display.width", 200)
    print(f"== {a.symbol} WAIT: {len(R)} exits, {int(R.sig.sum())} with the signature at the click ==")
    print(pd.DataFrame(out).to_string(index=False, float_format=lambda v: f"{v:.3f}"))
    print("  adopt only if SIGNATURE mean > 0 with lo > 0 in H1 and H2, and share_lost / worst5pct are acceptable.")
    R.to_csv(f"reports/winners_wait_{a.symbol}.csv", index=False)


def scan(a):
    b = bar_frame(a.symbol)
    have = {p.name.split(".")[0] for p in (RAW_DIR / a.symbol).glob("*")}
    rules = {"NB10": lambda t, m, t0, s: nonewbest(t, m, t0, s, 10, 300), "NB30": lambda t, m, t0, s: nonewbest(t, m, t0, s, 30, 300),
             "GB1": lambda t, m, t0, s: trail(t, m, t0, s, 1, 300), "GB2": lambda t, m, t0, s: trail(t, m, t0, s, 2, 300)}
    rows = []
    for d, g in b.groupby("date"):
        if d not in have:
            continue
        t, mid, spr = load(a.symbol, d)
        c, e9, atr = g.close.to_numpy(), g.ema9.to_numpy(), g.atr.to_numpy()
        stamps = g.index.as_unit("ns").asi8
        dist = (c - e9) / atr
        zl = (dist >= .25) & (dist <= .75); zs = (dist <= -.25) & (dist >= -.75)
        busy = {r: -1 for r in rules}
        for i in range(21, len(c)):
            s = 1 if (zl[i] and not zl[i - 1]) else -1 if (zs[i] and not zs[i - 1]) else 0
            if s == 0:
                continue
            t0 = stamps[i]
            for r, f in rules.items():
                if t0 < busy[r]:
                    continue
                gross = f(t, mid, t0, s)
                sp = 100 * at(t, spr, t0)
                rows.append({"date": d, "minute": i + 1, "rule": r, "gross_c": gross, "net_c": gross - sp})
                busy[r] = t0 + 300 * NS if r in ("NB30",) else t0 + 60 * NS
    T = pd.DataFrame(rows)
    T["zone"] = pd.cut(T.minute, [z[0] for z in ZONES] + [390], labels=[z[2] for z in ZONES], right=False)
    dates = sorted(T.date.unique()); half = set(dates[: len(dates) // 2]); nd = len(dates)
    pd.set_option("display.width", 220)
    print(f"== {a.symbol} PRINT SCAN: {nd} sessions with raw prints ==")
    for r in rules:
        out = []
        for z, g in T[T.rule == r].groupby("zone", observed=True):
            row = {"zone": z, "trades_per_session": len(g) / nd}
            for part, pm in (("H1", g.date.isin(half)), ("H2", ~g.date.isin(half))):
                gg = g[pm]; gr = boot(gg.gross_c, gg.date); nt = boot(gg.net_c, gg.date)
                row.update({f"gross_{part}": gr[0], f"g_lo_{part}": gr[1], f"g_hi_{part}": gr[2], f"net_{part}": nt[0], f"n_lo_{part}": nt[1]})
            row["net_$_per_session_1000sh"] = g.net_c.sum() * 10 / nd
            out.append(row)
        print(f"\n-- exit {r} --")
        print(pd.DataFrame(out).to_string(index=False, float_format=lambda v: f"{v:.2f}"))
    T.to_csv(f"reports/winners_scan_{a.symbol}.csv", index=False)


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("mode", choices=["wait", "scan"]); ap.add_argument("--symbol", default="RGTI")
    a = ap.parse_args(); wait(a) if a.mode == "wait" else scan(a)


if __name__ == "__main__":
    main()
