"""
Test the "I am either right or exactly wrong" hypothesis against your own
230 entries.

    python -m qflow.contrarian --ledgers ~/path/to/exports

WHAT THIS MEASURES
------------------
You have described a signal you feel at the moment of entry that is either
"perfect or 180 degrees wrong". That is not a vague claim -- it is a testable
statement about the conditional distribution of your entries.

Method: take your ACTUAL entry timestamps and sides. Discard your exits, and
apply the model's fixed barriers instead (+1.0 ATR / -0.75 ATR / 20 bars) to
both the side you took and the reverse. Removing your discretionary exit is the
point: it isolates the ENTRY decision, which is what the claim is about.

Three questions get answers:

  1. Overall, would reversing every entry have beaten taking them?
  2. Is the outcome BIMODAL -- clustered at large wins and large losses rather
     than spread around zero? That is the signature of a signal that is right
     or inverted, as opposed to one that is merely noisy.
  3. Does reversal help specifically on HIGH-URGENCY entries -- the ones
     following a large-range bar, an extreme close, or an extended move? Those
     are the bars matching "panic to jump".

If reversal wins overall, that is a finding you can act on immediately and it
costs nothing to implement -- you already generate the signal.

If reversal wins ONLY on the high-urgency subset, that is more useful still:
it means trust yourself normally and invert under a specific, detectable
condition.

If neither, the effect is not in the entries and we look elsewhere.
"""
from __future__ import annotations

import argparse
import glob
import json
from pathlib import Path

import numpy as np
import pandas as pd

from . import io as qio
from .config import BARS_DIR, CFG, PRIMARY, TZ
from .features import atr
from .ledgers import collect


