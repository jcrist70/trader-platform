# trendstrat — review of the tick-transition work: what is missing

Session of 2026-09-16. Covers the work from `transition.py` onward (bars mode,
ticks mode, `transition_diag`, `transition_diag2`, `transition2 open/grid`).
Results referred to are recorded in CLAIMS.md §3.4–3.8; errors in CLAIMS.md §2.

Status tags follow CLAIMS.md: **VERIFIED** (executed code, output, or file
contents), **INFERRED**, **UNVERIFIED**.

---

## 1. Measurement validity

### 1.1 No quote stream

The mid is only observed at prints: `pull_day --keep-raw` stores each trade
with the NBBO mid attached at trade time (VERIFIED, `intrabar.py` `pull_day`).
Quote changes with no print are invisible.

- The strongest feature (last print vs its quote) depends on it.
- Every target depends on it.
- `transition_diag2` showed the effect is not concentrated in prints outside
  their quote or in old prints. That is evidence against two specific
  staleness mechanisms, not a test of the measurement.

All 39 sessions had quotes fetched during the pull (counts in the pull log,
146,168–832,859 per session) and none were cached.

**Status:** every tick result is provisional until targets use quote-stream mids.

### 1.2 No latency

Every feature assumes a print strictly before the decision time is known at
that time. Not modelled:

- data feed delay;
- Alpaca delivery;
- order round-trip.

The effect is strongest at 5 s, where latency costs most.

**Missing:** rerun with every feature delayed by 250 ms, 500 ms, 1 s and 2 s,
and report the decay.

### 1.3 No venue split

64.7% of last prints sit inside the spread (VERIFIED, diag2 §A). That
suggests off-exchange or midpoint executions.

`--keep-raw` keeps only `price, size, side, signed_size, mid, spread`
(VERIFIED, `pull_day`); the `exchange` field is dropped. The last-print effect
may be mostly one venue type, which changes what it means.

### 1.4 Classification quality not checked

Signed-volume imbalance depends on aggressor classification. `classify()`
records `tick_frac` and `tick_frac_vol`, the share of trades and volume
resolved by tick rule rather than quote rule (VERIFIED, `pull.py`). Those are
written to `data/intrabar_pull_log.csv` and have never been read.

### 1.5 The target is discrete

At a one-tick spread the mid moves in 0.5 c steps. The 5 s target is zero in
about 60% of decision points (VERIFIED: nonzero share 0.390–0.462 across
runs).

IC and means hide the quantity that matters for a trade: the probability of
a move of at least one tick up, and at least one tick down, conditional on the
state.

---

## 2. Statistical design

### 2.1 Forking paths, no confirmation — the most important statistical gap

Chosen after seeing earlier results:

- diag2's buckets;
- the four "key" features in the by-second breakdown;
- the offsets (−30, −15, −5, 0 s) and the N values (5…45 s);
- which follow-up tests to run at all.

Benjamini-Hochberg was applied within each run, never across the programme.

