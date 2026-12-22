"""
Indicator coverage registry: what was actually tested, and what was not.

PRIORITY 6 -- what was wrong
----------------------------
The screen covered EMA relationships and slopes, MACD, Bollinger position and
VWAP. It did NOT cover the custom purple/Edge states or DualVol behaviour --
which are a large part of the original visual thesis. Reporting "the chart
features do not separate" while several of the chart's features were never
computed overstates the result.

It also counted several price-derived indicators as independent confirmations.
EMA distance, Bollinger position and RSI are all functions of recent closes;
agreement between them is close to arithmetic, not evidence.

WHAT THIS PROVIDES
------------------
A registry entry per chart element:

    chart_name      what it is called on the chart
    feature         the computed column, or None if never implemented
    settings        the parameters, so the chart and the code can be compared
    available_at    when the value is final -- bar close, next bar, or intrabar
    derives_from    inputs, so correlated confirmations can be collapsed
    status          TESTED | UNTESTED | NOT_IMPLEMENTED
    evidence        where the result came from

coverage_report() prints what fraction of the visual thesis has actually been
measured, so a negative result can be read with the right scope.
"""
from __future__ import annotations

from dataclasses import dataclass, field

import pandas as pd


@dataclass
class Indicator:
    chart_name: str
    feature: str | None
    settings: dict = field(default_factory=dict)
    available_at: str = "bar_close"     # bar_close | next_bar | intrabar
    derives_from: tuple = ("close",)
    status: str = "UNTESTED"
    evidence: str = ""
    note: str = ""


