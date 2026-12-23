"""
Platform tapes -> trendstat order-flow bars (trader-platform 0.9.1, ADR-0008).

Reads what the master's recorder wrote,

    <store>/tapes/<feed>/<YYYY-MM-DD>/<SYMBOL>/trades.jsonl, quotes.jsonl
    <store>/tapes/<feed>/<YYYY-MM-DD>/segments.jsonl      (when the live stream was recording)

and runs it through trendstat's own qflow.pull functions, unchanged: clean_trades, clean_quotes,
classify (quote-rule aggressor side against the prevailing quote), to_bars. One bar file per
symbol-day goes to QFLOW_DATA/bars/<SYMBOL>/<day>, exactly where qflow.pull would put it, so every
trendstat module reads it as if trendstat had pulled it. Nothing is fetched: data is fetched once, by the
master, and stored once.

Spans filled from Alpaca history (0.9.4: <SYMBOL>/*.fill.jsonl, listed in fills.jsonl) are read with
the live tape and count as covered; source.json lists them under "filled". An event both hold, at a seam,
counts once.

Beside each bar file, <day>.source.json says where the bars came from: the store, feed, recorded
coverage, whether the regular session is covered from 09:30 to 16:00 ET, and trendstat's own
diagnostics (quotes kept, crossed and wide fractions, share of volume classified by the tick rule).

A day counts as whole when the recording covers the regular session with at most --max-gap seconds
missing in total (default 120: a restart of the master costs a few seconds; every gap is listed). Days
with more missing are skipped unless --partial is given: trendstat's session features (cumulative delta
from the open, first-hour statistics) would be wrong on them. The last line printed is RESULT {json}
for the stats service.

--golden <dir> (0.9.2) builds from a golden tape instead: its files are checked against the SHA-256
in its manifest first, and a tape that no longer matches is refused.

    python -m tpstats.tapes --store <dir> --feed iex [--days 2026-12-21 ...] [--symbols RGTI ...]
                            [--partial] [--force] [--max-gap 120]
    python -m tpstats.tapes --golden <store>/golden/<id> [--symbols ...] [--partial] [--force]
"""
from __future__ import annotations

import argparse
import hashlib
import json
from collections import Counter
from datetime import datetime, timezone
import sys
from pathlib import Path

import pandas as pd

from qflow import io as qio
from qflow.config import BARS_DIR, SESSION_END, SESSION_START, TZ
from qflow.pull import classify, clean_quotes, clean_trades, session_bounds, to_bars

MAX_GAP_S = 120


def _lines(path: Path):
    """Records of a JSONL tape; a last line cut short when the recorder stopped is skipped."""
    if not path.exists():
        return []
    out = []
    with path.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                out.append(json.loads(line))
            except json.JSONDecodeError:
                continue
    return out


def _ts(values) -> pd.DatetimeIndex:
    return pd.DatetimeIndex(pd.to_datetime(pd.Series(values), utc=True, format="ISO8601"), name="timestamp")


_TIME_FIELDS = ("ts", "t", "rx")


