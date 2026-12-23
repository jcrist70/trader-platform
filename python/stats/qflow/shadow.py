"""
Shadow mode: run the model live, log every signal, place NO orders.

    python -m qflow.shadow run                 # daemon, logs to reports/shadow.csv
    python -m qflow.shadow run --serve 8765    # same + browser UI at localhost:8765
    python -m qflow.shadow score               # grade logged signals vs what happened
    python -m qflow.shadow backfill --days 5   # replay recent days as if live

WHY NOT AN ELECTRON APP
-----------------------
An Electron shell is days of Node scaffolding that adds nothing to the
question you are answering, which is: does the predicted edge survive contact
with live data and real fills? That question needs a logger and a scorer. The
--serve flag gives you a browser UI from Python's standard library -- no npm,
no build step, no packaging. If it earns its keep you can wrap it later.

WHAT THIS MEASURES
------------------
Shadow mode isolates PREDICTION from EXECUTION. It records the price at signal
time and scores the model against the barriers it was trained on. If shadow
results match the backtest but live trading underperforms, the gap is fills.
If shadow itself underperforms, the gap is the model. You cannot tell those
apart once real orders are in the mix, which is why this step comes first.

Plan on 30+ sessions. At ~$300/day expected with the observed fold dispersion,
ten sessions cannot distinguish $300 from $150.
"""
from __future__ import annotations

import argparse
import csv
import json
import threading
import time
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import numpy as np
import pandas as pd

from . import io as qio
from .config import BARS_DIR, CFG, PRIMARY, REPORTS, SESSION_END, SESSION_START, TZ
from .live import MIN_BUFFER, LiveModel
from .pull import _client, _fetch, classify, clean_quotes, clean_trades, to_bars

LOG = REPORTS / "shadow.csv"
FIELDS = ["ts", "symbol", "price", "action", "p_up", "p_down", "confidence",
          "atr", "target", "stop", "max_bars", "drivers", "warnings"]

_state = {"last": None, "signals": [], "bars": 0, "started": None}


# ----------------------------------------------------------------------------
def fetch_bars(client, symbol, start, end) -> pd.DataFrame:
    """Trades+quotes -> classified order-flow bars, same path as pull.py."""
    t = _fetch(client, symbol, start, end, "trades")
    if t.empty:
        return pd.DataFrame()
    q = _fetch(client, symbol, start, end, "quotes")
    t, _ = clean_trades(t)
    q, _ = clean_quotes(q)
    cl, _ = classify(t, q)
    return to_bars(cl)


def session_window(day: pd.Timestamp):
    s = pd.Timestamp(f"{day:%Y-%m-%d} {SESSION_START}", tz=TZ).tz_convert("UTC")
    e = pd.Timestamp(f"{day:%Y-%m-%d} {SESSION_END}", tz=TZ).tz_convert("UTC")
    return s, e


def seed_buffer(client, symbol, now=None) -> pd.DataFrame:
    """
    Build the initial buffer: previous RTH sessions + today so far.

    CRITICAL: seeded with RTH bars only. Training features were computed over
    RTH bars concatenated across days, so premarket in the buffer produces
    feature values the model has never seen -- plausible-looking and wrong.
    A 500-bar buffer needs roughly the last two sessions.
    """
    now = now or pd.Timestamp.now(tz="UTC")
    frames, day = [], now.normalize()
    # walk back until we have enough RTH bars
    for back in range(0, 8):
        d = day - pd.Timedelta(days=back)
        if d.dayofweek >= 5:
            continue
        s, e = session_window(d)
        e = min(e, now)
        if e <= s:
            continue
        # prefer cached bars on disk over refetching history
        stem = BARS_DIR / symbol / f"{d:%Y-%m-%d}"
        if qio.exists(stem) and back > 0:
            frames.append(qio.read_df(stem))
        else:
            b = fetch_bars(client, symbol, s.to_pydatetime(), e.to_pydatetime())
            if not b.empty:
                frames.append(b)
        if sum(len(f) for f in frames) >= MIN_BUFFER + 50:
            break
    if not frames:
        return pd.DataFrame()
    buf = pd.concat(frames).sort_index()
    return buf[~buf.index.duplicated(keep="last")]


# ----------------------------------------------------------------------------
def append_log(sig, symbol):
    LOG.parent.mkdir(parents=True, exist_ok=True)
    new = not LOG.exists()
    with open(LOG, "a", newline="") as f:
        w = csv.DictWriter(f, fieldnames=FIELDS)
        if new:
            w.writeheader()
        w.writerow({
            "ts": sig.timestamp, "symbol": symbol, "price": sig.price,
            "action": sig.action, "p_up": round(sig.p_up, 4),
            "p_down": round(sig.p_down, 4),
            "confidence": round(sig.confidence, 4), "atr": round(sig.atr, 4),
            "target": sig.target, "stop": sig.stop, "max_bars": sig.max_bars,
            "drivers": json.dumps([[k, round(v, 2)] for k, v in sig.drivers]),
            "warnings": "; ".join(sig.warnings),
        })


