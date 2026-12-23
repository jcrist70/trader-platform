# trendstrat3 → trendstrat4

Seven priorities, implemented in the order given. Verification output for each
is reproducible with the commands shown.

---

## 1. Chronological validation — `qflow/cv.py`

**Was:** `PurgedWalkForward` took events on both sides of the test block:

```python
cand = np.concatenate([np.arange(0, lo), np.arange(hi, n)])
```

A fold testing March trained on April–August. Purging removes labels
*overlapping* the test window; an event starting in June has no overlap with
March and was kept.

**Now:** `ChronologicalPurged`. Training requires the label to **resolve**
(`t1`) strictly before the test boundary — not merely to start before it. An
event opened before the boundary whose outcome is only known afterwards is
still future information.

```
 fold  n_train  n_test       train_ends       test_start  embargoed  future_excluded
    1     1184    1200 2025-01-05 01:59 2025-01-05 02:30          6             3594
    2     2384    1200 2025-01-07 13:59 2025-01-07 14:30          6             2394
    3     3584    1200 2025-01-10 01:59 2025-01-10 02:30          6             1194
    4     4784    1200 2025-01-12 13:59 2025-01-12 14:30          6                0

chronological constraint excluded 7,182 future events the previous splitter
included; embargo dropped 24 unresolved events
```

`fit_transform_guard(fit_idx, apply_idx, t0, t1)` **raises** if anything fitted
on the training indices could have seen the test span. Call it before fitting
scalers, feature selection or models.

**CUSUM warmup:** `sigma.bfill().fillna(r.std())` pulled future volatility
backwards and used the whole-sample standard deviation. Removed — warmup bars
are now simply not eligible to be events.

**Consequence:** every walk-forward number produced before this fix is void.
The standalone rule screener bypassed the old splitter and is unaffected.

---

## 2. Costs and exits — `qflow/accounting.py`

Three defects, all verified fixed.

**Costs credited to shorts.** `evaluate()` built short P&L as `-ret[short_m]`
where `ret` already had `cost_bps` subtracted. Negating a **net** return flips
the cost sign.

```
   side       n     gross     cost       net
  short      27     -3.39     6.50     -9.89
   long      28      3.17     6.51     -3.34
  cost difference between sides: 0.0028 bps -- OK
```

**Ambiguous bars asymmetric.** A bar touching both barriers set the label to
−1, which reads as a long loss *and* a short win from the same bar. The
conservative assumption now applies to the **position**:

```
  long   reason=ambiguous  net=-44.3 bps
  short  reason=ambiguous  net=-44.3 bps
```

**Shared barriers, different geometry.** `pt_atr`/`sl_atr` were applied as
upper/lower lines, so a long got +1.0/−0.75 and a short got +0.75/−1.0.
Now side-relative:

```
  long   target +50.2 bps   stop -37.7 bps   R:R 1.333
  short  target +50.2 bps   stop -37.7 bps   R:R 1.333
```

**Separation of concerns:** directional labels stay in `qflow/labels.py` for
research and **no longer carry costs**. Anything claiming a trading result goes
through `simulate_position()` with explicit side, entry, stop, target and exit
policy. `gross_bps` and `cost_bps` are stored separately so current
configuration cannot silently redefine what cached data means.

---

## 3. One decision engine — `qflow/decide.py`

**Was:** labelling entered at an event candle's close, which is not the
decision being made; and the backtest loop and shadow mode had separate entry
logic that could diverge invisibly.

**Now:** `DecisionEngine` consumes `MarketUpdate` and `ExecutionEvent` and
returns `WAIT | ENTER_LONG | ENTER_SHORT | HOLD | FLATTEN` with one reason and
the relevant level.

- State is explicit: setup, position, pending orders, invalidation.
- **Position changes only on fills.** Repeated indicator updates cannot create
  repeated entries.
- Developing bars are distinguished from confirmed ones.

```
repeat signal while order working -> WAIT | order working
after fill, same signal           -> HOLD | position 1000
```

Replay and live call the same object, so they cannot diverge.

**Historical verification:** feed recorded trade prints through the engine.
Pine's developing values change before confirmation and `calc_on_every_tick`
does not preserve tick sequence across a reload, so a Pine strategy cannot
serve as the reference.

---

## 4. Rule selection — `qflow/screen.py`

