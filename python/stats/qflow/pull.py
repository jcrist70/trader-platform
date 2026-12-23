"""
Pull Alpaca SIP trades + quotes, classify aggressor side with the quote rule,
aggregate to bars with signed order flow, write one file per symbol-day.

    python -m qflow.pull --symbols RGTI IONQ QBTS QUBT

Requires: alpaca-py, and Algo Trader Plus for SIP historical.
Set APCA_API_KEY_ID / APCA_API_SECRET_KEY in the environment.

WHY THIS EXISTS
---------------
The consolidated tape carries no aggressor flag. Your charting tool reports
"DualVol Agg 0 (SIP has no taker side)" because it is not doing this join at
all -- so every buy/sell split you have been looking at is a tick-rule
reconstruction, i.e. mostly noise. The quote rule (trade vs prevailing NBBO
midpoint) recovers roughly 80% accuracy on liquid names. That is a KNOWN noise
floor in ONE feature, instead of an unknown corruption spread across all of
them. train.py --no-delta measures exactly what it costs you.

Resumable: existing day files are skipped. Safe to Ctrl-C and rerun.
"""
from __future__ import annotations

import argparse
import os
import sys
import time
from datetime import datetime, timedelta
from pathlib import Path

import numpy as np
import pandas as pd

from . import io as qio
from .env import get_credentials, get_feed
from .config import BARS_DIR, BAR_SECONDS, CFG, END, EXCLUDE_CONDITIONS
from .config import SESSION_END, SESSION_START, START, SYMBOLS, TZ


# ----------------------------------------------------------------------------
# Alpaca client
# ----------------------------------------------------------------------------
def _client():
    try:
        from alpaca.data.historical import StockHistoricalDataClient
    except ImportError:
        sys.exit("pip install alpaca-py pandas pyarrow")
    # reads .env at the project root, strips stray quotes/whitespace
    key, sec = get_credentials()
    if not key or not sec:
        sys.exit("no credentials. Put them in .env at the project root, or "
                 "export them. Run `python -m qflow.diagnose` for details.")
    return StockHistoricalDataClient(key, sec)


def _fetch(client, symbol: str, day_start, day_end, kind: str,
           retries: int = 4) -> pd.DataFrame:
    """Fetch one day of trades or quotes on the SIP feed."""
    from alpaca.data.enums import DataFeed
    from alpaca.data.requests import StockQuotesRequest, StockTradesRequest

    req_cls = StockTradesRequest if kind == "trades" else StockQuotesRequest
    feed = DataFeed.IEX if get_feed() == "iex" else DataFeed.SIP
    req = req_cls(symbol_or_symbols=symbol, start=day_start, end=day_end,
                  feed=feed)
    getter = (client.get_stock_trades if kind == "trades"
              else client.get_stock_quotes)

    for attempt in range(retries):
        try:
            res = getter(req)
            df = res.df
            if df is None or len(df) == 0:
                return pd.DataFrame()
            if isinstance(df.index, pd.MultiIndex):
                df = df.xs(symbol, level="symbol")
            return df
        except Exception as exc:  # rate limit / transient
            msg = str(exc)
            if "401" in msg or "403" in msg or "authoriz" in msg.lower():
                raise SystemExit(
                    f"\nAUTH FAILURE on {kind} for {symbol}.\n"
                    f"{msg[:300]}\n\n"
                    "Retrying will not help. Run:\n"
                    "    python -m qflow.diagnose\n")
            if attempt == retries - 1:
                print(f"    ! {kind} {symbol} {day_start:%Y-%m-%d}: {exc}")
                return pd.DataFrame()
            time.sleep(2 ** attempt)
    return pd.DataFrame()


# ----------------------------------------------------------------------------
# Cleaning
# ----------------------------------------------------------------------------
def clean_quotes(q: pd.DataFrame, cfg=CFG.classify) -> tuple[pd.DataFrame, dict]:
    """Keep only sane two-sided quotes. Return frame + diagnostics."""
    if q.empty:
        return q, {}
    n0 = len(q)
    q = q[["bid_price", "ask_price", "bid_size", "ask_size"]].copy()
    q = q[(q.bid_price > 0) & (q.ask_price > 0)]
    n_two_sided = len(q)

    crossed = q.ask_price <= q.bid_price
    n_crossed = int(crossed.sum())
    if cfg.drop_crossed:
        q = q[~crossed]

    mid = (q.bid_price + q.ask_price) / 2.0
    spread = q.ask_price - q.bid_price
    wide = spread > cfg.max_spread_frac * mid
    n_wide = int(wide.sum())
    q = q[~wide]

    q["mid"] = (q.bid_price + q.ask_price) / 2.0
    q["spread"] = q.ask_price - q.bid_price
    q = q.sort_index()

    diag = {
        "quotes_raw": n0,
        "quotes_kept": len(q),
        "frac_one_sided": 1 - n_two_sided / max(n0, 1),
        "frac_crossed": n_crossed / max(n_two_sided, 1),
        "frac_wide": n_wide / max(n_two_sided, 1),
        "median_spread_cents": float(q["spread"].median() * 100) if len(q) else np.nan,
    }
    return q, diag


