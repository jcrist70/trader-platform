"""
Find the SETUPS your winning entries share, and mark those exact bars.

    python -m qflow.setups --out setups.pine

sweetspot.py binned one feature at a time and OR-ed the good bins. That makes
broad zones, not setups. A setup is a CONJUNCTION -- close position in this
range AND range not expanded AND price on this side of the band. Those fire on
specific bars, which is what you can actually mark.

Method: fit a shallow decision tree on your entries with $/trade as the target.
Each leaf is a conjunction of feature ranges. Rank leaves by mean result, keep
the ones with enough trades to believe, emit each as its own marked setup.

Depth is capped at 3 and leaves must hold >= --min-leaf trades, because with
~319 entries a deeper tree finds patterns that are not there. Each setup is
also scored on a holdout of later sessions the tree never saw.
"""
from __future__ import annotations

import argparse
from datetime import datetime
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.tree import DecisionTreeRegressor, _tree

LOG = Path("reports") / "contrarian.csv"
ET = "America/New_York"
NOTIONAL = 16000.0

FEATS = {
    "cpos":    ("rng > 0 ? (close - low) / rng : 0.5", "closePos"),
    "range_z": ("sdRng > 0 ? (rng - ta.sma(rng, 50)) / sdRng : 0.0", "rangeZ"),
    "bbpos":   ("sdC > 0 ? (close - ta.sma(close, 20)) / (2 * sdC) : 0.0", "bbPos"),
    "ret5":    ("ta.change(close, 5) / close[5]", "ret5"),
    "min":     ("minsFromOpen", "sessionMin"),
}


def load(exclude=None):
    d = pd.read_csv(LOG, parse_dates=["entry"]).sort_values("entry")
    d["entry"] = pd.to_datetime(d["entry"], utc=True)
    d["date"] = d["entry"].dt.tz_convert(ET).dt.date
    if exclude:
        drop = {pd.Timestamp(x).date() for x in exclude.split(",")}
        d = d[~d["date"].isin(drop)]
    return d.reset_index(drop=True)


def leaf_rules(tree, names):
    """Walk the tree, return every leaf as a list of (feat, op, threshold)."""
    t = tree.tree_
    out = []

    def walk(node, conds):
        if t.feature[node] == _tree.TREE_UNDEFINED:
            out.append({"conds": list(conds), "node": node})
            return
        f = names[t.feature[node]]
        thr = t.threshold[node]
        walk(t.children_left[node], conds + [(f, "<=", thr)])
        walk(t.children_right[node], conds + [(f, ">", thr)])

    walk(0, [])
    return out


def mask_for(d, conds):
    m = pd.Series(True, index=d.index)
    for f, op, thr in conds:
        m &= (d[f] <= thr) if op == "<=" else (d[f] > thr)
    return m


def tidy(conds):
    """Collapse repeated features into a single range per feature."""
    lo, hi = {}, {}
    for f, op, thr in conds:
        if op == ">":
            lo[f] = max(lo.get(f, -np.inf), thr)
        else:
            hi[f] = min(hi.get(f, np.inf), thr)
    return {f: (lo.get(f, -np.inf), hi.get(f, np.inf))
            for f in set(list(lo) + list(hi))}


