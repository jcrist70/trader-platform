"""edge_source_v1 -- where does the fade edge come from, and what differs on good days.

    python -m qflow.edge_source fades --symbol RGTI
    python -m qflow.edge_source days  --ledgers ledgers --symbol RGTI --good 2026-08-13,...

FADES (needs reports/episode_bands_<SYM>.csv and reports/walk_depth_<SYM>.csv)
  Each of your fade episodes (walk_against_10 >= 3) is matched to the walk in
  walk_depth that was active at your click: same date, walk side = your fade
  side, latest touch on a bar that CLOSED before the click and within 10 bars.
  Decomposition, cents per share, net of one spread:
    yours            your realized $ / max_qty
    your_entry+MID   your first fill, mechanical exit (that walk's mid-band close)
    mech_entry+yours mechanical entry (walk's 3rd-touch close), your exit price
    mechanical       3rd-touch entry, MID exit
  Selection: mechanical outcome of the walks you traded vs walks you did not
  trade (same dates, 3rd touch), and bar state at your click vs at the 3rd
  touch of untraded walks: touches so far, bars into the walk, close beyond
  the band in ATR, EMA9 slope toward the fade, volume vs 20-bar mean, bar range.

DAYS (needs ledgers; prints-based fields merged where available)
  Day-level behaviour for GOOD days vs the rest, Mann-Whitney on day values.
  Good days are defined by outcome, so P&L columns are circular; the behaviour
  columns are the point. 13 vs ~9 days is small: treat differences as leads.
"""
import argparse
import numpy as np
import pandas as pd
from . import io as qio
from .config import BARS_DIR
from .session import in_rth, to_exchange

rng = np.random.default_rng(20260916)


def boot(v, day, B=2000):
    v = np.asarray(v, float); day = np.asarray(day); ok = np.isfinite(v); v, day = v[ok], day[ok]
    if len(v) < 5:
        return np.nan, np.nan, np.nan, len(v)
    u, inv = np.unique(day, return_inverse=True); n = len(u)
    cnt = np.bincount(inv, minlength=n).astype(float); sm = np.bincount(inv, weights=v, minlength=n)
    W = rng.multinomial(n, np.full(n, 1 / n), size=B); mb = (W @ sm) / np.maximum(W @ cnt, 1)
    return v.mean(), *np.percentile(mb, [2.5, 97.5]), len(v)


def mw(x, y):
    try:
        from scipy.stats import mannwhitneyu
        x, y = pd.Series(x).dropna(), pd.Series(y).dropna()
        return mannwhitneyu(x, y).pvalue if len(x) > 2 and len(y) > 2 else np.nan
    except ImportError:
        return np.nan


def bar_frame(sym):
    b = qio.load_symbol(BARS_DIR, sym)
    b = b[in_rth(b.index - pd.Timedelta(minutes=1))].sort_index()
    ex = to_exchange(b.index)
    b["date"] = pd.Index(ex.date).astype(str)
    b["day"] = pd.factorize(pd.Index(ex.date), sort=True)[0]
    b["i"] = b.groupby("day").cumcount()
    out = []
    for _, g in b.groupby("day"):
        c = g.close
        mid = c.rolling(20).mean(); sd = c.rolling(20).std()
        tr = pd.concat([g.high - g.low, (g.high - c.shift()).abs(), (g.low - c.shift()).abs()], axis=1).max(axis=1)
        atr = tr.rolling(14).mean()
        ema9 = c.ewm(span=9, adjust=False).mean()
        g = g.assign(up=mid + 2 * sd, lo=mid - 2 * sd, atr=atr, ema9=ema9,
                     ema9_slope=(ema9 - ema9.shift(3)) / atr,
                     vol_rel=g.volume / g.volume.rolling(20).mean(),
                     range_atr=(g.high - g.low) / atr)
        out.append(g)
    return pd.concat(out)


def state(b, key, s):
    r = b.loc[key]
    beyond = (r.lo - r.close) / r.atr if s > 0 else (r.close - r.up) / r.atr
    return {"beyond_band_atr": beyond, "ema9_slope_toward_fade": s * r.ema9_slope,
            "vol_rel": r.vol_rel, "range_atr": r.range_atr, "minute": key[1] + 1}


