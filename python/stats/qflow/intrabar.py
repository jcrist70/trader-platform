"""
Intrabar features: what the 1-minute bar throws away.

    python -m qflow.intrabar pull --symbols RGTI --start 2025-01-02 --end 2026-09-12
    python -m qflow.intrabar pull --symbols RGTI --start 2026-09-01 --end 2026-09-12 --keep-raw
    python -m qflow.intrabar inspect --date 2026-09-14

WHY
---
pull.py fetches every trade print and every NBBO quote -- roughly 149,000
trades and 418,000 quotes per RGTI session -- then collapses them into 390
rows of OHLCV and discards the rest.

The thing you have said you actually read, the struggle inside the minute, is
in the discarded part. Every "entry does not work" result so far was computed
on the 390 rows. Those results are about OHLC, not about the tape.

WHAT THIS EXTRACTS
------------------
PATH        efficiency, direction changes, where in the bar the high and low
            occurred, excursion beyond the body, how many times a move was
            given back. A bar closing at its high after two retraces is not
            the same object as one that ran cleanly; OHLC cannot separate them.

VOLUME      first/middle/last third shares, centroid, and concentration.
TIMING      Front-loaded and back-loaded minutes look identical in OHLCV.

SIZE        median / p90 / max print, count of large prints, burst score
            (heaviest 5-second window against the bar's mean).

QUOTE       update count, spread mean and dispersion, median NBBO lifetime,
STABILITY   fraction of the bar the inside market held still.

TIME AT     distinct prices touched, share of the bar spent at the most
PRICE       visited price, price entropy, and where the close sat relative to
            the volume-weighted path.

All of it is causal by construction -- every feature is computed from ticks
inside the bar that has already closed, and is available at that close.

STORAGE
-------
Features are computed during the pull and written alongside the OHLCV columns,
so there is no second storage tier. --keep-raw additionally writes the
classified trade prints for a date range, which is what the decision engine
needs for tick-sequence replay.
"""
from __future__ import annotations

import argparse
import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd

from . import io as qio
from .config import BARS_DIR, CFG, DATA, SYMBOLS
from .session import in_rth, session_id, to_exchange

RAW_DIR = DATA / "raw_trades"
BURST_WINDOW = "5s"
LARGE_PRINT = 1000          # shares; RGTI retail baseline is ~100


# ----------------------------------------------------------------------------
def path_features(px: np.ndarray, sec: np.ndarray) -> dict:
    """Shape of the price path inside one bar."""
    n = len(px)
    if n < 2:
        return {}
    o, c = px[0], px[-1]
    hi, lo = px.max(), px.min()
    d = np.diff(px)
    total_travel = np.abs(d).sum()
    net = abs(c - o)

    # 1.0 = straight line, near 0 = churned and went nowhere
    eff = net / total_travel if total_travel > 0 else 0.0

    sgn = np.sign(d)
    nz = sgn[sgn != 0]
    flips = int((np.diff(nz) != 0).sum()) if len(nz) > 1 else 0

    span = sec[-1] - sec[0] if sec[-1] > sec[0] else 1.0
    t_hi = (sec[int(np.argmax(px))] - sec[0]) / span
    t_lo = (sec[int(np.argmin(px))] - sec[0]) / span

    # how far it went beyond where it ended, in each direction
    up_exc = (hi - max(o, c)) / o if o > 0 else 0.0
    dn_exc = (min(o, c) - lo) / o if o > 0 else 0.0

    # retraces: times it gave back a third of the running move
    running_ext, retraces, peak = o, 0, o
    for p in px:
        if c >= o:
            peak = max(peak, p)
            if peak > o and (peak - p) / max(peak - o, 1e-9) > 0.33:
                retraces += 1
                peak = p
        else:
            peak = min(peak, p)
            if peak < o and (p - peak) / max(o - peak, 1e-9) > 0.33:
                retraces += 1
                peak = p

    return {
        "ib_path_eff": eff,
        "ib_flips": flips,
        "ib_flips_per_tick": flips / max(n - 1, 1),
        "ib_t_high": t_hi,
        "ib_t_low": t_lo,
        "ib_up_exc": up_exc,
        "ib_dn_exc": dn_exc,
        "ib_retraces": retraces,
        "ib_travel_atr_units": total_travel / o if o > 0 else 0.0,
        "ib_close_in_path": ((c - lo) / (hi - lo)) if hi > lo else 0.5,
    }