def _cond_ok(conditions) -> bool:
    if conditions is None:
        return True
    if isinstance(conditions, str):
        conditions = [conditions]
    try:
        return not any(c in EXCLUDE_CONDITIONS for c in conditions)
    except TypeError:
        return True


def clean_trades(t: pd.DataFrame) -> tuple[pd.DataFrame, dict]:
    if t.empty:
        return t, {}
    n0 = len(t)
    cols = [c for c in ("price", "size", "conditions", "exchange") if c in t.columns]
    t = t[cols].copy()
    t = t[(t["price"] > 0) & (t["size"] > 0)]
    if "conditions" in t.columns:
        keep = t["conditions"].map(_cond_ok)
        t = t[keep]
    t = t.sort_index()
    return t, {"trades_raw": n0, "trades_kept": len(t)}


# ----------------------------------------------------------------------------
# Quote-rule aggressor classification
# ----------------------------------------------------------------------------
def classify(trades: pd.DataFrame, quotes: pd.DataFrame,
             cfg=CFG.classify) -> tuple[pd.DataFrame, dict]:
    """
    Attach prevailing NBBO to each trade and assign aggressor side.

      price > mid + tol  -> +1 (buyer initiated)
      price < mid - tol  -> -1 (seller initiated)
      otherwise          -> tick rule on last differing trade price

    `tick_frac` is your honesty metric: the share of volume whose side is
    *inferred* rather than *observed relative to the quote*. Watch it.
    """
    if trades.empty or quotes.empty:
        return pd.DataFrame(), {}

    t = trades.copy()
    if cfg.quote_lag_ms:
        t.index = t.index - pd.Timedelta(milliseconds=cfg.quote_lag_ms)

    merged = pd.merge_asof(
        t.reset_index().rename(columns={t.index.name or "index": "ts"}),
        quotes.reset_index().rename(columns={quotes.index.name or "index": "ts"}),
        on="ts", direction="backward", allow_exact_matches=True,
    ).set_index("ts")

    if cfg.quote_lag_ms:
        merged.index = merged.index + pd.Timedelta(milliseconds=cfg.quote_lag_ms)

    merged = merged.dropna(subset=["mid"])
    if merged.empty:
        return merged, {}

    tol = np.maximum(merged["spread"].to_numpy() * cfg.mid_tol_frac, 1e-9)
    px = merged["price"].to_numpy()
    mid = merged["mid"].to_numpy()

    side = np.zeros(len(merged), dtype=np.int8)
    side[px > mid + tol] = 1
    side[px < mid - tol] = -1

    # Tick-rule fallback for at-mid trades.
    unresolved = side == 0
    if unresolved.any():
        # last price that differed from current price, forward filled
        s = pd.Series(px, index=merged.index)
        chg = s.diff()
        chg = chg.replace(0.0, np.nan).ffill()
        tick = np.sign(chg.fillna(0.0).to_numpy()).astype(np.int8)
        # if still 0 (leading flat run), inherit previous nonzero side
        tick_s = pd.Series(np.where(tick == 0, np.nan, tick)).ffill().bfill()
        tick = tick_s.fillna(1).to_numpy().astype(np.int8)
        side[unresolved] = tick[unresolved]

    merged["side"] = side
    merged["at_mid"] = unresolved
    merged["signed_size"] = merged["size"].to_numpy() * side
    merged["rel_pos"] = np.where(
        merged["spread"].to_numpy() > 0,
        (px - mid) / (merged["spread"].to_numpy() / 2.0), 0.0)

    diag = {
        "classified": len(merged),
        "tick_frac": float(unresolved.mean()),
        "tick_frac_vol": float(merged.loc[unresolved, "size"].sum()
                               / max(merged["size"].sum(), 1)),
        "buy_frac_vol": float(merged.loc[merged.side > 0, "size"].sum()
                              / max(merged["size"].sum(), 1)),
    }
    return merged, diag