def run(symbol=PRIMARY, threshold=None, serve_port=None, log_flat=True):
    lm = LiveModel.load()
    client = _client()
    print(f"shadow mode | {symbol} | threshold "
          f"{threshold or lm.meta.get('threshold')} | NO ORDERS PLACED")
    print(f"barriers pt={lm.meta['pt_atr']} sl={lm.meta['sl_atr']} "
          f"bars={lm.meta['max_bars']}  -> {LOG}")

    if serve_port:
        threading.Thread(target=_serve, args=(serve_port,), daemon=True).start()
        print(f"UI: http://localhost:{serve_port}")

    buf = seed_buffer(client, symbol)
    print(f"seeded {len(buf)} bars "
          f"({'OK' if len(buf) >= MIN_BUFFER else 'SHORT - signals unreliable'})")
    _state["started"] = datetime.now(timezone.utc).isoformat()

    while True:
        now = pd.Timestamp.now(tz="UTC")
        # wait for the next minute boundary + 3s settle for late prints
        nxt = (now.floor("min") + pd.Timedelta(minutes=1, seconds=3))
        time.sleep(max(1.0, (nxt - now).total_seconds()))

        s, e = session_window(now.normalize())
        if not (s <= pd.Timestamp.now(tz="UTC") <= e):
            time.sleep(30)
            continue

        lo = (pd.Timestamp.now(tz="UTC") - pd.Timedelta(minutes=3))
        new = fetch_bars(client, symbol, lo.to_pydatetime(),
                         pd.Timestamp.now(tz="UTC").to_pydatetime())
        if new.empty:
            continue
        buf = pd.concat([buf, new])
        buf = buf[~buf.index.duplicated(keep="last")].sort_index().tail(MIN_BUFFER + 200)
        _state["bars"] = len(buf)

        try:
            sig = lm.predict(buf, threshold=threshold)
        except Exception as exc:
            print(f"  predict failed: {exc}")
            continue

        _state["last"] = sig.to_dict()
        if sig.action != "flat" or log_flat:
            append_log(sig, symbol)
        if sig.action != "flat":
            _state["signals"].insert(0, sig.to_dict())
            del _state["signals"][50:]
            print(sig)


# ----------------------------------------------------------------------------
def score(symbol=PRIMARY, path=LOG, exclusive=True):
    """
    Grade logged signals against what actually happened.

    Replays each signal against the SAME barriers the model was trained on,
    using bars pulled after the fact. Compares realized bps to the backtest
    expectation so a shortfall is visible immediately rather than after a
    month of trading.
    """
    if not Path(path).exists():
        raise SystemExit(f"no log at {path}")
    log = pd.read_csv(path, parse_dates=["ts"])
    log = log[log["action"] != "flat"]
    if log.empty:
        raise SystemExit("no non-flat signals logged yet")
    log["ts"] = pd.to_datetime(log["ts"], utc=True)

    bars = qio.load_symbol(BARS_DIR, symbol).sort_index()
    idx = bars.index
    pos = {t: i for i, t in enumerate(idx)}
    rows = []
    busy_until = -1          # bar index at which the open position closes
    skipped = 0
    for _, r in log.iterrows():
        i = pos.get(pd.Timestamp(r["ts"]))
        if i is None or i + 1 >= len(idx):
            continue
        # CAPACITY: 1000 shares means ONE position at a time. Scoring every
        # bar's signal as an independent trade counts fills you could never
        # take and inflates $/day by an order of magnitude.
        if exclusive and i <= busy_until:
            skipped += 1
            continue
        sgn = 1 if r["action"] == "long" else -1
        entry, tgt, stp = r["price"], r["target"], r["stop"]
        end = min(i + int(r["max_bars"]), len(idx) - 1)
        out, hit = None, "timeout"
        for j in range(i + 1, end + 1):
            hi, lo = bars["high"].iloc[j], bars["low"].iloc[j]
            up = hi >= tgt if sgn > 0 else lo <= tgt
            dn = lo <= stp if sgn > 0 else hi >= stp
            if up and dn:
                out, hit = stp, "ambiguous->stop"
                break
            if up:
                out, hit = tgt, "target"
                break
            if dn:
                out, hit = stp, "stop"
                break
        if out is None:
            out = bars["close"].iloc[end]
        gross = (out - entry) / entry * sgn
        busy_until = j if out is not None and hit != "timeout" else end
        rows.append({"ts": r["ts"], "action": r["action"], "hit": hit,
                     "bars": busy_until - i,
                     "bps": gross * 1e4 - CFG.labels.cost_bps})
    d = pd.DataFrame(rows)
    if d.empty:
        raise SystemExit("no signals could be scored yet (bars not pulled?)")

    days = d["ts"].dt.normalize().nunique()
    n = len(d)
    ev = d["bps"].mean()
    t = ev / (d["bps"].std() / np.sqrt(n)) if n > 1 else 0
    print(f"\n=== SHADOW SCORECARD ({days} sessions, {n} trades"
          f"{f', {skipped} signals skipped while in position' if exclusive else ''}) ===")
    print(f"  trades/day   {n/max(days,1):.1f}")
    print(f"  win rate     {(d['bps']>0).mean():.1%}")
    print(f"  mean bps     {ev:+.2f}   t={t:.2f}")
    print(f"  $/trade      ${ev/1e4*16000:+.2f}   (1000 sh @ $16)")
    print(f"  $/day        ${ev/1e4*16000*n/max(days,1):+.2f}")
    print(f"\n  outcome mix:\n{d['hit'].value_counts().to_string()}")
    print(f"\n  BACKTEST EXPECTATION was +6.7 bps / ~29 trades / ~$312 day.")
    if days < 30:
        print(f"  {days} sessions is too few to conclude anything. Target 30+.")
    return d