def volume_timing(sec: np.ndarray, size: np.ndarray, t0: float) -> dict:
    """Where inside the minute the volume actually traded."""
    tot = size.sum()
    if tot <= 0 or len(sec) == 0:
        return {}
    rel = np.clip((sec - t0) / 60.0, 0, 1)
    thirds = np.array([size[rel < 1 / 3].sum(),
                       size[(rel >= 1 / 3) & (rel < 2 / 3)].sum(),
                       size[rel >= 2 / 3].sum()]) / tot
    centroid = float((rel * size).sum() / tot)
    # concentration: 1 = one print carried the bar, 0 = perfectly even
    shares = size / tot
    conc = float((shares ** 2).sum())
    return {
        "ib_vol_first": float(thirds[0]),
        "ib_vol_mid": float(thirds[1]),
        "ib_vol_last": float(thirds[2]),
        "ib_vol_centroid": centroid,
        "ib_vol_conc": conc,
        "ib_vol_skew": float(thirds[2] - thirds[0]),
    }


def size_features(size: np.ndarray, sec: np.ndarray, signed: np.ndarray
                  ) -> dict:
    if len(size) == 0:
        return {}
    big = size >= LARGE_PRINT
    # burst: heaviest 5-second window against the bar's average
    if len(sec) > 1:
        bins = np.floor((sec - sec[0]) / 5.0).astype(int)
        per = np.bincount(bins, weights=size)
        burst = float(per.max() / per.mean()) if per.mean() > 0 else 1.0
    else:
        burst = 1.0
    return {
        "ib_size_med": float(np.median(size)),
        "ib_size_p90": float(np.quantile(size, 0.90)),
        "ib_size_max": float(size.max()),
        "ib_large_n": int(big.sum()),
        "ib_large_share": float(size[big].sum() / size.sum()),
        "ib_burst": burst,
        "ib_n_trades": int(len(size)),
        "ib_signed_conc": float(abs(signed.sum()) / size.sum())
        if size.sum() > 0 else 0.0,
    }


def quote_stability(qsec: np.ndarray, bid: np.ndarray, ask: np.ndarray,
                    t0: float) -> dict:
    """How still the inside market held."""
    if len(qsec) < 2:
        return {}
    spread = ask - bid
    mid = (ask + bid) / 2
    changed = (np.diff(bid) != 0) | (np.diff(ask) != 0)
    n_upd = int(changed.sum())
    # How long the NBBO HELD, not the gap between messages. Quote updates
    # arrive in bursts at near-identical timestamps, so differencing message
    # times gives ~0 and says nothing about stability.
    if n_upd:
        change_at = qsec[1:][changed]
        edges = np.concatenate([[qsec[0]], change_at, [qsec[0] + 60.0]])
        life = np.diff(edges)
        life = life[life > 0]
        if len(life) == 0:
            life = np.array([60.0])
    else:
        life = np.array([60.0])
    # longest stretch with an unchanged NBBO, as a share of the bar
    stable = float(np.max(np.diff(qsec)) / 60.0) if len(qsec) > 1 else 0.0
    return {
        "ib_q_updates": n_upd,
        "ib_q_life_med": float(np.median(life)) if len(life) else 60.0,
        "ib_q_stable_max": stable,
        "ib_spread_mean": float(spread.mean()),
        "ib_spread_std": float(spread.std()),
        "ib_mid_travel": float(np.abs(np.diff(mid)).sum() / mid[0])
        if mid[0] > 0 else 0.0,
    }