def emit(groups, stats):
    """groups: {"long": [setup, ...], "short": [setup, ...]}"""
    decls, blocks, marks, inputs, colors = [], [], [], [], []
    used = set()
    idx = 0
    names = {"long": [], "short": []}

    for side in ("long", "short"):
        for s_ in groups.get(side, []):
            idx += 1
            nm = f"{side[0]}{idx}"
            names[side].append(nm)
            parts = []
            for f, (a, b) in s_["rng"].items():
                if f not in used:
                    decls.append(f"{FEATS[f][1]} = {FEATS[f][0]}")
                    used.add(f)
                v = FEATS[f][1]
                if np.isfinite(a):
                    parts.append(f"{v} > {a:.6g}")
                if np.isfinite(b):
                    parts.append(f"{v} <= {b:.6g}")
            ho = ("  holdout " + format(s_["ho"], "+.1f")
                  if s_["ho"] is not None else "  holdout untested")
            blocks.append(f"// {side.upper()} setup {idx}: n={s_['n']}  "
                          f"{s_['bps']:+.1f} bps{ho}")
            blocks.append(f"raw_{nm} = " + " and ".join(parts))
            blocks.append(f"{nm} = en{nm} and raw_{nm} and not suppressed")
            inputs.append(
                f'en{nm} = input.bool(true, "{side} setup {idx}  '
                f'({s_["bps"]:+.0f} bps, n={s_["n"]})", group="{side} setups")')
            if side == "long":
                marks.append(
                    f'plotshape({nm} and not {nm}[1], "long {idx}", '
                    f'shape.triangleup, location.belowbar, '
                    f'color.new(longCol, 0), size=size.small)')
            else:
                marks.append(
                    f'plotshape({nm} and not {nm}[1], "short {idx}", '
                    f'shape.triangledown, location.abovebar, '
                    f'color.new(shortCol, 0), size=size.small)')

    anyLong = " or ".join(names["long"]) if names["long"] else "false"
    anyShort = " or ".join(names["short"]) if names["short"] else "false"

    return f'''//@version=5
// =============================================================================
// Setups - the bar patterns your winning entries shared, BY SIDE
//   AUTO-GENERATED {datetime.now():%Y-%m-%d %H:%M}. Do not hand-edit.
//   regenerate: python -m qflow.setups
//
// Blue triangle below the bar  = long setup
// Orange triangle above the bar = short setup
//
// Longs and shorts are fitted SEPARATELY. Pooling them was wrong: your shorts
// and longs do not share a signature, and a rule fitted on both describes
// neither.
//
// From {stats["n"]} entries over {stats["sessions"]} sessions, scored against
// fixed barriers so your exits are out of the comparison.
//   long baseline  {stats["base_long"]:+.2f} bps   ({stats["n_long"]} entries)
//   short baseline {stats["base_short"]:+.2f} bps   ({stats["n_short"]} entries)
//
// NO-GO SUPPRESSION is on by default. A setup that fires on a bar the NoEntry
// analysis flags is suppressed, because those bars lost money across all your
// entries regardless of what else was true. Turn it off to see the raw setups.
// =============================================================================

indicator("Setups by side", shorttitle="Setups", overlay=true)

{chr(10).join(inputs)}

useNoGo   = input.bool(true, "suppress on no-go bars", group="no-go")
rzLimit   = input.float(1.0, "range z above", step=0.1, group="no-go")
bbLimit   = input.float(0.8, "|bb pos| above", step=0.05, group="no-go")

longCol   = input.color(color.new(#4b9bff, 0), "long colour",  group="display")
shortCol  = input.color(color.new(#ff9838, 0), "short colour", group="display")
showShade = input.bool(false, "shade setup bars", group="display")
alpha     = input.int(88, "transparency", minval=60, maxval=99, group="display")
matchPy   = input.bool(true, "pandas-compatible stdev", group="display")

rng = high - low
adjR = matchPy ? math.sqrt(50.0 / 49.0) : 1.0
adjB = matchPy ? math.sqrt(20.0 / 19.0) : 1.0
sdRng = ta.stdev(rng, 50) * adjR
sdC = ta.stdev(close, 20) * adjB
minsFromOpen = (hour * 60 + minute) - (9 * 60 + 30)

{chr(10).join(decls)}

// no-go test, identical to NoEntry
nogoRange = sdRng > 0 ? (rng - ta.sma(rng, 50)) / sdRng > rzLimit : false
nogoBand = sdC > 0 ? math.abs((close - ta.sma(close, 20)) / (2 * sdC)) > bbLimit : false
suppressed = useNoGo and (nogoRange or nogoBand)

{chr(10).join(blocks)}

anyLong = {anyLong}
anyShort = {anyShort}
anySetup = anyLong or anyShort

shadeC = not showShade ? na : anyLong ? color.new(longCol, alpha) : anyShort ? color.new(shortCol, alpha) : na
bgcolor(shadeC, title="setup")

{chr(10).join(marks)}

var int nB = 0
var int nL = 0
var int nS = 0
var int nSup = 0
if barstate.isconfirmed
    nB += 1
    nL += anyLong ? 1 : 0
    nS += anyShort ? 1 : 0
    nSup += suppressed ? 1 : 0

var table t = table.new(position.bottom_left, 2, 3, border_width=1)
if barstate.islast
    st = anyLong ? "LONG setup" : anyShort ? "SHORT setup" : suppressed ? "no-go" : "-"
    sc = anyLong ? longCol : anyShort ? shortCol : color.gray
    table.cell(t, 0, 0, "now", text_color=color.gray, text_size=size.small)
    table.cell(t, 1, 0, st, text_color=sc, text_size=size.small)
    table.cell(t, 0, 1, "fires", text_color=color.gray, text_size=size.small)
    table.cell(t, 1, 1, str.tostring(100.0 * nL / math.max(nB, 1), "#.0") + "% L  / "
               + str.tostring(100.0 * nS / math.max(nB, 1), "#.0") + "% S",
               text_color=color.new(color.gray, 10), text_size=size.small)
    table.cell(t, 0, 2, "no-go", text_color=color.gray, text_size=size.small)
    table.cell(t, 1, 2, str.tostring(100.0 * nSup / math.max(nB, 1), "#.0") + "% of bars",
               text_color=color.new(color.gray, 10), text_size=size.small)

alertcondition(anyLong, "Long setup", "A long setup pattern is present")
alertcondition(anyShort, "Short setup", "A short setup pattern is present")
'''