def barrier_outcome(bars, i, side, pt, sl, max_bars, atr_v, cost_bps):
    """Forward outcome from bar i taking `side`, under fixed barriers."""
    entry = bars["close"].iloc[i]
    a = atr_v[i]
    if not np.isfinite(a) or a <= 0 or not np.isfinite(entry):
        return None
    up = entry + pt * a * side
    dn = entry - sl * a * side
    end = min(i + max_bars, len(bars) - 1)
    day = bars.index.normalize()
    out, hit = None, "timeout"
    for j in range(i + 1, end + 1):
        if day[j] != day[i]:
            end = j - 1
            break
        hi, lo = bars["high"].iloc[j], bars["low"].iloc[j]
        t_hit = (hi >= up) if side > 0 else (lo <= up)
        s_hit = (lo <= dn) if side > 0 else (hi >= dn)
        if t_hit and s_hit:
            out, hit = dn, "ambiguous"
            break
        if t_hit:
            out, hit = up, "target"
            break
        if s_hit:
            out, hit = dn, "stop"
            break
    if out is None:
        out = bars["close"].iloc[end]
    gross = (out - entry) / entry * side
    return {"bps": gross * 1e4 - cost_bps, "hit": hit,
            "bars": (end if out is None else j if hit != "timeout" else end) - i}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ledgers", default="ledgers",
                    help="TRADER ledger folder")
    ap.add_argument("--tutor", default="ledgers-tutor",
                    help="tradeTutor replay folder")
    ap.add_argument("--source", default="both",
                    choices=["both", "trader", "tutor"],
                    help="live, replay, or both (kept separate in output)")
    ap.add_argument("--speed", type=float, default=None,
                    help="replay speed to keep, e.g. 5")
    ap.add_argument("--symbol", default=PRIMARY)
    ap.add_argument("--cost-bps", type=float, default=2.0)
    ap.add_argument("--shares", type=int, default=1000)
    a = ap.parse_args()

    src = (("trader", "tutor") if a.source == "both" else (a.source,))
    trades = collect(a.ledgers, a.tutor, a.symbol, sources=src)
    if trades.empty:
        raise SystemExit("no trades found in either folder")
    if a.speed is not None:
        keep = (trades["source"] == "trader") | (trades["speed"] == a.speed)
        trades = trades[keep]
        print(f"  kept replay trades at speed {a.speed}")
    # canonical column names from ledgers.collect
    trades = trades.rename(columns={"entry_px": "fillPrice"})
    # intent fields, when tradeTutor has been updated to stamp them
    if "against" in trades.columns and trades["against"].notna().any():
        av = trades["against"].astype(str).str.lower().isin(["true", "1", "yes"])
        trades["gut"] = np.where(av,
                                 np.where(trades["side"] == "long", "short", "long"),
                                 trades["side"])
        trades.loc[trades["against"].isna(), "gut"] = np.nan
    has_intent = "gut" in trades.columns and trades["gut"].notna().any()
    if has_intent:
        n_tag = int(trades["gut"].notna().sum())
        print(f"  {n_tag}/{len(trades)} trades carry intent tags")
    else:
        print("  no intent tags found -- scoring ACTION only.")
        print("  See TRADETUTOR_INTENT.md: without a gut/urgency field the")
        print("  reversal question cannot be separated from your overrides.")
    bars = qio.load_symbol(BARS_DIR, a.symbol).sort_index()
    bars = bars[~bars.index.duplicated(keep="last")]
    atr_v = atr(bars, CFG.labels.atr_window).to_numpy()
    pos = {t: i for i, t in enumerate(bars.index)}

    # feature context at the entry bar, for the urgency cut
    rng = (bars["high"] - bars["low"])
    cpos = ((bars["close"] - bars["low"]) / rng.replace(0, np.nan))
    rz = ((rng - rng.rolling(50, min_periods=10).mean())
          / rng.rolling(50, min_periods=10).std())
    sd20 = bars["close"].rolling(20, min_periods=10).std()
    bbpos = ((bars["close"] - bars["close"].rolling(20, min_periods=10).mean())
             / (2 * sd20).replace(0, np.nan))
    ret5 = bars["close"].pct_change(5)

    rows, missed = [], 0
    for _, t in trades.iterrows():
        ts = pd.Timestamp(t["entry"]).tz_convert("UTC").floor("min")
        i = pos.get(ts)
        if i is None:
            missed += 1
            continue
        # score the READ where available, not the action
        g = t.get("gut") if has_intent else None
        src = g if isinstance(g, str) else t["side"]
        side = 1 if src == "long" else -1
        taken = barrier_outcome(bars, i, side, CFG.labels.pt_atr,
                                CFG.labels.sl_atr, CFG.labels.max_bars,
                                atr_v, a.cost_bps)
        rev = barrier_outcome(bars, i, -side, CFG.labels.pt_atr,
                              CFG.labels.sl_atr, CFG.labels.max_bars,
                              atr_v, a.cost_bps)
        if not taken or not rev:
            continue
        rows.append({
            "entry": t["entry"], "side": t["side"], "actual_pl": t["pl"],
            "taken_bps": taken["bps"], "taken_hit": taken["hit"],
            "rev_bps": rev["bps"], "rev_hit": rev["hit"],
            "cpos": cpos.iloc[i], "range_z": rz.iloc[i],
            "bbpos": bbpos.iloc[i], "ret5": ret5.iloc[i],
            "min": (t["entry"].hour * 60 + t["entry"].minute) - 570,
            "urgency": t.get("urgency"),
            "against": t.get("against"),
            "source": t.get("source"),
            "speed": t.get("speed"),
        })
    d = pd.DataFrame(rows)
    if d.empty:
        raise SystemExit("no entries matched your bar data -- check symbol "
                         "and that pull.py covers the ledger dates")
    if missed:
        print(f"  ({missed} entries had no matching bar and were skipped)")

    notional = a.shares * bars["close"].median()
    to_dollars = lambda bps: bps / 1e4 * notional

    print("\n" + "=" * 68)
    print(f"Q1 - WOULD REVERSING HAVE WON?   {len(d)} entries")
    print("=" * 68)
    print(f"\n  {'':<12}{'mean bps':>10}{'win rate':>10}{'$/trade':>10}"
          f"{'total $':>12}")
    for lbl, col in (("as taken", "taken_bps"), ("REVERSED", "rev_bps")):
        m = d[col].mean()
        print(f"  {lbl:<12}{m:>10.2f}{(d[col] > 0).mean():>10.1%}"
              f"{to_dollars(m):>10.2f}{to_dollars(d[col].sum()):>12.2f}")
    diff = d["rev_bps"].mean() - d["taken_bps"].mean()
    sd = (d["rev_bps"] - d["taken_bps"]).std()
    t = diff / (sd / np.sqrt(len(d))) if sd > 0 else 0
    print(f"\n  difference {diff:+.2f} bps   t={t:.2f}")
    if t > 2:
        print("  -> REVERSAL WINS with significance. Your entry direction is "
              "systematically inverted.")
    elif t < -2:
        print("  -> Your direction is right; reversal loses. The problem is "
              "elsewhere (exits, sizing, timing).")
    else:
        print("  -> No significant difference. Entry DIRECTION is not the "
              "lever; look at which bars you choose, not which way.")

    print("\n" + "=" * 68)
    print("Q2 - IS THE OUTCOME BIMODAL?")
    print("=" * 68)
    b = d["taken_bps"]
    mid = ((b.abs() < b.abs().quantile(0.33))).mean()
    print(f"\n  |outcome| distribution:  p25 {b.abs().quantile(.25):.1f} "
          f"p50 {b.abs().quantile(.50):.1f} p75 {b.abs().quantile(.75):.1f} bps")
    print(f"  kurtosis {b.kurtosis():.2f}   (0 = normal, negative = bimodal)")
    print(f"  share of outcomes in the middle third: {mid:.1%}")
    hit = d["taken_hit"].value_counts(normalize=True)
    print(f"\n  outcome mix:\n{hit.to_string()}")
    print("\n  A right-or-inverted signal shows few middling outcomes and")
    print("  negative kurtosis. A merely noisy one clusters near zero.")

    print("\n" + "=" * 68)
    print("Q3 - DOES REVERSAL HELP ON HIGH-URGENCY ENTRIES?")
    print("=" * 68)
    cuts = {
        "big range bar (range_z > 1)":      d["range_z"] > 1,
        "extreme close (cpos>.8 | <.2)":    (d["cpos"] > 0.8) | (d["cpos"] < 0.2),
        "extended (|bbpos| > 0.8)":         d["bbpos"].abs() > 0.8,
        "sharp 5-bar move (|ret5|>0.5%)":   d["ret5"].abs() > 0.005,
        "first 30 min":                     d["min"] < 30,
        "all other bars":                   ~((d["range_z"] > 1)
                                              | (d["cpos"] > 0.8)
                                              | (d["cpos"] < 0.2)
                                              | (d["bbpos"].abs() > 0.8)),
    }
    print(f"\n  {'subset':<34}{'n':>5}{'taken':>9}{'reversed':>10}{'edge':>8}")
    for lbl, m in cuts.items():
        if m.sum() < 8:
            continue
        tk, rv = d.loc[m, "taken_bps"].mean(), d.loc[m, "rev_bps"].mean()
        print(f"  {lbl:<34}{int(m.sum()):>5}{tk:>9.1f}{rv:>10.1f}"
              f"{rv - tk:>+8.1f}")
    print("\n  A large positive 'edge' on one subset and not others means")
    print("  invert under THAT condition -- which is a usable rule.")

    if d["urgency"].notna().any():
        print("\n" + "=" * 68)
        print("Q4 - URGENCY (tagged entries only)")
        print("=" * 68)
        print(f"\n  {'urgency':<12}{'n':>5}{'as felt':>10}{'inverted':>11}"
              f"{'edge':>9}{'|bps| med':>11}")
        for u in ["calm", "strong", "panic"]:
            m = d["urgency"] == u
            if m.sum() < 5:
                continue
            f_, i_ = d.loc[m, "taken_bps"], d.loc[m, "rev_bps"]
            print(f"  {u:<12}{int(m.sum()):>5}{f_.mean():>10.1f}"
                  f"{i_.mean():>11.1f}{i_.mean()-f_.mean():>+9.1f}"
                  f"{f_.abs().median():>11.1f}")
        print("\n  If |bps| rises with urgency but 'edge' stays near zero,")
        print("  what you feel is VOLATILITY, not direction -- and the play")
        print("  is sizing, not flipping.")

    if d["source"].nunique() > 1:
        print("\n" + "=" * 68)
        print("BY SOURCE  (live and replay are different populations)")
        print("=" * 68)
        print(f"\n  {'source':<10}{'n':>5}{'taken':>10}{'reversed':>11}")
        for sname, g in d.groupby("source"):
            print(f"  {sname:<10}{len(g):>5}{g['taken_bps'].mean():>10.1f}"
                  f"{g['rev_bps'].mean():>11.1f}")

    out = Path("reports") / "contrarian.csv"
    out.parent.mkdir(exist_ok=True)
    d.to_csv(out, index=False)
    print(f"\nwrote {out}")


if __name__ == "__main__":
    main()
