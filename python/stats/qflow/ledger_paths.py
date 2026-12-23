"""ledger_paths_v1 -- the trader's real trades on the real tape, both directions.

    python -m qflow.ledger_paths --ledgers ledgers [--symbol RGTI]

For every closed ledger row whose day has raw prints (data/raw_trades):

CHASE (was the entry made after price already moved that way?)
  chase_30s_c  side * (fill - mid 30 s before entry)      cents
  chase_60s_c  side * (fill - mid 60 s before entry)
  oldkey_c     side * (fill - close of the bar contrarian.py used)
               contrarian.py floored the entry to the minute and looked up that
               bar stamp; bars are RIGHT-edge stamped, so that bar CLOSED
               before the entry (0-60 s earlier). A positive mean means the
               old test credited the taken side with a move the trader never
               captured and debited the reversed side by the same amount.

PATH while the trade was open (mid, from the taken side's view)
  mfe_c / mae_c  best / worst mid excursion between entry and exit
  actual_c       side * (exit - fill)  (reversed at the same prices = -actual)

SYMMETRIC EXITS from the true entry time, both sides, same rule
  first of +X / -X cents (mid) within 20 min, else mid at 20 min, for X = 2, 5.
  Costs are not applied; both sides see the same prices, so the difference
  taken - reversed is not affected by a cost that both would pay.

Session-bootstrap CIs; the most recent session is also shown alone.
Mids are attached to prints (quote-only changes unseen).
"""
from __future__ import annotations

import argparse
import glob
import json

import numpy as np
import pandas as pd

from . import io as qio
from .intrabar import RAW_DIR
from .session import in_rth

NS = 1_000_000_000
rng = np.random.default_rng(20260916)


def load_ledgers(folder, symbol):
    rows = []
    for f in sorted(glob.glob(f"{folder}/ledger-*.json")):
        for r in json.load(open(f)).get("rows", []):
            if r.get("symbol") == symbol and r.get("status") == "closed" \
                    and r.get("fillPrice") and r.get("exitPrice"):
                rows.append(r)
    d = pd.DataFrame(rows).drop_duplicates("id")
    d["entry"] = pd.to_datetime(d.createdAt, unit="ms", utc=True)
    d["exit"] = pd.to_datetime(d.updatedAt, unit="ms", utc=True)
    d["s"] = d.side.map({"long": 1, "short": -1})
    d["date"] = d.entry.dt.tz_convert("America/New_York").dt.strftime("%Y-%m-%d")
    return d.sort_values("entry")


def mid_at(t, mid, x):
    j = np.searchsorted(t, x, side="left") - 1
    return np.where(j >= 0, mid[np.maximum(j, 0)], np.nan)


def sym_exit(t, mid, t0, m0, s, X, cap_ns):
    """first touch of +X / -X cents (mid, side-signed) after t0, else value at cap"""
    i0 = np.searchsorted(t, t0, side="right")
    i1 = np.searchsorted(t, t0 + cap_ns, side="right")
    seg = np.round(100 * s * (mid[i0:i1] - m0), 6)
    hit = np.flatnonzero(np.abs(seg) >= X)
    if len(hit):
        return float(np.sign(seg[hit[0]]) * X)
    return float(seg[-1]) if len(seg) else 0.0