REGISTRY: list[Indicator] = [
    # ---- tested -----------------------------------------------------------
    Indicator("EMA 9 / 20 / 50 / 100", "px_dist_ema{n}, px_ema{n}_slope",
              {"spans": [9, 20, 50, 100], "slope_lookback": [3, 5]},
              "bar_close", ("close",), "TESTED",
              "distillation: px_ema20_slope -0.4147 (largest weight); "
              "walks: s_ema9 during-walk +0.92 sigma"),
    Indicator("EMA 9/20 cross + parallel state", "px_ema9_over_20",
              {"fast": 9, "slow": 20}, "bar_close", ("close",), "TESTED",
              "distillation weight +0.2041"),
    Indicator("MACD 12/26/9", "mac_macd, mac_hist, mac_hist_slope, mac_phase",
              {"fast": 12, "slow": 26, "signal": 9}, "bar_close", ("close",),
              "TESTED", "distillation +0.1745 / +0.1271; walks: "
                        "macd_hist_rising +0.81 sigma at inception"),
    Indicator("Bollinger 20/2", "vol_bb_pos, vol_bb_width, bb_walk_up/dn",
              {"length": 20, "mult": 2}, "bar_close", ("close",), "TESTED",
              "distillation -0.2408; walks: strongest departure signal, "
              "t = -44 on the up side"),
    Indicator("Session VWAP", "px_dist_vwap", {"anchor": "session"},
              "bar_close", ("close", "volume"), "TESTED",
              "importance rank 5 under 30-bar labels; not top-15 at 20 bars"),
    Indicator("ATR 14", "vol_atr_frac, vol_atr_z", {"length": 14},
              "bar_close", ("high", "low", "close"), "TESTED",
              "barrier scaling throughout; MAE/MFE study"),
    Indicator("RSI 14", "rsi", {"length": 14}, "bar_close", ("close",),
              "TESTED", "walks: 64.3 during up walks vs 49.9 baseline"),
    Indicator("TSI 25/13", "tsi", {"long": 25, "short": 13}, "bar_close",
              ("close",), "TESTED",
              "walks: peaks AT departure (+1.41 sigma), confirming not "
              "predicting"),
    Indicator("Candle morphology", "cdl_* (14 columns)",
              {}, "bar_close", ("open", "high", "low", "close"), "TESTED",
              "cdl_close_pos is the #2 distillation weight at -0.3417"),
    Indicator("Time of day", "px_session_min", {"tz": "America/New_York"},
              "bar_close", ("timestamp",), "TESTED",
              "top importance under 30-bar labels; SessionGuard is built "
              "entirely from it"),

    # ---- implemented but found to add nothing ------------------------------
    Indicator("DualVol (quote-rule delta)",
              "flow_delta_frac, flow_cumdelta*, flow_delta_z",
              {"classification": "quote rule vs NBBO, tick-rule fallback"},
              "bar_close", ("trades", "quotes"), "TESTED",
              "no-delta scored HIGHER: +1.8 vs +1.6 bps, 6/6 vs 5/6 folds. "
              "BUT conditioned on a walk it carried t = -18.6 -- "
              "context-dependent, not worthless",
              "the chart's DualVol uses intrabar aggregation; the feature "
              "uses per-bar NBBO classification. NOT THE SAME COMPUTATION."),
    Indicator("HMM Enhanced (dot colour)", "hmm_p*, hmm_state, hmm_dwell",
              {"n_states": 3, "inference": "forward-filtered, causal"},
              "bar_close", ("close", "delta"), "TESTED",
              "never entered the top 15 features",
              "the Pine version's causality was never verified. If those "
              "dots repaint, the chart signal and the feature are different "
              "objects and the negative result does not transfer."),

    # ---- NOT COVERED -- the gap in the negative result ---------------------
    Indicator("Purple / Edge states", None,
              {}, "unknown", ("unknown",), "NOT_IMPLEMENTED", "",
              "Part of the original visual thesis and never computed. Any "
              "claim that 'the chart features do not separate' excludes this."),
    Indicator("DualVol LR / aggregation modes", None,
              {"observed_on_chart": "DualVol LR 75297/75297, Agg 0"},
              "intrabar", ("trades",), "NOT_IMPLEMENTED", "",
              "The chart reported 'SIP has no taker side' with Agg 0. What "
              "the LR mode computes was never established, so it was never "
              "reproduced."),
    Indicator("BB Fade / ATVC SC6", None, {}, "unknown", ("unknown",),
              "NOT_IMPLEMENTED", "", "present on the chart, never mapped"),
    Indicator("HM/SS, GS/FF next-bar signals", None, {}, "next_bar",
              ("unknown",), "NOT_IMPLEMENTED", "",
              "footer showed 'HM/SS next-bar · GS/FF next-bar'. Next-bar "
              "availability matters: a next-bar value is not usable for a "
              "same-bar decision."),
    Indicator("Intrabar path shape", "ib_path_eff, ib_flips, ib_retraces, "
              "ib_t_high, ib_t_low, ib_close_in_path, ib_up_exc, ib_dn_exc",
              {"source": "every trade print inside the bar"},
              "bar_close", ("trades",), "IMPLEMENTED_UNTESTED", "",
              "Separates bars OHLC cannot: a clean run and a ten-retrace "
              "churn with identical OHLC differ 0.411 vs 0.211 on path "
              "efficiency. Never yet run through labelling or validation."),
    Indicator("Intrabar volume timing",
              "ib_vol_first, ib_vol_mid, ib_vol_last, ib_vol_centroid, "
              "ib_vol_conc, ib_vol_skew",
              {"source": "print timestamps and sizes"},
              "bar_close", ("trades",), "IMPLEMENTED_UNTESTED", "",
              "Front-loaded and back-loaded minutes are identical in OHLCV."),
    Indicator("Intrabar print size / bursts",
              "ib_size_med, ib_size_p90, ib_size_max, ib_large_n, "
              "ib_large_share, ib_burst, ib_signed_conc",
              {"large_print": 1000, "burst_window": "5s"},
              "bar_close", ("trades",), "IMPLEMENTED_UNTESTED", ""),
    Indicator("NBBO stability",
              "ib_q_updates, ib_q_life_med, ib_q_stable_max, "
              "ib_spread_mean, ib_spread_std, ib_mid_travel",
              {"source": "every NBBO update inside the bar"},
              "bar_close", ("quotes",), "IMPLEMENTED_UNTESTED", "",
              "~418k quote updates per session, previously reduced to a "
              "single mean spread per bar."),
    Indicator("Time at price",
              "ib_n_levels, ib_time_at_mode, ib_price_entropy, "
              "ib_close_vs_mode, ib_close_vs_vwap",
              {"rounding": "1 cent"},
              "bar_close", ("trades",), "IMPLEMENTED_UNTESTED", "",
              "Where the bar spent its time, not merely where it printed."),
]


