# trendstrat — complete findings

RGTI + IONQ/QBTS/QUBT · 173,549 bars/symbol · 2024-12-02 → 2026-09-11 · 445 sessions
Trade record: 319 live trades over 20 sessions, Aug 12 – Sep 11 2026

Every number here came from a run. Nothing is estimated or carried over from
another context. Where a result was later invalidated, both the original and
the correction are kept, because the pattern of how things broke is part of
the record.

---

## 1. What survived

### 1.1 The 15-minute lockout — the only result with a significance test

After a losing trade, re-entering within 15 minutes is where the money goes.

| gap after a loss | n | $/trade |
|---|---|---|
| under 5 min | 64 | **−10.35** |
| 5–15 min | 46 | +1.90 |
| **15–30 min** | 13 | **+7.28** |
| 30–60 min | 19 | +1.81 |
| over 60 min | 8 | +6.26 |

Baseline with no prior loss: **+9.33 bps**. After a loss: **−2.64 bps**.
The penalty is not for losing — it is for re-entering fast. Wait 15 minutes and
the penalty is gone.

Applying it: **319 trades → 209 kept, $5.92 → $13.44 per trade,
$94.43 → $140.45 per session.**

**Permutation test:** 5,000 random removals of 110 trades gave mean +3.70 bps,
95th percentile +6.48. The lockout gave +8.40. **p = 0.0024.** It selects bad
trades specifically rather than thinning the sample.

15 minutes and not 30: the 15–30 bucket (+7.28) beats 30–60 (+1.81), which
matches the observation that a long break needs a re-warmup period.

### 1.2 Holding time

| hold | n | $/trade | win |
|---|---|---|---|
| <1m | 69 | **+20.44** | 77% |
| 1–3m | 75 | +9.40 | 55% |
| 3–10m | 54 | +10.30 | 56% |
| 10–30m | 17 | +34.70 | 53% |
| **>30m** | 20 | **−56.70** | **30%** |

Twenty trades held past 30 minutes cost **−$815**, the difference between
$2,645 and $3,460 across the record.

### 1.3 Time of day — from the trade record, not theory

Regenerated at 319 trades / 20 sessions:

| window | $/trade | n |
|---|---|---|
| 09:30 | +7.1 | 58 |
| 10:00 | **+11.1** | 58 |
| 10:30 | −0.2 | 33 |
| **11:30** | **−23.8** | 28 |
| 12:30 | +13.6 | 16 |
| 13:00 | +15.7 | 22 |
| **14:00** | **−21.6** | 12 THIN |
| 14:30 | +40.8 | 7 THIN |
| 15:00 | +45.7 | 10 THIN |

**The correction that mattered:** the belief that the day is over after 10:30
is false. 10:30–13:00 is genuinely weak, and that weak patch made the whole
afternoon look dead. 13:00 onward is where sessions were recovered.

**A rule I got wrong and withdrew:** "no shorts before 10:00", built from five
of six largest losses being morning shorts. At half-hour granularity that
window is **+$391 on 37 shorts at a 70% win rate**. The rule would have cost
money. This is why the guard is regenerated from the ledger rather than
hand-tuned.

### 1.4 The classifier

97,024 triple-barrier events, 4 symbols, purged walk-forward with embargo.

| test | excess EV | AUC | folds + |
|---|---|---|---|
| in-symbol walk-forward | +6.50 bps | 0.610 | 6/6 |
| **cross-symbol** (cohort → RGTI) | **+6.72 bps** | 0.623 | t = 7.38 |
| shuffled null | −0.30 bps | 0.497 | 2/6 |

Modeled **$285–312/day** at 1000 shares.

**Barrier geometry was the single largest improvement in the project.** Swept
from a guessed 1.5/1.0/30 to a measured **1.0 ATR target / 0.75 ATR stop /
20 bars**: excess EV +1.8 → +6.5 bps, AUC 0.564 → 0.610, effective sample
79k → 92k. Same features, same data.

### 1.5 The distillation

