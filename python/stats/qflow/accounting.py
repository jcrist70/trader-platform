"""
One authoritative implementation of positions, costs and exits.

PRIORITY 2 -- the three defects
-------------------------------
1. COSTS CREDITED TO SHORTS. evaluate() built short P&L as `-ret[short_m]`
   where `ret` already had cost_bps subtracted. Negating a NET return flips the
   sign of the cost, so every short was credited the cost instead of charged
   it. A 6 bps assumption became a 12 bps swing between the sides.

2. AMBIGUOUS BARS RESOLVED ASYMMETRICALLY. When one bar touches both barriers
   the label was set to -1 ("conservative"). Read as a directional label that
   is a long loss AND a short win from the same bar. The conservative
   assumption must be applied to the POSITION, not to the label.

3. SHARED BARRIERS, DIFFERENT GEOMETRY. pt_atr and sl_atr were applied as
   upper/lower rather than target/stop. A long got +1.0/-0.75 while a short got
   the mirror of the same lines, i.e. +0.75/-1.0. Different reward-to-risk on
   the two sides, so a side comparison measured the geometry, not the edge.

WHAT THIS MODULE DOES
---------------------
Directional labels stay in qflow.labels for research. Anything claiming to be
a trading result goes through simulate_position(), which takes an explicit
side, entry, stop, target and exit policy, and returns gross and cost
separately so neither can be silently folded into the other.

Costs are charged ONCE, to the position, in the direction that always reduces
P&L. Ambiguity resolves against the position on both sides. Target and stop are
defined relative to the side, so a long and a short of the same geometry have
identical reward-to-risk.
"""
from __future__ import annotations

from dataclasses import dataclass, asdict

import numpy as np
import pandas as pd


@dataclass(frozen=True)
class CostModel:
    """
    Costs applied once per round trip, always against the position.

    half_spread_ticks   crossing cost each way, in ticks
    tick                instrument tick size
    slippage_bps        measured, not assumed
    fee_per_share       commission
    """
    half_spread_ticks: float = 0.5
    tick: float = 0.01
    slippage_bps: float = 0.4
    fee_per_share: float = 0.0

    def round_trip_bps(self, price: float) -> float:
        if price <= 0:
            return 0.0
        spread = 2.0 * self.half_spread_ticks * self.tick / price * 1e4
        fees = 2.0 * self.fee_per_share / price * 1e4
        return spread + self.slippage_bps + fees


@dataclass(frozen=True)
class ExitPolicy:
    """
    Target and stop are expressed relative to the SIDE, so both sides get the
    same reward-to-risk. Under the old shared-barrier scheme they did not.
    """
    target_atr: float = 1.0
    stop_atr: float = 0.75
    max_bars: int = 20
    flat_at_session_end: bool = True
    ambiguous: str = "stop"        # "stop" | "drop"  -- never "target"


@dataclass
class Trade:
    side: int                      # +1 long, -1 short
    entry_time: pd.Timestamp
    exit_time: pd.Timestamp
    entry_px: float
    exit_px: float
    bars: int
    reason: str                    # target | stop | ambiguous | timeout | eod
    gross_bps: float               # before any cost
    cost_bps: float                # always positive
    net_bps: float                 # gross - cost, for BOTH sides
    atr_at_entry: float
    ambiguous: bool

    def to_dict(self):
        d = asdict(self)
        d["entry_time"] = str(self.entry_time)
        d["exit_time"] = str(self.exit_time)
        return d


# ----------------------------------------------------------------------------
def simulate_position(bars: pd.DataFrame, i: int, side: int,
                      atr: float, policy: ExitPolicy, costs: CostModel,
                      session_key=None) -> Trade | None:
    """
    Simulate ONE position with an explicit side.

    bars         OHLC frame, tz-aware index
    i            entry bar (fills at its close)
    side         +1 long, -1 short
    atr          ATR at entry, in price units
    session_key  array marking session membership; the position is flattened
                 when it changes, if policy.flat_at_session_end
    """
    if side not in (1, -1):
        raise ValueError("side must be +1 or -1")
    n = len(bars)
    if i >= n - 1 or not np.isfinite(atr) or atr <= 0:
        return None

    close = bars["close"].to_numpy()
    high = bars["high"].to_numpy()
    low = bars["low"].to_numpy()
    idx = bars.index
    if session_key is None:
        session_key = idx.normalize().to_numpy()

    entry = close[i]
    # side-relative: a long and a short of the same geometry get the same R:R
    target = entry + side * policy.target_atr * atr
    stop = entry - side * policy.stop_atr * atr

    end = min(i + policy.max_bars, n - 1)
    exit_i, exit_px, reason, ambiguous = end, close[end], "timeout", False

    for j in range(i + 1, end + 1):
        if policy.flat_at_session_end and session_key[j] != session_key[i]:
            exit_i, exit_px, reason = j - 1, close[j - 1], "eod"
            break
        hit_t = (high[j] >= target) if side > 0 else (low[j] <= target)
        hit_s = (low[j] <= stop) if side > 0 else (high[j] >= stop)
        if hit_t and hit_s:
            # intrabar order is unknowable. Resolve AGAINST the position, on
            # both sides -- that is what makes it symmetric.
            ambiguous = True
            if policy.ambiguous == "drop":
                return None
            exit_i, exit_px, reason = j, stop, "ambiguous"
            break
        if hit_t:
            exit_i, exit_px, reason = j, target, "target"
            break
        if hit_s:
            exit_i, exit_px, reason = j, stop, "stop"
            break

    gross = (exit_px - entry) / entry * side * 1e4      # signed by side
    cost = costs.round_trip_bps(entry)                  # always positive
    return Trade(side=side, entry_time=idx[i], exit_time=idx[exit_i],
                 entry_px=float(entry), exit_px=float(exit_px),
                 bars=exit_i - i, reason=reason,
                 gross_bps=float(gross), cost_bps=float(cost),
                 net_bps=float(gross - cost), atr_at_entry=float(atr),
                 ambiguous=ambiguous)