Approximate count of tests (INFERRED from each run's shape):

| run | tests |
|---|---|
| bars IC (3 horizons × raw 160 + resid 148) | 924 |
| bars deciles | 134 |
| ticks (16 cells × 41) | 656 |
| transition2 open (6 N × 3 targets × 18) | 324 |
| transition2 grid (4 × 41) + by-second (96) | 260 |
| **total, excluding diag2's bootstrap rows** | **≈ 2,300** |

(An earlier in-chat estimate of "roughly 1,500" was too low.)

Nothing has been confirmed on data that was not used to generate the
hypotheses.

**Missing:** a written pre-registration (exact features, signs, horizons,
thresholds, pass/fail criteria), then ONE run on a period of raw prints
never examined.

### 2.2 One regime, one symbol

Every tick finding rests on 39 consecutive RGTI sessions,
2026-07-20 → 2026-09-11. The bars test used 445 sessions.

Not checked:

- other periods;
- different price levels;
- volatility regimes;
- other symbols.

### 2.3 No power analysis

Detectable effect sizes were only stated loosely (confidence intervals of
about ±0.013 IC in the open test). The paired out-of-sample tests had 20
sessions (open, ticks) or 33 (grid). "No increment" results from 20 sessions
are close to uninformative.

**Missing:** minimum detectable effect for each test at its sample size,
reported next to each negative result.

### 2.4 No conditioning

Nothing was split by:

- spread state (1 tick vs wider);
- trade rate;
- time of day (open, midday, close);
- volatility;
- position inside a larger move or trend.

A print at the ask is a different event at a 1 c spread than at 3 c.

### 2.5 Engine limitations not quantified

| limitation | effect | missing |
|---|---|---|
| NaN imputed as 0 after ranking | biases IC toward 0 for features with many NaNs | per-feature NaN share in every report |
| residualisation is linear and in-sample | "increment" tests only find linear increments | a non-linear increment test (out-of-sample model difference is the partial substitute) |
| untestable (constant/empty) columns set to NaN | correct, but which ones was never reported; warnings were filtered out | list them in each report |

### 2.6 Synthetic nulls are unrealistic

The calibration data had:

- uniform trade arrivals;
- a constant spread;
- no volatility clustering.

The day-permutation null on real data partly covers this. Detection power on
real data was never checked, for example by planting a known effect of known
size into real sessions and confirming the tests find it.

---

## 3. Link to trading — the actual question

### 3.1 No execution model

Measured out-of-sample moves: about ±0.1–0.15 c in the extreme deciles at
5–15 s, against a median spread of 1.02 c (VERIFIED, CLAIMS.md §3.8). No test
of whether any order type captures them.

**Aggressive:** pays about half a spread per side (INFERRED from the median
spread).

**Passive:**

- queue position;
- probability of a fill;
- adverse selection: a resting bid fills mostly when price is falling.

The trader's order types for fast trades are unknown. Asked, never resolved.

### 3.2 The trader's own record not tested against tick states

The premise is that a trader's decisions correlate with what follows. The
direct test uses the 319 recorded trades. Questions:

- Do his entries coincide with the tick states identified here?
- Does P&L per trade vary with those states at entry, and at exit?
- Did the profitable sub-minute trades (+$20.44 mean, 77% win, n = 69, from
  the handoff, not re-verified) follow them?

Ledger timestamps allow this. Known defect: partial fills are not
timestamped.

### 3.3 Features chosen by the analyst, not the trader

tradeTutor shows 60 intra-ticks per bar at 5× replay. The windows, offsets and
features were chosen without asking what he actually watches. The tests
describe the tape as defined here, not as he reads it.

**Missing:** his description of the states he acts on, turned into features,
and tested.

### 3.4 Two results never reconciled

- The label pipeline: about +6 bps gross excess, almost all short-side event
  selection (CLAIMS.md §3.3).
- The tick tests: last-print position and short-horizon reversal (§3.6–3.8).

Whether the first is partly the second was never examined.

---

## 4. Reproducibility and record-keeping

### 4.1 Results not tied to code

No code hash, library versions or data manifest are written alongside the
`transition*` CSVs. `manifest.py` exists for exactly this and was not used.

### 4.2 Summaries transcribed by hand

CLAIMS.md numbers were transcribed from pasted output. Four errors were found
on re-check (two significance counts, a mean bound, a CI count).

**Missing:** a script that generates every summary table from the CSVs.

### 4.3 Validation not repeatable

The synthetic tests are loose scripts writing to `/tmp`
(`tests/transition_*.py`), not a test suite rerun on every code change.

### 4.4 Carried-over items still open

- `amb_worst_v1` (side-aware ambiguous-bar scoring): delivered, not run.
- Touch-as-fill at barrier prices: optimism not measured.
- RGTI price level by fold, and per-fold cost in bps: not measured.
- Partial fills not timestamped in the ledger.
- Trader's order types: unknown.

---

## 5. Priority order

| # | item | why this position |
|---|---|---|
| 1 | Cache the quote stream and keep `exchange` in the raw prints | every tick result depends on it (§1.1, §1.3) |
| 2 | Pre-register, then test once on an unexamined period (e.g. 60 sessions from 2025) | the only defence against forking paths (§2.1, §2.2) |
| 3 | Latency decay plus fill model (aggressive and passive) | decides whether any of it is tradeable (§1.2, §3.1) |
| 4 | Test the trader's ledger against these tick states | the direct test of his premise (§3.2, §3.3) |
| 5 | Conditioning, venue split, cross-symbol | mechanism and generality (§1.3, §2.4, §2.2) |
| 6 | Code-hash manifests, CSV-generated summaries, automated tests | stops the error pattern in CLAIMS.md §2 (§4) |

Items 1 and 2 can share one pull: an unexamined period, with quotes and
`exchange` cached, analysed only after the pre-registration is written.

Item 3 is blocked on one answer from the trader: for fast trades, market
orders, marketable limits, or resting limits?
