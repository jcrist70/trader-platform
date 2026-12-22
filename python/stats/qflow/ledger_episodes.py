"""ledger_episodes_v1 (peak_v2) -- the unit is the POSITION, not the fill.

    python -m qflow.ledger_episodes --ledgers ledgers [--symbol RGTI] [--against 5]

An episode starts when the position goes from flat to open and ends when it is
flat again. Adds on the way against, and the flatten-all exit, are inside one
episode. For each episode, from raw prints (mid):

  open_pl_min_$   worst open P&L of the whole position (all adds), and when
  open_pl_max_$   best open P&L
  realized_$      sum of ledger P&L
  first_mae_c     worst mid move against the FIRST entry price
  rev_first_$     HINDSIGHT: the opposite side at the first entry, max size of
                  the episode, exited at the best point = -(first_mae) x max_qty
  rescued         went >= --against cents against the first entry, added, and
                  still flattened at realized > 0

At-first-entry features (known at the click): side, hour, second in minute,
chase_30s_c / chase_60s_c (mid move toward the chosen side before the fill),
fill_vs_mid_c, spread.

WRONG-WAY episodes (first entry went >= --against cents against) are compared
with the others on those features: medians and Mann-Whitney p. Exploratory;
with few episodes, p-values are fragile and several features are tested.
"""
from __future__ import annotations

import argparse

import numpy as np
import pandas as pd

from . import io as qio
from .intrabar import RAW_DIR
from .ledger_paths import NS, load_ledgers, mid_at
from .session import in_rth


