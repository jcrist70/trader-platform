"""
Regenerate SessionGuard from the current trade record.

    python -m qflow.guard_gen --ledgers ~/tradeTutor/ledgers --out guard.pine
    python -m qflow.guard_gen --ledgers ./ledgers --json      # machine-readable

Reads ledger JSON exports and/or fills CSV exports, recomputes measured
$/trade per half-hour bucket, and emits a Pine v5 indicator with those numbers
baked in.

WHY REGENERATE RATHER THAN TUNE BY HAND
---------------------------------------
The v1 guard blocked shorts before 10:00 because five of six largest losses
were morning shorts. At half-hour granularity that window is +$391 on 37
shorts with a 70% win rate. The rule was wrong and would have cost money.
Hand-written rules drift from the record they claim to describe; regenerating
keeps them honest.

Buckets under MIN_N trades are marked THIN. Treat them as hypotheses. As the
record grows, thin windows either firm up or revert -- both are informative.
"""
from __future__ import annotations

import argparse
import glob
import json
from datetime import datetime
from pathlib import Path

import numpy as np
import pandas as pd

MIN_N = 12           # below this a bucket is THIN
BUCKET_MIN = 30      # half-hour granularity
TZ = "America/New_York"
OPEN_MIN = 9 * 60 + 30


# ----------------------------------------------------------------------------
def load_ledgers(paths) -> pd.DataFrame:
    """Read ledger-*.json exports. Dedupes by trade id across accounts."""
    rows = []
    for p in paths:
        try:
            doc = json.load(open(p))
        except Exception as exc:
            print(f"  skip {Path(p).name}: {exc}")
            continue
        for r in doc.get("rows", []):
            r["_src"] = Path(p).name
            rows.append(r)
    if not rows:
        return pd.DataFrame()
    d = pd.DataFrame(rows).drop_duplicates("id")
    d["entry"] = (pd.to_datetime(d["createdAt"], unit="ms", utc=True)
                  .dt.tz_convert(TZ))
    d["exit"] = (pd.to_datetime(d["updatedAt"], unit="ms", utc=True)
                 .dt.tz_convert(TZ))
    d["hold_s"] = (d["exit"] - d["entry"]).dt.total_seconds()
    return d[["entry", "hold_s", "symbol", "side", "qty", "fillPrice", "pl"]]


def load_fills(paths) -> pd.DataFrame:
    """Read fills-*.csv exports, pairing entry and exit rows by ledger_row_id."""
    frames = []
    for p in paths:
        try:
            f = pd.read_csv(p)
        except Exception:
            continue
        if "kind" not in f.columns:
            continue
        f["ts"] = pd.to_datetime(f["ts_iso"]).dt.tz_convert(TZ)
        e = f[f.kind == "entry"].set_index("ledger_row_id")
        x = f[f.kind == "exit"].set_index("ledger_row_id")
        j = e[["ts", "symbol", "side", "fill_price", "order_qty"]].join(
            x[["ts", "pl"]], rsuffix="_x", how="inner")
        j["hold_s"] = (j["ts_x"] - j["ts"]).dt.total_seconds()
        j = j.rename(columns={"ts": "entry", "fill_price": "fillPrice",
                              "order_qty": "qty"})
        frames.append(j[["entry", "hold_s", "symbol", "side", "qty",
                         "fillPrice", "pl"]])
    return pd.concat(frames) if frames else pd.DataFrame()