def bar_features(symbol="RGTI"):
    """Compute the same features across EVERY bar, not just your entries.

    This is the missing diagnostic. A leaf covering 10% of YOUR entries can
    cover 40% of all bars, because your entries are already a selected sample.
    Fitted on entries, applied to bars -- that mismatch is why the chart fills
    with marks.
    """
    from . import io as qio
    from .config import BARS_DIR
    b = qio.load_symbol(BARS_DIR, symbol).sort_index()
    b = b[~b.index.duplicated(keep="last")]
    rng = (b["high"] - b["low"]).replace(0, np.nan)
    out = pd.DataFrame(index=b.index)
    out["cpos"] = (b["close"] - b["low"]) / rng
    r = b["high"] - b["low"]
    out["range_z"] = ((r - r.rolling(50, min_periods=10).mean())
                      / r.rolling(50, min_periods=10).std())
    sd = b["close"].rolling(20, min_periods=10).std()
    out["bbpos"] = ((b["close"] - b["close"].rolling(20, min_periods=10).mean())
                    / (2 * sd))
    out["ret5"] = b["close"].pct_change(5)
    day = b.index.normalize()
    out["min"] = ((b.index - day).total_seconds() / 60 - 13 * 60 - 30)
    return out.replace([np.inf, -np.inf], np.nan)


def fire_rate(bars_feat, rng_dict):
    """What share of ALL bars does this conjunction fire on?"""
    if bars_feat is None:
        return None
    m = pd.Series(True, index=bars_feat.index)
    for f, (lo, hi) in rng_dict.items():
        if f not in bars_feat.columns:
            return None
        v = bars_feat[f]
        if np.isfinite(lo):
            m &= v > lo
        if np.isfinite(hi):
            m &= v <= hi
    return float(m.fillna(False).mean())


def session_outliers(d, z=2.0):
    """Day-level results, flagging sessions far outside the norm."""
    g = d.groupby("date")["taken_bps"].agg(["size", "sum", "mean"])
    mu, sd = g["sum"].mean(), g["sum"].std()
    g["z"] = (g["sum"] - mu) / (sd if sd else 1)
    return g.sort_values("sum")


