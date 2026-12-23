"""probes_v1 (touchfill_v2, round_v3) -- experiments on the most promising tick findings.

    python -m qflow.probes --symbols RGTI [--start YYYY-MM-DD --end YYYY-MM-DD]

Findings probed (CLAIMS.md 3.6-3.8):
  F1 last print at ask/bid -> next 5-15 s mid moves the same way
  F2 last-30 s mid move reverses, strongest at :55-:05
  F3 5 s signed-volume imbalance continues

Rules are FIXED here (no fitting, no thresholds chosen from data):
  R1 last print at ask (px_vs_mid_sp >= 0.45) -> long;  at bid (<= -0.45) -> short
  R2 dmid_30s >= +2 c -> short;  <= -2 c -> long
  R3 imb_5s >= +0.5 -> long;  <= -0.5 -> short
  R4 R1 where R2 is not opposite
Grid: every 5 s, 09:31:00-15:59:00. Horizons 5 and 15 s.

P1 latency   features computed at a-L (L = 0, .25, .5, 1, 2 s), target from a.
P2 discrete  P(mid up >= 0.5 c), P(down) at a+h, by rule side.
P3 execution AGGRESSIVE: buy at ask / sell at bid at a (attached quote of the
             last print), exit at the far touch at a+h.
             PASSIVE: rest at the near touch for 5 s; filled only if a print
             trades THROUGH the price (strictly beyond) -- conservative; exit
             at the far touch h seconds after the fill. Reports fill rate and
             the move after fills vs after misses (adverse selection).
P4 condition F1 IC by spread state, session third; F2 IC at :55-:05 vs rest.

Mid and quotes are those attached to prints (quote-only changes unseen).
Results on already-examined sessions are EXPLORATORY; confirmation is the
PREREG holdout run only.
"""
from __future__ import annotations

import argparse

import numpy as np
import pandas as pd

from .config import REPORTS
from .transition2 import NS, load_days, mid_change, trailing_features

H = (5, 15)
LAT = (0.0, 0.25, 0.5, 1.0, 2.0)
WAIT = 5
RULES = ("R1", "R2", "R3", "R4")
rng = np.random.default_rng(20260916)


def rule_sides(f):
    # round_v3: cents from float price differences read 0.5 as 0.49999999 and
    # 2 as 1.99999999, silently failing >= thresholds. Round before comparing.
    x = np.round(f["px_vs_mid_sp"], 6)
    d30 = np.round(f["dmid_30s_c"], 6)
    imb = np.round(f["imb_5s"], 6)
    r1 = np.where(x >= 0.45, 1, np.where(x <= -0.45, -1, 0))
    r2 = np.where(d30 >= 2, -1, np.where(d30 <= -2, 1, 0))
    r3 = np.where(imb >= 0.5, 1, np.where(imb <= -0.5, -1, 0))
    r4 = np.where((r1 != 0) & (r2 != -r1), r1, 0)
    return {"R1": r1, "R2": r2, "R3": r3, "R4": r4}