def boot(v, day, B=2000):
    v = np.asarray(v, float)
    ok = np.isfinite(v)
    v, day = v[ok], np.asarray(day)[ok]
    if len(v) < 5:
        return np.nan, np.nan, np.nan, len(v)
    days = np.unique(day)
    idx = {d: np.flatnonzero(day == d) for d in days}
    m = [v[np.concatenate([idx[d] for d in rng.choice(days, len(days))])].mean()
         for _ in range(B)]
    return v.mean(), *np.percentile(m, [2.5, 97.5]), len(v)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ledgers", default="ledgers")
    ap.add_argument("--symbol", default="RGTI")
    a = ap.parse_args()
    L = load_ledgers(a.ledgers, a.symbol)
    out = []
    missing = sorted(set(L.date) - {p.name.split(".")[0] for p in (RAW_DIR / a.symbol).glob("*")})
    for ds, g in L.groupby("date"):
        if ds in missing:
            continue
        raw = qio.read_df(RAW_DIR / a.symbol / ds).sort_index()
        raw = raw[in_rth(raw.index)]
        t = raw.index.as_unit("ns").asi8.astype(np.int64)
        mid = raw["mid"].to_numpy(float)
        for _, r in g.iterrows():
            t0 = pd.Timestamp(r.entry).as_unit("ns").value
            t1 = pd.Timestamp(r.exit).as_unit("ns").value
            s, fill, ex = int(r.s), float(r.fillPrice), float(r.exitPrice)
            m0 = float(mid_at(t, mid, np.array([t0]))[0])
            old_bar_end = pd.Timestamp(r.entry).floor("min").as_unit("ns").value
            i_old = np.searchsorted(t, old_bar_end, side="left") - 1
            old_close = raw["price"].to_numpy(float)[i_old] if i_old >= 0 else np.nan
            i0 = np.searchsorted(t, t0, side="right")
            i1 = np.searchsorted(t, max(t1, t0), side="right")
            seg = 100 * s * (mid[i0:i1] - m0) if i1 > i0 else np.array([0.0])
            row = {"date": ds, "entry": r.entry, "side": r.side, "qty": r.qty,
                   "hold_s": (t1 - t0) / NS,
                   "chase_30s_c": 100 * s * (fill - mid_at(t, mid, np.array([t0 - 30 * NS]))[0]),
                   "chase_60s_c": 100 * s * (fill - mid_at(t, mid, np.array([t0 - 60 * NS]))[0]),
                   "oldkey_c": 100 * s * (fill - old_close),
                   "fill_vs_mid_c": 100 * s * (fill - m0),
                   "actual_c": 100 * s * (ex - fill),
                   "mfe_c": float(np.max(seg)), "mae_c": float(np.min(seg))}
            for X in (2, 5):
                tk = sym_exit(t, mid, t0, m0, s, X, 20 * 60 * NS)
                rv = sym_exit(t, mid, t0, m0, -s, X, 20 * 60 * NS)
                row[f"taken_X{X}_c"], row[f"rev_X{X}_c"] = tk, rv
            out.append(row)
    d = pd.DataFrame(out)
    pd.set_option("display.width", 220)
    print(f"== {a.symbol}: {len(L)} ledger trades; {len(d)} scored on raw prints "
          f"({d.date.nunique() if len(d) else 0} sessions)")
    if missing:
        print(f"  no raw prints for {len(missing)} ledger days: {', '.join(missing)}")
        print(f"  pull them: python -m qflow.intrabar pull --symbols {a.symbol} "
              f"--start {missing[0]} --end {missing[-1]} --keep-raw --force")
    if d.empty:
        return
    cols = ["chase_30s_c", "chase_60s_c", "oldkey_c", "fill_vs_mid_c", "actual_c",
            "mfe_c", "mae_c", "taken_X2_c", "rev_X2_c", "taken_X5_c", "rev_X5_c"]
    rows = []
    for c in cols:
        m, lo, hi, n = boot(d[c], d.date)
        rows.append({"measure": c, "n": n, "mean": m, "lo": lo, "hi": hi,
                     "median": d[c].median()})
    for X in (2, 5):
        m, lo, hi, n = boot(d[f"rev_X{X}_c"] - d[f"taken_X{X}_c"], d.date)
        rows.append({"measure": f"REVERSED minus TAKEN, X={X}", "n": n, "mean": m,
                     "lo": lo, "hi": hi, "median": (d[f"rev_X{X}_c"] - d[f"taken_X{X}_c"]).median()})
    print("\n-- all scored trades (cents per share; session-bootstrap 95% CI) --")
    print(pd.DataFrame(rows).to_string(index=False, float_format=lambda v: f"{v:.3f}"))
    for lab, m in (("long", d.side == "long"), ("short", d.side == "short")):
        print(f"\n  {lab}: n {m.sum()}  chase_30s {d.chase_30s_c[m].mean():.3f}  oldkey "
              f"{d.oldkey_c[m].mean():.3f}  rev-taken X2 {(d.rev_X2_c - d.taken_X2_c)[m].mean():.3f}"
              f"  X5 {(d.rev_X5_c - d.taken_X5_c)[m].mean():.3f}")
    last = d.date.max()
    print(f"\n-- most recent session {last}, per trade --")
    print(d[d.date == last].drop(columns=["date"]).to_string(index=False, float_format=lambda v: f"{v:.2f}"))
    d.to_csv(f"reports/ledger_paths_{a.symbol}.csv", index=False)
    print(f"\n  CSV: reports/ledger_paths_{a.symbol}.csv")


if __name__ == "__main__":
    main()