def _iso(ns: int) -> str:
    sec, frac = divmod(int(ns), 1_000_000_000)
    return datetime.fromtimestamp(sec, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%S") + f".{frac:09d}Z"


_KIND_TYPE = {"trades": "trade", "quotes": "quote", "bars": "bar"}


def _parquet(path: Path) -> list:
    """Rows of a compacted kind (0.13.0), as the JSON lines held them: times back to RFC 3339 text, and the
    record type, which the file name carries instead of a column."""
    if not path.exists():
        return []
    import pyarrow.parquet as pq  # only needed once a day has been compacted

    kind_type = _KIND_TYPE[path.stem]
    out = []
    for r in pq.read_table(path).to_pylist():
        rec = {k: v for k, v in r.items() if v is not None}
        rec["type"] = kind_type
        for k in _TIME_FIELDS:
            if k in rec:
                rec[k] = _iso(rec[k])
        if "conditions" in rec:
            rec["conditions"] = json.loads(rec["conditions"])
        out.append(rec)
    return out


def _pending(d: Path, prefix: str) -> list:
    """Files a compaction renamed and had not yet replaced: still data."""
    out = []
    for f in sorted(d.glob(prefix + "*.compacting")):
        out += _lines(f)
    return out


def _both(path: Path, key=None):
    """Every record of one kind for a symbol-day: Parquet, live JSON lines, fill JSON lines (trades.jsonl etc.).

    A fill record the live tape also holds (at a seam) counts once. Counted, not just matched: distinct trades
    can share time, price, size and exchange (13% of RGTI's trades on 2026-08-03), so a fill record is dropped
    only as many times as the live tape holds its key, and records within one file are all kept (0.11.3).
    """
    base = path.name[: -len(".jsonl")]
    d = path.parent
    live = _parquet(d / f"{base}.parquet") + _pending(d, f"{base}.jsonl.") + _lines(path)
    fill = _pending(d, f"{base}.fill.jsonl.") + _lines(d / f"{base}.fill.jsonl")
    # Records from Parquet that came from a fill carry src and no rx: they are fill records.
    stored_fill = [r for r in live if "rx" not in r and "src" in r]
    live = [r for r in live if not ("rx" not in r and "src" in r)]
    fill = stored_fill + fill
    if key is None or not live or not fill:
        return live + fill
    held = Counter(key(r) for r in live)
    out = list(live)
    for r in fill:
        k = key(r)
        if held[k] > 0:
            held[k] -= 1
            continue
        out.append(r)
    return out


def _ns(s) -> int:
    return pd.Timestamp(s).value


def _trade_key(r):
    return (_ns(r.get("ts")), r.get("price"), r.get("size"), r.get("exchange"))


def _quote_key(r):
    return (_ns(r.get("ts")), r.get("bid"), r.get("ask"), r.get("bidSize"), r.get("askSize"))


def read_trades(path: Path) -> pd.DataFrame:
    rows = [r for r in _both(path, _trade_key) if r.get("type") == "trade"]
    if not rows:
        return pd.DataFrame()
    df = pd.DataFrame(
        {
            "price": [float(r["price"]) for r in rows],
            "size": [float(r["size"]) for r in rows],
            "conditions": [r.get("conditions") for r in rows],
            "exchange": [r.get("exchange") for r in rows],
        },
        index=_ts([r["ts"] for r in rows]),
    )
    return df.sort_index(kind="stable")


def read_quotes(path: Path) -> pd.DataFrame:
    rows = [r for r in _both(path, _quote_key) if r.get("type") == "quote"]
    if not rows:
        return pd.DataFrame()
    q = pd.DataFrame(
        {
            "bid_price": [float(r["bid"]) for r in rows],
            "ask_price": [float(r["ask"]) for r in rows],
            "bid_size": [float(r.get("bidSize", 0)) for r in rows],
            "ask_size": [float(r.get("askSize", 0)) for r in rows],
        },
        index=_ts([r["ts"] for r in rows]),
    )
    return q.sort_index(kind="stable")


def coverage(day_dir: Path, symbol_dir: Path, day: str, max_gap_s: float = MAX_GAP_S) -> dict:
    """When the recording was live this day, the gaps in the regular session, and whether it counts as whole."""
    segs = _lines(day_dir / "segments.jsonl")
    intervals = []
    start = None
    for s in segs:
        t = pd.Timestamp(s["ts"])
        if s.get("event") == "start":
            if start is None:
                start = t
        elif s.get("event") == "stop" and start is not None:
            intervals.append((start, t))
            start = None
    # A recording still open (the master is running, or crashed) runs to the last thing it received.
    last_rx = None
    for name in ("trades.jsonl", "quotes.jsonl"):
        recs = _lines(symbol_dir / name)
        if recs:
            rx = pd.Timestamp(recs[-1]["rx"])
            last_rx = rx if last_rx is None or rx > last_rx else last_rx
    # A compacted day keeps the latest arrival time per symbol in compacted.json (0.13.0).
    try:
        kept = json.loads((day_dir / "compacted.json").read_text()).get("lastRx", {}).get(symbol_dir.name)
    except (OSError, ValueError):
        kept = None
    if kept:
        rx = pd.Timestamp(kept)
        last_rx = rx if last_rx is None or rx > last_rx else last_rx
    if start is not None and last_rx is not None:
        intervals.append((start, max(start, last_rx)))
    # Spans filled from history count as covered (0.9.4).
    filled = []
    for f in _lines(day_dir / "fills.jsonl"):
        # trendstat's bars need trades and quotes; a span that holds only some kinds is not covered yet.
        kinds = f.get("kinds") or ["trades", "quotes", "bars"]
        if (not f.get("symbols") or symbol_dir.name in f["symbols"]) and "trades" in kinds and "quotes" in kinds:
            filled.append((pd.Timestamp(f["from"]), pd.Timestamp(f["to"])))
    intervals = intervals + filled
    intervals.sort()
    s, e = (pd.Timestamp(x) for x in session_bounds(pd.Timestamp(day)))
    # Gaps: the parts of the regular session no recording covers.
    gaps = []
    cursor = s
    for a, b in intervals:
        if b <= cursor or a >= e:
            continue
        if a > cursor:
            gaps.append((cursor, min(a, e)))
        cursor = max(cursor, min(b, e))
    if cursor < e:
        gaps.append((cursor, e))
    gap_s = sum((b - a).total_seconds() for a, b in gaps)
    fmt = lambda t: t.tz_convert(TZ).strftime("%H:%M:%S")  # noqa: E731
    live = [iv for iv in intervals if iv not in filled]
    return {
        "segments": [{"from": a.isoformat(), "to": b.isoformat(), "et": f"{fmt(a)}–{fmt(b)}"} for a, b in live],
        "filled": [{"from": a.isoformat(), "to": b.isoformat(), "et": f"{fmt(a)}–{fmt(b)}"} for a, b in filled],
        "session": f"{SESSION_START}–{SESSION_END} ET",
        "gaps": [{"et": f"{fmt(a)}–{fmt(b)}", "seconds": round((b - a).total_seconds(), 3)} for a, b in gaps],
        "gap_seconds": round(gap_s, 3),
        "max_gap_seconds": max_gap_s,
        "complete": bool(gap_s <= max_gap_s),
    }


def _sha(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def verify_golden(golden: Path) -> dict:
    """The manifest of a golden tape, after checking every file against its SHA-256."""
    m = json.loads((golden / "manifest.json").read_text())
    bad = []
    for f in m["files"]:
        p = golden.joinpath(*f["path"].split("/"))
        if not p.exists():
            bad.append(f"{f['path']}: missing")
        elif p.stat().st_size != f["bytes"] or _sha(p) != f["sha256"]:
            bad.append(f"{f['path']}: changed since it was frozen")
    if bad:
        raise SystemExit(f"golden tape {m['id']} no longer matches its hashes: " + "; ".join(bad))
    return m


def build(store, feed: str, days=None, symbols=None, partial=False, force=False, max_gap_s=MAX_GAP_S, golden: Path | None = None) -> dict:
    result = {"store": str(store), "feed": feed, "bars_dir": str(BARS_DIR), "built": [], "skipped": []}
    if golden is not None:
        m = verify_golden(golden)
        feed = m["feed"]
        result.update({"feed": feed, "golden": {"id": m["id"], "sha256": m["sha256"]}})
        day_dirs = [(m["day"], golden)]
    else:
        root = Path(store) / "tapes" / feed
        if not root.exists():
            result["skipped"].append({"reason": f"nothing recorded on the {feed.upper()} feed"})
            return result
        day_dirs = [(p.name, p) for p in sorted(root.iterdir()) if p.is_dir()]
    for day, day_dir in day_dirs:
        if days and day not in days:
            continue
        for sym_dir in sorted(p for p in day_dir.iterdir() if p.is_dir()):
            sym = sym_dir.name
            if symbols and sym not in symbols:
                continue
            item = {"day": day, "symbol": sym}
            cov = coverage(day_dir, sym_dir, day, max_gap_s)
            if not cov["complete"] and not partial:
                result["skipped"].append({**item, "reason": f"{cov['gap_seconds']:.0f} s of the regular session not recorded, more than {max_gap_s:.0f} s (use partial to include it)", "coverage": cov})
                print(f"  skip {sym} {day}: {cov['gap_seconds']:.0f} s of {SESSION_START}–{SESSION_END} not recorded, in {len(cov['gaps'])} gaps; first {cov['gaps'][0]['et'] if cov['gaps'] else ''}")
                continue
            stem = BARS_DIR / sym / day
            if qio.exists(stem) and not force:
                result["skipped"].append({**item, "reason": "bars already built (use force to rebuild)"})
                continue
            s, e = session_bounds(pd.Timestamp(day))
            trades = read_trades(sym_dir / "trades.jsonl")
            quotes = read_quotes(sym_dir / "quotes.jsonl")
            if not trades.empty:
                trades = trades[(trades.index >= s) & (trades.index < e)]
            if not quotes.empty:
                quotes = quotes[(quotes.index >= s) & (quotes.index < e)]
            if trades.empty or quotes.empty:
                result["skipped"].append({**item, "reason": "no regular-session trades or quotes on the tape", "coverage": cov})
                continue
            # trendstat's own pipeline, as qflow.pull runs it.
            trades, dt = clean_trades(trades)
            quotes, dq = clean_quotes(quotes)
            cl, dc = classify(trades, quotes)
            bars = to_bars(cl)
            if bars.empty:
                result["skipped"].append({**item, "reason": "no bars after cleaning and classification", "coverage": cov})
                continue
            out = qio.write_df(bars, stem)
            diag = {k: (round(v, 6) if isinstance(v, float) else v) for k, v in {**dt, **dq, **dc}.items()}
            source = {"from": "trader-platform store", "store": str(store), "feed": feed, "day": day, "symbol": sym, "coverage": cov, "diagnostics": diag, "bars": len(bars),
                      **({"golden": result["golden"]} if "golden" in result else {})}
            (BARS_DIR / sym / f"{day}.source.json").write_text(json.dumps(source, indent=2) + "\n")
            result["built"].append({**item, "bars": len(bars), "file": str(out), "complete": cov["complete"], "gap_seconds": cov["gap_seconds"], "tick_frac_vol": diag.get("tick_frac_vol")})
            gaps = f", {cov['gap_seconds']:.0f} s unrecorded in {len(cov['gaps'])} gaps" if cov["gaps"] else ""
            gaps += f", {len(cov['filled'])} spans filled from history" if cov["filled"] else ""
            print(f"  {sym} {day}: {len(bars)} bars from {dt.get('trades_kept', 0)} trades and {dq.get('quotes_kept', 0)} quotes"
                  f"{gaps}{'' if cov['complete'] else ' (partial session)'}")
    return result


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--store")
    ap.add_argument("--feed", choices=["iex", "sip"])
    ap.add_argument("--golden")
    ap.add_argument("--max-gap", type=float, default=MAX_GAP_S)
    ap.add_argument("--days", nargs="*")
    ap.add_argument("--symbols", nargs="*")
    ap.add_argument("--partial", action="store_true")
    ap.add_argument("--force", action="store_true")
    a = ap.parse_args(argv)
    if not a.golden and not (a.store and a.feed):
        ap.error("--store and --feed, or --golden")
    golden = Path(a.golden) if a.golden else None
    store = a.store or (str(golden.parent.parent) if golden else None)
    res = build(store, a.feed or "iex", set(a.days or []) or None, set(s.upper() for s in a.symbols or []) or None, a.partial, a.force, a.max_gap, golden)
    print(f"built {len(res['built'])} symbol-days, skipped {len(res['skipped'])}")
    print("RESULT " + json.dumps(res))
    return 0


if __name__ == "__main__":
    sys.exit(main())
