# PRE-REGISTRATION — tick-transition findings, holdout confirmation

Written 2026-09-16, BEFORE any raw prints for the holdout period exist.
Record the file's hash before pulling (command at the end). Any change after
the holdout pull invalidates the confirmation.

## Data

- **Symbol:** RGTI.
- **Holdout:** 2025-09-02 → 2025-11-26 (about 60 sessions). No raw prints for
  this period have ever been pulled or examined. Minute bars for it were used
  in bars-mode tests, which cannot see these seconds-scale effects
  (CLAIMS.md §3.4).
- **Exploratory set (already examined, NOT evidence):** 2026-07-20 → 2026-09-11.
- **Pull:** `qflow.intrabar pull --keep-raw --force`, with `quotes_cache_v1`
  (keeps `exchange` and caches the NBBO stream).

## Instrument

- `qflow/probes.py` (`probes_v1`, `touchfill_v2`). Hashed before the holdout pull.
- Grid: every 5 s, 09:31:00–15:59:00. Mid = NBBO mid attached to prints.
- Rules and thresholds are fixed in the code; nothing is fitted.

## Primary hypotheses

Each passes only if its session-bootstrap 95% CI excludes 0 in the stated
direction.

| id | statement | table / row | pass |
|---|---|---|---|
| H1 | last print vs quote predicts next-5 s mid | P1, px_vs_mid_sp, L 0, ic_5s | lo_5s > 0 |
| H2 | last-30 s mid move reverses over next 15 s | P1, dmid_30s_c, L 0, ic_15s | hi_15s < 0 |
| H3 | 5 s signed-volume imbalance continues | P1, imb_5s, L 0, ic_5s | lo_5s > 0 |
| H4 | rule R1 moves the mid its way within 5 s | P3, R1, h 5, gross_mid_c | g_lo > 0 |
| H5 | H1 survives 1 s latency | P1, px_vs_mid_sp, L 1.0, ic_5s | lo_5s > 0 |

Five one-sided tests at 2.5% each: family-wise false-positive rate ≤ 12.5%
(Bonferroni bound). Stated, not corrected further.

## Decision rule for tradeability (not a hypothesis test)

A rule and horizon is a candidate for building only if, in the holdout,
`aggr_net_c` or `passive_net_c` (trade-through fills, pessimistic) has its CI
lower bound > 0.

`touch_net_c` (fill on any print at the price, optimistic, ignores queue)
brackets the passive result. If its CI UPPER bound is < 0, the finding is not
capturable even under optimistic fills, and it is closed as a trading idea.
If the bracket straddles 0, the answer needs a queue model and is recorded as
undetermined.

Amendment 1, made before any holdout data existed: `touch_net_c` was added
after the exploratory run (probes `touchfill_v2`). The hypotheses and their
thresholds are unchanged.

The execution model is approximate. The exit is always at the far touch.
Passive fills require a trade-through. Queue position and latency are not
modelled beyond P1.

## Reported without pass/fail (descriptive)

- P2 up/down/flat probabilities by rule.
- P4 conditioning:
  - H1 by spread state and by session third;
  - H2 at :55–:05 vs other seconds.
- Adverse selection: `mid_move_if_filled_c` vs `mid_move_if_missed_c`.

## Known limitation carried into the result

Print-attached mids (REVIEW 1.1). If H1–H5 pass, the next step is rerunning
with quote-stream mids from `data/raw_quotes` before any build. That code does
not exist yet.

## Commands, in order

```bash
cd /Users/jcrist/Downloads/trendstrat4 && source .venv/bin/activate
shasum -a 256 PREREG_2026-09-16.md qflow/probes.py | tee reports/PREREG_hash.txt
python -m qflow.intrabar pull --symbols RGTI --start 2025-09-02 --end 2025-11-26 --keep-raw --force
python -m qflow.probes --symbols RGTI --start 2025-09-02 --end 2025-11-26 2>&1 | grep -v "Warning\|warn(\|ret = ret\|\"p_up\"\|\"p_flat\"" | tee reports/probes_HOLDOUT_RGTI.log
shasum -a 256 PREREG_2026-09-16.md qflow/probes.py
```

The last two hashes must match `reports/PREREG_hash.txt`.
