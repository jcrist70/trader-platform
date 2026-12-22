"""placebo_v1 -- do your entries carry information? Matched random entries.

    python -m qflow.placebo --symbol RGTI [--k 30]

Event study with placebo controls (standard test for timing skill):
for each of your first entries at time t (side s), draw K control times in the
same session, same side, uniformly within t +/- 10 min, excluding t +/- 30 s.
Every entry -- yours and controls -- is scored the same way from the MID at its
own time (so fill quality is excluded; this isolates the information in WHEN
you entered):
  m30 / m60 / m120   signed mid change after 30 / 60 / 120 s
  STALL              exit when no new best for 12 s (cap 300 s)  -- replica of
                     your winner exits
  GB3                exit when 3 c off the best (cap 300 s)
Per episode: yours minus the mean of its controls (paired), and the percentile
of yours among its controls (0.5 expected under no information).
Session-bootstrap CI; both halves of the record reported.
"""
import argparse
import numpy as np
import pandas as pd
from . import io as qio
from .intrabar import RAW_DIR
from .session import in_rth
from .edge_source import boot
from .winners import at, nonewbest, trail

NS = 1_000_000_000


def score(t, mid, t0, s):
    m0 = at(t, mid, t0)
    r = {f"m{w}": 100 * s * (at(t, mid, t0 + w * NS) - m0) for w in (30, 60, 120)}
    r["STALL"] = nonewbest(t, mid, t0, s, 12, 300)
    r["GB3"] = trail(t, mid, t0, s, 3, 300)
    return r


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("--symbol", default="RGTI"); ap.add_argument("--k", type=int, default=30)
    a = ap.parse_args()
    rng = np.random.default_rng(20260917)
    E = pd.read_csv(f"reports/episode_bands_{a.symbol}.csv")
    have = {p.name.split(".")[0] for p in (RAW_DIR / a.symbol).glob("*")}
    keys = ["m30", "m60", "m120", "STALL", "GB3"]
    rows = []
    for d, g in E.groupby("date"):
        if d not in have:
            continue
        raw = qio.read_df(RAW_DIR / a.symbol / d).sort_index(); raw = raw[in_rth(raw.index)]
        t = raw.index.as_unit("ns").asi8.astype(np.int64); mid = raw.mid.to_numpy(float)
        lo_t, hi_t = t[0] + 60 * NS, t[-1] - 300 * NS
        for _, e in g.iterrows():
            s = 1 if e.side == "long" else -1
            t0 = pd.Timestamp(f"{d} {e.start_et}", tz="America/New_York").as_unit("ns").value
            if not (lo_t <= t0 <= hi_t):
                continue
            yours = score(t, mid, t0, s)
            ctrl = []
            while len(ctrl) < a.k:
                off = rng.uniform(-600, 600)
                tc = t0 + int(off * NS)
                if abs(off) < 30 or not (lo_t <= tc <= hi_t):
                    continue
                ctrl.append(score(t, mid, tc, s))
            C = pd.DataFrame(ctrl)
            r = {"date": d, "episode": f"{d} {e.start_et}", "win": e["realized_$"] > 0}
            for k_ in keys:
                r[f"{k_}_yours"] = yours[k_]; r[f"{k_}_ctrl"] = C[k_].mean()
                r[f"{k_}_diff"] = yours[k_] - C[k_].mean()
                r[f"{k_}_pct"] = (C[k_] < yours[k_]).mean() + 0.5 * (C[k_] == yours[k_]).mean()
            rows.append(r)
    R = pd.DataFrame(rows)
    dates = sorted(R.date.unique()); H1 = R.date.isin(dates[: len(dates) // 2])
    out = []
    for k_ in keys:
        for part, m in (("all", R.date.notna()), ("H1", H1), ("H2", ~H1)):
            g = R[m]; d_ = boot(g[f"{k_}_diff"], g.date); p_ = boot(g[f"{k_}_pct"], g.date)
            out.append({"score": k_, "half": part, "n": d_[3], "yours_c": g[f"{k_}_yours"].mean(),
                        "controls_c": g[f"{k_}_ctrl"].mean(), "diff_c": d_[0], "diff_lo": d_[1], "diff_hi": d_[2],
                        "pctile": p_[0], "pct_lo": p_[1], "pct_hi": p_[2]})
    pd.set_option("display.width", 200)
    print(f"== {a.symbol} PLACEBO: {len(R)} entries, {a.k} matched random entries each (same session, same side, +/-10 min) ==")
    print(pd.DataFrame(out).to_string(index=False, float_format=lambda v: f"{v:.3f}"))
    print("   INFORMATION IN ENTRY TIMING = diff_c CI above 0 (and pctile CI above 0.5) in BOTH halves.")
    print("\n-- same test, winners vs losers (does the information sit in the winners?) --")
    for lab, m in (("winners", R.win), ("losers", ~R.win)):
        g = R[m]
        print("  " + lab + ": " + "  ".join(f"{k_} diff {boot(g[f'{k_}_diff'], g.date)[0]:.2f}" for k_ in keys))
    R.to_csv(f"reports/placebo_{a.symbol}.csv", index=False)


if __name__ == "__main__":
    main()
