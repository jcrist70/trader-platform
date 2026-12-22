"""
Central configuration. Edit this file, not the others.
"""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

# ----------------------------------------------------------------------------
# Paths
# ----------------------------------------------------------------------------
ROOT = Path(__file__).resolve().parent.parent
DATA = Path(os.environ.get("QFLOW_DATA", ROOT / "data"))
BARS_DIR = DATA / "bars"          # per-symbol/per-day aggregated bars
RAW_DIR = DATA / "raw"            # optional raw trade/quote cache
REPORTS = Path(os.environ.get("QFLOW_REPORTS", ROOT / "reports"))  # trader-platform: the stats service sets QFLOW_REPORTS

for _d in (DATA, BARS_DIR, RAW_DIR, REPORTS):
    _d.mkdir(parents=True, exist_ok=True)


# ----------------------------------------------------------------------------
# Universe
# ----------------------------------------------------------------------------
# RGTI is the trading target. The other three are the cohort: same sector,
# same retail-driven flow character, same price band. They exist to (a) multiply
# labeled instances ~4x and (b) provide a cross-sectional holdout -- the single
# most informative test available. A rule that fits RGTI but fails QBTS is noise.
PRIMARY = "RGTI"
COHORT = ["IONQ", "QBTS", "QUBT"]
SYMBOLS = [PRIMARY] + COHORT

# Usable history starts after the Dec-2024 repricing. Sub-$1 RGTI has entirely
# different microstructure (spread in ticks, participant mix, tick-size regime)
# and training on it will actively hurt.
START = "2024-12-01"
END = "2026-08-26"

# Regular trading hours only by default. Extended-hours microstructure is a
# different animal: wider spreads, thinner book, different aggressor mix.
SESSION_START = "09:30"
SESSION_END = "16:00"
TZ = "America/New_York"

BAR_SECONDS = 60


# ----------------------------------------------------------------------------
# Aggressor classification
# ----------------------------------------------------------------------------
@dataclass
class ClassifyCfg:
    # Lee-Ready style quote lag. Modern electronic markets need ~0. Set to a
    # few milliseconds and re-run if your at-mid / tick-fallback fraction looks
    # pathological. This is a knob worth a sensitivity test, not a constant.
    quote_lag_ms: int = 0

    # Reject quotes that are crossed (bid >= ask) or absurdly wide before the
    # as-of join. High reject rate is a red flag -- see validate.py.
    max_spread_frac: float = 0.02      # 2% of mid
    drop_crossed: bool = True

    # Midpoint tolerance, in fraction of the spread, for calling a trade
    # "at mid" and falling back to the tick rule.
    mid_tol_frac: float = 0.10


# CTA/UTP sale conditions generally excluded from last-sale / aggressor logic:
# average-price, contingent, out-of-sequence, derivatively priced, and the
# official open/close prints. Odd lots are deliberately KEPT -- on these names
# odd-lot flow is a large share of the retail signal you're trying to measure.
# VERIFY this set against current CTA/UTP specs before trusting it.
EXCLUDE_CONDITIONS = {
    "B",  # average price trade
    "W",  # average price trade
    "V",  # contingent trade
    "P",  # prior reference price
    "R",  # seller
    "U",  # extended hours sold out of sequence
    "Z",  # sold out of sequence
    "4",  # derivatively priced
    "M",  # market center official close
    "Q",  # market center official open
    "O",  # opening prints
    "5",  # reopening prints
    "6",  # corrected consolidated close
    "7",  # qualified contingent trade
    "9",  # corrected last sale
    "L",  # sold last
    "H",  # price variation trade
}


# ----------------------------------------------------------------------------
# Event sampling
# ----------------------------------------------------------------------------
@dataclass
class EventCfg:
    # CUSUM filter: sample an event when cumulative signed return since the last
    # event exceeds h * rolling_sigma. This is what turns "every bar" into
    # "instances", which is the unit your question is actually about, and it
    # collapses label overlap dramatically.
    method: str = "cusum"              # "cusum" | "all"
    h_sigma: float = 2.0
    sigma_window: int = 100
    min_bars_between: int = 3


# ----------------------------------------------------------------------------
# Triple-barrier labeling
# ----------------------------------------------------------------------------
@dataclass
class LabelCfg:
    pt_atr: float = 1.0               # profit-taking barrier, in ATR units
    sl_atr: float = 0.75               # stop-loss barrier, in ATR units
    max_bars: int = 20                # vertical barrier
    atr_window: int = 14

    # When a single bar's high and low touch both barriers, true order is
    # unknown from bar data. "loss" is the conservative assumption and the only
    # honest default. "drop" removes the sample. "optimistic" will flatter your
    # backtest and lie to you.
    ambiguous: str = "loss"           # "loss" | "drop" | "optimistic"

    # Cost model, applied to realized barrier returns when computing expected
    # value. Half-spread each way plus fees. Adjust to your actual fills.
    cost_bps: float = 6.0


# ----------------------------------------------------------------------------
# HMM regime filter
# ----------------------------------------------------------------------------
@dataclass
class HMMCfg:
    n_states: int = 3
    # Your Pine setup runs stickiness 0.97. At that persistence you have a few
    # dozen genuinely independent regime episodes across the whole sample, not
    # thousands -- which inflates apparent sample size and is a live suspect for
    # non-repeatable results. Fit it freely here and inspect the learned
    # transition matrix instead of pinning it.
    min_self_transition: float = 0.0
    n_iter: int = 60
    seed: int = 7
    # CRITICAL: inference is forward-filtered (causal), never Viterbi-smoothed.
    # Smoothed states use future data and will produce a beautiful backtest that
    # dies live.


# ----------------------------------------------------------------------------
# Cross-validation
# ----------------------------------------------------------------------------
@dataclass
class CVCfg:
    n_folds: int = 6
    embargo_bars: int = 60            # gap after each test block
    expanding: bool = True            # expanding vs rolling train window
    min_train_events: int = 500


@dataclass
class Config:
    classify: ClassifyCfg = field(default_factory=ClassifyCfg)
    events: EventCfg = field(default_factory=EventCfg)
    labels: LabelCfg = field(default_factory=LabelCfg)
    hmm: HMMCfg = field(default_factory=HMMCfg)
    cv: CVCfg = field(default_factory=CVCfg)


CFG = Config()
