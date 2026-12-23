"""struggle_v1 -- what happens INSIDE the minute. Descriptive, exploratory.

    python -m qflow.struggle --symbols RGTI [--start --end]

For every minute M = [T0, T0+60) the mid is sampled once per second (mid of the
last print strictly before T0+k, k = 0..60; k=0 is the open reference, k=60 is
the close -- the same print that closes the 1-minute bar). All moves are in
cents relative to the open reference. 1-second sampling misses sub-second
extremes; mids are attached to prints (quote-only changes unseen).

T1 SHAPE        up/down/flat share, range, path efficiency, crossings of the
                open, second of high and low, which came first.
T2 STRUGGLE     for minutes that close >= +1 c (down minutes mirrored and
                pooled): how often and how far price first went AGAINST the
                close direction, and when.
T3 RECOVERY     at second s (10..50) and move-so-far bucket: P(close above
                open), P(close below open), mean rest-of-minute move, with
                session-bootstrap CIs. "Given the minute is -1 c at :20,
                how does it close?"
T4 FIRST TOUCH  from the open, which of +/-0.5 c (and +/-1 c) is hit first;
                P(close on that side); P(next minute moves the same way).
T5 HANDOFF      last 10 s of M vs first 10 s of M+1 (and last 30 s vs next 15 s).

Nothing here is fitted. Every number is on the sessions it is run on;
on the 39 examined sessions it is exploratory, not evidence.
"""
from __future__ import annotations

import argparse

import numpy as np
import pandas as pd

from .config import REPORTS
from .transition2 import NS, load_days

rng = np.random.default_rng(20260916)
S_POINTS = (10, 20, 30, 40, 50)
BUCKETS = [-np.inf, -2.25, -1.25, -0.25, 0.25, 1.25, 2.25, np.inf]
BLAB = ["<=-2.5c", "-2..-1.5c", "-1..-0.5c", "0", "+0.5..+1c", "+1.5..+2c", ">=+2.5c"]


def minute_paths(P, open_ns, n_min):
    m = np.arange(0, n_min - 1)                      # need M+1 for T4/T5
    T0 = open_ns + m * 60 * NS
    k = np.arange(0, 121)                            # M and M+1 at 1 s
    G = T0[:, None] + k[None, :] * NS
    j = np.searchsorted(P.t, G.ravel(), side="left") - 1
    mid = np.where(j >= 0, P.mid[np.maximum(j, 0)], np.nan).reshape(G.shape)
    rel = np.round(100 * (mid - mid[:, [0]]), 6)     # cents vs open reference; rounded (float noise)
    return m, rel


def boot_prob(v, day, B=1000):
    ok = np.isfinite(v)
    v, day = v[ok], day[ok]
    if len(v) < 40:
        return np.nan, np.nan, np.nan
    D = day.max() + 1
    cnt = np.bincount(day, minlength=D).astype(float)
    sm = np.bincount(day, weights=v, minlength=D)
    W = rng.multinomial(D, np.full(D, 1 / D), size=B)
    mb = (W @ sm) / np.maximum(W @ cnt, 1)
    return float(v.mean()), *np.percentile(mb, [2.5, 97.5])


def first_hit(rel, th):
    """second at which rel first reaches +th / -th within 1..60 (61 = never)"""
    r = rel[:, 1:61]
    up = np.where((r >= th).any(1), (r >= th).argmax(1) + 1, 61)
    dn = np.where((r <= -th).any(1), (r <= -th).argmax(1) + 1, 61)
    return up, dn


