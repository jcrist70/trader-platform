"""opportunity_v1 -- (1) your repeatable behaviours traded mechanically on ALL
sessions; (2) the tick signature of your near-perfect exits.

    python -m qflow.opportunity scan  --symbol RGTI
    python -m qflow.opportunity exits --symbol RGTI

SCAN (1-min bars, all sessions, RTH, BB/EMA9/ATR14 reset each session)
  ENTRY  bar close is 0.25-0.75 ATR on one side of EMA9 (long above, short
         below) and the previous bar was NOT in that zone (one entry per move),
         in zone Z; flat only (one position at a time).
  EXITS  NB1  close of the first bar that fails to make a new best (high for
              long, low for short)   -- bar-level proxy for "no new best"
         GB2  first bar whose close is >= 2 c off the best so far
         both with a 5-bar hard stop. Exit at that bar's close.
  Zones 09:30-10:00, 10:00-10:30, 10:30-11:30, 11:30-12:00, 12:00-13:00,
  13:00-14:00, 14:00-16:00. Net = gross - bar mean spread. Session-bootstrap
  CIs; first half / second half of sessions; trades and $ per session at
  1000 shares. 1-min bars cannot see your seconds-level exits: this is the
  mechanical floor of the behaviour, not your execution.

EXITS (raw prints; needs reports/exit_study_<SYM>.csv)
  NEAR-PERFECT = best so far >= 2.5 c, exit within 15 s of the best, and
  exit P&L >= 80% of the best. Compared with your other exits:
  mid path -60..+60 s around the exit (signed, cents vs exit mid), prints per
  5 s, signed-volume imbalance per 5 s, last print vs quote, second in minute
  (the candle transition), and what the mid did AFTER the exit.
"""
import argparse
import numpy as np
import pandas as pd
from . import io as qio
from .intrabar import RAW_DIR
from .session import in_rth
from .edge_source import bar_frame, boot, mw

NS = 1_000_000_000
ZONES = [(0, 30, "09:30-10:00"), (30, 60, "10:00-10:30"), (60, 120, "10:30-11:30"), (120, 150, "11:30-12:00"),
         (150, 210, "12:00-13:00"), (210, 270, "13:00-14:00"), (270, 390, "14:00-16:00")]


