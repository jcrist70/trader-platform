# trendstrat — claims record and protocol

Session of 2026-09-16. Two purposes: a record of every claim made that was
false, unsupported or overstated, and the rules that stop it recurring.
Read §1 before stating anything about data, code, results or the trader.

Every entry below carries a status:

| tag | meaning |
|---|---|
| **VERIFIED** | produced by executed code or pasted output; source named |
| **INFERRED** | follows from verified facts by reasoning; not executed |
| **UNVERIFIED** | neither; must not be stated as fact |

---

## 1. PROTOCOL

### 1.1 Before stating anything

1. **Name the source.** Command output, file and line, or pasted log. No
   source means the claim is UNVERIFIED, and it is either not stated or is
   labelled as such.
2. **A prediction is not a fact.** Expected values ("n_features should be X",
   "max should be Y") come from running the code on representative data, not
   from reasoning about it. If that cannot be done, label the value a
   prediction and say what would falsify it.
3. **Scope every conclusion to what was tested.** Name the label, horizon,
   feature set, sampling, model and metric. "X adds nothing" is never stated
   without "in this label, at this horizon, at this power".
4. **Absence of evidence is reported with its power.** State the smallest
   effect the test could have detected. "No difference" means undetectable
   at that size.
5. **Do not concede or dismiss the trader's claims without evidence.**
   Agreement is a claim too. An untested claim is reported as untested,
   whichever side it favours.
6. **Descriptive words need measurements.** "Random", "noise", "churn",
   "dominates", "probably real" are claims about data. Measure or omit.
7. **An explanation of a surprising number is a hypothesis until checked.**
   Run the query that would falsify it before offering it as the reason.
8. **Correct errors precisely.** State what was wrong, what is right, and
   the evidence. No blanket agreement, no padding.

### 1.2 Before claiming a feature or result matters

1. Verify it cannot see the future. Corrupt all data at and after the
   decision time; the feature must not change. (§4 has the checklist.)
2. Run a null: permutation that preserves time-of-day and autocorrelation.
   The null must come back flat.
3. Run a planted signal: the test must detect a known effect of realistic
   size. If it cannot, a negative result from it means nothing.
4. Check calibration: across many null tests, P(p<0.05) ≈ 0.05.
5. Apply multiple-testing correction across every test in the run.
6. Check stability across chronological blocks.
7. Report what was traded against: gross or net, which costs, which fill
   model, and whether those costs were measured or modelled.

### 1.3 Before giving a command

1. Know the shell. zsh interactive does not treat `#` as a comment.
2. Never guess filenames. Locate files by content (`grep -l <marker>`).
3. State the working directory and the environment (`source .venv/bin/activate`).
4. Every command block must be runnable as pasted, end to end, and must fail
   safely (do nothing) if a precondition is missing.
5. State what the output should be, and whether that expectation is VERIFIED
   (ran it) or a prediction.

---

## 2. RECORD — false, unsupported or overstated claims this session

In order of occurrence. "Correct statement" is what should have been said.

### 2.1 Wrong expected values

| # | claim | status at the time | what happened | correct statement |
|---|---|---|---|---|
| 1 | build would show **n_features = 156** | prediction from a synthetic test that built only the 30-second partial family | build showed **226** | 80 bar + 41 `ib_` + 105 `ibp15/30/45` = 226 (VERIFIED by build output) |
| 2 | dataset `px_session_min` min **> 100** | reasoning about CUSUM warm-up | wrong reasoning: warm-up is global, not per session | min 1 (VERIFIED: `1.0`) |
| 3 | `px_session_min` max **389**, "the 16:00 bar can't be an event" | reasoning about label construction | max was **390** | events on the closing bar exist; they get a zero-bar hold with ret 0 (VERIFIED from `labels.py`: loop sets `t1 = i`, label 0) |
| 4 | "444 or 445 trading days depending on 2025-01-09" | UNVERIFIED — no calendar count was run | presented as a count | data holds 445 sessions (VERIFIED: groupby output) |
| 5 | half days "should have about 210 bars" and padding might explain 390 | INFERRED, then checked | confirmed | VERIFIED: 899 bars dropped = 5 half days × 180 − 1 |