def episodes(L):
    """assign episode ids: position flat -> open -> flat (same side)"""
    ev = pd.concat([pd.DataFrame({"t": L.entry, "dq": L.s * L.qty, "id": L.id}),
                    pd.DataFrame({"t": L.exit, "dq": -L.s * L.qty, "id": L.id})])
    ev = ev.sort_values(["t", "dq"], ascending=[True, False]).reset_index(drop=True)
    pos, ep, cur, assign = 0, -1, None, {}
    for _, e in ev.iterrows():
        if pos == 0 and e.dq != 0 and e.id not in assign:
            ep += 1
        if e.id not in assign:
            assign[e.id] = ep
        pos += e.dq
        if abs(pos) < 1e-9:
            pos = 0
    return L.id.map(assign)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ledgers", default="ledgers")
    ap.add_argument("--symbol", default="RGTI")
    ap.add_argument("--against", type=float, default=5.0)
    a = ap.parse_args()
    L = load_ledgers(a.ledgers, a.symbol)
    have = {p.name.split(".")[0] for p in (RAW_DIR / a.symbol).glob("*")}
    rows = []
    for ds, g in L.groupby("date"):
        if ds not in have:
            print(f"  no raw prints for {ds}; skipped")
            continue
        raw = qio.read_df(RAW_DIR / a.symbol / ds).sort_index()
        raw = raw[in_rth(raw.index)]
        t = raw.index.as_unit("ns").asi8.astype(np.int64)
        mid = raw["mid"].to_numpy(float)
        spr = raw["spread"].to_numpy(float)
        g = g.copy()
        g["ep"] = episodes(g)
        for ep, e in g.groupby("ep"):
            e = e.sort_values("entry")
            f = e.iloc[0]
            s = int(f.s)
            t0 = pd.Timestamp(e.entry.min()).as_unit("ns").value
            t1 = pd.Timestamp(e.exit.max()).as_unit("ns").value
            i0 = np.searchsorted(t, t0, side="left")
            i1 = np.searchsorted(t, t1, side="right")
            tt, mm = t[i0:i1], mid[i0:i1]
            if len(tt) == 0:
                continue
            opl = np.zeros(len(tt))
            qty_open = np.zeros(len(tt))
            for _, r in e.iterrows():
                c = pd.Timestamp(r.entry).as_unit("ns").value
                u = pd.Timestamp(r.exit).as_unit("ns").value
                act = (tt >= c) & (tt < u)
                opl += np.where(act, s * r.qty * (mm - r.fillPrice), 0.0)
                qty_open += np.where(act, r.qty, 0.0)
            k_min, k_max = int(np.argmin(opl)), int(np.argmax(opl))
            # PEAK REVERSE: the most adverse PRINT price against the first entry
            # between first entry and flatten = the best exit had the first
            # entry been the opposite side.
            pp = raw["price"].to_numpy(float)[i0:i1]
            k_ext = int(np.argmin(s * pp))
            ext_px = float(pp[k_ext])
            ex_px = float(e.exitPrice.iloc[-1])
            span = s * (f.fillPrice - ext_px)
            peak_rows = {
                "extreme_px": ext_px,
                "extreme_at_min": (tt[k_ext] - t0) / NS / 60,
                "flatten_after_extreme_min": (t1 - tt[k_ext]) / NS / 60,
                "rev_peak_$_first_qty": span * float(f.qty),
                "rev_peak_$_max_qty": span * float(qty_open.max()) if len(qty_open) else np.nan,
                "flatten_back_toward_entry_pct": 100 * s * (ex_px - ext_px) / span if span > 0 else np.nan,
            }
            first_path = 100 * s * (mm - f.fillPrice)
            max_qty = float(qty_open.max())
            m0 = float(mid_at(t, mid, np.array([t0]))[0])
            first_mae = float(first_path.min())
            realized = float(e.pl.sum())
            et = f.entry.tz_convert("America/New_York")
            rows.append({
                "date": ds, "start_et": et.strftime("%H:%M:%S"), "side": f.side,
                "fills": len(e), "max_qty": max_qty,
                "first_fill": f.fillPrice,
                "vwap": float((e.fillPrice * e.qty).sum() / e.qty.sum()),
                "exit_px": float(e.exitPrice.iloc[-1]),
                "minutes": (t1 - t0) / NS / 60,
                "open_pl_min_$": float(opl[k_min]),
                "min_at_min": (tt[k_min] - t0) / NS / 60,
                "open_pl_max_$": float(opl[k_max]),
                "realized_$": realized,
                "first_mae_c": first_mae,
                "first_mfe_c": float(first_path.max()),
                "rev_first_$": -first_mae * max_qty / 100,
                "chase_30s_c": 100 * s * (f.fillPrice - mid_at(t, mid, np.array([t0 - 30 * NS]))[0]),
                "chase_60s_c": 100 * s * (f.fillPrice - mid_at(t, mid, np.array([t0 - 60 * NS]))[0]),
                "fill_vs_mid_c": 100 * s * (f.fillPrice - m0),
                "spread_c": 100 * float(spr[max(np.searchsorted(t, t0, side="left") - 1, 0)]),
                "hour": et.hour + et.minute / 60, "sec_in_min": et.second,
                **peak_rows,
            })
    d = pd.DataFrame(rows)
    d["wrong_way"] = d.first_mae_c <= -a.against
    d["rescued"] = d.wrong_way & (d.fills > 1) & (d["realized_$"] > 0)
    pd.set_option("display.width", 250)
    fm = lambda v: f"{v:.2f}"
    show = ["date", "start_et", "side", "fills", "max_qty", "first_fill", "exit_px", "extreme_px",
            "extreme_at_min", "flatten_after_extreme_min", "flatten_back_toward_entry_pct",
            "open_pl_min_$", "realized_$", "rev_peak_$_first_qty", "rev_peak_$_max_qty",
            "chase_30s_c", "chase_60s_c"]
    print(f"== {a.symbol}: {len(L)} fills -> {len(d)} episodes, {d.date.nunique()} sessions ==")
    print(f"   multi-fill episodes {int((d.fills > 1).sum())}; wrong-way (first entry went >= {a.against:g} c against) "
          f"{int(d.wrong_way.sum())}; of those added and flattened positive {int(d.rescued.sum())}")

    print("\n-- WRONG-WAY episodes, worst open P&L first --")
    print(d[d.wrong_way].sort_values("open_pl_min_$")[show + ["rescued"]].to_string(index=False, float_format=fm))

    w = d[d.wrong_way]
    print(f"\n   wrong-way totals: realized ${w['realized_$'].sum():.0f}; worst-open sum ${w['open_pl_min_$'].sum():.0f}")
    print(f"   PEAK REVERSE (opposite side at the first entry, exited at the extreme print): "
          f"${w['rev_peak_$_first_qty'].sum():.0f} at first-entry size, ${w['rev_peak_$_max_qty'].sum():.0f} at max size")
    print(f"   flatten was a median {w["flatten_back_toward_entry_pct"].median():.0f}% of the way from the extreme back to the entry, "
          f"{w['flatten_after_extreme_min'].median():.1f} min after the extreme")
    print("   PEAK values are the best possible exit, known only in hindsight; the next question is")
    print("   whether the extreme was recognisable when it happened.")
    print(f"   everything else: {len(d) - len(w)} episodes, realized ${d.loc[~d.wrong_way, 'realized_$'].sum():.0f}")

    print("\n-- AT FIRST ENTRY: wrong-way vs other episodes (features known at the click) --")
    try:
        from scipy.stats import mannwhitneyu
    except ImportError:
        mannwhitneyu = None
    out = []
    feats = ["chase_30s_c", "chase_60s_c", "fill_vs_mid_c", "spread_c", "hour", "sec_in_min"]
    for c in feats:
        x, y = w[c].dropna(), d.loc[~d.wrong_way, c].dropna()
        p = mannwhitneyu(x, y).pvalue if (mannwhitneyu and len(x) > 2 and len(y) > 2) else np.nan
        out.append({"feature": c, "wrong_way_median": x.median(), "other_median": y.median(),
                    "wrong_way_mean": x.mean(), "other_mean": y.mean(), "mw_p": p})
    sh = pd.crosstab(d.side, d.wrong_way, normalize="index")
    print(pd.DataFrame(out).to_string(index=False, float_format=lambda v: f"{v:.3f}"))
    print(f"   {len(feats)} features tested: p < {0.05 / len(feats):.4f} is the Bonferroni bar.")
    print("\n   share of episodes that went wrong-way, by side:")
    print(sh.to_string(float_format=lambda v: f"{v:.3f}"))

    d.to_csv(f"reports/ledger_episodes_{a.symbol}.csv", index=False)
    print(f"\n  CSV: reports/ledger_episodes_{a.symbol}.csv")


if __name__ == "__main__":
    main()