def time_at_price(px: np.ndarray, sec: np.ndarray, size: np.ndarray) -> dict:
    """Where the bar actually spent its time, not just where it printed."""
    if len(px) < 2:
        return {}
    dt = np.diff(sec, append=sec[-1] + 0.5)
    lvl = np.round(px, 2)
    df = pd.DataFrame({"lvl": lvl, "dt": dt, "sz": size})
    g = df.groupby("lvl").agg(t=("dt", "sum"), v=("sz", "sum"))
    tot_t = g["t"].sum()
    if tot_t <= 0:
        return {}
    share = (g["t"] / tot_t).to_numpy()
    ent = float(-(share * np.log(share + 1e-12)).sum())
    mode_lvl = float(g["t"].idxmax())
    vwap = float((px * size).sum() / size.sum()) if size.sum() > 0 else px[-1]
    return {
        "ib_n_levels": int(len(g)),
        "ib_time_at_mode": float(share.max()),
        "ib_price_entropy": ent,
        "ib_close_vs_mode": float((px[-1] - mode_lvl) / mode_lvl)
        if mode_lvl > 0 else 0.0,
        "ib_close_vs_vwap": float((px[-1] - vwap) / vwap) if vwap > 0 else 0.0,
    }


# ----------------------------------------------------------------------------
def partial_intrabar(trades, quotes, seconds=30, prefix=None):
    """
    Features from the FIRST `seconds` of each developing bar.

    This is the version that is actually usable live and it is strictly
    causal. Features from [13:30:00, 13:30:30) are complete at 13:30:30 and
    are stamped on the bar that closes at 13:31:00, whose label horizon starts
    there. So they are known BEFORE the label window opens, with 30 seconds to
    spare.

    That is better than the full-bar version for a decision: same data source,
    available half a minute earlier, no lookahead.

    seconds=60 is identical to the aligned full-bar version.
    """
    prefix = prefix or f"ibp{seconds}_"
    if trades.empty:
        return pd.DataFrame()
    BAR = pd.Timedelta(minutes=1)
    t = trades.copy()
    floor = t.index.floor("1min")
    within = (t.index - floor).total_seconds()
    t = t[within < seconds]
    if t.empty:
        return pd.DataFrame()
    q = quotes.copy()
    if not q.empty:
        qf = q.index.floor("1min")
        q = q[(q.index - qf).total_seconds() < seconds]
    out = bar_intrabar(t, q)
    return out.rename(columns={c: c.replace("ib_", prefix)
                               for c in out.columns})


def forward_intrabar(trades, quotes):
    """
    The DEVELOPING minute's features, stamped on the bar that just closed.

    NOT causal at bar close: at 13:31:00 the 13:31-13:32 ticks do not exist.
    This was the accidental behaviour that produced AUC 0.761 and +21.5 bps,
    which is what one minute of future is worth on this instrument.

    Kept deliberately, prefixed ibf_ so it can never be confused with the
    causal set, because it IS usable in a specific way: during the 13:31
    minute these values accumulate in real time. By 13:31:45 you hold roughly
    three quarters of them. The honest version of that is partial_intrabar(),
    which measures exactly how much is available and when.

    Use this to put an UPPER BOUND on what perfect intrabar knowledge is
    worth. Never as a tradeable feature.
    """
    if trades.empty:
        return pd.DataFrame()
    out = bar_intrabar(trades, quotes, offset_bars=0)
    return out.rename(columns={c: c.replace("ib_", "ibf_")
                               for c in out.columns})