def fades(a):
    E = pd.read_csv(f"reports/episode_bands_{a.symbol}.csv")
    W = pd.read_csv(f"reports/walk_depth_{a.symbol}.csv")
    b = bar_frame(a.symbol)
    dmap = b.groupby("day")["date"].first()
    W["date"] = W.day.map(dmap)
    bidx = b.set_index(["date", "i"])
    first_touch = W.groupby("walk").i.min()
    F = E[E.walk_against_10 >= 3].copy()
    rows, traded = [], set()
    for _, e in F.iterrows():
        s = 1 if e.side == "long" else -1
        t0 = pd.Timestamp(f"{e.date} {e.start_et}", tz="America/New_York")
        open_ = pd.Timestamp(f"{e.date} 09:30", tz="America/New_York")
        i_click = int((t0.floor("min") - open_).total_seconds() // 60) - 1   # bar closed before the click
        cand = W[(W.date == e.date) & (W.side == s) & (W.i <= i_click) & (W.i >= i_click - 10)]
        if cand.empty:
            rows.append({"date": e.date, "start_et": e.start_et, "matched": False}); continue
        ev = cand.loc[cand.i.idxmax()]
        wk = W[W.walk == ev.walk]
        k3 = wk[wk.k == 3]
        traded.add(ev.walk)
        r = {"date": e.date, "start_et": e.start_et, "side": e.side, "matched": True, "walk": ev.walk,
             "k_at_click": int(ev.k), "bars_into_walk": i_click - int(first_touch[ev.walk]),
             "spread_c": ev.spread_c,
             "yours_c": 100 * e["realized_$"] / e.max_qty,
             "your_entry_MID_c": 100 * s * (ev.mid_exit - e.first_fill) - ev.spread_c,
             "mech_entry_yours_c": (100 * s * (e.exit_px - k3.entry.iloc[0]) - k3.spread_c.iloc[0]) if len(k3) else np.nan,
             "mechanical_c": k3.mid_net_c.iloc[0] if len(k3) else np.nan}
        if (e.date, i_click) in bidx.index:
            r.update(state(bidx, (e.date, i_click), s))
        rows.append(r)
    M = pd.DataFrame(rows)
    pd.set_option("display.width", 230)
    fm = lambda v: f"{v:.2f}"
    m = M[M.matched]
    print(f"== {a.symbol}: {len(F)} fade episodes, {len(m)} matched to a walk ==")
    print("\n-- per episode (cents/share, net of one spread) --")
    print(m[["date", "start_et", "side", "k_at_click", "bars_into_walk", "yours_c", "your_entry_MID_c",
             "mech_entry_yours_c", "mechanical_c"]].to_string(index=False, float_format=fm))
    print("\n-- decomposition, session-bootstrap 95% CI --")
    for c in ("yours_c", "your_entry_MID_c", "mech_entry_yours_c", "mechanical_c"):
        v = boot(m[c], m.date)
        print(f"  {c:22s} {v[0]:7.2f}  [{v[1]:6.2f}, {v[2]:6.2f}]  n {v[3]}")
    print("  reading: yours vs your_entry_MID = what your EXIT adds; your_entry_MID vs mechanical = what your ENTRY timing adds;")
    print("           mech_entry_yours vs mechanical = your exit applied to the mechanical entry.")
    dates = set(m.date)
    U = W[(W.k == 3) & W.date.isin(dates) & ~W.walk.isin(traded)].copy()
    ut = boot(U.mid_net_c, U.date); tt = boot(m.mechanical_c, m.date)
    print(f"\n-- SELECTION: mechanical 3rd-touch fade, MID exit, same {len(dates)} dates --")
    print(f"  walks you traded   {tt[0]:7.2f} [{tt[1]:6.2f}, {tt[2]:6.2f}]  n {tt[3]}")
    print(f"  walks you skipped  {ut[0]:7.2f} [{ut[1]:6.2f}, {ut[2]:6.2f}]  n {ut[3]}   MW p {mw(m.mechanical_c, U.mid_net_c):.3f}")
    srows = [state(bidx, (d, i), s) for d, i, s in zip(U.date, U.i, U.side) if (d, i) in bidx.index]
    S = pd.DataFrame(srows)
    feats = ["beyond_band_atr", "ema9_slope_toward_fade", "vol_rel", "range_atr", "minute"]
    out = [{"feature": f, "at_your_click_median": m[f].median(), "untraded_3rd_touch_median": S[f].median(),
            "mw_p": mw(m[f], S[f])} for f in feats if f in m]
    out.append({"feature": "k_at_click (touches)", "at_your_click_median": m.k_at_click.median(),
                "untraded_3rd_touch_median": 3.0, "mw_p": np.nan})
    print("\n-- BAR STATE at your click vs untraded walks at their 3rd touch --")
    print(pd.DataFrame(out).to_string(index=False, float_format=lambda v: f"{v:.3f}"))
    print(f"   {len(feats)} features: Bonferroni p < {0.05 / len(feats):.3f}")
    M.to_csv(f"reports/edge_fades_{a.symbol}.csv", index=False)


def days(a):
    from .ledger_episodes import episodes
    from .ledger_paths import load_ledgers
    L = load_ledgers(a.ledgers, a.symbol)
    good = set(a.good.split(","))
    L["hold_min"] = (L.exit - L.entry).dt.total_seconds() / 60
    L["et"] = L.entry.dt.tz_convert("America/New_York")
    rows = []
    for d, g in L.groupby("date"):
        g = g.sort_values("entry").copy()
        g["ep"] = episodes(g)
        ep = g.groupby("ep").agg(start=("entry", "min"), end=("exit", "max"), pl=("pl", "sum"),
                                 fills=("id", "size"), qty=("qty", "max"), side=("side", "first"))
        ep = ep.sort_values("start")
        gap = (ep.start.shift(-1) - ep.end).dt.total_seconds() / 60
        after_loss = gap[ep.pl < 0]
        dur = (ep.end - ep.start).dt.total_seconds() / 60
        et = g.et
        rows.append({"date": d, "good": d in good, "pl_$": g.pl.sum(), "episodes": len(ep), "fills": len(g),
                     "fills_per_episode": ep.fills.mean(), "multi_fill_share": (ep.fills > 1).mean(),
                     "episode_win_rate": (ep.pl > 0).mean(), "mean_episode_min": dur.mean(),
                     "median_episode_min": dur.median(), "held_gt30_share": (dur > 30).mean(),
                     "reentry_lt15_after_loss_share": (after_loss < 15).mean() if len(after_loss) else np.nan,
                     "median_gap_after_loss_min": after_loss.median() if len(after_loss) else np.nan,
                     "short_share": (ep.side == "short").mean(),
                     "first_trade_min": (et.min().hour * 60 + et.min().minute) - 570,
                     "last_trade_min": (et.max().hour * 60 + et.max().minute) - 570,
                     "share_before_1030": (et.dt.hour * 60 + et.dt.minute < 630).mean(),
                     "share_1130_1200": ((et.dt.hour * 60 + et.dt.minute >= 690) & (et.dt.hour * 60 + et.dt.minute < 720)).mean(),
                     "share_after_1300": (et.dt.hour >= 13).mean(),
                     "worst_episode_$": ep.pl.min(), "best_episode_$": ep.pl.max()})
    Dd = pd.DataFrame(rows)
    try:
        EB = pd.read_csv(f"reports/episode_bands_{a.symbol}.csv")
        pe = EB.groupby("date").agg(chase_30s_c=("chase_30s_c", "mean"), wrong_way_share=("wrong_way", "mean"),
                                    fade_walk3_share=("walk_against_10", lambda x: (x >= 3).mean()),
                                    below_ema9=("below_ema9", "mean"), open_pl_min_mean=("open_pl_min_$", "mean"),
                                    flatten_back_pct=("flatten_back_toward_entry_pct", "median"),
                                    rescued_share=("rescued", "mean"))
        Dd = Dd.merge(pe, left_on="date", right_index=True, how="left")
    except FileNotFoundError:
        pass
    pd.set_option("display.width", 230)
    g_, r_ = Dd[Dd.good], Dd[~Dd.good]
    missing = sorted(good - set(Dd.date))
    print(f"== {a.symbol}: good days {len(g_)}, other days {len(r_)}" + (f"; good days with no ledger rows: {missing}" if missing else "") + " ==")
    out = []
    for c in Dd.columns:
        if c in ("date", "good"):
            continue
        out.append({"measure": c, "good_median": g_[c].median(), "other_median": r_[c].median(),
                    "good_mean": g_[c].mean(), "other_mean": r_[c].mean(), "mw_p": mw(g_[c], r_[c])})
    T = pd.DataFrame(out).sort_values("mw_p")
    print(T.to_string(index=False, float_format=lambda v: f"{v:.3f}"))
    print(f"   {len(T)} measures tested on {len(g_)} vs {len(r_)} days: Bonferroni p < {0.05 / len(T):.4f}; "
          f"pl_$, win rate and best/worst are circular with the good-day label.")
    print("\n-- per day --")
    print(Dd.sort_values("date").to_string(index=False, float_format=lambda v: f"{v:.2f}"))
    Dd.to_csv(f"reports/edge_days_{a.symbol}.csv", index=False)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["fades", "days"])
    ap.add_argument("--symbol", default="RGTI")
    ap.add_argument("--ledgers", default="ledgers")
    ap.add_argument("--good", default="")
    a = ap.parse_args()
    fades(a) if a.mode == "fades" else days(a)


if __name__ == "__main__":
    main()