def simulate_policy(bars, signals, atr, policy: ExitPolicy, costs: CostModel,
                    one_at_a_time=True, session_key=None):
    """
    Run a position policy over a signal series.

    signals   +1 / -1 / 0 per bar
    one_at_a_time   block new entries while a position is open. Required for
                    any claim about tradeable returns -- overlapping events are
                    not a portfolio you could hold.

    Returns a DataFrame of Trades plus the count of signals skipped, which is
    the difference between an event study and a trading result.
    """
    sig = np.asarray(signals)
    a = np.asarray(atr)
    trades, skipped = [], 0
    i, busy_until = 0, -1
    while i < len(bars) - 1:
        s = sig[i]
        if s == 0:
            i += 1
            continue
        if one_at_a_time and i <= busy_until:
            skipped += 1
            i += 1
            continue
        t = simulate_position(bars, i, int(np.sign(s)), a[i], policy, costs,
                              session_key)
        if t is None:
            i += 1
            continue
        trades.append(t)
        busy_until = i + t.bars
        i = (busy_until + 1) if one_at_a_time else (i + 1)
    df = pd.DataFrame([t.to_dict() for t in trades])
    return df, skipped


# ----------------------------------------------------------------------------
def summarise(trades: pd.DataFrame, sessions: int, shares: int = 1000,
              price: float | None = None) -> dict:
    """Trading summary. Gross and cost stay separate throughout."""
    if trades.empty:
        return {"trades": 0}
    px = price if price else float(trades["entry_px"].median())
    usd = trades["net_bps"] / 1e4 * shares * px
    return {
        "trades": len(trades),
        "per_session": len(trades) / max(sessions, 1),
        "gross_bps": float(trades["gross_bps"].mean()),
        "cost_bps": float(trades["cost_bps"].mean()),
        "net_bps": float(trades["net_bps"].mean()),
        "net_bps_median": float(trades["net_bps"].median()),
        "win": float((trades["net_bps"] > 0).mean()),
        "usd_per_trade": float(usd.mean()),
        "usd_per_session": float(usd.sum() / max(sessions, 1)),
        "median_bars": float(trades["bars"].median()),
        "ambiguous_frac": float(trades["ambiguous"].mean()),
        "by_reason": trades["reason"].value_counts(normalize=True).to_dict(),
    }


def side_symmetry_check(trades: pd.DataFrame) -> str:
    """
    Verify the two sides were charged the same way.

    Under the old code shorts were credited costs, so mean cost differed by
    side. This makes that visible instead of assumed.
    """
    if trades.empty or trades["side"].nunique() < 2:
        return "only one side present"
    g = trades.groupby("side").agg(
        n=("net_bps", "size"), gross=("gross_bps", "mean"),
        cost=("cost_bps", "mean"), net=("net_bps", "mean"))
    spread = g["cost"].max() - g["cost"].min()
    ok = spread < 0.01
    lines = [f"  {'side':>5}{'n':>8}{'gross':>10}{'cost':>9}{'net':>10}"]
    for s, r in g.iterrows():
        nm = "long" if s > 0 else "short"
        lines.append(f"  {nm:>5}{int(r['n']):>8}{r['gross']:>10.2f}"
                     f"{r['cost']:>9.2f}{r['net']:>10.2f}")
    lines.append(f"\n  cost difference between sides: {spread:.4f} bps "
                 f"-- {'OK' if ok else 'ASYMMETRIC, costs are not being '
                                       'charged the same way'}")
    return "\n".join(lines)
