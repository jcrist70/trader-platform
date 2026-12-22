"""
Rule screening on executable trade results, not projected event returns.

PRIORITY 4 -- what was wrong
----------------------------
1. EVENTS PROJECTED AS TRADES. The sweep multiplied mean event return by
   events-per-session and called it dollars per session. Events overlap, so
   that sum is not a position you could have held. A rule firing 30 times a
   session on overlapping windows is not 30 trades.

2. COVERAGE-ADJUSTED OBJECTIVE REWARDED TIMIDITY. Ranking on total captured
   favoured rules that simply took fewer losing events. The LONG screen showed
   it: fewer events AND worse average return, yet it ranked. The acceptance
   gate rejected it, but it should never have ranked in the first place.

3. TEST LABELS USED AS THE BENCHMARK. evaluate(..., train_y=y[te]) derived the
   base-rate side from the TEST labels. The benchmark that excess EV is
   measured against therefore knew the answer.

WHAT THIS DOES
--------------
Each candidate condition is compared against THE SAME base setup, using:

    net result from an actual one-position-at-a-time policy
    improvement per entry, reported separately from reduced exposure
    consistency across sessions
    opportunity count
    an explicit ACCEPT or REJECT

The benchmark side comes from TRAINING labels only. Reduced exposure is never
counted as improvement: a rule that removes trades without improving the
survivors is reported as such and rejected.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pandas as pd

from .accounting import CostModel, ExitPolicy, simulate_policy, summarise


@dataclass
class ScreenResult:
    name: str
    n_trades: int
    n_base: int
    net_bps: float
    base_net_bps: float
    delta_per_trade: float
    exposure_change: float
    sessions_positive: float
    base_sessions_positive: float
    usd_session: float
    base_usd_session: float
    accepted: bool
    reason: str


def _session_stats(trades, session_of):
    if trades.empty:
        return 0.0, pd.Series(dtype=float)
    s = pd.Series(session_of(pd.DatetimeIndex(trades["entry_time"])))
    g = trades.groupby(s.values)["net_bps"].sum()
    return float((g > 0).mean()), g


def screen(bars, base_signal, candidates, atr, session_of, sessions,
           policy: ExitPolicy, costs: CostModel, shares=1000,
           min_trades=60, min_delta_bps=1.0, min_consistency=0.05):
    """
    bars          OHLC
    base_signal   +1/-1/0 array: the setup every candidate is compared against
    candidates    {name: boolean mask} -- each is an ADDITIONAL condition
    session_of    callable mapping timestamps to session ids

    Every candidate is evaluated as base_signal AND condition, so the
    comparison isolates what the condition adds.
    """
    base_tr, base_skip = simulate_policy(bars, base_signal, atr, policy, costs)
    if base_tr.empty:
        raise SystemExit("base setup produced no trades")
    base_sum = summarise(base_tr, sessions, shares)
    base_pos, _ = _session_stats(base_tr, session_of)

    print("=" * 78)
    print("BASE SETUP")
    print("=" * 78)
    print(f"  {base_sum['trades']:,} trades "
          f"({base_sum['per_session']:.1f}/session), "
          f"{base_skip:,} signals skipped while in position")
    print(f"  gross {base_sum['gross_bps']:+.2f}  cost {base_sum['cost_bps']:.2f}"
          f"  net {base_sum['net_bps']:+.2f} bps")
    print(f"  ${base_sum['usd_per_trade']:+.2f}/trade  "
          f"${base_sum['usd_per_session']:+.2f}/session  "
          f"win {base_sum['win']:.1%}  sessions positive {base_pos:.1%}")

    print("\n" + "=" * 78)
    print("CANDIDATE CONDITIONS -- each ADDED to the same base setup")
    print("=" * 78)
    print(f"\n  {'condition':<26}{'trades':>8}{'net bps':>10}{'delta':>9}"
          f"{'exposure':>10}{'sess+':>8}{'$/sess':>10}  verdict")

    out = []
    for name, mask in candidates.items():
        sig = np.where(np.asarray(mask), base_signal, 0)
        tr, _ = simulate_policy(bars, sig, atr, policy, costs)
        if len(tr) < min_trades:
            out.append(ScreenResult(name, len(tr), len(base_tr), np.nan,
                                    base_sum["net_bps"], np.nan, np.nan,
                                    np.nan, base_pos, np.nan,
                                    base_sum["usd_per_session"], False,
                                    f"only {len(tr)} trades"))
            print(f"  {name:<26}{len(tr):>8}{'':>10}{'':>9}{'':>10}{'':>8}"
                  f"{'':>10}  REJECT too few")
            continue
        sm = summarise(tr, sessions, shares)
        pos, _ = _session_stats(tr, session_of)
        delta = sm["net_bps"] - base_sum["net_bps"]
        exposure = len(tr) / len(base_tr) - 1.0

        # A rule must improve the SURVIVORS. Removing trades is not an
        # improvement, and that is exactly what the old objective rewarded.
        improves = delta >= min_delta_bps
        consistent = (pos - base_pos) >= -min_consistency
        enough = len(tr) >= min_trades
        ok = improves and consistent and enough
        if not improves and exposure < -0.2:
            why = "cuts exposure without improving survivors"
        elif not improves:
            why = f"delta {delta:+.2f} below {min_delta_bps}"
        elif not consistent:
            why = "session consistency drops"
        else:
            why = "improves per-trade result"

        out.append(ScreenResult(name, len(tr), len(base_tr), sm["net_bps"],
                                base_sum["net_bps"], delta, exposure, pos,
                                base_pos, sm["usd_per_session"],
                                base_sum["usd_per_session"], ok, why))
        print(f"  {name:<26}{len(tr):>8}{sm['net_bps']:>10.2f}"
              f"{delta:>+9.2f}{exposure:>+10.1%}{pos:>8.1%}"
              f"{sm['usd_per_session']:>10.2f}  "
              f"{'ACCEPT' if ok else 'REJECT'} {why}")

    acc = [r for r in out if r.accepted]
    print(f"\n  {len(acc)} of {len(out)} accepted")
    print("\n  'delta' is improvement PER TRADE against the same base setup.")
    print("  'exposure' is the change in trade count, reported separately so")
    print("  fewer-and-worse can never read as an improvement.")
    return pd.DataFrame([vars(r) for r in out])


def holdout_note(test_start, test_end):
    return (f"\n  The window {test_start} to {test_end} has now been "
            f"inspected.\n  Any further selection needs a fresh, untouched "
            f"period -- once a\n  window has been looked at, results from it "
            f"are no longer out of sample.")