# ----------------------------------------------------------------------------
CORRELATION_GROUPS = {
    "intrabar_path": ["ib_path_eff", "ib_flips", "ib_retraces",
                      "ib_close_in_path"],
    "intrabar_volume": ["ib_vol_centroid", "ib_vol_skew", "ib_vol_conc",
                        "ib_burst"],
    "price_position": ["px_dist_ema9", "px_dist_ema20", "vol_bb_pos",
                       "cdl_close_pos", "rsi", "px_rangepos20"],
    "trend_slope": ["px_ema9_slope", "px_ema20_slope", "mac_macd", "tsi",
                    "px_ema9_over_20"],
    "volatility": ["vol_atr_frac", "vol_atr_z", "cdl_range_z",
                   "vol_bb_width", "vol_rv10"],
    "flow": ["flow_delta_frac", "flow_cumdelta5", "flow_delta_z"],
}


def independent_count(features) -> tuple[int, dict]:
    """
    How many INDEPENDENT confirmations a feature set really contains.

    Three indicators from price_position agreeing is one observation about
    price position, not three confirmations. Counting them separately is how a
    single fact gets treated as a consensus.
    """
    hit = {}
    loose = 0
    for f in features:
        g = next((k for k, v in CORRELATION_GROUPS.items() if f in v), None)
        if g:
            hit.setdefault(g, []).append(f)
        else:
            loose += 1
    return len(hit) + loose, hit


def coverage_report() -> str:
    df = pd.DataFrame([{"chart": i.chart_name, "feature": i.feature or "-",
                        "available": i.available_at, "status": i.status}
                       for i in REGISTRY])
    n = len(df)
    tested = int((df["status"] == "TESTED").sum())
    missing = int((df["status"] == "NOT_IMPLEMENTED").sum())
    pending = int((df["status"] == "IMPLEMENTED_UNTESTED").sum())
    lines = ["INDICATOR COVERAGE", "=" * 74, ""]
    lines.append(df.to_string(index=False))
    lines += ["", f"  {tested}/{n} tested, {pending} implemented but not yet "
                  f"run through validation, {missing} never implemented", ""]
    if pending:
        lines.append("  Implemented, awaiting a validated result:")
        for i in REGISTRY:
            if i.status == "IMPLEMENTED_UNTESTED":
                lines.append(f"    - {i.chart_name}")
        lines.append("")
    lines.append("  Never implemented:")
    for i in REGISTRY:
        if i.status == "NOT_IMPLEMENTED":
            lines.append(f"    - {i.chart_name}: {i.note}")
    lines += ["", "  SCOPE OF THE NEGATIVE RESULTS: entry signals were tested "
                  "against the",
              "  TESTED rows only. The visual thesis is not fully covered, so "
              "'chart",
              "  features do not separate' is a statement about those rows, "
              "not the chart."]
    return "\n".join(lines)


def check_mapping(feature_columns) -> str:
    """Flag computed features with no registry entry, and vice versa."""
    declared = set()
    for i in REGISTRY:
        if i.feature:
            for part in i.feature.split(","):
                declared.add(part.strip().split("{")[0].rstrip("_*"))
    unmapped = [c for c in feature_columns
                if not any(c.startswith(d) for d in declared if d)]
    lines = [f"  {len(feature_columns)} computed features, "
             f"{len(unmapped)} with no registry entry"]
    if unmapped:
        lines.append("  unmapped: " + ", ".join(sorted(unmapped)[:20]))
        lines.append("  Each needs a chart origin, settings and an "
                     "availability time, or it should not be in the model.")
    return "\n".join(lines)


def main():
    print(coverage_report())
    print()
    n, groups = independent_count(
        ["px_dist_ema9", "vol_bb_pos", "cdl_close_pos", "px_ema20_slope",
         "mac_macd", "flow_delta_frac"])
    print(f"INDEPENDENCE: 6 features reduce to {n} independent observations")
    for g, fs in groups.items():
        print(f"  {g:<18} {len(fs)}: {', '.join(fs)}")


if __name__ == "__main__":
    main()