def bar_intrabar(trades: pd.DataFrame, quotes: pd.DataFrame,
                 offset_bars: int = 1) -> pd.DataFrame:
    """
    One row of intrabar features per minute.

    trades  classified prints, index tz-aware, columns price/size/signed_size
    quotes  cleaned NBBO, index tz-aware, columns bid_price/ask_price
    """
    if trades.empty:
        return pd.DataFrame()
    # NOTE: index.view("int64") is NOT unit-safe. pandas 3 stores datetime64
    # in microseconds, so dividing by 1e9 silently rescales every time-based
    # feature by 1000 and they all collapse to a constant. Use timedelta
    # arithmetic, which is unit-agnostic.
    epoch = pd.Timestamp("1970-01-01", tz="UTC")
    # CRITICAL: to_bars() uses resample(label="right", closed="left"), so the
    # bar covering [13:30:00, 13:31:00) is STAMPED 13:31:00. Keying intrabar
    # features on floor() stamps those same trades 13:30:00, which means the
    # join hands each bar the features of the NEXT minute -- one minute of
    # pure future. Add one minute so the keys agree.
    BAR = pd.Timedelta(minutes=1) * offset_bars
    t = trades.copy()
    t["_min"] = t.index.floor("1min") + BAR
    t["_sec"] = (t.index - epoch).total_seconds()

    q = quotes.copy()
    if not q.empty:
        q["_min"] = q.index.floor("1min") + BAR
        q["_sec"] = (q.index - epoch).total_seconds()
    qg = q.groupby("_min") if not q.empty else None

    rows = {}
    for m, g in t.groupby("_min"):
        px = g["price"].to_numpy()
        sz = g["size"].to_numpy()
        sec = g["_sec"].to_numpy()
        sg = (g["signed_size"].to_numpy() if "signed_size" in g
              else np.zeros(len(g)))
        # m is the RIGHT edge now, so the window opened one bar earlier
        t0 = (m - BAR - epoch).total_seconds()
        f = {}
        f.update(path_features(px, sec))
        f.update(volume_timing(sec, sz, t0))
        f.update(size_features(sz, sec, sg))
        f.update(time_at_price(px, sec, sz))
        if qg is not None and m in qg.groups:
            qq = qg.get_group(m)
            f.update(quote_stability(qq["_sec"].to_numpy(),
                                     qq["bid_price"].to_numpy(),
                                     qq["ask_price"].to_numpy(), t0))
        rows[m] = f
    out = pd.DataFrame.from_dict(rows, orient="index")
    out.index.name = None
    return out.sort_index()


# ----------------------------------------------------------------------------
def verify_alignment(bars, ib, cl, tol=1e-9):
    """
    Assert the intrabar FEATURES describe the same minute as the bar.

    Compares the bar's own trade count with ib_n_trades from the feature frame
    itself. The previous version recomputed the last price from `cl` and never
    read `ib`, so it passed when handed the one-minute-ahead frame.
    """
    if ib.empty or bars.empty:
        return
    if "ib_n_trades" not in ib or "trades" not in bars:
        raise AssertionError("alignment check needs bars.trades and ib_n_trades")
    j = bars[["trades"]].join(ib[["ib_n_trades"]], how="inner").dropna()
    if j.empty:
        raise AssertionError("alignment check found no overlapping bars")
    bad = (j["trades"] - j["ib_n_trades"]).abs() > tol
    if bad.mean() > 0.01:
        ex = j[bad].head(3)
        raise AssertionError(
            f"INTRABAR MISALIGNED: {bad.mean():.1%} of bars disagree with "
            f"their own trade count. The features belong to a different "
            f"minute.\n{ex.to_string()}")


