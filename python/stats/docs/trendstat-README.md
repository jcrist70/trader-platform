# qflow

A research harness for the question you're actually asking: **given the state at
this bar, is the forward distribution asymmetric enough to act on?**

Built for Alpaca SIP (Algo Trader Plus). No second vendor required.

---

## Install

```bash
pip install alpaca-py pandas numpy scikit-learn pyarrow
export APCA_API_KEY_ID=...
export APCA_API_SECRET_KEY=...
```

## Run order

```bash
python -m qflow.pull        # SIP trades+quotes -> classified order-flow bars
python -m qflow.validate    # STOP HERE if this flags anything
python -m qflow.build       # events -> features -> triple-barrier labels
python -m qflow.train                 # walk-forward
python -m qflow.train --shuffle       # null: excess EV must be ~0
python -m qflow.train --no-delta      # what is order flow actually worth?
python -m qflow.train --cross-symbol  # fit cohort -> test RGTI
```

`pull.py` is resumable; day files already on disk are skipped. Expect the
initial pull to take hours — quote volume is heavy.

Try it on synthetic data first with `python smoke.py`, which fabricates bars
with a known planted signal. The harness should find it, and should reject the
`--shuffle` null. If it doesn't, something in your environment is broken.

---

## What each module does

| module | job |
|---|---|
| `config.py` | every parameter. Edit this, not the others. |
| `pull.py` | Alpaca SIP trades + quotes, quote-rule aggressor classification, bar aggregation |
| `validate.py` | data-quality gate — run before trusting anything |
| `hmm.py` | Gaussian HMM with **causal forward filtering** |
| `features.py` | ~80 features, all computed strictly at bar close |
| `labels.py` | CUSUM event sampling, triple barriers, uniqueness weights |
| `cv.py` | purged walk-forward with embargo |
| `build.py` | assembles the dataset |
| `train.py` | fits, evaluates, ablates, cross-tests |

---

## The five things this fixes

**1. Your delta was never real.** Your chart reports `DualVol Agg 0 (SIP has no
taker side)` — it isn't joining trades to quotes at all, so the buy/sell split
you've been reading is tick-rule reconstruction. `pull.py` does the as-of join
against the prevailing NBBO and classifies properly. `at_mid_frac` in the output
tells you what share still fell through to the tick rule: a known noise floor in
one feature instead of unknown corruption across all of them.

**2. Lookahead in features.** The HMM here exposes `filter()` (forward-only) and
`smooth()` (forward-backward). Only `filter()` output is ever used as a feature.
Smoothed states use bars from after `t` and produce backtests that die live.
**Check whether your Pine "HMM Enhanced" dots repaint** — if they do, everything
you've inferred from their colour is contaminated.

**3. Overlapping labels.** CUSUM sampling plus uniqueness weights. `build.py`
reports both raw and effective sample size; the second is the one that bounds
what you can learn. Under ~5,000, widen the window before adding features.

**4. Leakage in validation.** Purging drops training labels whose barrier
resolves inside the test block; the embargo drops a buffer after it. Both are
required.

**5. The base-rate trap.** *This was found by running the null test on this
harness and it would have fooled me too.* Triple barriers are asymmetric
(1.5 ATR up, 1.0 ATR down), so one side resolves more often. A model trained on
**shuffled labels** learns the base rate, takes that side on everything, and
posts +5.6 bps raw EV in 6/6 folds. Against zero that looks like an edge. So the
harness reports `ev_excess_bps` — model minus the always-take-the-majority-side
rule, with the side taken from *training* labels only. On the null, excess EV
goes to +0.0 with AUC 0.491 and it prints NOT AN EDGE.

---

## Reading the output

**Ignore accuracy. Ignore raw EV.** Look at:

- `ev_excess_bps` — the only EV number that means anything
- `auc_up` — real discrimination. Below ~0.53 you have nothing regardless of EV
- **fold dispersion** — positive in 2 folds and negative in 3 is variance, not
  signal. This is precisely the "works, a little profit, most not all of the
  time" symptom, and it is diagnosable here instead of after two more months
- `coverage` — a rule firing on 8% of events with real excess EV beats one
  firing on 100% with none

Verified behaviour on synthetic data with a planted signal:

| run | excess EV | AUC | verdict |
|---|---|---|---|
| walk-forward | +7.0 bps | 0.699 | edge |
| shuffled null | +0.0 bps | 0.491 | NOT AN EDGE |
| no-delta ablation | +1.6 bps | 0.580 | marginal |
| cross-symbol | +5.3 bps | 0.677 | transfers |

---

## Two things to do before trusting real results

**Parity-check your Pine indicators.** Export a few sessions from TradingView
Premium and confirm the Python MACD phase, candle encodings, and HMM states
match bar-for-bar. Reimplementation drift is a common silent failure. (Premium's
20K-bar cap is ~51 days of 1-minute data, so it can't be your data source — only
your reference.)

**Watch the spread diagnostic in `validate.py`.** Alpaca's historical quotes
endpoint may return per-venue quotes rather than NBBO. If median spread comes
back far wider than a penny or two on a $16 name, you're classifying against the
wrong reference price and the delta family is worthless until fixed. This is the
single most likely way the pipeline silently lies to you.

---

## On the pivot question

Marking a pivot *at bar zero* is not solvable — a swing high is defined by the
bars after it. But that was never the useful question. The useful question is
whether the forward distribution from a given state is asymmetric enough to
trade, and that is estimable. Triple-barrier labeling turns "will this pullback
fade or continue" into a ground truth with a sample size.

Realistic target: 55–62% conditional accuracy inside specific regimes, with
asymmetric payoff doing most of the work. That is a real edge, and it is not
something you could ever recognise by eye — which is why the eyeball loop
stalled, and why the answer isn't more indicators.

Next step if the ablation shows flow is load-bearing: one month of Databento
`XNAS.ITCH` MBO for queue position and cancel-burst features. If it shows flow
is *not* load-bearing, don't spend the money.
