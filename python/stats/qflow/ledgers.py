"""
One loader for both ledger formats.

    from qflow.ledgers import collect
    d = collect()                       # both sources, tagged
    d = collect(sources=["trader"])     # live only
    d = collect(sources=["tutor"])      # replay only

TWO SOURCES, DELIBERATELY SEPARATE
----------------------------------
  ./ledgers         TRADER  -- ledger-*.json / fills-*.csv, LIVE trades
  ./ledgers-tutor   tradeTutor -- tradetutor-ledger-*.csv, REPLAY at 5x

They are not the same population and must never be pooled silently. Replay
fills are modelled ("hist-trade+model"), the clock runs at 5x, and there is no
money at risk. Every row carries a `source` column so any analysis can split
them, and collect() prints the mix so the difference is never invisible.

WHY THE BAR TIME MATTERS
------------------------
The tradeTutor export carries both openedAtMs (wall clock -- when you clicked,
possibly 6am while replaying) and entryBarTimeMs (the simulated bar). Only the
bar time can be joined to price data. This loader uses the bar time and ignores
the wall clock, except to measure how long you actually took to decide.

CANONICAL SCHEMA produced by collect():
    entry, exit          tz-aware timestamps in the MARKET's clock
    symbol, side, qty
    entry_px, exit_px, pl
    hold_s               seconds between entry and exit bars
    source               "trader" | "tutor"
    speed, mode          NaN for trader rows
    urgency, against     NaN where untagged
    lockout_active, lockout_override
    spread               where available
    decision_s           wall-clock seconds you took (tutor only)
"""
from __future__ import annotations

import glob
import json
from pathlib import Path

import numpy as np
import pandas as pd

TRADER_DIR = "ledgers"
TUTOR_DIR = "ledgers-tutor"
TZ = "America/New_York"

CANON = ["entry", "exit", "symbol", "side", "qty", "entry_px", "exit_px",
         "pl", "hold_s", "source", "speed", "mode", "urgency", "against",
         "lockout_active", "lockout_override", "spread", "decision_s",
         "session_date", "file"]


def _empty():
    return pd.DataFrame(columns=CANON)


# ----------------------------------------------------------------------------
def load_trader_json(paths) -> pd.DataFrame:
    rows = []
    for p in paths:
        try:
            doc = json.load(open(p))
        except Exception as exc:
            print(f"    skip {Path(p).name}: {exc}")
            continue
        for r in doc.get("rows", []):
            if r.get("status") != "closed":
                continue
            rows.append({
                "entry": r.get("createdAt"), "exit": r.get("updatedAt"),
                "symbol": r.get("symbol"), "side": r.get("side"),
                "qty": r.get("qty"), "entry_px": r.get("fillPrice"),
                "exit_px": r.get("exitPrice"), "pl": r.get("pl"),
                "file": Path(p).name,
            })
    if not rows:
        return _empty()
    d = pd.DataFrame(rows)
    d["entry"] = pd.to_datetime(d["entry"], unit="ms", utc=True)
    d["exit"] = pd.to_datetime(d["exit"], unit="ms", utc=True)
    d["hold_s"] = (d["exit"] - d["entry"]).dt.total_seconds()
    d["source"] = "trader"
    for c in ("speed", "mode", "urgency", "against", "lockout_active",
              "lockout_override", "spread", "decision_s"):
        d[c] = np.nan
    d["session_date"] = d["entry"].dt.tz_convert(TZ).dt.date.astype(str)
    return d[CANON]


def load_trader_fills(paths) -> pd.DataFrame:
    """fills-*.csv: entry and exit rows paired by ledger_row_id."""
    out = []
    for p in paths:
        try:
            f = pd.read_csv(p)
        except Exception:
            continue
        if "kind" not in f.columns:
            continue
        f["ts"] = pd.to_datetime(f["ts_iso"], utc=True)
        e = f[f.kind == "entry"].set_index("ledger_row_id")
        x = f[f.kind == "exit"].set_index("ledger_row_id")
        cols = [c for c in ("ts", "symbol", "side", "fill_price", "order_qty")
                if c in e.columns]
        j = e[cols].join(x[["ts", "pl"]], rsuffix="_x", how="inner")
        if j.empty:
            continue
        j = j.rename(columns={"ts": "entry", "ts_x": "exit",
                              "fill_price": "entry_px", "order_qty": "qty"})
        j["exit_px"] = np.nan
        j["hold_s"] = (j["exit"] - j["entry"]).dt.total_seconds()
        j["source"] = "trader"
        j["file"] = Path(p).name
        for c in ("speed", "mode", "urgency", "against", "lockout_active",
                  "lockout_override", "spread", "decision_s"):
            j[c] = np.nan
        j["session_date"] = j["entry"].dt.tz_convert(TZ).dt.date.astype(str)
        out.append(j.reset_index(drop=True)[CANON])
    return pd.concat(out) if out else _empty()