**Was:** the sweep projected mean event return × events-per-session into
dollars per session. Events overlap; that is not a position anyone could hold.
The coverage-adjusted objective rewarded taking fewer losing events — the LONG
result had *fewer* events and *worse* average return yet still ranked. And
`evaluate(..., train_y=y[te])` derived the benchmark side from **test** labels.

**Now:** every candidate is `base_signal AND condition`, run through the
one-position-at-a-time policy, reporting:

- net result from the actual policy
- **improvement per entry**, separate from exposure change
- session consistency and opportunity count
- explicit ACCEPT / REJECT

A rule that cuts exposure without improving survivors is rejected by name:
`"cuts exposure without improving survivors"`. The benchmark side comes from
**training** labels only.

`holdout_note()` marks the July 30 – August 26 window as inspected. Further
selection needs a fresh period.

---

## 5. Frozen artifacts — `qflow/frozen.py`

**Was:** `distill.py` fitted per fold then averaged coefficients and scalers,
producing a model that had never been evaluated. It treated "not up" as short
despite neutral labels. Its exported Pine used logit bands while evaluation
used a 0.60 probability threshold.

**Now:** fit once, evaluate *that* object, export *that* object.

- `FrozenModel` carries features, **feature order**, scaler, coefficients,
  class meanings and threshold.
- Multinomial, so neutral stays its own class.
- `emit_pine()` writes probability-space logic with the same threshold that was
  evaluated, and refuses to export a feature it has no Pine expression for.
- `pine_parity()` compares Python and Pine on identical timestamped inputs and
  reports failure rather than assuming agreement.

---

## 6. Indicator coverage — `qflow/registry.py`

**Was:** the seven-filter screen covered EMA, MACD, Bollinger and VWAP. The
purple/Edge states and DualVol behaviour were never computed, so "the chart
features do not separate" overstated its scope.

**Now:** a registry entry per chart element with `chart_name`, `feature`,
`settings`, `available_at`, `derives_from`, `status`, `evidence`.

```
12/17 chart elements tested, 5 never implemented
  - Purple / Edge states
  - DualVol LR / aggregation modes
  - BB Fade / ATVC SC6
  - HM/SS, GS/FF next-bar signals
  - Intrabar struggle / tick sequence
```

`independent_count()` collapses correlated confirmations:

```
6 features reduce to 3 independent observations
  price_position  3: px_dist_ema9, vol_bb_pos, cdl_close_pos
  trend_slope     2: px_ema20_slope, mac_macd
  flow            1: flow_delta_frac
```

---

## 7. Contracts — `qflow/session.py`, `qflow/manifest.py`

**Session.** Fixed UTC offsets (`- 13*60 - 30`) assumed 09:30 ET is always
13:30 UTC. That is EST only.

```
2025-01-15  09:30 ET = 14:30 UTC  session_minutes = 0
2025-07-15  09:30 ET = 13:30 UTC  session_minutes = 0
```

Under the old code the January bar returned **60**. Roughly a third of the
sample — every EST month — had time features an hour out. Half days are handled
explicitly (`2025-11-28` → 210 minutes, not 390), and label boundaries use
`session_id()` rather than calendar dates.

**Manifests.** Every dataset, model and report carries data range, session
definition, feature fingerprint (a hash of `features.py`/`labels.py`/
`session.py`), label policy, cost assumptions and config identity.
`require()` **raises** on mismatch:

```
MANIFEST MISMATCH for data/dataset_RGTI.parquet:
  label_policy
    artifact: {'pt_atr': 1.5, 'sl_atr': 1.0, 'max_bars': 30}
    expected: {'pt_atr': 1.0, 'sl_atr': 0.75, 'max_bars': 20}
```

**Exit status.** `validate.py` now exits 2 on failure, so `&&` chains stop.

---

## What to re-run

Everything downstream of the splitter. In order:

```bash
python -m qflow.registry                       # coverage, no data needed
python -m qflow.validate                       # now exits non-zero on failure
python -m qflow.build                          # stamps a manifest
python -m qflow.train --symbols RGTI           # chronological folds
```

The previously reported **+6.5 bps in-symbol** and **+6.72 bps cross-symbol**
came from the old splitter and should be discarded until reproduced under
`ChronologicalPurged`. Expect them to fall: training on the future is the
single most flattering error available, and both numbers had it.

The lockout result (p = 0.0024) is unaffected — it is a permutation test on the
trade record and never used the splitter.