Eight linear terms retain **92%** of the forest: +6.16 bps vs +6.72, AUC 0.617
vs 0.623, 6/6 folds.

| term | weight |
|---|---|
| px_ema20_slope | **−0.4147** |
| cdl_close_pos | **−0.3417** |
| vol_bb_pos | **−0.2408** |
| px_ema9_over_20 | +0.2041 |
| mac_hist | +0.1745 |
| mac_macd | +0.1271 |
| px_dist_ema100 | +0.1121 |
| px_ret3 | +0.0385 |

The three heaviest are all negative on extension. **At a 20-bar horizon this
stock reverts**, with short-term momentum partly offsetting.

Independently confirmed by the MTF breakdown: across all eight cells of the
5 × 15 × 1-minute table, price **below** EMA9 favored long (+0.029 to +0.053)
and **above** EMA9 favored short (+0.054 to +0.070). Same effect, ~0.10 ATR
swing, no exceptions.

### 1.6 Walk anatomy

2,633 walks at bb_touch 1.2, median 13 bars / 2.65 ATR.

**Inception bar** (sigma from baseline): gap_prev +1.08, body +1.00,
bb_pos +0.86, cpos +0.86, macd_hist_rising +0.81, d_ema9 +0.79,
delta_frac +0.55, range_z +0.47.

**During:** rsi 65.9, bb_pos 0.836, bb_walk_up 0.516, tsi +1.06σ.

**Departure:** tsi +1.41σ (peaks AT the end, not during — it is confirming,
not predicting), bb_pos retreats 0.836 → 0.601.

**The counter-intuitive result:** walks end when price **retreats into** the
band, not when it reaches the edge. Riding the band sustains the move.

**Survival by pullback from the running extreme** (38,335 in-walk bars):

| pullback | P(continue) | ATR left |
|---|---|---|
| <0.1 | 82.0% | 1.18 |
| 0.2–0.3 | 72.3% | 0.93 |
| 0.4–0.5 | 64.3% | 0.71 |
| 0.65–0.8 | 51.8% | 0.49 |
| 0.8–1.0 | 42.6% | 0.35 |
| >1.5 | 24.4% | 0.23 |

Up and down walks were within 2 points at every depth. That symmetry is the
reason to believe the curve.

**Age changes everything** — same 0.6 ATR pullback:

| bars in | P(continue) |
|---|---|
| 0–2 | 78.7% |
| 3–5 | 59.5% |
| 6–9 | 40.7% |
| 10–14 | 32.5% |

Early pullbacks are noise; late ones are the ending.

**Warning as take-profit** (warn-at 3, min-age 7): fires at bar 8 of a median
14-bar move, banks **+1.88 of 2.54 ATR (74%)**, leaves 0.61. Only 11% of
warnings are the actual last bar — it is a scale-out, never a reversal.

Warning placement matters enormously: at min-age 0 it captured 21% of the
move; at min-age 7, 74%. The signal was never wrong, it was firing during the
first bars when every walk looks hesitant.

### 1.7 Data quality

NBBO confirmed: RGTI median spread **1.014c**, p95 1.229c, zero one-sided
quotes, zero wide rejects, 390 bars/day with no gaps.

Measured slippage from fills: **0.06 cents ≈ 0.4 bps**. Spread-aware costing
came to 7.77 bps vs the flat 6.0 used throughout — so the backtests were
already honest, with no free money hiding in the cost assumption.

---

## 2. What failed