# ----------------------------------------------------------------------------
def load_tutor_csv(paths) -> pd.DataFrame:
    rows = []
    for p in paths:
        try:
            f = pd.read_csv(p)
        except Exception as exc:
            print(f"    skip {Path(p).name}: {exc}")
            continue
        if "entryBarTimeMs" not in f.columns:
            print(f"    skip {Path(p).name}: no entryBarTimeMs -- this is the "
                  "old export format and cannot be joined to bars")
            continue
        f = f[f.get("status", "closed") == "closed"].copy()
        if f.empty:
            continue
        d = pd.DataFrame({
            "entry": pd.to_datetime(f["entryBarTimeMs"], unit="ms", utc=True),
            "exit": pd.to_datetime(f["exitBarTimeMs"], unit="ms", utc=True),
            "symbol": f.get("symbol"),
            "side": f["side"], "qty": f["qty"],
            "entry_px": f["entryAvg"], "exit_px": f["exitAvg"],
            "pl": f["realizedPl"],
            "spread": f.get("spread"),
            "speed": f.get("speed"), "mode": f.get("mode"),
            "urgency": f.get("urgency"), "against": f.get("against"),
            "lockout_active": f.get("lockoutActive"),
            "lockout_override": f.get("lockoutOverride"),
            "session_date": f.get("sessionDate"),
        })
        # wall clock measures how long YOU took, at replay speed
        if "openedAtMs" in f.columns and "closedAtMs" in f.columns:
            d["decision_s"] = (f["closedAtMs"] - f["openedAtMs"]) / 1000.0
        else:
            d["decision_s"] = np.nan
        d["hold_s"] = (d["exit"] - d["entry"]).dt.total_seconds()
        d["source"] = "tutor"
        d["file"] = Path(p).name
        rows.append(d[CANON])
    return pd.concat(rows) if rows else _empty()


# ----------------------------------------------------------------------------
def collect(trader_dir=TRADER_DIR, tutor_dir=TUTOR_DIR, symbol=None,
            sources=("trader", "tutor"), quiet=False) -> pd.DataFrame:
    parts = []
    if "trader" in sources:
        td = str(Path(trader_dir).expanduser())
        j = sorted(glob.glob(f"{td}/**/ledger-*.json", recursive=True))
        c = sorted(glob.glob(f"{td}/**/fills-*.csv", recursive=True))
        if not quiet:
            print(f"  {trader_dir}/: {len(j)} ledger json, {len(c)} fills csv")
        for p in (load_trader_json(j), load_trader_fills(c)):
            if not p.empty:
                parts.append(p)
    if "tutor" in sources:
        ud = str(Path(tutor_dir).expanduser())
        t = sorted(glob.glob(f"{ud}/**/tradetutor-ledger-*.csv",
                             recursive=True))
        t += sorted(glob.glob(f"{ud}/**/*.csv", recursive=True))
        t = sorted(set(t))
        if not quiet:
            print(f"  {tutor_dir}/: {len(t)} csv")
        p = load_tutor_csv(t)
        if not p.empty:
            parts.append(p)

    if not parts:
        return _empty()
    d = pd.concat(parts, ignore_index=True)
    d = d.dropna(subset=["entry", "exit", "pl"])
    d = d.drop_duplicates(subset=["entry", "side", "qty", "pl", "source"])
    if symbol:
        d = d[d["symbol"].fillna(symbol) == symbol]
    d = d.sort_values("entry").reset_index(drop=True)
    d["et"] = d["entry"].dt.tz_convert(TZ)
    d["date"] = d["et"].dt.date
    d["min"] = (d["et"].dt.hour * 60 + d["et"].dt.minute) - 570
    d = d[(d["min"] >= 0) & (d["min"] <= 390)]

    if not quiet and not d.empty:
        print(f"\n  {len(d)} closed trades over {d['date'].nunique()} sessions")
        g = d.groupby("source").agg(
            trades=("pl", "size"), sessions=("date", "nunique"),
            total=("pl", "sum"), per_trade=("pl", "mean"))
        print(g.to_string(float_format=lambda x: f"{x:,.2f}"))
        if d["source"].nunique() > 1:
            print("\n  NOTE: live and replay are different populations. "
                  "Split on `source` before drawing conclusions.")
        sp = d.loc[d["source"] == "tutor", "speed"].dropna()
        if len(sp) and sp.nunique() > 1:
            print(f"  replay speeds present: {sorted(sp.unique().tolist())} "
                  "-- split on `speed` too")
        tagged = d["urgency"].notna().sum()
        if tagged:
            print(f"  {tagged}/{len(d)} trades carry an urgency tag")
    return d


def main():
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("--trader", default=TRADER_DIR)
    ap.add_argument("--tutor", default=TUTOR_DIR)
    ap.add_argument("--symbol", default=None)
    a = ap.parse_args()
    d = collect(a.trader, a.tutor, a.symbol)
    if d.empty:
        raise SystemExit("no trades found")
    print(f"\n  {'session':<12}{'src':>8}{'n':>5}{'P/L':>10}")
    for (dt, src), g in d.groupby(["date", "source"]):
        print(f"  {str(dt):<12}{src:>8}{len(g):>5}{g['pl'].sum():>10,.2f}")


if __name__ == "__main__":
    main()