def scan(a):
    b = bar_frame(a.symbol)
    spr = b["spread_mean"] if "spread_mean" in b else pd.Series(0.01, index=b.index)
    trades = []
    for d, g in b.groupby("day"):
        c, h, l = g.close.to_numpy(), g.high.to_numpy(), g.low.to_numpy()
        e9, atr, sp = g.ema9.to_numpy(), g.atr.to_numpy(), spr.loc[g.index].to_numpy()
        dist = (c - e9) / atr
        inz_l = (dist >= 0.25) & (dist <= 0.75); inz_s = (dist <= -0.25) & (dist >= -0.75)
        n = len(c)
        for rule in ("NB1", "GB2"):
            i = 21
            while i < n - 1:
                s = 1 if (inz_l[i] and not inz_l[i - 1]) else -1 if (inz_s[i] and not inz_s[i - 1]) else 0
                if s == 0 or not np.isfinite(atr[i]):
                    i += 1; continue
                best = c[i]; j = i + 1; ex = None
                while j < n and j - i <= 5:
                    ext = h[j] if s > 0 else l[j]
                    newbest = s * (ext - best) > 0
                    if newbest:
                        best = ext
                    if rule == "NB1" and not newbest:
                        ex = j; break
                    if rule == "GB2" and s * (best - c[j]) >= 0.02 - 1e-9:
                        ex = j; break
                    j += 1
                ex = min(j, n - 1) if ex is None else ex
                trades.append({"day": d, "date": g.date.iloc[0], "rule": rule, "minute": i + 1, "side": s,
                               "gross_c": 100 * s * (c[ex] - c[i]), "spread_c": 100 * sp[i], "bars": ex - i})
                i = ex + 1
    T = pd.DataFrame(trades); T["net_c"] = T.gross_c - T.spread_c
    D = int(T.day.max()) + 1
    T["zone"] = pd.cut(T.minute, [z[0] for z in ZONES] + [390], labels=[z[2] for z in ZONES], right=False)
    pd.set_option("display.width", 220)
    print(f"== {a.symbol} SCAN: {D} sessions; with-EMA9 entries (0.25-0.75 ATR), flat-only ==")
    for rule in ("NB1", "GB2"):
        rows = []
        for z, g in T[T.rule == rule].groupby("zone", observed=True):
            r = {"zone": z, "trades_per_session": len(g) / D}
            for part, pm in (("H1", g.day < D // 2), ("H2", g.day >= D // 2)):
                gg = g[pm]; gr = boot(gg.gross_c, gg.day); nt = boot(gg.net_c, gg.day)
                r.update({f"gross_{part}": gr[0], f"g_lo_{part}": gr[1], f"g_hi_{part}": gr[2],
                          f"net_{part}": nt[0], f"n_lo_{part}": nt[1], f"n_hi_{part}": nt[2]})
            r["net_$_per_session_1000sh"] = g.net_c.sum() * 10 / D
            r["gross_$_per_session_1000sh"] = g.gross_c.sum() * 10 / D
            rows.append(r)
        print(f"\n-- exit {rule} (cents/share; H1 = sessions 1..{D // 2}, H2 = rest) --")
        print(pd.DataFrame(rows).to_string(index=False, float_format=lambda v: f"{v:.2f}"))
    T.to_csv(f"reports/opportunity_scan_{a.symbol}.csv", index=False)
    print("\n  gross > 0 in both halves with CIs above 0 = the behaviour has direction; net > 0 = it pays after a full spread.")


def exits(a):
    X = pd.read_csv(f"reports/exit_study_{a.symbol}.csv"); X = X[X.kind == "EXIT"].copy()
    X["perfect"] = (X.mfe_c >= 2.5) & (X.sec_since_mfe <= 15) & (X.pnl_c >= 0.8 * X.mfe_c)
    have = {p.name.split(".")[0] for p in (RAW_DIR / a.symbol).glob("*")}
    E = pd.read_csv(f"reports/episode_bands_{a.symbol}.csv"); E["episode"] = E.date + " " + E.start_et
    X = X.merge(E[["episode", "side"]], on="episode", how="left")
    offs = np.arange(-60, 61, 5)
    rows = []
    for d, g in X.groupby("date"):
        if d not in have:
            continue
        raw = qio.read_df(RAW_DIR / a.symbol / d).sort_index(); raw = raw[in_rth(raw.index)]
        t = raw.index.as_unit("ns").asi8.astype(np.int64); mid = raw.mid.to_numpy(float)
        ssz = np.r_[0, np.cumsum(raw.signed_size.to_numpy(float))]; sz = np.r_[0, np.cumsum(raw["size"].to_numpy(float))]
        px, spr = raw.price.to_numpy(float), raw.spread.to_numpy(float)
        for _, x in g.iterrows():
            s = 1 if x.side == "long" else -1
            t0 = pd.Timestamp(x.episode, tz="America/New_York").as_unit("ns").value
            te = t0 + int(round(x.elapsed_min * 60 * NS))
            je = np.searchsorted(t, te, side="left") - 1
            if je < 0:
                continue
            r = {"perfect": x.perfect, "date": d, "sec_in_min": int((te // NS) % 60)}
            for o in offs:
                jo = np.searchsorted(t, te + o * NS, side="left") - 1
                r[f"p{o:+d}"] = 100 * s * (mid[jo] - mid[je]) if jo >= 0 else np.nan
            for w0 in (-20, -15, -10, -5, 0, 5):
                i0 = np.searchsorted(t, te + w0 * NS, side="left"); i1 = np.searchsorted(t, te + (w0 + 5) * NS, side="left")
                vol = sz[i1] - sz[i0]
                r[f"n{w0:+d}"] = i1 - i0
                r[f"imb{w0:+d}"] = s * (ssz[i1] - ssz[i0]) / vol if vol > 0 else 0.0
            r["px_vs_mid_sp"] = s * (px[je] - mid[je]) / spr[je] if spr[je] > 0 else 0.0
            rows.append(r)
    R = pd.DataFrame(rows)
    P, O = R[R.perfect], R[~R.perfect]
    pd.set_option("display.width", 220)
    print(f"== {a.symbol} EXIT SIGNATURES: {len(P)} near-perfect exits, {len(O)} others ==")
    print("\n-- mid path around the exit (cents, signed + = trade's favour, relative to exit mid) --")
    path = pd.DataFrame({"sec": offs, "perfect_mean": [P[f"p{o:+d}"].mean() for o in offs],
                         "other_mean": [O[f"p{o:+d}"].mean() for o in offs],
                         "mw_p": [mw(P[f"p{o:+d}"], O[f"p{o:+d}"]) for o in offs]})
    print(path.to_string(index=False, float_format=lambda v: f"{v:.3f}"))
    print("   negative before 0 = price rose into the exit; after 0: < 0 means the exit was near a top.")
    print("\n-- prints per 5 s and signed imbalance (+ = flow in the trade's direction) --")
    fl = pd.DataFrame({"window_start_s": [-20, -15, -10, -5, 0, 5],
                       "perfect_prints": [P[f"n{w:+d}"].mean() for w in (-20, -15, -10, -5, 0, 5)],
                       "other_prints": [O[f"n{w:+d}"].mean() for w in (-20, -15, -10, -5, 0, 5)],
                       "perfect_imb": [P[f"imb{w:+d}"].mean() for w in (-20, -15, -10, -5, 0, 5)],
                       "other_imb": [O[f"imb{w:+d}"].mean() for w in (-20, -15, -10, -5, 0, 5)],
                       "mw_p_imb": [mw(P[f"imb{w:+d}"], O[f"imb{w:+d}"]) for w in (-20, -15, -10, -5, 0, 5)]})
    print(fl.to_string(index=False, float_format=lambda v: f"{v:.3f}"))
    print(f"\n-- last print vs quote at exit: perfect {P.px_vs_mid_sp.mean():.3f}, other {O.px_vs_mid_sp.mean():.3f}, p {mw(P.px_vs_mid_sp, O.px_vs_mid_sp):.3f}")
    print("\n-- second within the minute of the exit (candle transition) --")
    bins = [0, 5, 15, 25, 35, 45, 55, 60]
    lab = [":00-:04", ":05-:14", ":15-:24", ":25-:34", ":35-:44", ":45-:54", ":55-:59"]
    h = pd.DataFrame({"bin": lab,
                      "perfect_share": pd.cut(P.sec_in_min, bins, right=False, labels=lab).value_counts(normalize=True).reindex(lab).values,
                      "other_share": pd.cut(O.sec_in_min, bins, right=False, labels=lab).value_counts(normalize=True).reindex(lab).values,
                      "uniform": np.diff(bins) / 60})
    print(h.to_string(index=False, float_format=lambda v: f"{v:.3f}"))
    boundary = lambda v: ((v >= 55) | (v < 5)).mean()
    print(f"  share within 5 s of the minute boundary: perfect {boundary(P.sec_in_min):.3f}, other {boundary(O.sec_in_min):.3f}, uniform 0.167")
    R.to_csv(f"reports/opportunity_exits_{a.symbol}.csv", index=False)


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("mode", choices=["scan", "exits"]); ap.add_argument("--symbol", default="RGTI")
    a = ap.parse_args(); scan(a) if a.mode == "scan" else exits(a)


if __name__ == "__main__":
    main()