def day_frame(P, open_ns, n_min):
    k = np.arange(12, (n_min - 1) * 12 + 1)
    a = open_ns + k * 5 * NS
    end = open_ns + n_min * 60 * NS
    out = {"sec_in_min": (k * 5) % 60, "slot": k - 12,
           "third": np.minimum((k - 12) * 3 // max(len(k), 1), 2)}
    for L in LAT:
        f = trailing_features(P, a - int(L * NS))
        for c in ("px_vs_mid_sp", "dmid_30s_c", "imb_5s"):
            out[f"{c}_L{L}"] = f[c].to_numpy()
    f0 = trailing_features(P, a)
    j = P.last_before(a)
    mid_a, spr_a = P.at(P.mid, j), P.at(P.spr, j)
    out["spread_c"] = 100 * spr_a
    sides = rule_sides(f0)
    for h in H:
        y = np.round(mid_change(P, a, a + h * NS), 6)
        y[a + h * NS > end] = np.nan
        out[f"y_{h}"] = y
        jh = P.last_before(a + h * NS)
        spr_h = P.at(P.spr, jh)
        out[f"aggr_cost_{h}"] = 100 * (spr_a + spr_h) / 2      # both touches crossed
    for r, s in sides.items():
        out[f"side_{r}"] = s
    # passive, per rule, only where the rule fires (python loop over signals)
    for r, s in sides.items():
        fill = np.full(len(a), np.nan)
        tfill = np.full(len(a), np.nan)
        for h in H:
            out[f"pas_{r}_{h}"] = np.full(len(a), np.nan)
            out[f"tpas_{r}_{h}"] = np.full(len(a), np.nan)
        for i in np.flatnonzero(s != 0):
            if not np.isfinite(mid_a[i]):
                continue
            near = mid_a[i] - s[i] * spr_a[i] / 2              # bid for long, ask for short
            i0 = np.searchsorted(P.t, a[i], side="right")
            i1 = np.searchsorted(P.t, a[i] + WAIT * NS, side="right")
            seg = P.px[i0:i1]
            # OPTIMISTIC bound: any print AT or through the price fills us
            th = np.flatnonzero(seg <= near + 1e-6) if s[i] > 0 else np.flatnonzero(seg >= near - 1e-6)
            tfill[i] = float(len(th) > 0)
            if len(th):
                tt = P.t[i0 + th[0]]
                for h in H:
                    if tt + h * NS <= end:
                        je = P.last_before(tt + h * NS)
                        out[f"tpas_{r}_{h}"][i] = 100 * s[i] * (P.mid[je] - s[i] * P.spr[je] / 2 - near)
            hit = np.flatnonzero(seg < near - 1e-6) if s[i] > 0 else np.flatnonzero(seg > near + 1e-6)
            if len(hit) == 0:
                fill[i] = 0.0
                continue
            fill[i] = 1.0
            tf = P.t[i0 + hit[0]]
            for h in H:
                if tf + h * NS > end:
                    continue
                je = P.last_before(tf + h * NS)
                far = P.mid[je] - s[i] * P.spr[je] / 2          # exit: sell at bid / buy at ask
                out[f"pas_{r}_{h}"][i] = 100 * s[i] * (far - near)
        out[f"fill_{r}"] = fill
        out[f"tfill_{r}"] = tfill
    return pd.DataFrame(out)


def boot_mean(v, day, B=1000):
    ok = np.isfinite(v)
    v, day = v[ok], day[ok]
    if len(v) < 30:
        return np.nan, np.nan, np.nan, len(v)
    D = day.max() + 1
    cnt = np.bincount(day, minlength=D).astype(float)
    sm = np.bincount(day, weights=v, minlength=D)
    W = rng.multinomial(D, np.full(D, 1 / D), size=B)
    mb = (W @ sm) / np.maximum(W @ cnt, 1)
    return v.mean(), *np.percentile(mb, [2.5, 97.5]), len(v)


def ic(x, y):
    ok = np.isfinite(x) & np.isfinite(y)
    return pd.Series(x[ok]).rank().corr(pd.Series(y[ok]).rank()) if ok.sum() > 100 else np.nan


def ic_boot(x, y, day, B=300):
    days = np.unique(day)
    if len(days) < 5 or len(x) < 500:
        return np.nan, np.nan, np.nan
    idx = {d: np.flatnonzero(day == d) for d in days}
    vals = []
    for _ in range(B):
        pick = np.concatenate([idx[d] for d in rng.choice(days, len(days))])
        vals.append(ic(x[pick], y[pick]))
    return ic(x, y), *np.nanpercentile(vals, [2.5, 97.5])


def fmt(v):
    return f"{v:.4f}"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--symbols", nargs="+", default=["RGTI"])
    ap.add_argument("--start")
    ap.add_argument("--end")
    a = ap.parse_args()
    pd.set_option("display.width", 220)
    for sym in a.symbols:
        frames = []
        for ds, P, open_ns, n_min in load_days(sym, a.start, a.end):
            fr = day_frame(P, open_ns, n_min)
            fr["date"] = ds
            frames.append(fr)
        df = pd.concat(frames, ignore_index=True)
        df["day"] = pd.factorize(df["date"], sort=True)[0]
        day = df["day"].to_numpy()
        D = day.max() + 1
        print(f"== {sym} PROBES: {len(df):,} grid points, {D} sessions "
              f"{df.date.min()} .. {df.date.max()}")
        for h in H:
            nz = float((df[f"y_{h}"].fillna(0) != 0).mean())
            print(f"  sanity y_{h} nonzero {nz:.3f}")
            if nz < 0.01:
                raise SystemExit("degenerate targets")

        print("\n-- P1 LATENCY: IC with next-5s / 15s mid change when features are L seconds old --")
        rows = []
        for c in ("px_vs_mid_sp", "dmid_30s_c", "imb_5s"):
            for L in LAT:
                x = df[f"{c}_L{L}"].to_numpy()
                r = {"feature": c, "latency_s": L}
                for h in H:
                    v, lo, hi = ic_boot(x, df[f"y_{h}"].to_numpy(), day)
                    r.update({f"ic_{h}s": v, f"lo_{h}s": lo, f"hi_{h}s": hi})
                rows.append(r)
        p1 = pd.DataFrame(rows)
        print(p1.to_string(index=False, float_format=fmt))

        print("\n-- P2 DISCRETE: share of points where the mid is >=0.5c up / down at a+h --")
        rows = []
        for r in RULES:
            s = df[f"side_{r}"].to_numpy()
            for side in (1, -1, 0):
                m = s == side
                for h in H:
                    y = df[f"y_{h}"].to_numpy()[m]
                    y = y[np.isfinite(y)]
                    rows.append({"rule": r, "side": {1: "long", -1: "short", 0: "none"}[side],
                                 "h_s": h, "n": len(y), "per_session": len(y) / D,
                                 "p_up": (y >= 0.5).mean(), "p_down": (y <= -0.5).mean(),
                                 "p_flat": (np.abs(y) < 0.5).mean()})
        p2 = pd.DataFrame(rows)
        print(p2.to_string(index=False, float_format=fmt))

        print("\n-- P3 EXECUTION (cents per trade, 1 share; session-bootstrap 95% CI) --")
        rows = []
        for r in RULES:
            s = df[f"side_{r}"].to_numpy()
            m = s != 0
            for h in H:
                y = df[f"y_{h}"].to_numpy()
                gross = np.where(m, s * y, np.nan)
                aggr = gross - np.where(m, df[f"aggr_cost_{h}"].to_numpy(), np.nan)
                pas = df[f"pas_{r}_{h}"].to_numpy()
                fill = df[f"fill_{r}"].to_numpy()
                g = boot_mean(gross, day)
                ag = boot_mean(aggr, day)
                pa = boot_mean(pas, day)
                tp = boot_mean(df[f"tpas_{r}_{h}"].to_numpy(), day)
                filled = m & (fill == 1)
                missed = m & (fill == 0)
                rows.append({"rule": r, "h_s": h, "signals": int(m.sum()),
                             "per_session": m.sum() / D,
                             "gross_mid_c": g[0], "g_lo": g[1], "g_hi": g[2],
                             "aggr_net_c": ag[0], "a_lo": ag[1], "a_hi": ag[2],
                             "fill_rate": np.nanmean(fill[m]),
                             "passive_net_c": pa[0], "p_lo": pa[1], "p_hi": pa[2],
                             "touch_fill_rate": np.nanmean(df[f"tfill_{r}"].to_numpy()[m]),
                             "touch_net_c": tp[0], "t_lo": tp[1], "t_hi": tp[2],
                             "mid_move_if_filled_c": np.nanmean((s * y)[filled]),
                             "mid_move_if_missed_c": np.nanmean((s * y)[missed])})
        p3 = pd.DataFrame(rows)
        print(p3.to_string(index=False, float_format=fmt))
        print("  aggressive cost = half spread at entry + half at exit (attached quotes).")
        print("  passive fill = a print strictly THROUGH the resting price within 5 s (pessimistic).")
        print("  touch fill   = any print AT or through the price within 5 s (optimistic; ignores queue).")

        print("\n-- P4 CONDITIONING --")
        rows = []
        x1 = df["px_vs_mid_sp_L0.0"].to_numpy()
        x2 = df["dmid_30s_c_L0.0"].to_numpy()
        y5, y15 = df["y_5"].to_numpy(), df["y_15"].to_numpy()
        sp = df["spread_c"].to_numpy()
        sec = df["sec_in_min"].to_numpy()
        for lab, m in (("spread <= 1.05c", sp <= 1.05), ("spread > 1.05c", sp > 1.05),
                       ("session 1st third", df.third.to_numpy() == 0),
                       ("session 2nd third", df.third.to_numpy() == 1),
                       ("session 3rd third", df.third.to_numpy() == 2)):
            v, lo, hi = ic_boot(x1[m], y5[m], day[m])
            rows.append({"test": "F1 px_vs_mid -> y_5", "subset": lab, "n": int(m.sum()),
                         "ic": v, "lo": lo, "hi": hi})
        bnd = np.isin(sec, (55, 0, 5))
        for lab, m in ((":55-:05", bnd), ("other seconds", ~bnd)):
            v, lo, hi = ic_boot(x2[m], y15[m], day[m])
            rows.append({"test": "F2 dmid_30s -> y_15", "subset": lab, "n": int(m.sum()),
                         "ic": v, "lo": lo, "hi": hi})
        p4 = pd.DataFrame(rows)
        print(p4.to_string(index=False, float_format=fmt))

        REPORTS.mkdir(parents=True, exist_ok=True)
        tag = f"{sym}_{df.date.min()}_{df.date.max()}"
        for name, t in (("latency", p1), ("discrete", p2), ("execution", p3), ("conditioning", p4)):
            t.to_csv(REPORTS / f"probes_{name}_{tag}.csv", index=False)
        print(f"\n  CSVs: reports/probes_*_{tag}.csv")


if __name__ == "__main__":
    main()