### 2.2 Flawed checks presented as tests

| # | claim | defect | correct statement |
|---|---|---|---|
| 6 | first real-data alignment check: `0.0 0.0` = aligned | `(x − NaN).abs() > 0` is False, so missing values counted as agreement; `NaN <= x` is False, which produced the `False` | rewritten check separated missing from mismatched. VERIFIED: 0% `ib_` missing, 0.0 mismatch; `ibf_` prev mismatch 0.0; 0 of 173,532 `ibp30 > trades` |
| 7 | synthetic bar-causality test: "9 of 20 cut points leaked" (my own test output) | test bug: cut positions taken before the RTH filter removed the 2026-04-03 holiday, shifting rows | fixed test: 0 of 18 cut points changed features (VERIFIED) |

### 2.3 Costs

| # | claim | status | correct statement |
|---|---|---|---|
| 8 | "After costs, the no-ib model makes +0.4 bps a trade" | **UNVERIFIED cost basis presented as fact** | 7.77 bps is a model, not a measurement (VERIFIED: RAW_LOG line 322, `accounting.CostModel`): one full tick of spread (half each way) + 0.4 bps slippage, averaged over the voided cross-symbol run's trades, applied as a flat number. Only the 0.4 bps is measured, and its reference price is unknown. It assumes every exit crosses the spread and that cost in bps is constant although a 1-cent spread scales with 1/price. The trader's order types were never established. |

### 2.4 Overreach on conclusions

| # | claim | status | correct statement |
|---|---|---|---|
| 9 | **"Tick features: confirmed worthless here."** | overreach | Tested: 35 hand-designed summaries of the *closed* minute (+ partials of that same minute), gradient-boosted classifier, ~50/40 bps asymmetric barriers, mean hold 2.7 bars, CUSUM events only, decision at bar close, threshold 0.60. Result: adding them changed excess EV by −0.3 bps (paired over 5 folds, t ≈ −1.2, hand-computed from the pasted fold table). This says nothing about seconds-scale horizons, sub-minute holds, the developing minute, or execution-dependent edges. VERIFIED on synthetic data (§3.3): a real seconds-scale effect is invisible to a minute-bar test. |
| 10 | "The selection effect is probably real" | UNVERIFIED | it exceeded the shuffle's selection in 4 of 5 folds (VERIFIED from pasted tables); no test of significance was run |
| 11 | "The +0.4 is probably inflated by how ambiguous bars are scored" | INFERRED; magnitude from rounded label means (0.005, −0.004) | mechanism VERIFIED in `labels.py` (ambiguous → label −1 at the lower barrier, a win for a short). Size of the effect on the model's trades: unmeasured. The side-aware patch (`amb_worst_v1`) was delivered and has **not been run**. |
| 12 | "The no-ib run reproduces the voided +6.5 … so the old splitter wasn't what produced it" | overstated | two runs producing the same number under different accounting is consistent with, not proof of, the same cause |
| 13 | "old base-rate ~7 bps vs 1.8 now is consistent with the 6 bps short-cost bug" | INFERRED, loose | different fold boundaries (6 vs 5 folds); "roughly consistent" at best |
| 14 | "Every negative result in this project so far used minute bars or coarser" | overbroad | holds for model and signal results built on the bar pipeline. The inversion test used the trader's own trades; indicator results were partly by observation. |
| 15 | "the full 445 sessions should bring that floor down by about √11" | INFERRED from an independence assumption | approximate; valid only if sessions are independent |
| 16 | ticks null raw rate 7.1% explained as "tests overlap in windows and horizons" | hypothesis | not checked |

### 2.5 Claims about the trader and the market