# ----------------------------------------------------------------------------
# Bar aggregation
# ----------------------------------------------------------------------------
def to_bars(cl: pd.DataFrame, bar_seconds: int = BAR_SECONDS) -> pd.DataFrame:
    """Aggregate classified trades into OHLCV + order-flow bars."""
    if cl.empty:
        return pd.DataFrame()
    rule = f"{bar_seconds}s"
    g = cl.resample(rule, label="right", closed="left")

    size = cl["size"]
    buy_vol = cl["size"].where(cl["side"] > 0, 0.0)
    sell_vol = cl["size"].where(cl["side"] < 0, 0.0)

    bars = pd.DataFrame({
        "open": g["price"].first(),
        "high": g["price"].max(),
        "low": g["price"].min(),
        "close": g["price"].last(),
        "volume": g["size"].sum(),
        "trades": g["price"].count(),
        "buy_vol": buy_vol.resample(rule, label="right", closed="left").sum(),
        "sell_vol": sell_vol.resample(rule, label="right", closed="left").sum(),
        "vwap": (cl["price"] * cl["size"]).resample(rule, label="right", closed="left").sum(),
        "mid_last": g["mid"].last(),
        "spread_mean": g["spread"].mean(),
        "at_mid_frac": g["at_mid"].mean(),
        "rel_pos_mean": g["rel_pos"].mean(),
        "trade_size_med": g["size"].median(),
        "trade_size_p90": g["size"].quantile(0.90),
        "trade_size_max": g["size"].max(),
    })
    bars = bars[bars["trades"] > 0].copy()
    bars["vwap"] = bars["vwap"] / bars["volume"].replace(0, np.nan)
    bars["delta"] = bars["buy_vol"] - bars["sell_vol"]
    bars["delta_frac"] = bars["delta"] / bars["volume"].replace(0, np.nan)
    return bars


# ----------------------------------------------------------------------------
# Day loop
# ----------------------------------------------------------------------------
def session_bounds(day: pd.Timestamp):
    s = pd.Timestamp(f"{day:%Y-%m-%d} {SESSION_START}", tz=TZ).tz_convert("UTC")
    e = pd.Timestamp(f"{day:%Y-%m-%d} {SESSION_END}", tz=TZ).tz_convert("UTC")
    return s.to_pydatetime(), e.to_pydatetime()


def pull_day(client, symbol: str, day: pd.Timestamp, out_dir: Path,
             force: bool = False) -> dict | None:
    stem = out_dir / symbol / f"{day:%Y-%m-%d}"
    if qio.exists(stem) and not force:
        return None
    s, e = session_bounds(day)

    trades = _fetch(client, symbol, s, e, "trades")
    if trades.empty:
        return {"symbol": symbol, "date": f"{day:%Y-%m-%d}", "bars": 0}
    quotes = _fetch(client, symbol, s, e, "quotes")

    trades, dt = clean_trades(trades)
    quotes, dq = clean_quotes(quotes)
    cl, dc = classify(trades, quotes)
    bars = to_bars(cl)
    if bars.empty:
        return {"symbol": symbol, "date": f"{day:%Y-%m-%d}", "bars": 0}

    qio.write_df(bars, stem)
    return {"symbol": symbol, "date": f"{day:%Y-%m-%d}", "bars": len(bars),
            **dt, **dq, **dc}


def trading_days(start: str, end: str) -> list[pd.Timestamp]:
    days = pd.date_range(start, end, freq="B")  # crude: no holiday calendar
    return list(days)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--symbols", nargs="+", default=SYMBOLS)
    ap.add_argument("--start", default=START)
    ap.add_argument("--end", default=END)
    ap.add_argument("--force", action="store_true")
    args = ap.parse_args()

    client = _client()
    days = trading_days(args.start, args.end)
    log = []
    for sym in args.symbols:
        print(f"== {sym}  ({len(days)} candidate days)")
        for i, d in enumerate(days):
            r = pull_day(client, sym, d, BARS_DIR, force=args.force)
            if r:
                log.append(r)
                if r["bars"]:
                    print(f"  {r['date']}  bars={r['bars']:4d}  "
                          f"tickvol={r.get('tick_frac_vol', float('nan')):.1%}  "
                          f"spread={r.get('median_spread_cents', float('nan')):.2f}c")
            if i % 25 == 0:
                time.sleep(0.2)
    if log:
        dfl = pd.DataFrame(log)
        dfl.to_csv(Path(BARS_DIR).parent / "pull_log.csv", index=False)
        print("\nwrote pull_log.csv -- run `python -m qflow.validate` next")


if __name__ == "__main__":
    main()