def collect(folder: str, symbol: str | None = None) -> pd.DataFrame:
    folder = str(Path(folder).expanduser())
    led = sorted(glob.glob(f"{folder}/**/ledger-*.json", recursive=True))
    fil = sorted(glob.glob(f"{folder}/**/fills-*.csv", recursive=True))
    print(f"  {len(led)} ledger files, {len(fil)} fills files")
    parts = [p for p in (load_ledgers(led), load_fills(fil)) if not p.empty]
    if not parts:
        raise SystemExit(f"no trade records found under {folder}")
    d = pd.concat(parts).drop_duplicates(
        subset=["entry", "side", "qty", "pl"]).sort_values("entry")
    if symbol:
        d = d[d["symbol"] == symbol]
    d["min"] = (d["entry"].dt.hour * 60 + d["entry"].dt.minute) - OPEN_MIN
    d = d[(d["min"] >= 0) & (d["min"] <= 390)]
    d["bucket"] = (d["min"] // BUCKET_MIN) * BUCKET_MIN
    return d


# ----------------------------------------------------------------------------
def analyse(d: pd.DataFrame) -> dict:
    g = d.groupby("bucket").agg(
        n=("pl", "size"), total=("pl", "sum"), mean=("pl", "mean"),
        win=("pl", lambda s: (s > 0).mean()))
    buckets = {}
    for b in range(0, 390, BUCKET_MIN):
        if b in g.index:
            r = g.loc[b]
            buckets[b] = {"n": int(r["n"]), "mean": round(float(r["mean"]), 1),
                          "total": round(float(r["total"]), 1),
                          "win": round(float(r["win"]), 2),
                          "thin": int(r["n"]) < MIN_N}
        else:
            buckets[b] = {"n": 0, "mean": None, "total": 0.0, "win": None,
                          "thin": True}

    # holding-period cut -- the time-stop evidence
    bins = [0, 60, 180, 600, 1800, 10 ** 9]
    names = ["<1m", "1-3m", "3-10m", "10-30m", ">30m"]
    d = d.copy()
    d["hb"] = pd.cut(d["hold_s"], bins, labels=names)
    h = d.groupby("hb", observed=True).agg(
        n=("pl", "size"), total=("pl", "sum"), mean=("pl", "mean"),
        win=("pl", lambda s: (s > 0).mean()))
    holds = {str(i): {"n": int(r["n"]), "total": round(float(r["total"]), 1),
                      "mean": round(float(r["mean"]), 1),
                      "win": round(float(r["win"]), 2)}
             for i, r in h.iterrows()}

    days = d["entry"].dt.date.nunique()
    return {
        "generated": datetime.now().isoformat(timespec="seconds"),
        "trades": len(d), "sessions": days,
        "net": round(float(d["pl"].sum()), 2),
        "per_day": round(float(d["pl"].sum()) / max(days, 1), 2),
        "first": str(d["entry"].min())[:10], "last": str(d["entry"].max())[:10],
        "buckets": buckets, "holds": holds,
        "side": {s: {"n": int(v["pl"].size), "total": round(float(v["pl"].sum()), 1),
                     "mean": round(float(v["pl"].mean()), 1)}
                 for s, v in d.groupby("side")},
    }


def label(b):
    t = OPEN_MIN + b
    return f"{t // 60:02d}:{t % 60:02d}"


def emit_pine(a: dict) -> str:
    bs = a["buckets"]
    means, ns = [], []
    for i, b in enumerate(range(0, 390, BUCKET_MIN)):
        v = bs[b]
        m = "na" if v["mean"] is None else f"{v['mean']}"
        means.append(f"mean{i:<2} = {m:>7}   // {label(b)}  n={v['n']}"
                     f"{'  THIN' if v['thin'] else ''}")
        ns.append(f"{v['n']}")

    def chain(var, vals):
        parts = [f"b == {b} ? {v}" for b, v in
                 zip(range(0, 390, BUCKET_MIN), vals)]
        return f"    {' : '.join(parts)} : na"

    mean_names = [f"mean{i}" for i in range(13)]
    worst = min((v["mean"] for v in bs.values() if v["mean"] is not None),
                default=0)
    best = max((v["mean"] for v in bs.values() if v["mean"] is not None),
               default=1)
    scale = max(abs(best), abs(worst), 1)

    holds = a["holds"]
    long_hold = holds.get(">30m", {})
    stop_note = ""
    if long_hold:
        stop_note = (f"// Trades held >30m: n={long_hold['n']}, "
                     f"win={long_hold['win']:.0%}, total=${long_hold['total']}. ")

    return f'''//@version=5
// =============================================================================
// SessionGuard - AUTO-GENERATED from your trade record. Do not hand-edit.
//   regenerate:  python -m qflow.guard_gen --ledgers <folder> --out guard.pine
//
// generated   {a["generated"]}
// record      {a["trades"]} trades, {a["sessions"]} sessions,
//             {a["first"]} to {a["last"]}
// net         ${a["net"]}   (${a["per_day"]}/session)
//
// Shading is MEASURED $/trade per half hour from the record above. It is
// descriptive, not predictive. Buckets under {MIN_N} trades are marked THIN and
// should be read as hypotheses, not findings.
//
// {stop_note}That is the evidence behind the time stop.
// =============================================================================

indicator("SessionGuard (auto)", shorttitle="Guard", overlay=true)

showZones = input.bool(true, "shade time-of-day performance", group="display")
showThin  = input.bool(true, "include thin-sample windows",   group="display")
dimPct    = input.int(92, "shading transparency", minval=70, maxval=99, group="display")

useStop   = input.bool(false, "enable time-stop countdown", group="time stop")
entryHHMM = input.string("09:45", "entry time HH:MM", group="time stop")
stopMins  = input.int(20, "time stop (minutes)", minval=1, group="time stop")
warnMins  = input.int(15, "warn at (minutes)",   minval=1, group="time stop")

minsFromOpen = (hour * 60 + minute) - (9 * 60 + 30)
inSession = minsFromOpen >= 0 and minsFromOpen <= 390
bucket = math.floor(minsFromOpen / {BUCKET_MIN}) * {BUCKET_MIN}

// --- measured $/trade per bucket --------------------------------------------
{chr(10).join(means)}

getMean(b) =>
{chain("mean", mean_names)}

getN(b) =>
{chain("n", ns)}

bMean = getMean(bucket)
bN = getN(bucket)
isThin = not na(bN) and bN < {MIN_N}

mag = na(bMean) ? 0.0 : math.min(math.abs(bMean) / {scale:.1f}, 1.0)
alpha = int(dimPct - mag * (dimPct - 70))
okToShade = showZones and inSession and not na(bMean) and (showThin or not isThin)
zoneCol = not okToShade ? na : bMean >= 10 ? color.new(color.lime, alpha) : bMean > 0 ? color.new(color.teal, dimPct) : color.new(color.red, alpha)
bgcolor(zoneCol, title="time-of-day performance")

// --- time stop ---------------------------------------------------------------
entryH = str.tonumber(str.substring(entryHHMM, 0, 2))
entryM = str.tonumber(str.substring(entryHHMM, 3, 5))
entryMins = na(entryH) or na(entryM) ? na : entryH * 60 + entryM - (9 * 60 + 30)
heldMins = na(entryMins) ? na : minsFromOpen - entryMins
inTrade = useStop and not na(heldMins) and heldMins >= 0 and heldMins <= stopMins + 10
stopBreach = inTrade and heldMins >= stopMins
stopWarn = inTrade and heldMins >= warnMins and heldMins < stopMins
stopCol = stopBreach ? color.new(color.red, 70) : stopWarn ? color.new(color.orange, 85) : na
bgcolor(stopCol, title="time stop")
plotshape(stopBreach and not stopBreach[1], "TIME STOP", shape.xcross, location.abovebar, color.new(color.red, 0), size=size.small, text="stop")

grade = na(bMean) ? "-" : bMean >= 15 ? "STRONG" : bMean >= 8 ? "GOOD" : bMean > 0 ? "WEAK" : "NEGATIVE"
gradeCol = na(bMean) ? color.gray : bMean >= 15 ? color.lime : bMean >= 8 ? color.teal : bMean > 0 ? color.gray : color.red
mText = na(bMean) ? "-" : str.tostring(bMean, "#.0") + "/trade  n=" + str.tostring(bN) + (isThin ? "  THIN" : "")

var table g = table.new(position.bottom_right, 2, 3, border_width=1)
if barstate.islast
    table.cell(g, 0, 0, "window", text_color=color.gray, text_size=size.small)
    table.cell(g, 1, 0, grade, text_color=gradeCol, text_size=size.small)
    table.cell(g, 0, 1, "history", text_color=color.gray, text_size=size.small)
    table.cell(g, 1, 1, mText, text_color=color.new(color.gray, 10), text_size=size.tiny)
    heldText = inTrade ? str.tostring(heldMins, "#") + "m / " + str.tostring(stopMins) + "m" : "-"
    heldCol = stopBreach ? color.red : stopWarn ? color.orange : color.gray
    table.cell(g, 0, 2, "held", text_color=color.gray, text_size=size.small)
    table.cell(g, 1, 2, heldText, text_color=heldCol, text_size=size.small)

alertcondition(stopBreach and not stopBreach[1], "Time stop hit", "Time stop reached")
'''


# ----------------------------------------------------------------------------
def print_report(a: dict):
    print(f"\n=== RECORD: {a['trades']} trades, {a['sessions']} sessions, "
          f"{a['first']} to {a['last']} ===")
    print(f"  net ${a['net']:,.2f}   ${a['per_day']:,.2f}/session\n")
    print(f"  {'window':>7} {'n':>4} {'total':>9} {'$/trade':>8} {'win':>6}  flag")
    for b, v in a["buckets"].items():
        if v["n"] == 0:
            continue
        flag = "THIN" if v["thin"] else ""
        print(f"  {label(b):>7} {v['n']:>4} {v['total']:>9,.1f} "
              f"{v['mean']:>8,.1f} {v['win']:>6.0%}  {flag}")
    print(f"\n  {'hold':>8} {'n':>4} {'total':>9} {'$/trade':>8} {'win':>6}")
    for k, v in a["holds"].items():
        print(f"  {k:>8} {v['n']:>4} {v['total']:>9,.1f} "
              f"{v['mean']:>8,.1f} {v['win']:>6.0%}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ledgers", required=True,
                    help="folder containing ledger-*.json and/or fills-*.csv")
    ap.add_argument("--symbol", default="RGTI")
    ap.add_argument("--out", default="guard.pine")
    ap.add_argument("--json", action="store_true",
                    help="also write <out>.json with the raw stats")
    a = ap.parse_args()

    d = collect(a.ledgers, a.symbol)
    stats = analyse(d)
    print_report(stats)

    Path(a.out).write_text(emit_pine(stats))
    print(f"\nwrote {a.out}  -- paste into TradingView, replacing the old copy")
    if a.json:
        Path(a.out + ".json").write_text(json.dumps(stats, indent=2))
        print(f"wrote {a.out}.json")
    thin = sum(1 for v in stats["buckets"].values() if v["n"] and v["thin"])
    if thin:
        print(f"\n{thin} bucket(s) still THIN (<{MIN_N} trades). "
              "Re-run after more sessions before trusting them.")


if __name__ == "__main__":
    main()