def pull_day(client, symbol, day, keep_raw=False, force=False,
             partial_seconds=(15, 30, 45), keep_forward=True):
    from .pull import (classify, clean_quotes, clean_trades, session_bounds,
                       to_bars, _fetch)
    stem = BARS_DIR / symbol / f"{day:%Y-%m-%d}"
    if qio.exists(stem) and not force:
        prev = qio.read_df(stem)
        if any(c.startswith("ib_") for c in prev.columns):
            return None
    s, e = session_bounds(day)
    trades = _fetch(client, symbol, s, e, "trades")
    if trades.empty:
        return {"symbol": symbol, "date": f"{day:%Y-%m-%d}", "bars": 0}
    quotes = _fetch(client, symbol, s, e, "quotes")
    trades, dt = clean_trades(trades)
    quotes, dq = clean_quotes(quotes)
    cl, dc = classify(trades, quotes)
    if cl.empty:
        return {"symbol": symbol, "date": f"{day:%Y-%m-%d}", "bars": 0}

    bars = to_bars(cl)
    ib = bar_intrabar(cl, quotes)            # causal, aligned
    verify_alignment(bars, ib, cl)
    merged = bars.join(ib, how="left")

    # partial views: available part-way through the developing bar, still
    # strictly before the label window opens
    for sec in partial_seconds:
        p = partial_intrabar(cl, quotes, sec)
        if not p.empty:
            merged = merged.join(p, how="left")

    # the one-minute-ahead view, prefixed so it cannot be mistaken for causal
    if keep_forward:
        f = forward_intrabar(cl, quotes)
        if not f.empty:
            merged = merged.join(f, how="left")
    qio.write_df(merged, stem)

    if keep_raw:
        # quotes_cache_v1: keep the venue, and cache the NBBO stream so mids
        # can come from quotes rather than from prints (REVIEW 1.1, 1.3).
        cols = [c for c in ("price", "size", "side", "signed_size", "mid",
                            "spread", "exchange") if c in cl.columns]
        qio.write_df(cl[cols], RAW_DIR / symbol / f"{day:%Y-%m-%d}")
        qcols = [c for c in ("bid_price", "ask_price", "bid_size", "ask_size")
                 if c in quotes.columns]
        qio.write_df(quotes[qcols], DATA / "raw_quotes" / symbol / f"{day:%Y-%m-%d}")

    return {"symbol": symbol, "date": f"{day:%Y-%m-%d}", "bars": len(merged),
            "ib_cols": int(sum(1 for c in merged.columns
                               if c.startswith("ib"))),
            "trades": len(cl),
            "quotes": len(quotes), **dc}


def cmd_pull(a):
    from .pull import _client, trading_days
    client = _client()
    days = trading_days(a.start, a.end)
    log = []
    for sym in a.symbols:
        print(f"== {sym}  ({len(days)} candidate days)")
        for i, d in enumerate(days):
            r = pull_day(client, sym, d, a.keep_raw, a.force,
                         tuple(a.partial), not a.no_forward)
            if r and r["bars"]:
                log.append(r)
                print(f"  {r['date']}  bars={r['bars']:4d}  "
                      f"trades={r['trades']:>7,}  quotes={r['quotes']:>7,}  "
                      f"ib_cols={r['ib_cols']}")
            if i % 25 == 0:
                time.sleep(0.2)
    if log:
        pd.DataFrame(log).to_csv(DATA / "intrabar_pull_log.csv", index=False)
        print(f"\nwrote {DATA/'intrabar_pull_log.csv'}")
        print("bars now carry ib_* columns. Rebuild datasets before training.")


def cmd_inspect(a):
    b = qio.load_symbol(BARS_DIR, a.symbol).sort_index()
    ib = [c for c in b.columns if c.startswith("ib_")]
    if not ib:
        sys.exit("no ib_* columns -- run `intrabar pull` first")
    if a.date:
        b = b[pd.Index(session_id(b.index)) == a.date]
        if b.empty:
            sys.exit(f"no bars for {a.date}")
    print(f"{len(b):,} bars, {len(ib)} intrabar features\n")
    d = b[ib].describe().T[["count", "mean", "std", "min", "50%", "max"]]
    print(d.to_string(float_format=lambda x: f"{x:,.4f}"))
    print("\n  coverage:")
    for c in ib:
        miss = b[c].isna().mean()
        if miss > 0.02:
            print(f"    {c:<22} {miss:.1%} missing")


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("pull")
    p.add_argument("--symbols", nargs="+", default=SYMBOLS)
    p.add_argument("--start", default="2024-12-01")
    p.add_argument("--end", default="2026-09-12")
    p.add_argument("--keep-raw", action="store_true",
                   help="also store classified prints, for tick replay")
    p.add_argument("--force", action="store_true")
    p.add_argument("--partial", nargs="*", type=int, default=[15, 30, 45],
                   help="seconds into the bar for partial views")
    p.add_argument("--no-forward", action="store_true",
                   help="skip the ibf_ one-minute-ahead set")
    p.set_defaults(fn=cmd_pull)
    q = sub.add_parser("inspect")
    q.add_argument("--symbol", default="RGTI")
    q.add_argument("--date", default=None)
    q.set_defaults(fn=cmd_inspect)
    a = ap.parse_args()
    a.fn(a)


if __name__ == "__main__":
    main()