def crossings(paths):
    """sign changes of the move vs open, carrying the last nonzero sign across zeros"""
    sg = pd.DataFrame(np.where(np.sign(paths) == 0, np.nan, np.sign(paths))).ffill(axis=1).to_numpy()
    d = np.diff(sg, axis=1)
    return np.nansum(np.abs(d) == 2, axis=1)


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
        rels, days, dates = [], [], []
        for d, (ds, P, open_ns, n_min) in enumerate(load_days(sym, a.start, a.end)):
            m, rel = minute_paths(P, open_ns, n_min)
            rels.append(rel)
            days.append(np.full(len(m), d))
            dates.append(ds)
        R = np.vstack(rels)  # noqa
        day = np.concatenate(days)
        keep = np.isfinite(R).all(1)          # drop minutes with no print before the open ref
        print(f"  dropped {int((~keep).sum())} minutes with missing samples")
        R, day = R[keep], day[keep]
        D = day.max() + 1
        close = R[:, 60]
        path = R[:, :61]
        inc = np.diff(path, axis=1)
        Bpath = np.column_stack([np.zeros(len(path)), np.cumsum(rng.permuted(inc, axis=1), axis=1)])
        Bpath = np.round(Bpath, 6)     # float cumsum drift made 0 read as +-1e-14 and 0.5 as 0.4999999
        # Bpath: same open, same close, same set of 1 s moves, ORDER shuffled.
        # Any struggle statistic that equals its Bpath value is arithmetic of
        # volatility, not structure in the ordering.
        print(f"== {sym} STRUGGLE: {len(R):,} minutes, {D} sessions {dates[0]} .. {dates[-1]}")
        nz = float((np.nan_to_num(close) != 0).mean())
        print(f"  sanity close-vs-open nonzero {nz:.3f}")
        if nz < 0.05:
            raise SystemExit("degenerate paths")

        # ---- T1 shape -------------------------------------------------------
        hi, lo = np.nanmax(path, 1), np.nanmin(path, 1)
        rng_c = hi - lo
        t_hi, t_lo = np.nanargmax(path, 1), np.nanargmin(path, 1)
        crossings_ = crossings(path[:, 1:61])
        up, dn, flat = close >= 0.5, close <= -0.5, np.abs(close) < 0.5
        t1 = pd.DataFrame([{
            "minutes": len(R), "up_share": up.mean(), "down_share": dn.mean(), "flat_share": flat.mean(),
            "mean_range_c": np.nanmean(rng_c), "median_range_c": np.nanmedian(rng_c),
            "mean_abs_close_c": np.nanmean(np.abs(close)),
            "path_eff_median": np.nanmedian(np.abs(close) / np.where(rng_c > 0, rng_c, np.nan)),
            "open_crossings_mean": crossings_.mean(), "crossings_ge3_share": (crossings_ >= 3).mean(),
            "up_min_low_before_high": (t_lo[up] < t_hi[up]).mean(),
            "down_min_high_before_low": (t_hi[dn] < t_lo[dn]).mean(),
            "open_crossings_mean_SHUFFLED": crossings(Bpath[:, 1:61]).mean(),
            "up_min_low_before_high_SHUFFLED": (np.nanargmin(Bpath, 1)[up] < np.nanargmax(Bpath, 1)[up]).mean(),
        }])
        print("\n-- T1 SHAPE (1 s samples) --")
        print(t1.T.to_string(header=False, float_format=fmt))
        print("\n  second of the minute's high / low (share of minutes, 10 s bins):")
        bins = np.arange(0, 70, 10)
        th = np.histogram(t_hi, bins=bins)[0] / len(R)
        tl = np.histogram(t_lo, bins=bins)[0] / len(R)
        print(pd.DataFrame({"sec_bin": [f":{b:02d}-:{b + 9:02d}" if b < 60 else ":60" for b in bins[:-1]],
                            "high_at": th, "low_at": tl}).to_string(index=False, float_format=fmt))

        # ---- T2 struggle (mirror down minutes onto up) ----------------------
        big = np.abs(close) >= 1.0
        s = np.sign(close)
        M = path[big] * s[big][:, None]                  # close direction = +
        MB = Bpath[big] * s[big][:, None]
        dday = day[big]
        adverse = -np.nanmin(M, 1)                       # >= 0
        adverseB = -np.nanmin(MB, 1)
        t_adv = np.nanargmin(M, 1)
        rows = []
        for th_ in (0.5, 1.0, 1.5, 2.0):
            p, l, h = boot_prob((adverse >= th_).astype(float), dday)
            pb = float((adverseB >= th_).mean())
            dd, dl, dh = boot_prob((adverse >= th_).astype(float) - (adverseB >= th_).astype(float), dday)
            rows.append({"closes_>=1c_first_went_against_by": f">={th_}c", "share": p, "lo": l, "hi": h,
                         "shuffled_order_share": pb, "diff": dd, "diff_lo": dl, "diff_hi": dh})
        print(f"\n-- T2 STRUGGLE: {big.sum():,} minutes closing >= 1 c from open (down mirrored) --")
        print(pd.DataFrame(rows).to_string(index=False, float_format=fmt))
        w = adverse >= 1.0
        print(f"  among those that went >= 1 c against: median adverse {np.median(adverse[w]):.2f} c, "
              f"adverse extreme at second median {np.median(t_adv[w]):.0f} (IQR {np.percentile(t_adv[w], 25):.0f}-{np.percentile(t_adv[w], 75):.0f})")
        print(f"  close size: median {np.median(np.abs(close[big])):.2f} c overall; "
              f"{np.median(np.abs(close[big][w])):.2f} c after going >= 1 c against; "
              f"{np.median(np.abs(close[big][~w])):.2f} c otherwise")

        # ---- T3 recovery ----------------------------------------------------
        rows = []
        for sec in S_POINTS:
            sofar = path[:, sec]
            b = pd.cut(sofar, BUCKETS, labels=BLAB)
            rest = close - sofar
            for lab in BLAB:
                g = (b == lab)
                if g.sum() < 40:
                    continue
                pu = boot_prob((close[g] >= 0.5).astype(float), day[g])
                pdn = boot_prob((close[g] <= -0.5).astype(float), day[g])
                mr = boot_prob(rest[g], day[g])
                rows.append({"second": sec, "so_far": lab, "n": int(g.sum()),
                             "p_close_up": pu[0], "up_lo": pu[1], "up_hi": pu[2],
                             "p_close_down": pdn[0], "dn_lo": pdn[1], "dn_hi": pdn[2],
                             "rest_mean_c": mr[0], "rest_lo": mr[1], "rest_hi": mr[2]})
        t3 = pd.DataFrame(rows)
        print("\n-- T3 RECOVERY: at second s with the minute so far in bucket, how does it close? --")
        print("  p_close_up/down are mostly ARITHMETIC (the move so far is part of the close).")
        print("  The predictive column is rest_mean_c = close - mid at second s: 0 means no recovery or follow-through.")
        print(f"  unconditional: P(close up) {up.mean():.4f}  P(close down) {dn.mean():.4f}")
        print(t3.to_string(index=False, float_format=fmt))

        # ---- T4 first touch -------------------------------------------------
        nxt = R[:, 120] - R[:, 60]
        rows = []
        for th_ in (0.5, 1.0):
            fu, fd = first_hit(R, th_)
            for lab, mask, side in (("up first", fu < fd, 1), ("down first", fd < fu, -1),
                                    ("neither", (fu == 61) & (fd == 61), 0)):
                if mask.sum() < 40:
                    continue
                r = {"threshold_c": th_, "first": lab, "n": int(mask.sum()), "share": mask.mean()}
                if side:
                    same = boot_prob((np.sign(close[mask]) == side).astype(float), day[mask])
                    opp = boot_prob((np.sign(close[mask]) == -side).astype(float), day[mask])
                    nx = boot_prob((np.sign(nxt[mask]) == side).astype(float), day[mask])
                    r.update({"p_close_same_side": same[0], "s_lo": same[1], "s_hi": same[2],
                              "p_close_opposite": opp[0], "o_lo": opp[1], "o_hi": opp[2],
                              "p_next_min_same": nx[0], "n_lo": nx[1], "n_hi": nx[2]})
                rows.append(r)
        print("\n-- T4 FIRST TOUCH from the open --")
        print(pd.DataFrame(rows).to_string(index=False, float_format=fmt))

        # ---- T5 handoff -----------------------------------------------------
        rows = []
        for lab, x, y in (("last 10s of M -> first 10s of M+1", R[:, 60] - R[:, 50], R[:, 70] - R[:, 60]),
                          ("last 30s of M -> first 15s of M+1", R[:, 60] - R[:, 30], R[:, 75] - R[:, 60]),
                          ("whole M -> whole M+1", R[:, 60], R[:, 120] - R[:, 60])):
            ok = np.isfinite(x) & np.isfinite(y)
            c = pd.Series(x[ok]).rank().corr(pd.Series(y[ok]).rank())
            bigx = ok & (np.abs(x) >= 2)
            rev = boot_prob((np.sign(y[bigx]) == -np.sign(x[bigx])).astype(float), day[bigx])
            cont = boot_prob((np.sign(y[bigx]) == np.sign(x[bigx])).astype(float), day[bigx])
            rows.append({"pair": lab, "rank_corr": c, "n_move>=2c": int(bigx.sum()),
                         "p_reverse": rev[0], "r_lo": rev[1], "r_hi": rev[2],
                         "p_continue": cont[0], "c_lo": cont[1], "c_hi": cont[2]})
        print("\n-- T5 HANDOFF across the minute boundary --")
        print(pd.DataFrame(rows).to_string(index=False, float_format=fmt))

        REPORTS.mkdir(parents=True, exist_ok=True)
        tag = f"{sym}_{dates[0]}_{dates[-1]}"
        t3.to_csv(REPORTS / f"struggle_recovery_{tag}.csv", index=False)
        print(f"\n  CSV: reports/struggle_recovery_{tag}.csv")


if __name__ == "__main__":
    main()