def fit_side(d, side, feats, depth, min_leaf, max_setups, cut,
             bars_feat=None, max_fire=0.15):
    """Fit a tree on one side's entries and return its best leaves."""
    sub = d[d["side"] == side]
    if len(sub) < min_leaf * 3:
        print(f"\n  {side}: only {len(sub)} entries -- too few to fit")
        return [], np.nan, len(sub)
    base = sub["taken_bps"].mean()
    tr = sub["date"] < cut
    if tr.sum() < min_leaf * 2:
        print(f"\n  {side}: too few training entries before {cut}")
        return [], base, len(sub)

    X = sub[feats].fillna(0).to_numpy()
    y = sub["taken_bps"].to_numpy()
    tree = DecisionTreeRegressor(max_depth=depth, min_samples_leaf=min_leaf,
                                 random_state=0)
    tree.fit(X[tr.to_numpy()], y[tr.to_numpy()])

    print(f"\n  {'=' * 66}")
    print(f"  {side.upper()}  {len(sub)} entries, baseline {base:+.2f} bps "
          f"(${base/1e4*NOTIONAL:+.2f}/trade)")
    print(f"  {'=' * 66}")
    rows = []
    for lf in leaf_rules(tree, feats):
        m_all = mask_for(sub, lf["conds"])
        m_tr, m_ho = m_all & tr, m_all & ~tr
        if m_tr.sum() < min_leaf:
            continue
        ho = sub.loc[m_ho, "taken_bps"].mean() if m_ho.sum() >= 6 else None
        rg = tidy(lf["conds"])
        rows.append({"rng": rg, "n": int(m_tr.sum()),
                     "bps": sub.loc[m_tr, "taken_bps"].mean(),
                     "ho": ho, "n_ho": int(m_ho.sum()),
                     "fire": fire_rate(bars_feat, rg),
                     "mask_idx": sub.index[m_all]})
    rows.sort(key=lambda r: -r["bps"])
    for r in rows:
        desc = "  ".join(
            f"{FEATS[f][1]}"
            f"{'' if not np.isfinite(a_) else f' >{a_:.3g}'}"
            f"{'' if not np.isfinite(b_) else f' <={b_:.3g}'}"
            for f, (a_, b_) in r["rng"].items())
        hos = (f"{r['ho']:+6.1f} (n={r['n_ho']})" if r["ho"] is not None
               else "  untested")
        fr = ("     fires on {:.0%} of bars".format(r["fire"])
              if r["fire"] is not None else "")
        flag = ""
        if r["fire"] is not None and r["fire"] > max_fire:
            flag = "  << TOO BROAD"
        print(f"    n={r['n']:<4}{r['bps']:+7.1f} bps   holdout {hos}"
              f"{fr}{flag}")
        print(f"         {desc}")
    elig = [r for r in rows if r["bps"] > base + 3
            and (r["fire"] is None or r["fire"] <= max_fire)]
    dropped = [r for r in rows if r["bps"] > base + 3 and r not in elig]
    if dropped:
        print(f"    ({len(dropped)} profitable leaf/leaves excluded for firing "
              f"on more than {max_fire:.0%} of bars)")
    keep = elig[:max_setups]
    if not keep:
        print(f"    -> no {side} leaf both beat baseline and stayed selective")
    return keep, base, len(sub)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="setups.pine")
    ap.add_argument("--depth", type=int, default=3)
    ap.add_argument("--min-leaf", type=int, default=15)
    ap.add_argument("--max-setups", type=int, default=2)
    ap.add_argument("--exclude", default=None,
                    help="comma-separated dates to drop")
    ap.add_argument("--drop-outliers", type=float, default=0.0,
                    help="drop sessions whose total is beyond this many sd "
                         "(e.g. 2.0). 0 = keep everything")
    ap.add_argument("--max-fire", type=float, default=0.15,
                    help="reject setups firing on more than this share of ALL "
                         "bars (default 15%%)")
    ap.add_argument("--symbol", default="RGTI")
    a = ap.parse_args()
    if not LOG.exists():
        raise SystemExit(f"{LOG} not found -- run qflow.contrarian first")

    d = load(a.exclude)
    if "side" not in d.columns:
        raise SystemExit("contrarian.csv has no 'side' column -- re-run "
                         "qflow.contrarian to regenerate it")
    # --- session outliers ---------------------------------------------
    g = session_outliers(d)
    print("\n" + "=" * 70)
    print("SESSION RESULTS  (worst and best)")
    print("=" * 70)
    print(f"  {'date':<12}{'n':>4}{'total bps':>11}{'mean':>9}{'z':>7}")
    for dt, r in pd.concat([g.head(4), g.tail(4)]).iterrows():
        print(f"  {str(dt):<12}{int(r['size']):>4}{r['sum']:>11.1f}"
              f"{r['mean']:>9.1f}{r['z']:>7.2f}")
    if a.drop_outliers > 0:
        bad = g.index[g["z"].abs() > a.drop_outliers]
        if len(bad):
            n0 = len(d)
            d = d[~d["date"].isin(bad)].reset_index(drop=True)
            print(f"\n  dropped {len(bad)} outlier session(s) "
                  f"beyond {a.drop_outliers} sd: "
                  f"{', '.join(str(x) for x in bad)}")
            print(f"  {n0} -> {len(d)} entries")
        else:
            print(f"\n  no session beyond {a.drop_outliers} sd")

    bars_feat = None
    try:
        bars_feat = bar_features(a.symbol)
        print(f"\n  bar universe: {len(bars_feat):,} bars of {a.symbol} "
              f"for firing-rate checks")
    except Exception as exc:
        print(f"\n  (no bar data for firing-rate check: {exc})")

    feats = [f for f in FEATS if f in d.columns]
    days = sorted(d["date"].unique())
    cut = days[int(len(days) * 0.7)]
    print(f"\n{len(d)} entries, {len(days)} sessions")
    print(f"tree fit on sessions before {cut}; the rest held out")

    groups, bases, counts = {}, {}, {}
    for side in ("long", "short"):
        k, b, n = fit_side(d, side, feats, a.depth, a.min_leaf,
                           a.max_setups, cut, bars_feat, a.max_fire)
        groups[side], bases[side], counts[side] = k, b, n

    if not groups["long"] and not groups["short"]:
        raise SystemExit("\nNo setup on either side beat baseline. That is a "
                         "finding: your edge is not in these bar features.")

    m = pd.Series(False, index=d.index)
    for side in groups:
        for r in groups[side]:
            m.loc[r["mask_idx"]] = True
    ses = d["date"].nunique()
    print("\n" + "=" * 70)
    print("COMBINED")
    print("=" * 70)
    print(f"  all entries   {len(d):>4}  {d['taken_bps'].mean():+.2f} bps  "
          f"${d['taken_bps'].sum()/1e4*NOTIONAL/ses:+.2f}/session")
    print(f"  on a setup    {int(m.sum()):>4}  "
          f"{d.loc[m,'taken_bps'].mean():+.2f} bps  "
          f"${d.loc[m,'taken_bps'].sum()/1e4*NOTIONAL/ses:+.2f}/session")
    print(f"  elsewhere     {int((~m).sum()):>4}  "
          f"{d.loc[~m,'taken_bps'].mean():+.2f} bps")
    if bars_feat is not None:
        tot = pd.Series(False, index=bars_feat.index)
        for side in groups:
            for r in groups[side]:
                mm = pd.Series(True, index=bars_feat.index)
                for f, (lo, hi) in r["rng"].items():
                    v = bars_feat[f]
                    if np.isfinite(lo):
                        mm &= v > lo
                    if np.isfinite(hi):
                        mm &= v <= hi
                tot |= mm.fillna(False)
        print(f"\n  combined setups fire on {tot.mean():.1%} of all bars "
              f"(~{tot.mean()*390:.0f} bars per session)")
        if tot.mean() > 0.25:
            print("  Still broad. Lower --max-fire, or raise --depth for")
            print("  tighter conjunctions.")

    nogo = (d["range_z"] > 1) | (d["bbpos"].abs() > 0.8)
    both = m & nogo
    if both.any():
        print(f"\n  setups landing on a NO-GO bar: {int(both.sum())} "
              f"({both.sum()/max(m.sum(),1):.0%} of setups), "
              f"{d.loc[both,'taken_bps'].mean():+.2f} bps")
        clean = m & ~nogo
        print(f"  setups on clean bars:          {int(clean.sum())}, "
              f"{d.loc[clean,'taken_bps'].mean():+.2f} bps")
        print("  Suppression is ON by default in the emitted script. If the")
        print("  no-go rows above are NOT worse, turn it off.")

    ho = [r["ho"] for side in groups for r in groups[side]
          if r["ho"] is not None]
    if ho:
        print(f"\n  holdout mean across kept setups: {np.mean(ho):+.2f} bps")
        if np.mean(ho) < d["taken_bps"].mean():
            print("  ** FAILS OUT OF SAMPLE -- do not trade these. **")

    stats = {"n": len(d), "sessions": ses,
             "base_long": bases.get("long", float("nan")),
             "base_short": bases.get("short", float("nan")),
             "n_long": counts.get("long", 0), "n_short": counts.get("short", 0)}
    Path(a.out).write_text(emit(groups, stats))
    print(f"\nwrote {a.out}")


if __name__ == "__main__":
    main()