| tested | result |
|---|---|
| **Order flow / delta** | no-delta scored **higher**: +1.8 vs +1.6 bps, 6/6 vs 5/6 folds. Do not buy Databento MBO. |
| **HMM regime features** | never entered the top 15; dominated runtime |
| **Chart indicators as signals** | ~1 cent/share is invisible in real time — confirmed by watching it for an afternoon |
| **Inversion / "I'm 180° wrong"** | t = **−3.44** against reversal. Direction is right: +$1,885 as taken vs −$5,309 reversed. |
| **Band-touch entry** | 7,663 trades, **−$62/session**, 42% win |
| **Inception signature as a gate** | trades 17.2 → 10.4 per session, $/trade unchanged −3.60 → −3.70. No selection at all. |
| **Inception as a bar-0 predictor** | 8% precision against a 0.8% base rate; every condition 1.3x–2.4x lift |
| **Decision-tree setups** | best setup: +35 bps on 32 of your trades, **−4.32 bps on 19,982 events** |
| **Day-trend filter** | 4 pre-open signals, no separation. The 89%-positive version was lookahead. |
| **Multi-timeframe** | 5-min: **0/6 folds**, −0.024 ATR. 15-min: 0/6, −0.017. The naive result was lookahead. |
| **Cohort synchrony** | −0.070 / +0.010 / −0.040 / +0.020 — not monotone, noise |
| **Relative volume, prior-day position** | no monotone separation |
| **Stop-loss placement** | see below — the important negative |

### 2.1 Stops do not work on this instrument

MAE/MFE over 82,324 samples:

| | MAE p50 | MAE p75 | MAE p90 |
|---|---|---|---|
| winners | 1.20 | 2.08 | 3.23 |
| losers | 1.19 | 2.67 | 4.09 |

**Winners and losers draw down identically at the median.** A stop cannot tell
them apart. At a 0.30 ATR stop you cut 87% of winners to save 67% of losers;
the rates do not cross until 1.50 ATR.

This explains why every fixed stop tested made results worse. **Time-based
exits work on RGTI; price-based stops do not.**

### 2.2 Round numbers — small but monotone

|distance to .00/.50 | \|ATR\| fwd |
|---|---|
| at | 1.860 |
| near | 1.938 |
| mid | 1.959 |
| far | 2.142 |

Price moves less near round numbers. Clean ordering, small effect.

---

## 3. Errors made and caught

Recorded because the pattern repeated and the checks that caught it were cheap.

| error | how it was caught | cost |
|---|---|---|
| Barriers guessed at 1.5/1.0/30 | sweep | understated the edge 3.6x |
| "No shorts before 10:00" from 6 outliers | half-hour regeneration | rule was backwards, +$391 window |
| Day-trend classified on minutes 0–90 while trading minutes 0–96 | asked what the entry floor was | 89% win rate was knowing the answer |
| Claimed the EMA9 state gate was "the missing piece" | 5-line check | 100% of band touches already satisfy it — a no-op |
| MTF resample-and-ffill | timestamp inspection | entire effect was 4 minutes of future |
| Optimized capture-% in the warning sweep | totalled walks × capture | best-by-column was worst by total |
| Reported synthetic `gap_prev` at 50x lift | real data run | actual lift 2.02x |

Common thread: **assert first, verify after.** Confidence tracked how good the
story was rather than how good the evidence was. Every one of these was
catchable before speaking, usually with a query taking seconds.

---

## 4. What to do

**Now**

1. **15-minute lockout after any loss.** p = 0.0024, +49%/session. Build it as
   a timer that disables the buttons — not a rule to remember at the worst
   moment. Log overrides; they are the control group.
2. **Hard 20-minute exit.** −$815 across 20 trades.
3. **Stop trading 11:30–12:00.** −$23.8/trade over 28 trades.
4. **Do not write off the afternoon.** 13:00+ is where sessions recover.

**Indicators worth keeping**

- `SessionGuard` (auto-generated) — your own dollars by half hour, regenerate
  every 2–3 weeks from `ledgers/`
- `ExitValue` — dollars expected remaining, from the survival curve
- `EntryEdge` — the distilled 8 terms, as confirmation not trigger

**Open**

- Shadow mode has never run a full live session. 30+ sessions needed.
- 40 blind tradeTutor replays selected and not yet run; at 60 sessions the
  lockout, urgency tagging, and setups all get real power.
- Probes never run: bounce-to-walk transition, walk-length prediction, what
  follows a walk.

**The gap**

Record is $94/session over 20 sessions. Lockout takes it to $140. Target is
$350. Nothing tested closes the remaining $210, and the entry side is closed —
every entry signal tested failed. What remains is execution discipline on the
entries you already make, plus more sessions.