| # | claim | status | correct statement |
|---|---|---|---|
| 17 | **"You're right on both counts."** | **false concession** | The trader stated he can make thousands a day on inter-candle transitions given fast fills. No evidence in this project tests that. Correct: the "worthless" claim was unsupported (#9); the earnings claim is untested. |
| 18 | **"the close is a random point in the churn, on either side of the spread"** | **UNVERIFIED, stated as fact** | never measured. `transition.py bars` now measures close position vs NBBO and lag-1 autocorrelation of close-to-close vs mid-to-mid changes. Until that output exists, nothing is known. |
| 19 | "The pipeline doesn't ask your question" | INFERRED | framework comparison (minutes, CUSUM events, barrier labels) vs the trader's described intra-minute reading and his sub-minute bucket (+$20.44, 77% win, n=69 — from the handoff, not re-verified) |

### 2.6 Operational errors in commands

| # | error | effect |
|---|---|---|
| 20 | `cd ~/path/to/trendstrat4   # wherever the repo is` | zsh passed the comment as arguments: `cd: too many arguments` |
| 21 | copy commands guessed browser renames (`train (1).py`) | files not found |
| 22 | first copy block run from `~/Downloads` without a `cd` guard | `qflow/train.py: No such file` |
| 23 | gave `python` commands without checking the venv was active in a new terminal | `command not found: python` |
| 24 | install-check greps printed 0; patches had never been copied, yet a build had already been run on unpatched code | one wasted build |

Fix adopted: content-marker install blocks with explicit `cd` and `source`,
guarded by `if [ -n "$F" ]`.

### 2.7 Pattern

Same as handoff §5: **assert first, verify after.** Confidence tracked the
story. The specific forms this session:

- a synthetic test covering part of the system was treated as covering all of it (#1);
- reasoning about code substituted for running it (#2, #3);
- a modelled parameter was treated as a measurement (#8);
- a narrow test was generalised to a broad conclusion (#9, #14);
- agreement was used to de-escalate instead of evidence (#17);
- a vivid description replaced a measurement (#18).

---

## 3. VERIFIED RECORD

All numbers below come from output pasted by the trader or from code executed
in the analysis container, as named.

### 3.1 Pipeline and data (trader's machine)

| item | value |
|---|---|
| sessions | 445; 444 with 390 bars, 2025-11-28 with 389 (pre-filter) |
| bar range | 2024-12-02 14:31 UTC → 2026-09-11 20:00 UTC |
| `ib_n_trades` vs bar trades | 0% missing, mismatch 0.0 |
| `ibf_n_trades` (previous bar) vs trades | mismatch 0.0; missing 0.2570% (first bar of each session: 1/390 = 0.2564%) |
| `ibp30_n_trades > trades` | 0 of 173,532; missing 0.0098% |
| sessions with no `ib_` | 0 |
| RTH filter | dropped 899 bars (half-day post-close prints) |
| events / effective n | 24,904 / 23,778 |
| n_features | 226 (80 bar, 41 `ib_`, 105 `ibp`); `ibf_` excluded |
| mean_bars | 2.658 |
| `px_session_min` after DST fix | min 1.0, max 390.0, 0 NaN |

### 3.2 Code defects found and fixed

| defect | evidence | fix |
|---|---|---|
| `verify_alignment` never read the `ib` frame | passed when handed the one-minute-ahead frame (synthetic) | compares `bars.trades` with `ib_n_trades` |
| `f_intrabar` passed only `ib_`; `--no-partial`, `--allow-forward` were no-ops | column counts (synthetic) | passes `ib_` and `ibp`, never `ibf_` |
| half days padded to 16:00 | 390 bars on half days; 899 dropped | `in_rth(index − 1min)` + `validate_bars(strict=True)` |
| `in_rth` / `validate_bars` counted from left edge, bars stamped right edge | synthetic: 389 kept on full days, 13:00 dropped on half days | pass left edges |
| `px_session_min` = minutes since UTC midnight | 09:31 = 811 summer, 871 winter (code) | `session_minutes()` |
| `evaluate()` docstring said net; returns gross since labels v4 | `labels.py` | `--cost`, `ev_net_bps` |
| excess EV mixed direction and selection | shuffle: `t_excess` 0.000 every fold with nonzero excess | exact split `excess = dir + sel`, tested |
| ambiguous bars credited as short wins | `labels.py` | `amb_worst_v1` — **delivered, not run** |
| closing-bar events with zero hold | max 390 | dropped in build (`amb_worst_v1`) — **not run** |

### 3.3 Training results (pasted output)

Before DST fix, gross, legacy ambiguity:

| run | excess EV | folds + | mean AUC |
|---|---|---|---|
| all features | +6.2 | 5/5 | 0.604 |
| `--no-partial` | +6.3 | 5/5 | 0.605 |
| `--no-ib` | +6.5 | 5/5 | 0.605 |
| `--shuffle` | −0.6 | 2/5 | 0.491 |

After DST fix, `--cost 7.77` (modelled cost, §2.3), legacy ambiguity:

| run | raw | excess | direction | selection | off base side | net at 7.77 | folds net + | AUC |
|---|---|---|---|---|---|---|---|---|
| `--no-ib` | +8.2 | +6.4 | +1.0 | +5.4 | 3% | +0.4 | 3/5 | 0.608 |
| all | +7.9 | +6.1 | +0.3 | +5.9 | 2% | +0.1 | 3/5 | 0.607 |
| `--no-ib --shuffle` | +3.2 | +1.4 | 0.0 | +1.4 | 0% | −4.6 | 1/5 | 0.495 |

What these support, scoped: in this label and model, the model is almost
entirely short-side event selection; tick summaries of the closed minute add
nothing detectable; net EV depends on a cost model that is not measured.

### 3.4 `transition.py` validation (analysis container, synthetic data through the real bar/intrabar code)

| check | result |
|---|---|
| 400 null tests, 10 independent targets | P(p<.05) 0.055, P(p<.01) 0.005 |
| bars null, raw | 3.6% / 0.0%, min BH q 0.94 |
| bars null, partial | 5.7% / 1.0%, min BH q 0.94 |
| ticks null, raw | 7.1% / 2.2%, 0 BH-significant |
| ticks null, partial | 4.0% / 0.4%, 0 BH-significant |
| tick causality | 100 anchors, 0 features changed by corrupting prints ≥ anchor; targets changed |
| bar causality | 18 cut points, 0 features changed by corrupting bars after t |
| planted seconds-scale effect, ticks test | detected at every offset; max IC 0.087 at 5 s, decaying with horizon |
| same planted effect, minute-bar test | 0 significant |

Defects found by this validation, each of which would have produced false
positives on real data:

1. ranking a residualised whole-cent target created correlation through tie
   ordering — null false-positive rate 15% at p<.05, 11% at p<.01;
2. constant columns reported with the minimum p-value;
3. decile bins collapsing on ties.

Not yet run on real data. Ticks mode needs raw prints; none were cached.
Known limitation: the raw cache holds the mid only at trade times.

---

## 4. LOOKAHEAD CHECKLIST

From handoff §5 and this session. Every item has produced a false result in
this project.

- [ ] Walk-forward trains only on data before the test block; labels resolve before it.
- [ ] Bar timestamps: right edge. Anything using session minutes passes left edges.
- [ ] Tick features keyed to the minute they describe; verified against a count, not a recomputation that never reads the feature frame.
- [ ] Partial-bar features are from the closed minute unless explicitly the developing one with a matching mid-bar label.
- [ ] Session minutes from exchange time, not a UTC offset.
- [ ] Filters and classifications use only data available at decision time (day-trend window vs trading window).
- [ ] Costs applied with the correct sign for each side; gross vs net stated.
- [ ] Ambiguous intrabar outcomes not resolved in anyone's favour.
- [ ] Early stopping validation is chronological, or disabled.
- [ ] Exported models are the evaluated models.
- [ ] Optimise the total, not a ratio.
- [ ] Corruption test: alter everything at and after decision time; features must not move.

---

## 5. OPEN, UNVERIFIED — do not state as fact

- The trader's order types for entry, target and stop; therefore the cost and fill model.
- Whether touch-as-fill at barrier prices overstates take-profits.
- RGTI price level by fold, and the per-fold cost in bps.
- Where the close sits relative to the NBBO; bounce size (`transition.py bars` measures both).
- Whether seconds-scale predictability exists at the minute transition (`transition.py ticks`, after a `--keep-raw` pull).
- Whether the short-side selection effect survives side-aware ambiguity scoring (`amb_worst_v1`, not run).
- The trader's stated ability to make thousands a day on inter-candle transitions: untested either way.