# ----------------------------------------------------------------------------
_HTML = """<!doctype html><meta charset=utf-8><title>shadow</title>
<style>body{background:#0e1117;color:#d9dde3;font:14px ui-monospace,Menlo,monospace;padding:24px}
h1{font-size:15px;color:#7d8797;font-weight:500;letter-spacing:.08em;text-transform:uppercase}
.big{font-size:44px;margin:8px 0}.long{color:#3fd68a}.short{color:#ff6b6b}.flat{color:#6b7280}
table{border-collapse:collapse;margin-top:20px;width:100%}td,th{padding:6px 12px;text-align:left;
border-bottom:1px solid #1e242e}th{color:#7d8797;font-weight:500}.d{color:#8b93a1;font-size:12px}
.bar{height:4px;background:#1e242e;margin-top:4px}.fill{height:4px;background:#3fd68a}</style>
<h1>Shadow mode — no orders placed</h1>
<div id=now class=big>—</div><div id=meta class=d></div>
<div class=bar><div id=cf class=fill style=width:0></div></div>
<table id=t><tr><th>time<th>action<th>price<th>p_up<th>p_dn<th>drivers</tr></table>
<script>
async function tick(){
 const r=await (await fetch('/api')).json(); const s=r.last;
 if(s){document.getElementById('now').className='big '+s.action;
  document.getElementById('now').textContent=s.action.toUpperCase()+'  '+s.price.toFixed(2);
  document.getElementById('meta').textContent=
   `p_up ${s.p_up.toFixed(3)} · p_dn ${s.p_down.toFixed(3)} · atr ${s.atr.toFixed(3)}`
   +(s.target?` · tgt ${s.target} stop ${s.stop}`:'')+` · buffer ${r.bars}`
   +(s.warnings.length?' · ⚠ '+s.warnings.join('; '):'');
  document.getElementById('cf').style.width=(s.confidence*100)+'%';}
 let h='<tr><th>time<th>action<th>price<th>p_up<th>p_dn<th>drivers</tr>';
 for(const g of r.signals){h+=`<tr><td>${g.timestamp.slice(11,16)}<td class=${g.action}>${g.action}
  <td>${g.price.toFixed(2)}<td>${g.p_up.toFixed(3)}<td>${g.p_down.toFixed(3)}
  <td class=d>${g.drivers.slice(0,3).map(d=>d[0]+' '+d[1]).join(' · ')}</tr>`;}
 document.getElementById('t').innerHTML=h;}
tick();setInterval(tick,5000);
</script>"""


class _H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        if self.path.startswith("/api"):
            body = json.dumps(_state, default=str).encode()
            ct = "application/json"
        else:
            body, ct = _HTML.encode(), "text/html; charset=utf-8"
        self.send_response(200)
        self.send_header("Content-Type", ct)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def _serve(port):
    HTTPServer(("127.0.0.1", port), _H).serve_forever()


# ----------------------------------------------------------------------------
def backfill(symbol=PRIMARY, days=5):
    """Replay recent cached bars through the live path to pre-populate a log."""
    lm = LiveModel.load()
    bars = qio.load_symbol(BARS_DIR, symbol).sort_index()
    cut = bars.index.normalize().unique()[-days:]
    sel = bars[bars.index.normalize().isin(cut)]
    print(f"backfilling {len(sel)} bars over {len(cut)} sessions")
    n = 0
    for ts in sel.index:
        i = bars.index.get_loc(ts)
        if i < MIN_BUFFER:
            continue
        win = bars.iloc[i - MIN_BUFFER + 1:i + 1]
        sig = lm.predict(win)
        append_log(sig, symbol)
        if sig.action != "flat":
            n += 1
    print(f"logged {n} non-flat signals -> {LOG}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["run", "score", "backfill"])
    ap.add_argument("--symbol", default=PRIMARY)
    ap.add_argument("--threshold", type=float, default=None)
    ap.add_argument("--serve", type=int, default=None)
    ap.add_argument("--days", type=int, default=5)
    ap.add_argument("--overlap", action="store_true",
                    help="score every signal independently (unrealistic)")
    a = ap.parse_args()
    if a.mode == "run":
        run(a.symbol, a.threshold, a.serve)
    elif a.mode == "score":
        score(a.symbol, exclusive=not a.overlap)
    else:
        backfill(a.symbol, a.days)


if __name__ == "__main__":
    main()
