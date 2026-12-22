# trendstrat — raw command log and supplied data

Every command run and its console output, in order. Data supplied by the user
is listed with its contents or summary. Where output was truncated in the
terminal, that is marked.

---

## 0. Data supplied

| file | contents |
|---|---|
| `ledger-2026-08-13 … 08-26.json` (+ `-acc2` variants) | TRADER live ledgers, 14 sessions |
| `ledger-2026-09-01,02,04,09,10,11.json` | TRADER live ledgers, Sept |
| `fills-2026-09-08.csv`, `fills-2026-09-09.csv` | fill-level exports, 3 sessions (Sep 3/4/8) |
| `2026-08-17 … 08-21.parquet` (5 files) | RGTI 1-min classified bars, first pull |
| `pull_log.csv` | 1,807 symbol-day pull records |
| `shadow.csv` | 2,292 rows of shadow-mode signals |
| `tradetutor-ledger-1789235447726.csv` | old tutor format, no bar times |
| `tradetutor-ledger-1789239225587.csv` | new tutor format, 22 columns |
| `RGTI_2026-08-20_m223_clab.json` etc. | chart label exports (unused) |

Screenshots supplied: TradingView charts at various stages, tradeTutor Historic
Desk, Alpaca errors, Pine editor errors, Finder listings.

---

## 1. Environment and setup

```
python3 --version                     → Python 3.9.6 (system)
/opt/homebrew/bin/python3.12 --version → 3.12.14
```

```
/opt/homebrew/bin/python3.12 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python -c "from qflow import config; print('OK:', config.ROOT)"
→ OK: /Users/jcrist/Downloads/trendstrat3
```

Installed: pandas 3.0.5, numpy 2.5.3, scikit-learn 1.9.0, pyarrow 25.0.1,
alpaca-py 0.44.0, pandas_market_calendars 5.4.0

---

## 2. Alpaca connection

```
python -m qflow.diagnose        (first attempt, shell env credentials)
```
```
  APCA_API_KEY_ID      len=24 starts='PKJN' ends='JX'
  APCA_API_SECRET_KEY  len=44 starts='D1zH' ends='Wi'
  paper: FAIL  APIError: {"message": "unauthorized."}
  live : FAIL  APIError: {"message": "unauthorized."}
  IEX  : FAIL  401 Authorization Required (nginx)
  SIP  : FAIL  401 Authorization Required (nginx)
```

```
curl -s https://paper-api.alpaca.markets/v2/account -H ...
→ {"message": "unauthorized."}
```

Cause: shell held a stale 24-char key. Working credentials were in a `.env`
using `ALPACA_KEY` / `ALPACA_SECRET`, 26 chars.

```
python -m qflow.diagnose        (after .env support added)
```
```
  loaded from .env: ['ALPACA_DATA_FEED','ALPACA_KEY','ALPACA_SECRET', ...]
  key    from ALPACA_KEY: len=26 starts='PKJN' ends='7H'
  secret from ALPACA_SECRET: len=44 starts='D1zH' ends='Wi'
  data feed: sip
  paper: OK  account=d58b2ce6-5b2b-4f84-884e-433f1ebe59ed status=ACTIVE
  live : FAIL  {"code":40110000,"message":"request is not authorized"}
  IEX  : OK -- 10 trades returned
  SIP  : OK -- 10 trades returned
```

---

## 3. Data pull

```
python -m qflow.pull --symbols RGTI --start 2026-08-17 --end 2026-08-21
```
```
  2026-08-17  bars= 390  tickvol=30.2%  spread=1.00c
  2026-08-18  bars= 390  tickvol=32.6%  spread=1.00c
  2026-08-19  bars= 390  tickvol=32.6%  spread=1.00c
  2026-08-20  bars= 390  tickvol=31.3%  spread=1.00c
  2026-08-21  bars= 390  tickvol=31.7%  spread=1.00c
```

Fetch timing test:
```
trades    149,085 rows     4.6s
quotes    418,183 rows    11.9s
```

Full pull: 1,807 symbol-days over several hours.

```
python -m qflow.validate
```
```
        bars  days  first       last        px_min px_med px_max spread_med_c
RGTI  169259   434  2024-12-02  2026-08-26   2.761 16.055 58.055        1.017
IONQ  169226   434  2024-12-02  2026-08-26  17.938 41.708 84.450        2.175
QBTS  169182   434  2024-12-02  2026-08-26   2.505 17.959 46.644        1.022
QUBT  169234   434  2024-12-02  2026-08-26   4.390 10.269 26.480        1.016

        spread_p95_c  rel_spread_bps  at_mid_frac  buy_share  delta_std  zero_vol
RGTI           1.423           6.496        0.272      0.494      0.270       0.0
IONQ           4.578           5.164        0.296      0.486      0.259       0.0
QBTS           1.985           6.150        0.286      0.492      0.283       0.0
QUBT           1.807          10.599        0.302      0.491      0.363       0.0

  no red flags.
  total bars across cohort: 676,901
```

Inventory after all pulls:
```
  IONQ    434 days   2024-12-02 .. 2026-08-26
  QBTS    434 days   2024-12-02 .. 2026-08-26
  QUBT    434 days   2024-12-02 .. 2026-08-26
  RGTI    445 days   2024-12-02 .. 2026-09-11
  TOTAL 1747 symbol-days
  19-20 business days absent each (market holidays)
```

---

## 4. Build and train — original barriers (pt 1.5 / sl 1.0 / 30 bars)

```
python -m qflow.build
```
```
RGTI  24405  p_up 0.374  p_dn 0.605  timeout 0.021  mean_bars 5.191
IONQ  24552  p_up 0.347  p_dn 0.622  timeout 0.030  mean_bars 5.931
QBTS  24216  p_up 0.366  p_dn 0.612  timeout 0.022  mean_bars 5.283
QUBT  23851  p_up 0.377  p_dn 0.605  timeout 0.018  mean_bars 5.071
total events: 97,024   EFFECTIVE: 79,165
```

```
python -m qflow.train --symbols RGTI
```
```
 fold  n_test  coverage  hit    auc_up  ev_bps  ev_base  ev_excess  t_excess
    0    4067     0.680  0.624   0.558  10.760    6.705      4.055     0.460
    1    4068     0.887  0.603   0.515   5.769    6.094     -0.325     0.016
    2    4067     0.901  0.594   0.553   5.483    4.461      1.022     0.405
    3    4068     0.823  0.640   0.572  10.936    9.125      1.812    -0.366
    4    4067     0.882  0.625   0.571   8.164    7.217      0.947     1.310
    5    4068     0.835  0.658   0.594  12.975   11.067      1.908     1.514
  EXCESS EV: +1.6 bps  median +1.4  folds positive 5/6  sd 1.5  mean AUC 0.561

  top importance: px_session_min .0060, flow_at_mid_frac .0044,
  flow_trades_z .0043, flow_cumdelta_sess .0032, px_dist_vwap .0025
```

```
python -m qflow.train --symbols RGTI --shuffle
→ EXCESS EV: +0.1 bps  median -0.0  folds positive 1/6  mean AUC 0.502
  -> NOT AN EDGE

python -m qflow.train --symbols RGTI --no-delta
→ EXCESS EV: +1.8 bps  median +1.8  folds positive 6/6  mean AUC 0.564

python -m qflow.train --cross-symbol
→ coverage 0.877  n_trades 21,408  ev_bps 9.464  ev_base 7.445
  ev_excess 2.019  t_excess 3.614  auc_up 0.579
```

---

## 5. Sweeps

```
python -m qflow.sweep threshold
```
```
 thresh  coverage  trades  trades_day  hit  ev_excess  $_trade  $_day    t
   0.50      0.97   23778       54.79 0.62      0.89     1.42   77.90 4.58
   0.55      0.89   21739       50.09 0.63      1.88     3.00  150.37 3.34
   0.60      0.62   15242       35.12 0.65      4.12     6.59  231.61 1.91
   0.65      0.26    6278       14.47 0.70     10.38    16.60  240.15 1.71
   0.70      0.11    2694        6.21 0.74     14.97    23.94  148.63 0.00
   0.75      0.05    1220        2.81 0.77     18.72    29.96   84.21 0.00
   0.80      0.02     538        1.24 0.83     24.50    39.19   48.58 0.00
   0.85      0.01     207        0.48 0.86     27.52    44.02   21.00 0.00
   0.90      0.00      40        0.09 0.88     32.76    52.41    4.83 0.00
```

```
python -m qflow.sweep time
```
```
     window  events  trades  trades_day  hit  auc  ev_excess  $_day     t
09:30-10:00    1615     960        2.21 0.62 0.56       5.25  18.57  0.00
10:00-10:30    1135     699        1.61 0.64 0.57       6.88  17.73  0.00
10:30-11:00    1765    1122        2.59 0.64 0.57       4.16  17.21 -1.00
11:00-11:30    1553     997        2.30 0.65 0.57       4.36  16.04  0.00
11:30-12:30    3257    2169        5.00 0.64 0.57       3.24  25.91  1.00
12:30-13:30    3611    2384        5.49 0.65 0.58       3.84  33.77 -1.38
13:30-14:30    3824    2410        5.55 0.65 0.57       3.67  32.60  1.47
14:30-16:00    6153    3665        8.44 0.65 0.59       3.74  50.49  1.46
```
Note: bucket widths unequal — the last row covers 90 minutes.

```
python -m qflow.sweep barriers      (24 configs)
```
```
  pt   sl  bars  thresh  trades_day  hit  auc  ev_excess  $_day     t
1.00 0.75    20    0.60       29.21 0.67 0.62       6.94 324.15  6.99
1.00 0.75    10    0.60       27.22 0.68 0.62       7.31 318.48  7.04
1.00 0.75     5    0.55       28.51 0.68 0.62       6.79 309.83  7.92
1.50 0.75    20    0.70       25.97 0.75 0.60       6.41 266.45  0.00
1.00 0.75     3    0.55       19.56 0.70 0.63       8.45 264.56  6.40
2.00 0.75    20    0.75       23.97 0.80 0.60       6.75 258.93  0.00
1.50 0.75    10    0.70       18.93 0.77 0.60       8.53 258.30  0.00
1.50 1.00    10    0.55       27.33 0.66 0.59       5.70 249.21  2.50
1.00 1.00    20    0.55       29.41 0.61 0.61       5.24 246.44  6.68
1.50 0.75     5    0.60       23.86 0.74 0.61       6.42 245.18  2.68
2.00 0.75    10    0.70       23.97 0.78 0.60       6.38 244.60  0.00
1.00 1.00    10    0.55       23.37 0.63 0.61       6.41 239.87  7.39
2.00 1.00    20    0.65       30.15 0.71 0.58       4.78 230.69  0.00
2.00 0.75     5    0.60       25.21 0.75 0.62       5.71 230.50  0.00
1.50 1.00    20    0.60       28.68 0.66 0.58       4.99 228.94  1.46
1.50 0.75     3    0.55       19.50 0.74 0.63       6.93 216.17  1.36
2.00 0.75     3    0.55       19.83 0.74 0.66       6.35 201.63  0.00
2.00 1.00    10    0.60       18.97 0.71 0.59       6.39 194.06  0.00
1.00 1.00     5    0.55       12.40 0.66 0.61       9.41 186.66  8.80
1.50 1.00     5    0.55       10.07 0.70 0.61      10.25 165.16  1.94
2.00 1.00     5    0.55       10.84 0.71 0.62       8.94 155.06  0.00
1.00 1.00     3    0.55        6.50 0.69 0.63      12.17 126.64  9.54
1.50 1.00     3    0.55        5.14 0.72 0.63      11.68  96.00  2.63
2.00 1.00     3    0.55        5.28 0.73 0.66      10.46  88.41  0.00
```

---

## 6. Rebuild and retrain — chosen barriers (pt 1.0 / sl 0.75 / 20 bars)

```
python -m qflow.build
```
```
RGTI  24405  p_up 0.400  p_dn 0.591  timeout 0.010  mean_bars 2.649  ambig 0.025
IONQ  24552  p_up 0.376  p_dn 0.612  timeout 0.012  mean_bars 2.819  ambig 0.032
QBTS  24216  p_up 0.397  p_dn 0.594  timeout 0.009  mean_bars 2.662  ambig 0.026
QUBT  23851  p_up 0.407  p_dn 0.583  timeout 0.009  mean_bars 2.617  ambig 0.020
mean_uniqueness 0.939-0.960
total events: 97,024   EFFECTIVE: 92,351
```

```
python -m qflow.train --symbols RGTI --threshold 0.60 --no-delta
```
```
 fold  n_test  coverage  hit   auc_up  ev_bps  ev_base  ev_excess  t_excess
    0    4067     0.412 0.637  0.569  14.755   7.124      7.631     1.303
    1    4068     0.451 0.615  0.536   8.891   7.101      1.791    -0.718
    2    4067     0.569 0.631  0.587  11.357   6.314      5.043     1.519
    3    4068     0.500 0.701  0.647  15.999   8.574      7.425     2.689
    4    4067     0.519 0.682  0.630  13.037   7.485      5.552     1.527
    5    4068     0.475 0.761  0.692  21.125   9.549     11.576     2.795
  EXCESS EV: +6.5 bps  median +6.5  folds positive 6/6  sd 3.3  mean AUC 0.610

  top importance: cdl_close_pos .0085, px_dist_ema9 .0060, px_ret5 .0054,
  cdl_range_z .0045, px_session_min .0035, vol_spread_frac .0034
```

```
python -m qflow.train --cross-symbol --threshold 0.60 --no-delta
→ coverage 0.517  n_trades 12,612  hit 0.674  ev_bps 14.413  ev_base 7.691
  ev_excess 6.722  t_excess 7.383  auc_up 0.623

python -m qflow.train --symbols RGTI --threshold 0.60 --no-delta --shuffle
→ EXCESS EV: -0.3 bps  median -0.6  folds positive 2/6  mean AUC 0.497
  -> NOT AN EDGE
```

---

## 7. diag3 — target distance, cost model, side balance

```
python -m qflow.diag3
```
```
TEST 1 - MINIMUM TARGET DISTANCE
  target distance (cents): median 6.6  p10 3.1  p25 4.3
  spread (cents):          median 1.0
  target/spread ratio:     median 6.3  p10 3.1
  signals with target INSIDE the spread: 0.1%
  signals with target < 2x spread:       1.5%

 min_cents kept  trades  trades_day  hit  ev_excess  $_trade  $_day    t
         0 100%   12612       29.06 0.67       6.72    10.76 312.55 7.38
         2  99%   12441       28.67 0.68       6.80    10.88 311.97 7.32
         3  91%   11597       26.72 0.68       7.25    11.59 309.78 7.36
         4  79%   10060       23.18 0.68       7.96    12.74 295.19 7.51
         5  66%    8468       19.51 0.68       8.54    13.67 266.74 7.09
         6  55%    7157       16.49 0.68       9.17    14.67 241.95 7.04
         8  40%    5185       11.95 0.69      10.53    16.85 201.28 6.53
        10  29%    3753        8.65 0.68      10.74    17.18 148.59 5.92

TEST 2 - COST MODEL
                       cost model  mean_bps  ev_excess  $_trade  $_day    t
       flat 6.0 bps (used so far)      6.00       6.72    10.76 312.55 7.38
                     flat 2.0 bps      2.00       7.16    11.45 332.78 9.19
flat 0.4 bps (your measured slip)      0.40       7.33    11.73 340.87 9.87
       half-spread each way + 0.4      7.77       6.55    10.47 304.39 7.30

TEST 3 - LONG / SHORT BALANCE
  p_up:  max 0.778  p95 0.571  mean 0.393
  p_dn:  max 0.943  p95 0.788  mean 0.598
   thresh   longs  shorts   long%  long bps  short bps
     0.55    1866   15875  10.5%      8.96      12.61
     0.60     686   11926   5.4%     14.64      14.40
     0.65     213    8411   2.5%     17.42      17.08
     0.70      50    4807   1.0%     28.54      19.50
     0.75       9    2300   0.4%     57.48      22.90
     0.80       0     980   0.0%       nan      26.15
  sessions with ZERO long signals: 33.9% of 434
  median session long fraction: 3.7%
```

---

## 8. Live model and shadow mode

```
python -m qflow.live train
→ saved data/live_model.pkl   events 97,024  features 64
  barriers pt=1.0 sl=0.75 bars=20  threshold=0.6

python -m qflow.live parity
→   buffer   max z-dev  median z-dev  worst feature
       120     1.38750       0.70939  flow_cumdelta_sess
       150     0.98659       0.58767  flow_cumdelta_sess
       200     0.72967       0.45997  flow_cumdelta_sess
       250     0.50381       0.26420  px_dist_vwap
       400     0.00083       0.00035  px_dist_ema100
       600     0.00004       0.00000  px_dist_ema100
  RECOMMENDED MIN BUFFER: 400 bars
```

```
python -m qflow.shadow backfill --days 5
python -m qflow.shadow score
```
```
  SHADOW SCORECARD (5 sessions, 316 trades, 499 signals skipped in position)
  trades/day   63.2
  win rate     58.2%
  mean bps     +3.80   t=2.09
  $/trade      $+6.08
  $/day        $+384.41
  outcome mix: target 184, stop 121, ambiguous 10, timeout 1
```
(in-sample — the model was trained through Aug 2026)

Live shadow, 2026-09-11: **100+ consecutive SHORT signals**, 13:30–16:16 UTC,
p_up never exceeded 0.40, while RGTI rose 15.15 → 15.76. Session ended with
Alpaca backend timeouts.

---

## 9. Trade-record analysis

```
python -m qflow.contrarian --ledgers ./ledgers
```
```
Q1 - WOULD REVERSING HAVE WON?   319 entries
                mean bps  win rate   $/trade     total $
  as taken          3.70     49.8%      5.91     1884.51
  REVERSED        -10.42     31.7%    -16.64    -5309.08
  difference -14.12 bps   t=-3.44
  -> Your direction is right; reversal loses.

Q2 - IS THE OUTCOME BIMODAL?
  |outcome|: p25 25.0  p50 34.6  p75 50.0 bps
  kurtosis -1.36
  middle third: 32.9%
  outcome mix: target .498, stop .458, ambiguous .041, timeout .003

Q3 - REVERSAL ON HIGH-URGENCY ENTRIES?
  subset                                n    taken  reversed    edge
  big range bar (range_z > 1)          53     -4.7      -2.4    +2.3
  extreme close (cpos>.8 | <.2)       174     -0.5      -6.9    -6.4
  extended (|bbpos| > 0.8)             70     -4.6      -9.2    -4.6
  sharp 5-bar move (|ret5|>0.5%)       88      7.4     -11.9   -19.3
  first 30 min                         59      4.4     -10.1   -14.5
  all other bars                      118     10.0     -15.2   -25.2
```

```
python -c "... bad=(range_z>1)|(bbpos.abs()>0.8) ..."
→ all 319 trades: +3.70 bps
  filtered (224 kept, 95 dropped): +6.40 bps
  dropped set: -2.66 bps
  $/trade +5.92 -> +10.23
```

```
python -m qflow.fatigue
```
```
Q1 - CONTAMINATION after a blocked entry
  baseline: +3.70 bps
  within  5 min    14  +3.06   -0.64
  within 10 min    43  +4.05   +0.35
  within 20 min    84  +4.27   +0.57
  within 30 min   110  +5.40   +1.70
  within 60 min   140  +5.27   +1.57
  clean bars, no blocked entry before: +6.40 bps (n=224)

Q2 - CLOCK vs SEQUENCE
  by CLOCK        09:30 +4.40 | 10:00 +9.75 | 10:30 +12.01 | 11:00 -7.35
                  11:30 +1.25 | 12:00 +2.77 | 12:30 +5.37 | 13:00 -5.25
                  13:30 +0.57 | 14:00 -2.18 | 14:30 +7.48 | 15:00 -1.87
                  15:30 +3.17
  by SEQUENCE     1-2 +13.95 | 3-4 +7.50 | 5-6 +5.11 | 7-9 -3.18
                  10-12 +10.07 | 13+ -0.90
  correlation with clock minute:  -0.063
  correlation with trade number:  -0.088
  (neither significant at n=319; the script's verdict overclaimed)

Q3 - DRAWDOWN STATE
  up on the session       176  +2.64
  flat (first trade)       20 +22.59
  down on the session     123  +2.15
  down more than 50 bps    88  +3.41

Q4 - LOSS STREAKS
  0 prior losses  169  +9.33
  1               73   -4.05
  2               39   -2.28
  3 or more       38   -0.30
```

```
python -m qflow.reset
```
```
Q1 - DOES A BREAK RESTORE QUALITY?
  no prior loss:  +9.33 bps
  after a loss:   -2.64 bps  (penalty -11.97)
  after loss, under 5 min    64 -10.35   vs baseline -19.68
  after loss, 5-15 min       46  +1.90                -7.43
  after loss, 15-30 min      13  +7.28                -2.05
  after loss, 30-60 min      19  +1.81                -7.51
  after loss, over 60 min     8  +6.26                -3.06

Q2 - GAP EFFECT REGARDLESS OF PRIOR OUTCOME
  under 2 min   73  -2.83   41%
  2-5 min       65  +9.52   57%
  5-15 min      91  +1.51   47%
  15-30 min     28  +7.15   57%
  30-60 min     26  -1.43   46%
  over 60 min   16  +1.00   50%
  first trade of session  20 +22.59  65%

Q3 - FIRST LOSS
  20 sessions, all had a loss
  trades before first loss: median 1, mean 1.4
  first loss at minute 19 (~09:49 ET)
  first losses on a blocked bar: 35% vs 30% base
  loss was trade #1     7 sessions   -20.5 bps day
  1-2 clean first       9 sessions   +82.7
  3-5 clean first       3 sessions   +54.2

Q4 - SELF-IDENTIFIED FRESH WINDOWS
  09:30-10:30  117  +7.05  51%  med gap  4m
  10:30-12:00   96  +2.82  49%           6m
  12:00-13:00   37  +3.75  51%           7m
  13:00-13:30   18  -5.25  39%           8m
  13:30-14:30   26  -0.70  50%          15m
  14:30-15:30   19  +2.07  53%           6m
  15:30-16:00    6  +3.17  50%           9m
```

```
python -c "... lockout permutation test, 5000 draws ..."
→ lockout keeps 209 trades, +8.40 bps
  random drop of 110: mean +3.70, 95th pct +6.48
  p-value 0.0024   REAL
```

```
python -c "... 13:00-13:30 actual vs barrier-scored ..."
→ 13:00-13:30  n=18
    actual $/trade      +15.68
    barrier-scored bps  -5.25
    all trades:         $+5.63 / +3.70 bps
```

```
python -c "... filter stacking ..."
→ none      keep 319   +3.70 bps  $ +94.43/session
  lockout   keep 209   +8.40 bps  $+140.45/session
  noentry   keep 224   +6.40 bps  $+114.62/session
  both      keep 146  +12.39 bps  $+144.73/session
```

```
python -m qflow.guard_gen --ledgers ./ledgers --out guard.pine
```
```
319 trades, 20 sessions
  window    n   total   $/trade  win
  09:30    58   410.6      7.1   ...
  10:00    58   644.4     11.1
  10:30    33    -6.6     -0.2
  11:00    28   211.9      7.6
  11:30    28  -666.4    -23.8
  12:00    16   221.5     13.8
  12:30    16   217.5     13.6
  13:00    22   345.2     15.7
  13:30    13    89.0      6.8  THIN
  14:00    12  -259.4    -21.6  THIN
  14:30     8   285.4     35.7  THIN
  15:00    10   456.9     45.7  THIN
  15:30     6    40.0      6.7  THIN
  holds:  <1m 69 +20.4 77% | 1-3m 75 +9.4 55% | 3-10m 54 +10.3 56%
          10-30m 17 +34.7 53% | >30m 20 -56.7 30%  total -815
  net $1789.42  ($89.47/session)
```

---

## 10. Distillation

```
python -m qflow.distill --out edgescore.pine
```
```
97,024 events | 64 features | 39 reproducible in Pine
 fold  gbm_bps  gbm_auc  gbm_cov  pine_bps  pine_auc  pine_cov  pine_trades
    0    7.556    0.594    0.464     6.164     0.589     0.529         8560
    1    2.409    0.560    0.500     2.299     0.554     0.529         8552
    2    4.351    0.598    0.551     3.997     0.583     0.540         8737
    3    6.739    0.646    0.508     6.946     0.633     0.501         8100
    4    7.196    0.648    0.514     6.534     0.635     0.517         8365
    5   12.100    0.718    0.477    11.048     0.708     0.502         8119
  full model   +6.73 bps   AUC 0.627
  pine score   +6.16 bps   AUC 0.617
  RETENTION    92%   folds positive 6/6

  8 terms with stable sign:
    px_ema20_slope       -0.4147
    cdl_close_pos        -0.3417
    vol_bb_pos           -0.2408
    px_ema9_over_20      +0.2041
    mac_hist             +0.1745
    mac_macd             +0.1271
    px_dist_ema100       +0.1121
    px_ret3              +0.0385
```

```
python -c "... score distribution on RGTI events ..."
→ count 24405  mean -0.448  std 0.454  min -5.768
   5% -1.096 | 15% -0.970 | 50% -0.442 | 85% +0.071 | 95% +0.197 | max 2.569
```

---

## 11. Setup search

```
python -m qflow.sweetspot --out gozone.pine
```
```
UNIVARIATE -- $/trade by feature bin   (baseline +3.70 bps / $5.92)
  close position in bar
    (-0.001, 0.133]   64  -5.15   0.133-0.324  64  +4.18
    (0.324, 0.524]    63  +8.09 <<<   0.524-0.844  64 +10.94 <<<
    (0.844, 1.0]      64  +0.51
  range z-score
    <-0.747  64 +5.99 | -0.747..-0.268 64 +8.94 <<< | -0.268..0.137 63 +5.67
    0.137..0.805 64 +3.20 | >0.805 64 -5.27
  bollinger position
    <-0.644 64 -4.88 | -0.644..-0.345 64 +0.99 | -0.345..0.019 63 +11.43 <<<
    0.019..0.553 64 +9.22 <<< | >0.553 64 +1.86
  5-bar return
    <-0.00394 64 -1.63 | ... | >0.00356 64 +9.09 <<<
  minutes from open
    5-32 66 +3.32 | 32-66 63 +16.54 <<< | 66-127 62 -4.01
    127-222 64 +4.43 | 222-383 64 -1.80
  gap [state only]
    0.02-1.5 60 -5.75 | 1.5-4.1 60 +11.68 <<< | 4.1-8.0 59 -4.54
    8.0-18.4 60 +8.63 <<< | 18.4-195 60 +2.05
  streak [state only]
    0-1 242 +5.29 | 1-2 39 -2.28 | 2-7 38 -0.30

SELECTED ZONE: minutes from open 32-66, n=63, +16.5 bps
  all entries 319 +3.70  |  inside 63 +16.54  |  outside 256 +0.54
  per session $+94.43 -> $+83.36
HOLDOUT (6 sessions, 47 entries): all +14.46, in zone +19.94 (12 kept)
```

```
python -m qflow.setups --out setups.pine     (pooled, depth 3)
```
```
  n=99   +17.3 bps  holdout +15.0 (n=22)  bbPos>-0.635 sessionMin<=96 closePos>0.0596
  n=20    +3.6      untested              bbPos<=-0.635 sessionMin>124 closePos>0.0596
  n=101   -2.3      holdout +18.2 (n=12)  bbPos>-0.635 sessionMin>96 closePos>0.0596
  n=27   -19.3      untested              closePos<=0.0596
  n=25   -21.1      untested              bbPos<=-0.635 sessionMin<=124 closePos>0.0596
  KEEPING 1: on a setup 121 +16.85 bps $163.13/session
```

```
python -m qflow.setups --out setups.pine     (split by side)
```
```
LONG  107 entries, baseline +0.91 bps
  n=15 +29.2  sessionMin<=64.5 rangeZ<=0.0462
  n=15 +14.3  bbPos<=0.147 rangeZ<=0.0462 sessionMin>64.5
  n=18 +10.4  rangeZ>0.0462 closePos<=0.764
  n=15  -6.8  bbPos>0.713 rangeZ>0.0462 closePos>0.764
  n=16 -10.4  bbPos>0.147 rangeZ<=0.0462 sessionMin>64.5
  n=16 -30.6  bbPos<=0.713 rangeZ>0.0462 closePos>0.764
  (no holdout sample on any long leaf)

SHORT 212 entries, baseline +5.11 bps
  n=32 +35.0  holdout +35.6 (n=12)  bbPos>-0.283 sessionMin<=96.5 closePos>0.0596
  n=63  +4.3  untested              ret5>-0.00358 bbPos<=-0.283 closePos>0.0596
  n=35  +1.7  holdout +15.5 (n=8)   bbPos>-0.283 sessionMin>96.5 closePos>0.0596
  n=26 -17.8  holdout +22.1 (n=6)   bbPos<=-0.283 ret5<=-0.00358 closePos>0.0596
  n=21 -27.1  untested              closePos<=0.0596

COMBINED: on a setup 78 +29.01 bps $181.01/session
  setups on a NO-GO bar: 9 (12%) +24.15 | clean bars 69 +29.64
```

```
python -m qflow.setups --drop-outliers 2.0 --max-fire 0.10 --depth 4
```
```
SESSION OUTLIERS
  2026-08-25 13 -191.4 -14.7 z-1.69 | 2026-08-24 64 -165.7 -2.6 z-1.52
  2026-09-04  7  -98.9 -14.1 z-1.07 | 2026-08-27 15  -92.3 -6.2 z-1.02
  2026-08-17 21  179.5   8.5 z 0.81 | 2026-08-12 27  221.1  8.2 z 1.09
  2026-08-21 28  237.0   8.5 z 1.20 | 2026-09-08  9  416.6 46.3 z 2.41
  dropped 2026-09-08; 319 -> 310 entries
  bar universe: 173,549 bars

LONG  106, baseline +0.55
  n=15 +30.8  holdout -6.1 (n=6)  fires 18% of bars  TOO BROAD
  n=21 +14.8  untested            fires 41%          TOO BROAD
  n=17  -3.1  untested            fires 24%          TOO BROAD
  n=16 -14.3  untested            fires  5%
  n=23 -14.8  untested            fires 12%          TOO BROAD
  -> no long leaf both beat baseline and stayed selective

SHORT 204, baseline +3.46
  n=16 +47.9  untested            fires  4%
  n=15 +21.1  holdout +28.8 (n=6) fires  8%
  n=40  +9.3  holdout -1.0 (n=6)  fires 12%          TOO BROAD
  n=18  +8.3  untested            fires 32%          TOO BROAD
  n=15  -6.6  holdout +17.9 (n=7) fires 15%          TOO BROAD
  n=30  -8.7  untested            fires  8%
  n=20 -27.5  untested            fires  8%
  n=16 -27.5  untested            fires 13%          TOO BROAD

COMBINED: on a setup 41 +33.79 bps $116.68/session
  combined setups fire on 11.5% of all bars (~45/session)
```

---

## 12. stage2 — structural rules on 20k events

```
python -m qflow.stage2 --side short
```
```
STAGE 1 -- the setup measured on ALL bars
  bbpos > -0.283, session <= 96.5 min, cpos > 0.0596
  every bar     173,548   -6.60 bps
  in the setup   19,982   -4.32 bps   (11.5% of bars)

STAGE 2 -- each rule inside the setup
  rule                                    n      bps  vs setup      t
  R1 gap opens below prior close      7,953    -3.84     +0.48   0.77
  R1b gap down > 0.1%                   374    -6.65     -2.33  -0.45
  R2 delta positive                  10,663    -3.59     +0.73   1.54
  R2b delta strongly positive (z>1)   2,909    -2.07     +2.24   1.61
  R3 EMA9 flat (bottom 40%)           6,234    -5.83     -1.51  -2.25
  R3b both EMAs flat                  3,034    -5.20     -0.89  -1.01
  R4 crossed EMA9 within 3 bars      12,238    -4.90     -0.58  -1.42
  R4b crossed EMA20 within 3 bars     8,381    -4.10     +0.22   0.37
  R4c price above EMA9               15,662    -3.18     +1.14   4.30

COMBINED: setup + surviving rules 15,662 -3.18 bps  $-5.09/trade
```

---

## 13. Mark pairing

```
python -m qflow.pairs --date 2026-09-08                       (both sides)
→ 17 trades  $-510.00   (longs cost -181, -5, -16, +45, -395)

python -m qflow.pairs --date 2026-09-08 --shorts-only --max-bars 20
→ SHORT 13:31 16.59 -> 13:51 16.52   20 bars  $  +70.00  (timeout)
  SHORT 14:05 16.41 -> 14:25 16.27   20 bars  $ +140.00  (timeout)
  SHORT 14:26 16.29 -> 14:46 15.94   20 bars  $ +351.30  (timeout)
  SHORT 14:48 16.20 -> 15:08 16.16   20 bars  $  +35.00  (timeout)
  4 trades   $+596.30

python -m qflow.pairs --shorts-only --max-bars 20     (1000 fixed shares)
→ 444 sessions, 3.5 trades/session, mean bars 20.0, win 51.6%
  MEAN $7.36  MEDIAN $57.05  positive 54.7%
  worst -3,799.30  best 2,767.20  total +3,268.40
  top 3 sessions = 243% of total

python -m qflow.pairs --shorts-only --max-bars 20 --lockout 15 --max-losses 2
→ 2.6 trades/session, win 53.1%, MEAN $24.69 MEDIAN $15.30
  total +10,961.90, top 3 = 88%

python -m qflow.pairs --shorts-only --max-bars 20    ($16k notional cap)
→ MEAN $1.63  MEDIAN $44.81  positive 54.5%  total +725.20
  top 3 sessions = 493% of total
  first-90-min trend   down 203 med $290.10 89% | flat 53 $15.50 53%
                       up 188 -$291.97 18%          <-- LOOKAHEAD

python -m qflow.pairs --shorts-only --max-bars 20 --trend down \
    --trend-window 30 --entry-after 30                (honest)
→ 136 sessions, 3.2 trades, win 47.9%
  MEAN -$6.29  MEDIAN $15.70  positive 52.9%

python -m qflow.pairs --shorts-only --max-bars 20 --zones 0-60
→ 295 sessions, MEAN -$12.45 MEDIAN $25.60

python -m qflow.pairs --shorts-only --max-bars 20 --lockout 15
→ 444 sessions, MEAN $15.33 MEDIAN $18.55

pre-open trend sources, all 444 sessions, median $/session:
  prior_day       down 206 $39.01 | flat 31 $58.00 | up 206 $46.05
  prior_close30   down 129 -$18.80 | flat 158 $86.13 | up 156 $47.40
  gap             down 196 $48.61 | flat 52 $88.03 | up 195 $33.00
  prior_2day      down 208 $32.25 | flat 40 $241.24 | up 194 $20.05
  -> none separate
```

---

## 14. Walks

```
python -m qflow.walks --predict --compare-bounce      (loose: no bb requirement)
```
```
found 5973 walks   down 3001 med 12 bars 1.99 ATR | up 2972 med 12 bars 2.13

DOWN INCEPTION   body -0.96 | cpos -0.83 | macd_hist_rising -0.72
                 d_ema9 -0.63 | bb_pos -0.62 | gap_prev -0.51 | delta_frac -0.50
DOWN DURING      rsi -1.17 | bb_pos -1.16 | bb_walk_dn +0.96 | s_ema9 -0.87
DOWN DEPARTURE   tsi -1.17 | rsi -1.11 | bb_pos -0.94 | macd_above0 -0.91

UP INCEPTION     body +0.96 | cpos +0.83 | macd_hist_rising +0.77
                 d_ema9 +0.66 | bb_pos +0.64 | gap_prev +0.60 | delta_frac +0.50
UP DURING        rsi +1.20 | bb_pos +1.19 | bb_walk_up +1.01 | s_ema9 +0.92
UP DEPARTURE     tsi +1.18 | rsi +1.12 | bb_pos +0.96 | macd_above0 +0.94

BOUNCING (4283 runs)  bb_walk_up -0.32 | bb_walk_dn -0.32 | vol_z -0.28
                      range_z -0.20 | bb_width -0.17

DEPARTURE PREDICTION (pooled, 67,905 bars, 8.8% are last)
  range_z   -0.190 vs +0.110   t=-24.14
  inside    +0.291 vs  0.231   t= +9.81
  vol_z     +0.123 vs  0.235   t= -6.28
  lower_wick 0.313 vs  0.296   t= +5.47
  upper_wick 0.297 vs  0.284   t= +4.04
  atr_z     -0.030 vs  0.018   t= -2.44
  (bb_pos t=-0.17 — up and down cancelled)
```

```
python -m qflow.walks --side up --predict
```
```
  bb_pos      0.615 vs 0.781   t=-44.36
  d_ema9      0.002 vs 0.005   t=-42.21
  body       -0.102 vs 0.177   t=-32.30
  cpos        0.485 vs 0.639   t=-27.73
  s_ema9      0.003 vs 0.004   t=-18.66
  delta_frac -0.038 vs 0.050   t=-18.61
  range_z    -0.153 vs 0.170   t=-17.99
  tsi        23.794 vs 19.084  t=+17.22
  rsi        63.149 vs 64.700  t=-14.13
  macd_hist   0.001 vs 0.001   t=-12.12
  inside      0.305 vs 0.224   t= +9.22
  upper_wick  0.272 vs 0.239   t= +7.79
  vol_z       0.192 vs 0.326   t= -5.21
```

```
python -m qflow.walks --side down --predict
```
```
  bb_pos     -0.614 vs -0.770  t=+42.82
  d_ema9     -0.002 vs -0.005  t=+39.12
  body        0.101 vs -0.173  t=+30.94
  cpos        0.531 vs  0.376  t=+27.89
  s_ema9     -0.003 vs -0.003  t=+18.96
  tsi       -23.877 vs -19.088 t=-17.98
  delta_frac -0.017 vs -0.104  t=+17.50
  range_z    -0.226 vs  0.051  t=-16.17
  rsi        36.783 vs 35.463  t=+12.24
  macd_hist  -0.001 vs -0.001  t=+11.98
  lower_wick  0.283 vs  0.254  t= +6.97
  inside      0.278 vs  0.238  t= +4.63
  vol_z       0.055 vs  0.146  t= -3.68
```

```
python -m qflow.walks --bb-touch 0.8 --min-len 6      → 5416 walks
python -m qflow.walks --bb-touch 1.0 --min-len 6      → 4469 walks
python -m qflow.walks --bb-touch 1.2 --min-len 6      → 2633 walks
```
At bb_touch 1.2, inception ranking changes — **gap_prev becomes #1**:
```
UP INCEPTION (n=1398)   gap_prev +1.08 | body +1.00 | bb_pos +0.86
                        cpos +0.86 | macd_hist_rising +0.81 | d_ema9 +0.79
                        delta_frac +0.55 | d_ema20 +0.55 | rsi +0.55
                        range_z +0.47
UP DURING (n=17258)     rsi +1.35 | bb_pos +1.30 | bb_walk_up +1.24 | tsi +1.06
UP DEPARTURE (n=1398)   tsi +1.41 | rsi +1.23 | macd +1.02 | macd_above0 +1.00
```

```
python -m qflow.walks --bb-touch 1.2 --min-len 6 --sweep-warn
```
```
 warn-at  min-age  walks  fires at  captured  remaining  capture %  true %
       2        0   2631         2      0.51       1.97       19%    0.5%
       2        3   2626         3      1.31       1.39       49%    1.3%
       2        5   2609         5      1.77       0.90       66%    5.3%
       2        7   2347         7      2.10       0.68       73%    8.9%
       2        9   1967         9      2.44       0.55       77%   10.3%
       3        0   2589         3      1.02       1.66       38%    2.2%
       3        3   2570         4      1.49       1.24       56%    3.2%
       3        5   2503         6      1.88       0.81       69%    6.6%
       3        7   2243         7      2.15       0.68       73%    9.9%
       3        9   1902         9      2.52       0.57       78%   11.7%
       4        0   2166         6      1.66       1.31       57%    6.2%
       4        3   2109         6      1.96       0.92       66%    7.2%
       4        5   2018         8      2.21       0.69       73%   10.2%
       4        7   1822         9      2.44       0.61       77%   12.7%
       4        9   1564        10      2.80       0.50       81%   14.1%
```

```
python -m qflow.walks --bb-touch 1.2 --min-len 6 --reentry --warn-at 3 --warn-min-age 7
```
```
PROBE A (4520 walks with a warning)
  warnings that WERE the last bar: 11.2%
  DOWN (2291)  first warning bar 8 of 14, captured +1.75 of +2.38
               if false: 5 bars, +0.58 ATR left
  UP   (2229)  first warning bar 8 of 14, captured +1.88 of +2.54
               if false: 5 bars, +0.61 ATR left
```

```
python -m qflow.walks --bb-touch 1.2 --min-len 2 --min-atr 0.4 --sweep-warn
→ 3427 walks; sweep essentially unchanged (warn-at 3 / min-age 7 = 74% capture)
```

---

## 15. Inception as a predictor

```
python -m qflow.inception --bb-touch 1.2 --cost-of-waiting
```
```
UP (1398 walks), base rate 0.81% of bars begin a walk
   score     bars  per session  precision  caught  recall  ATR from here
       3   86,008        193.3       1.5%    1318   94.3%           2.66
       4   61,863        139.0       1.9%    1200   85.8%           2.67
       5   41,303         92.8       2.4%     981   70.2%           2.65
       6   22,909         51.5       2.9%     654   46.8%           2.64
       7    8,396         18.9       3.9%     329   23.5%           2.66
       8      649          1.5       8.2%      53    3.8%           3.32
  condition        fires  precision  lift
  gap_prev        13,951      1.63%  2.02x
  body            51,308      1.97%  2.44x
  bb_pos          61,998      1.53%  1.90x
  cpos            65,984      1.63%  2.02x
  macd_hist_rising 87,024     1.45%  1.80x
  d_ema9          85,868      1.63%  2.02x
  delta_frac      67,386      1.30%  1.62x
  range_z         50,589      1.04%  1.29x

DOWN (1235 walks), base rate 0.71%
       8      711          1.6       6.6%      47    3.8%           2.22
  gap_prev 15,057 1.41% 1.99x | body 50,864 1.73% 2.43x | ...

COST OF WAITING
   confirm at bar  walks reached  ATR gone  ATR left  share left
                0          2,633      0.00      2.66       100%
                1          2,633      0.37      2.29        86%
                2          2,633      0.71      1.91        72%
                3          2,633      1.11      1.58        59%
                4          2,633      1.42      1.25        47%
                6          2,527      1.88      0.70        26%
                8          2,177      2.25      0.46        15%
```

---

## 16. Band-touch entry

```
python -m qflow.bbtouch --detail
```
```
BAND TOUCH 1.0 -> walk hold -> warning (warn-at 3, min-age 5)
  ALL      7,663 trades (17.2/session, median 5 bars)
           ATR median -0.28 mean -0.06 win 42.0%
           $/trade -3.60  $/session -61.97
           exits: warning 54%  state 44%  eod 1%
  DOWN     3,760  -0.30/-0.07  41.3%  $-4.78  $-40.37
  UP       3,903  -0.25/-0.04  42.7%  $-2.46  $-21.60

  exit reason       n   ATR med     win
  eod              99      0.11   53.5%
  state          3406     -1.12    1.6%
  warning        4158      0.66   74.9%
```

```
python -m qflow.bbtouch --sweep        (36 combinations, all negative)
  best $/session   touch 1.2 warn 4 age 9  $-37.80 on 8.4 trades, win 37%
  most repeatable  touch 1.0 warn 2 age 3  win 44%, $-60.29/session
  most $/trade     touch 0.8 warn 2 age 3  $-2.96 on 30.9 trades
```

```
python -m qflow.bbtouch --sweep-gate
```
```
   gate   stop   trades  /sess  ATR med    win  ATR/sess    $/sess  $/trade  stopped
      0    0.0    7,663   17.2    -0.28  42.0%     -0.96    -61.97    -3.60       0%
      0    0.4    8,193   18.4    -0.49  33.1%     -1.13    -72.83    -3.96      60%
      0    0.6    7,952   17.9    -0.60  37.1%     -1.07    -68.79    -3.85      50%
      0    0.8    7,818   17.6    -0.43  39.5%     -1.06    -68.24    -3.88      41%
      4    0.0    7,656   17.2    -0.28  42.0%     -0.96    -61.72    -3.59       0%
      5    0.0    7,565   17.0    -0.28  42.2%     -0.97    -62.43    -3.67       0%
      6    0.0    6,931   15.6    -0.27  42.2%     -0.88    -56.58    -3.63       0%
      7    0.0    4,634   10.4    -0.26  42.7%     -0.60    -38.54    -3.70       0%
      7    0.4    4,863   10.9    -0.50  32.6%     -0.74    -47.57    -4.35      61%
      7    0.6    4,769   10.7    -0.61  36.7%     -0.68    -43.64    -4.07      52%
      7    0.8    4,717   10.6    -0.44  39.6%     -0.61    -39.48    -3.72      42%
  (full grid gate 0/4/5/6/7 x stop 0.0/0.4/0.6/0.8 — every cell negative)
```

State-gate check:
```
python -c "... upper-band touches, close>ema9 and ema9 rising ..."
→ upper-band touches: 1444
    close > ema9 : 1.0
    ema9 rising  : 1.0
    both         : 1.0
```
(the gate is a no-op — the condition is implied by the touch)

---

## 17. Pullback survival

```
python -m qflow.pullback --bb-touch 1.2 --by-age --by-side
```
```
2633 walks, 38,335 in-walk bars

ALL WALKS
  drawdown (ATR)    bars  P(continue)  ATR left  bars left
  <0.1             1,618        82.0%      1.18          7
  0.1-0.2          2,274        78.4%      1.06          7
  0.2-0.3          2,051        72.3%      0.93          6
  0.3-0.4          1,901        69.7%      0.86          6
  0.4-0.5          1,665        64.3%      0.71          5
  0.5-0.65         2,193        56.4%      0.61          5
  0.65-0.8         1,671        51.8%      0.49          4
  0.8-1.0          1,621        42.6%      0.35          3
  1.0-1.25         1,185        36.0%      0.34          3
  1.25-1.5           659        33.2%      0.29          3
  >1.5               949        24.4%      0.23          3

DOWN  82.2 / 78.7 / 71.9 / 67.9 / 63.5 / 57.7 / 53.3 / 43.0 / 37.9 / 30.2 / 24.2
UP    81.9 / 78.0 / 72.6 / 71.6 / 65.0 / 55.3 / 50.4 / 42.2 / 34.5 / 35.4 / 24.6

STOP PLACEMENT
  survivors stayed within: 50% 0.00 | 70% 0.15 | 80% 0.33 | 90% 0.59 | 95% 0.83
    stop at   survivors kept   enders cut   ATR left if kept
       0.20            73.4%        63.9%               1.61
       0.30            78.6%        58.2%               1.62
       0.40            83.3%        52.4%               1.62
       0.50            87.1%        46.4%               1.63
       0.60            90.2%        39.8%               1.64
       0.80            94.5%        28.6%               1.65
       1.00            96.9%        19.3%               1.65
       1.25            98.4%        11.6%               1.66

AGE
  age      bars   median dd   P(cont) dd<0.3   P(cont) dd>0.6
  0-2     7,899        0.00            98.4%             78.7%
  3-5     7,899        0.00            88.6%             59.5%
  6-9     9,047        0.12            77.5%             40.7%
  10-14   7,012        0.19            73.7%             32.5%
  15+     6,478        0.17            71.6%             34.9%
```

---

## 18. Full probe battery

```
python -m qflow.battery
```
```
MAE / MFE  (82,324 samples, 20 bars, both directions)
               MAE p50   MAE p75   MAE p90   MFE p50   MFE p90
  winners         1.20      2.08      3.23      1.15      4.34
  losers          1.19      2.67      4.09      1.18      3.34
   stop at   winners cut  losers saved  net trades kept
      0.30         87.1%         66.6%            23.2%
      0.50         78.7%         62.6%            29.4%
      0.75         68.1%         57.9%            37.1%
      1.00         57.5%         53.4%            44.6%
      1.50         39.9%         44.7%            57.7%
  MFE reached: 0.25 ATR 77.3% | 0.50 69.5% | 0.75 61.8%
               1.00 54.7% | 1.50 41.8% | 2.00 31.6%

MULTI-TIMEFRAME (naive, lookahead)
     5-min   1-min        n   ATR fwd
        -1      -1   18,292    -0.031
        -1       1    9,740    -0.129
         1      -1    9,610     0.141
         1       1   17,335     0.133
  aligned 35,627 +0.080 | opposed 19,350 -0.135

COHORT SYNCHRONY (173,445 aligned bars, 4 symbols)
  opposed   1,961  -0.070
  mixed-    5,492  +0.010
  mixed+    6,014  -0.040
  with     33,322  +0.020

PRIOR-DAY POSITION
  gap below   60  -0.06%  4.87%
  low        106  +1.17%  5.59%
  mid        132  +0.51%  5.07%
  high        93  +0.42%  5.11%
  gap above   53  +0.86%  4.94%

RELATIVE VOLUME
  quiet  False 28,584 1.864 | quiet  True 4,925 2.389
  normal False 25,506 1.862 | normal True 7,168 2.223
  busy   False  6,870 1.930 | busy   True 3,302 2.209
  heavy  False  3,202 2.121 | heavy  True 2,741 2.412

ROUND NUMBERS
  at   20,581 1.860 | near 20,581 1.938 | mid 20,581 1.959 | far 20,581 2.142

EXIT BAKE-OFF (2,633 walk entries, only the exit differs)
  rule            n   ATR med  ATR mean     win   bars   ATR total
  fixed10     2,633      2.11      2.26   92.1%     10        5946
  fixed20     2,633      2.34      2.45   82.8%     20        6457
  trail05     2,633      1.60      1.84   88.8%      6        4845
  trail08     2,633      1.77      2.18   93.0%      9        5740
  tsi         2,633      2.50      2.18   84.3%     12        5734
  ema         2,633      1.78      2.33   94.2%     13        6129
  warn        2,633      1.98      2.17   94.9%      8        5711
```
(verdict column reported PASS for all seven — the logic only measured spread
size, not monotonicity or separation. Ignore it; read the tables.)

---

## 19. Multi-timeframe, causal

```
python -m qflow.mtf
```
```
LOOKAHEAD COST -- 5 minute
  NAIVE   +0.0086 ATR  (long -0.0012, short +0.0184, n=173,534)
  CAUSAL  -0.0241 ATR  (long -0.0352, short -0.0131, n=173,529)

CAUSAL BREAKDOWN
      h1     m         n   long ATR  short ATR     best
      -1    -1    50,307     0.0363    -0.0728   0.0363
      -1     1    37,651    -0.1043     0.0667   0.0667
       1    -1    37,362     0.0397    -0.0914   0.0397
       1     1    48,209    -0.0931     0.0575   0.0575

WALK-FORWARD, embargoed
   fold        from          to        n   ATR/trade     win
      0  2024-12-02  2025-03-21   28,902     -0.0102   42.3%
      1  2025-03-21  2025-07-09   28,902     -0.0270   41.2%
      2  2025-07-09  2025-10-22   28,902     -0.0137   42.0%
      3  2025-10-22  2026-02-09   28,901     -0.0175   41.8%
      4  2026-02-09  2026-05-27   28,901     -0.0382   40.6%
      5  2026-05-27  2026-09-11   28,901     -0.0380   40.7%
  mean -0.0241 ATR   folds positive 0/6   ~$-1.55/trade
```

```
python -m qflow.mtf --tf 15
```
```
  NAIVE   +0.0152 | CAUSAL -0.0166
      -1    -1    46,393     0.0306    -0.0719
      -1     1    42,078    -0.1018     0.0649
       1    -1    41,254     0.0458    -0.0907
       1     1    43,764    -0.0944     0.0582
  mean -0.0165 ATR   folds positive 0/6   ~$-1.06/trade
```

```
python -m qflow.mtf --tf 5 --tf2 15
```
```
      h1    h2     m         n   long ATR  short ATR     best
      -1    -1    -1    35,274     0.0294    -0.0678   0.0294
      -1    -1     1    26,923    -0.1036     0.0652   0.0652
      -1     1    -1    15,011     0.0526    -0.0845   0.0526
      -1     1     1    10,710    -0.1064     0.0703   0.0703
       1    -1    -1    11,119     0.0344    -0.0849   0.0344
       1    -1     1    15,155    -0.0987     0.0643   0.0643
       1     1    -1    26,243     0.0419    -0.0942   0.0419
       1     1     1    33,054    -0.0906     0.0543   0.0543
```
Across all eight cells: **m = −1 favours long, m = +1 favours short**, without
exception. Same mean reversion the distillation found.

---

## 20. Session selection for replay

```
python -m qflow.pick_sessions --n 40
```
```
445 sessions on disk, most recent median price $15.43
price band kept: $8.49 - $22.37
  after cutoff 2026-08-01:      416
  after price band:             288
  after dropping dead days:     288
  selected 40 across 9 strata
    up/busy 7 | up/mid 7 | down/calm 7 | down/mid 6 | down/busy 6
    up/calm 4 | flat/calm 1 | flat/busy 1 | flat/mid 1

  2025-06-09  2026-06-25  2024-12-17  2025-05-21
  2026-06-30  2026-01-30  2025-03-26  2025-08-05
  2026-05-20  2025-04-30  2025-07-09  2025-08-14
  2026-04-30  2026-04-08  2025-02-13  2026-06-26
  2026-04-21  2026-02-26  2025-04-11  2026-05-04
  2025-03-20  2026-07-23  2026-03-17  2024-12-20
  2026-07-20  2025-07-18  2026-03-18  2026-07-31
  2025-03-17  2025-03-13  2025-05-16  2025-01-31
  2025-07-10  2026-06-17  2026-04-20  2026-03-11
  2025-05-23  2025-07-02  2026-05-01  2025-09-08
```

```
python -m qflow.ledgers
→ ledgers/: 2 ledger json, 1 fills csv
  ledgers-tutor/: 1 csv
  36 closed trades over 6 sessions
        trades  sessions  total  per_trade
  trader    29         5 102.08       3.52
  tutor      7         1 250.00      35.71
  replay speeds present: [5.0, 10.0]
```

---

## 21. Live trading during the project

2026-09-11 session (partial, Alpaca outage mid-session):
```
short 1000 @ 15.15 -> 15.14   +$10
long  1000 @ 15.35 -> 15.38   +$30
short 1000 @ 15.52 -> 15.50   +$20
long  1000 @ 15.58 -> 15.40  -$180   (16.3 min hold)
short 1000 @ 15.39 -> exit +$10, required 2x1000 orders during outage
```
Alpaca returned `backend request timeout` repeatedly; portal also unreachable.

---

## 22. 2026-09-16 session — lookahead audit, rebuild, costs, tick transition tests

Commands and console output in order. Outputs of the `transition*` runs were
saved with `tee` and are appended verbatim after this section (22.14). Code
changes are listed in CLAIMS.md §3.2; errors made in this session in CLAIMS.md §2.

### 22.1 Intrabar alignment on real data (first check — flawed, NaN comparisons)

```
python -c "from qflow import io as q; from qflow.config import BARS_DIR as B; b=q.load_symbol(B,'RGTI'); print(((b.trades-b.ib_n_trades).abs()>0).mean(), ((b.trades-b.ibf_n_trades.shift(1)).abs()>0).groupby(b.index.date).apply(lambda s:s.iloc[1:].mean()).mean(), (b.ibp30_n_trades<=b.trades).all())"
0.0 0.0 False
```

### 22.2 Intrabar alignment, missing separated from mismatched

```
ib_n_trades     missing 0.0000%
ibf prev        missing 0.2570%
ibp30_n_trades  missing 0.0098%
ib_  mismatch (present only): 0.0
ibf_ prev mismatch (present): 0.0
ibp30 > trades (present): 0 of 173532
Empty DataFrame
Columns: [trades, ibp30_n_trades, ib_n_trades]
Index: []
sessions with no ib_ at all: 0 of 445
```

### 22.3 Bars per session

```
python -c "from qflow import io as q; from qflow.config import BARS_DIR as B; b=q.load_symbol(B,'RGTI'); n=b.groupby(b.index.date).size(); print(b.index.min(), b.index.max()); print(n.value_counts().head()); print(n[n!=390])"
2024-12-02 14:31:00+00:00 2026-09-11 20:00:00+00:00
390    444
389      1
Name: count, dtype: int64
2025-11-28    389
dtype: int64
```

### 22.4 Build — UNPATCHED code (patches had not been copied)

```
python -m qflow.build --symbols RGTI
== RGTI
    41 intrabar features
  events=24,986  up=39.9% dn=59.1% timeout=1.0%  eff_n=23,857  mean_hold=2.7 bars
            n  p_up  p_dn  p_timeout  mean_bars  ambiguous_frac  mean_ret_up  mean_ret_dn  mean_uniqueness  effective_n  n_final  n_features
RGTI    24986 0.399 0.591      0.010      2.661           0.025        0.005       -0.004            0.955   23,857.266    24986         121
total events: 24,986   EFFECTIVE (uniqueness-weighted): 23,857
```

Install check (`grep -c` for the three patches): `0 0 0`. Patches then copied;
`.bak/` holds the prior `build.py`, `features.py`, `intrabar.py`. Diffs matched
the intended changes only.

### 22.5 Build — patched (ibp passthrough, RTH filter)

```
python -m qflow.build --symbols RGTI
== RGTI
    dropped 899 bars outside RTH (half-day post-close prints)
    41 intrabar features
  events=24,904  up=40.0% dn=59.1% timeout=1.0%  eff_n=23,778  mean_hold=2.7 bars
            n  p_up  p_dn  p_timeout  mean_bars  ambiguous_frac  mean_ret_up  mean_ret_dn  mean_uniqueness  effective_n  n_final  n_features
RGTI    24904 0.400 0.591      0.010      2.658           0.025        0.005       -0.004            0.955   23,777.827    24904         226
total events: 24,904   EFFECTIVE (uniqueness-weighted): 23,778
```

### 22.6 Training — four runs, gross, before the DST fix

```
python -m qflow.train --symbols RGTI --threshold 0.60 --no-delta
  41 causal intrabar, 105 partial-bar, 0 forward
 fold train_ends test_start   test_end  n_test  coverage  n_trades   hit  auc_up  ev_bps  ev_base_bps  ev_excess_bps  t_excess
    1 2025-03-24 2025-03-24 2025-07-15    4151     0.466      1933 0.602   0.515   1.922        1.016          0.905     0.690
    2 2025-07-15 2025-07-15 2025-10-27    4151     0.549      2278 0.610   0.557   4.132        0.232          3.899     2.448
    3 2025-10-24 2025-10-27 2026-02-09    4150     0.339      1406 0.707   0.624  11.374        2.447          8.928     2.567
    4 2026-02-09 2026-02-09 2026-05-26    4151     0.457      1896 0.697   0.624   8.566        1.901          6.665     2.277
    5 2026-05-26 2026-05-26 2026-09-11    4151     0.503      2088 0.752   0.698  13.854        3.261         10.593     2.666
  raw EV:    +8.0 bps   (base-rate rule alone: +1.8 bps)
  EXCESS EV: +6.2 bps   median +6.7   folds positive 5/5   sd 3.9   mean AUC 0.604
  top importance: px_ret5 0.0166, px_dist_ema9 0.0096, ib_close_vs_vwap 0.0077, ib_size_med 0.0060, cdl_range_z 0.0055

python -m qflow.train --symbols RGTI --threshold 0.60 --no-delta --no-partial
    1 ... ev_excess_bps 0.819 t 1.073 | 2 ... 3.735 t 2.108 | 3 ... 9.213 t 0.242 | 4 ... 6.677 t 2.650 | 5 ... 10.890 t 3.404
  raw EV:    +8.0 bps   (base-rate rule alone: +1.8 bps)
  EXCESS EV: +6.3 bps   median +6.7   folds positive 5/5   sd 4.1   mean AUC 0.605

python -m qflow.train --symbols RGTI --threshold 0.60 --no-delta --no-ib
    1 ... ev_excess_bps 0.914 t -0.718 | 2 ... 4.733 t 3.457 | 3 ... 8.724 t 2.514 | 4 ... 7.696 t 3.353 | 5 ... 10.460 t 3.186
  raw EV:    +8.3 bps   (base-rate rule alone: +1.8 bps)
  EXCESS EV: +6.5 bps   median +7.7   folds positive 5/5   sd 3.8   mean AUC 0.605

python -m qflow.train --symbols RGTI --threshold 0.60 --no-delta --shuffle
    1 ... ev_excess_bps 0.532 | 2 ... -2.014 | 3 ... 1.556 | 4 ... -2.712 | 5 ... -0.125   (t_excess 0.000 every fold)
  raw EV:    +1.2 bps   (base-rate rule alone: +1.8 bps)
  EXCESS EV: -0.6 bps   median -0.1   folds positive 2/5   sd 1.8   mean AUC 0.491
```

(Per-fold columns abbreviated to excess and t; full tables were pasted in chat.
The `--no-ib` run was executed twice with identical output.)

### 22.7 Environment incidents

```
cd ~/path/to/trendstrat4        # wherever the repo is
cd: too many arguments
cp "$HOME/Downloads/train (1).py" qflow/train.py
cp: /Users/jcrist/Downloads/train (1).py: No such file or directory
python -m qflow.build --symbols RGTI
zsh: command not found: python          (venv not active in a new terminal)
```

Resolved with a content-marker install block; sources were
`~/Downloads/train.py` and `~/Downloads/features.py`.

### 22.8 Rebuild after DST fix, and check

```
python -m qflow.build --symbols RGTI
    dropped 899 bars outside RTH (half-day post-close prints)
  events=24,904 ... n_features 226   (identical counts to 22.5)

python -c "...; s=d['px_session_min']; print(s.min(), s.max(), s.isna().sum())"
1.0 390.0 0
```

### 22.9 Training with cost and direction/selection split

```
python -m qflow.train --symbols RGTI --threshold 0.60 --no-delta --no-ib --cost 7.77
 fold  coverage n_trades   hit auc_up ev_bps ev_base ev_excess dir_bps sel_bps off_base t_excess ev_net
    1     0.549     2277 0.599  0.519  2.072   1.016     1.056   0.118   0.937    0.025    0.418 -5.698
    2     0.458     1901 0.615  0.561  4.530   0.232     4.298   1.117   3.182    0.014    2.926 -3.240
    3     0.412     1710 0.698  0.629 10.666   2.447     8.219   1.607   6.613    0.044    2.581  2.896
    4     0.431     1788 0.713  0.634  9.867   1.901     7.966   0.814   7.152    0.023    2.516  2.097
    5     0.489     2030 0.751  0.697 13.727   3.261    10.465   1.333   9.132    0.033    2.755  5.957
  raw EV:    +8.2 bps   (base-rate rule alone: +1.8 bps)
  EXCESS EV: +6.4 bps   median +8.0   folds positive 5/5   sd 3.7   mean AUC 0.608
    = direction +1.0  + selection +5.4   (trades off the base side: 3%)
  NET EV at 7.77 bps/trade: +0.4 bps   folds positive 3/5   (base rule net: -6.0)

python -m qflow.train --symbols RGTI --threshold 0.60 --no-delta --cost 7.77
    1 ... excess 0.219 dir -0.099 sel 0.318 net -6.535 | 2 ... 3.956 / 0.325 / 3.632 / -3.582
    3 ... 8.270 / 0.506 / 7.764 / 2.946 | 4 ... 7.045 / 0.345 / 6.700 / 1.176 | 5 ... 11.196 / 0.271 / 10.926 / 6.688
  raw EV:    +7.9 bps   EXCESS EV: +6.1 bps   folds positive 5/5   sd 4.2   mean AUC 0.607
    = direction +0.3  + selection +5.9   (trades off the base side: 2%)
  NET EV at 7.77 bps/trade: +0.1 bps   folds positive 3/5   (base rule net: -6.0)

python -m qflow.train --symbols RGTI --threshold 0.60 --no-delta --no-ib --cost 7.77 --shuffle
    1 ... excess 0.133 net -6.621 | 2 ... -1.637 / -9.175 | 3 ... 6.754 / 1.430 | 4 ... 1.500 / -4.369 | 5 ... 0.363 / -4.146
  raw EV:    +3.2 bps   EXCESS EV: +1.4 bps   folds positive 4/5   sd 3.2   mean AUC 0.495
    = direction +0.0  + selection +1.4   (trades off the base side: 0%)
  NET EV at 7.77 bps/trade: -4.6 bps   folds positive 1/5   (base rule net: -6.0)
```

7.77 bps is a MODELLED cost (CLAIMS.md §2.3), not a measurement.

### 22.10 Raw-print pull, 39 sessions

```
python -m qflow.intrabar pull --symbols RGTI --start 2026-07-20 --end 2026-09-11 --keep-raw --force
== RGTI  (40 candidate days)
  2026-07-20  bars= 390  trades= 97,123  quotes=394,659  ib_cols=175
  2026-07-21  bars= 390  trades=107,064  quotes=360,075  ib_cols=175
  2026-07-22  bars= 390  trades=115,596  quotes=372,021  ib_cols=175
  2026-07-23  bars= 390  trades=123,620  quotes=554,864  ib_cols=175
  2026-07-24  bars= 390  trades=104,076  quotes=509,249  ib_cols=175
  2026-07-27  bars= 390  trades=198,710  quotes=832,859  ib_cols=175
  2026-07-28  bars= 390  trades=115,209  quotes=395,899  ib_cols=175
  2026-07-29  bars= 390  trades=133,057  quotes=462,707  ib_cols=175
  2026-07-30  bars= 390  trades=133,129  quotes=528,416  ib_cols=175
  2026-07-31  bars= 390  trades=130,720  quotes=652,765  ib_cols=175
  2026-08-03  bars= 390  trades=140,333  quotes=484,207  ib_cols=175
  2026-08-04  bars= 390  trades=156,774  quotes=389,999  ib_cols=175
  2026-08-05  bars= 390  trades=146,037  quotes=619,596  ib_cols=175
  2026-08-06  bars= 390  trades=137,269  quotes=634,943  ib_cols=175
  2026-08-07  bars= 390  trades=209,080  quotes=562,082  ib_cols=175
  2026-08-10  bars= 390  trades=131,055  quotes=408,442  ib_cols=175
  2026-08-11  bars= 390  trades=111,462  quotes=392,236  ib_cols=175
  2026-08-12  bars= 390  trades=129,010  quotes=354,837  ib_cols=175
  2026-08-13  bars= 390  trades=143,171  quotes=387,460  ib_cols=175
  2026-08-14  bars= 390  trades=133,162  quotes=401,433  ib_cols=175
  2026-08-17  bars= 390  trades= 83,449  quotes=260,372  ib_cols=175
  2026-08-18  bars= 390  trades=100,861  quotes=307,305  ib_cols=175
  2026-08-19  bars= 390  trades=133,181  quotes=412,257  ib_cols=175
  2026-08-20  bars= 390  trades=137,988  quotes=346,730  ib_cols=175
  2026-08-21  bars= 390  trades=147,534  quotes=389,578  ib_cols=175
  2026-08-24  bars= 390  trades=143,945  quotes=387,034  ib_cols=175
  2026-08-25  bars= 390  trades= 83,483  quotes=316,530  ib_cols=175
  2026-08-26  bars= 390  trades= 92,812  quotes=272,728  ib_cols=175
  2026-08-27  bars= 390  trades= 87,602  quotes=395,860  ib_cols=175
  2026-08-28  bars= 390  trades= 92,976  quotes=318,606  ib_cols=175
  2026-08-31  bars= 390  trades= 65,796  quotes=189,895  ib_cols=175
  2026-09-01  bars= 390  trades= 79,717  quotes=148,911  ib_cols=175
  2026-09-02  bars= 390  trades= 71,664  quotes=146,168  ib_cols=175
  2026-09-03  bars= 390  trades= 85,670  quotes=227,088  ib_cols=175
  2026-09-04  bars= 390  trades= 65,772  quotes=179,039  ib_cols=175
  2026-09-08  bars= 390  trades=205,840  quotes=480,441  ib_cols=175
  2026-09-09  bars= 390  trades=112,185  quotes=305,817  ib_cols=175
  2026-09-10  bars= 390  trades= 89,131  quotes=297,959  ib_cols=175
  2026-09-11  bars= 390  trades= 79,318  quotes=255,770  ib_cols=175
wrote /Users/jcrist/Downloads/trendstrat4/data/intrabar_pull_log.csv
```

Prints written to `data/raw_trades/RGTI` (39 files). Quotes NOT cached.

### 22.11 Ticks mode, first attempt — wrong directory

```
python -m qflow.transition ticks --symbols RGTI
no raw prints in /Users/jcrist/Downloads/trendstrat4/data/raw/RGTI. Pull them first:
```

### 22.12 Ticks mode, second attempt — INVALID (timestamp unit bug)

`tick_features_day` compared ns anchors to µs print timestamps. Output (the
tee log was overwritten by 22.13's valid run):

```
== RGTI ticks: 60,684 anchors, 39 sessions
-- IC --  every cell: 0 significant; raw max_abs_ic 0.000124; resid NaN
-- OOS -- every row: r2_oos NaN, ic_oos NaN, top_mean_c 0.0000 [0.0, 0.0] n_top 7780
-- paired -- every row: mse_gain_pct NaN
```

No statistic from this run is a result.

### 22.13 Valid runs saved by tee

| run | log |
|---|---|
| `transition bars --symbols RGTI` | `reports/transition_bars_RGTI.log` |
| `transition ticks --symbols RGTI` (tick_unit_v3) | `reports/transition_ticks_RGTI.log` |
| `transition_diag RGTI` | `reports/transition_diag_RGTI.log` |
| `transition_diag2 RGTI` | `reports/transition_diag2_RGTI.log` |
| `transition2 open --symbols RGTI` | `reports/transition2_open_RGTI.log` |
| `transition2 grid --symbols RGTI` | `reports/transition2_grid_RGTI.log` |

CSV outputs: `reports/transition_*_RGTI.csv`, `reports/transition2_*_RGTI.csv`.

Not run: `amb_worst_v1` (side-aware ambiguity build/train).

### 22.14 Verbatim tee logs

#### reports/transition_bars_RGTI.log

```
== RGTI bars: 172,650 rows, 445 sessions, A=12 B=8 C(tick)=140 U(forward)=35

-- DESCRIPTIVE (what the close is, measured) --
  median_spread_c                     1.0165
  lag1_autocorr_close_to_close       -0.0390
  lag1_autocorr_mid_to_mid           -0.0345
  close_at_or_above_ask_frac          0.1699
  close_at_or_below_bid_frac          0.1406
  close_inside_frac                   0.6895
  sd_1min_mid_change_c                6.6447
  mean_abs_1min_mid_change_c          3.8557
  zero_1min_mid_change_frac           0.1337
  ic h=1 raw: 7s
  ic h=1 resid_on_A: 11s
  ic h=2 raw: 15s
  ic h=2 resid_on_A: 20s
  ic h=5 raw: 24s
  ic h=5 resid_on_A: 28s

-- IC SUMMARY: tests with q_bh < 0.05 AND >= 4/5 blocks same sign --
                               tests  significant  max_abs_ic  median_abs_ic
horizon_min kind       family                                               
1           raw        A          12            2    0.010641       0.005633
                       B           8            3    0.023581       0.006525
                       C         140            6    0.012336       0.003091
            resid_on_A B           8            2    0.012465       0.004510
                       C         140            1    0.007780       0.001887
2           raw        A          12            2    0.011636       0.004676
                       B           8            2    0.014773       0.006044
                       C         140            6    0.012371       0.002873
            resid_on_A B           8            1    0.006827       0.001508
                       C         140            2    0.009295       0.002454
5           raw        A          12            2    0.009339       0.006978
                       B           8            1    0.010126       0.005067
                       C         140            4    0.011184       0.002781
            resid_on_A B           8            0    0.003252       0.001297
                       C         140            1    0.010139       0.002436

  h=1 min, increment over OHLCV, top by |ic|:
          feature family        ic     ci_lo     ci_hi  p_perm     q_bh  blocks_same_sign
B_close_vs_mid_sp      B  0.012465  0.006759  0.018554  0.0002 0.010586                 5
      B_midret1_c      B -0.012305 -0.018924 -0.005852  0.0002 0.010586                 5
 ib_price_entropy      C  0.007530  0.001718  0.013342  0.0018 0.038564                 5

  h=2 min, increment over OHLCV, top by |ic|:
         feature family        ic     ci_lo     ci_hi  p_perm     q_bh  blocks_same_sign
ib_price_entropy      C  0.009295  0.003086  0.015254  0.0010 0.024995                 5
        ib_t_low      C  0.007715  0.002347  0.013033  0.0012 0.026995                 4
     B_midret1_c      B -0.006827 -0.012631 -0.001623  0.0004 0.014997                 4

  h=5 min, increment over OHLCV, top by |ic|:
    feature family       ic    ci_lo    ci_hi  p_perm     q_bh  blocks_same_sign
ibp15_t_low      C 0.007772 0.002681 0.012874  0.0022 0.043991                 4

-- DECILE SHAPE (h=1, cents; bins from full sample, descriptive) --
  10 of 134 features: top-minus-bottom CI excludes 0  (uncorrected; ~7 expected by chance)
            feature family  top_minus_bot_c     ci_lo     ci_hi        d1       d10
           A_ret1_c      A        -0.444305 -0.741832 -0.167297  0.170302 -0.274003
           A_body_c      A        -0.423652 -0.749404 -0.130879  0.194830 -0.228822
ibp15_close_vs_vwap      C        -0.356634 -0.569128 -0.149663  0.245456 -0.111179
ibp30_close_vs_vwap      C        -0.340464 -0.594149 -0.091527  0.133362 -0.207102
ibp45_close_vs_vwap      C        -0.275893 -0.526487 -0.048499  0.155139 -0.120754
   ib_close_vs_vwap      C        -0.251035 -0.512400 -0.002851  0.070819 -0.180216
ibp30_close_vs_mode      C        -0.245828 -0.480530 -0.018620  0.100975 -0.144852
          A_ret10_c      A        -0.211226 -0.419028 -0.017780  0.157011 -0.054215
ibp15_close_vs_mode      C        -0.187666 -0.370331 -0.002481  0.116383 -0.071283
  ibp30_signed_conc      C         0.134725  0.015700  0.262725 -0.093409  0.041316

-- OUT OF SAMPLE (walk-forward, 6 session blocks, 1-day embargo) --
  oos h=1: 109s
  oos h=2: 111s
  oos h=5: 114s
 horizon_min              set model      n  r2_oos  ic_oos  top_mean_c           top_ci  n_top  bot_mean_c             bot_ci  n_bot
           1                A ridge 143599 -0.0000  0.0061      0.1297   [-0.056, 0.32]  12980     -0.1163    [-0.308, 0.067]  15093
           1                A   gbm 143599 -0.0143  0.0012      0.0211  [-0.174, 0.229]  12997     -0.0245      [-0.2, 0.164]  14226
           1              A+B ridge 143599 -0.0013  0.0098      0.1237  [-0.032, 0.278]  15100     -0.0430    [-0.242, 0.149]  14855
           1              A+B   gbm 143599 -0.0180  0.0034     -0.1565  [-0.343, 0.028]  13371      0.1477    [-0.056, 0.348]  15404
           1            A+B+C ridge 143599 -0.0111  0.0054      0.1037  [-0.046, 0.253]  12397     -0.0784    [-0.287, 0.124]  16648
           1            A+B+C   gbm 143599 -0.0185  0.0044     -0.1490  [-0.339, 0.039]  12247      0.0647    [-0.106, 0.244]  18386
           1 A+B+C+U(FORWARD) ridge 143599  0.4682  0.8349     10.7903  [10.182, 11.48]   7183    -10.1208  [-10.752, -9.455]  10629
           1 A+B+C+U(FORWARD)   gbm 143599  0.8860  0.9586     11.1803 [10.611, 11.738]  14183    -10.9632 [-11.482, -10.414]  14601
           2                A ridge 143228 -0.0019  0.0062      0.0908  [-0.191, 0.391]   9490     -0.0930    [-0.394, 0.193]  19138
           2              A+B ridge 143228 -0.0035  0.0042      0.0556  [-0.228, 0.351]  11136     -0.0216     [-0.326, 0.29]  18109
           2            A+B+C ridge 143228 -0.0117  0.0019     -0.0521  [-0.335, 0.217]  11674      0.0739    [-0.238, 0.389]  18410
           2 A+B+C+U(FORWARD) ridge 143228  0.2180  0.5564     10.0273  [9.452, 10.597]   7156     -8.9655   [-9.681, -8.181]  11494
           5                A ridge 142115 -0.0017 -0.0039     -0.1322   [-0.711, 0.46]   7272      0.0801    [-0.602, 0.742]  20861
           5              A+B ridge 142115 -0.0023 -0.0050     -0.2822  [-0.798, 0.248]   9194      0.1175    [-0.652, 0.881]  18337
           5            A+B+C ridge 142115 -0.0153 -0.0082     -0.4835  [-1.007, 0.024]  12553      0.1825     [-0.508, 0.85]  17782
           5 A+B+C+U(FORWARD) ridge 142115  0.0727  0.3310      9.3009   [8.611, 9.949]   7347     -7.6997   [-8.836, -6.495]  12145
  top/bot CIs are per row and uncorrected across rows.

  paired MSE (positive gain = the larger set predicts better):
 horizon_min model   a     b  sessions  mse_gain_pct  t_sessions   ci_lo   ci_hi  b_better_sessions
           1 ridge   A   A+B       371       -0.1253     -3.1542 -0.0931 -0.0223             0.4825
           1 ridge A+B A+B+C       371       -0.9791     -2.8320 -0.7858 -0.1932             0.2992
           1 ridge   A A+B+C       371       -1.1057     -3.1765 -0.8450 -0.2429             0.2992
           1   gbm   A   A+B       371       -0.3671     -2.3572 -0.3039 -0.0325             0.5364
           1   gbm A+B A+B+C       371       -0.0550     -0.2875 -0.1962  0.1422             0.5202
           1   gbm   A A+B+C       371       -0.4223     -2.1152 -0.3722 -0.0196             0.5148
           2 ridge   A   A+B       371       -0.1627     -2.5290 -0.2653 -0.0502             0.4798
           2 ridge A+B A+B+C       371       -0.8161     -3.2788 -1.1660 -0.3351             0.3423
           2 ridge   A A+B+C       371       -0.9802     -3.8917 -1.3048 -0.4616             0.3369
           5 ridge   A   A+B       371       -0.0575     -2.0496 -0.2318 -0.0014             0.4232
           5 ridge A+B A+B+C       371       -1.2917     -3.9483 -4.2178 -1.5045             0.2857
           5 ridge   A A+B+C       371       -1.3499     -4.0568 -4.3668 -1.5979             0.2857

  median spread 1.017c. Reports in /Users/jcrist/Downloads/trendstrat4/reports/transition_bars_*_RGTI.csv  (114s)
```

#### reports/transition_ticks_RGTI.log

```
  features 25/39 days
== RGTI ticks: 60,684 anchors, 39 sessions
  sanity y_5s_c       nonzero 0.400  unique 139
  sanity y_15s_c      nonzero 0.610  unique 211
  sanity y_30s_c      nonzero 0.721  unique 269
  sanity y_60s_c      nonzero 0.802  unique 333
  sanity dmid_60s_c   nonzero 0.799  unique 333
  offset -30s done
  offset -15s done
  offset -5s done
  offset +0s done

-- IC: significant (q<0.05, >=4/5 blocks) by offset/horizon/kind --
                                 tests  significant  max_abs_ic
offset_s horizon_s kind                                        
-30      5         raw              24            3    0.109086
                   resid_on_60s     17            1    0.022943
         15        raw              24            4    0.085870
                   resid_on_60s     17            1    0.025683
         30        raw              24            5    0.059842
                   resid_on_60s     17            1    0.028931
         60        raw              24            1    0.037922
                   resid_on_60s     17            0    0.045176
-15      5         raw              24            5    0.107010
                   resid_on_60s     17            4    0.046024
         15        raw              24            6    0.065809
                   resid_on_60s     17            1    0.020554
         30        raw              24            8    0.047428
                   resid_on_60s     17            1    0.034085
         60        raw              24            6    0.039090
                   resid_on_60s     17            0    0.029580
-5       5         raw              24            3    0.104202
                   resid_on_60s     17            0    0.023420
         15        raw              24            6    0.064335
                   resid_on_60s     17            4    0.046784
         30        raw              24            6    0.047586
                   resid_on_60s     17            1    0.043442
         60        raw              24            5    0.035215
                   resid_on_60s     17            1    0.051320
 0       5         raw              24            5    0.082740
                   resid_on_60s     17            3    0.058789
         15        raw              24            6    0.071879
                   resid_on_60s     17            5    0.065849
         30        raw              24            8    0.062637
                   resid_on_60s     17            0    0.041209
         60        raw              24            7    0.054839
                   resid_on_60s     17            2    0.034490

-- OOS --
 offset_s  horizon_s set model    n  r2_oos  ic_oos  top_mean_c          top_ci  n_top  bot_mean_c           bot_ci  n_bot
      -30          5 60s ridge 7780 -0.0002  0.0393      0.0930  [0.017, 0.172]    559      0.0184   [-0.07, 0.107]   1035
      -30          5 60s   gbm 7780 -0.0135  0.0700      0.1825  [0.068, 0.299]    496     -0.1069 [-0.203, -0.007]    580
      -30          5 all ridge 7780 -0.0051  0.0357      0.0883   [0.012, 0.16]    668     -0.0183   [-0.101, 0.06]   1177
      -30          5 all   gbm 7780 -0.0211  0.0765      0.1020 [-0.003, 0.207]    446     -0.1152  [-0.287, 0.038]    434
      -30         15 60s ridge 7780 -0.0068  0.0276      0.0420 [-0.146, 0.232]    547      0.1464  [-0.007, 0.306]    854
      -30         15 60s   gbm 7780 -0.0375  0.0306      0.0519 [-0.131, 0.208]    520      0.0793  [-0.129, 0.252]    561
      -30         15 all ridge 7780 -0.0083  0.0403     -0.0349  [-0.186, 0.14]    630      0.0341  [-0.096, 0.181]   1013
      -30         15 all   gbm 7780 -0.0383  0.0336      0.0796 [-0.067, 0.227]    471     -0.0232  [-0.229, 0.141]    474
      -30         30 60s ridge 7780 -0.0023  0.0112     -0.0934 [-0.253, 0.096]    605     -0.0023  [-0.141, 0.134]    874
      -30         30 60s   gbm 7780 -0.0286  0.0133      0.1238 [-0.107, 0.359]    501      0.0139   [-0.25, 0.263]    538
      -30         30 all ridge 7780 -0.0032  0.0185      0.0792 [-0.121, 0.292]    713      0.0781  [-0.076, 0.239]    787
      -30         30 all   gbm 7780 -0.0394  0.0078     -0.1734 [-0.368, 0.062]    398      0.0104  [-0.267, 0.232]    481
      -30         60 60s ridge 7780 -0.0052 -0.0048      0.1002 [-0.209, 0.431]    803     -0.0831  [-0.248, 0.073]    650
      -30         60 60s   gbm 7780 -0.0136  0.0231      0.2940 [-0.051, 0.646]    529     -0.1799    [-0.7, 0.407]    503
      -30         60 all ridge 7780 -0.0022  0.0030     -0.0606 [-0.384, 0.246]    792     -0.3617  [-0.62, -0.099]    618
      -30         60 all   gbm 7780 -0.0298  0.0173      0.2282 [-0.395, 0.911]    425     -0.1213  [-0.612, 0.291]    445
      -15          5 60s ridge 7780 -0.0046  0.0510      0.0183  [-0.102, 0.13]    628     -0.0968 [-0.155, -0.038]    666
      -15          5 60s   gbm 7780 -0.0282  0.0498      0.0842   [0.012, 0.16]    582     -0.0607  [-0.134, 0.026]    593
      -15          5 all ridge 7780 -0.0058  0.0578      0.0663  [-0.01, 0.147]    701     -0.0468  [-0.102, 0.011]    673
      -15          5 all   gbm 7780 -0.0282  0.0630      0.0112   [-0.1, 0.117]    445     -0.0867 [-0.167, -0.014]    502
      -15         15 60s ridge 7780 -0.0105  0.0120      0.0096 [-0.179, 0.227]    625      0.0024   [-0.104, 0.14]    618
      -15         15 60s   gbm 7780 -0.0356  0.0127      0.0173 [-0.182, 0.211]    577      0.0109  [-0.123, 0.137]    594
      -15         15 all ridge 7780 -0.0108  0.0103      0.0405 [-0.131, 0.212]    753     -0.1011   [-0.211, 0.01]    653
      -15         15 all   gbm 7780 -0.0246  0.0405      0.1829 [-0.069, 0.435]    484     -0.0969   [-0.26, 0.069]    449
      -15         30 60s ridge 7780 -0.0063 -0.0254     -0.1604  [-0.3, -0.019]    898      0.0600  [-0.037, 0.154]    542
      -15         30 60s   gbm 7780 -0.0190  0.0066     -0.0372 [-0.359, 0.327]    538     -0.0374  [-0.248, 0.197]    508
      -15         30 all ridge 7780 -0.0051 -0.0084      0.1071 [-0.062, 0.271]    789     -0.0998  [-0.251, 0.052]    596
      -15         30 all   gbm 7780 -0.0248  0.0147      0.0908 [-0.174, 0.397]    501     -0.4319 [-0.655, -0.221]    433
      -15         60 60s ridge 7780 -0.0019 -0.0172     -0.0822 [-0.322, 0.154]   1052      0.1698  [-0.052, 0.372]    530
      -15         60 60s   gbm 7780 -0.0199  0.0001      0.1826 [-0.137, 0.539]    605     -0.1328  [-0.523, 0.222]    497
      -15         60 all ridge 7780 -0.0030 -0.0201      0.1581 [-0.188, 0.504]    762      0.2074  [-0.031, 0.452]    658
      -15         60 all   gbm 7780 -0.0280  0.0045      0.1813 [-0.179, 0.647]    491     -0.2130  [-0.515, 0.097]    453
       -5          5 60s ridge 7780 -0.0010  0.0835      0.0649 [-0.001, 0.135]    771     -0.0856   [-0.14, -0.02]    590
       -5          5 60s   gbm 7780 -0.0211  0.0593      0.0920 [-0.009, 0.185]    565     -0.0914 [-0.168, -0.006]    525
       -5          5 all ridge 7780 -0.0093  0.0557     -0.0016  [-0.077, 0.08]    916     -0.0891  [-0.195, 0.017]    578
       -5          5 all   gbm 7780 -0.0205  0.0737      0.0185 [-0.097, 0.109]    486     -0.1117 [-0.189, -0.032]    394
       -5         15 60s ridge 7780 -0.0001  0.0116     -0.0518 [-0.214, 0.086]    830     -0.1231    [-0.232, 0.0]    593
       -5         15 60s   gbm 7780 -0.0268  0.0172      0.0830  [-0.143, 0.36]    542     -0.0822  [-0.256, 0.105]    566
       -5         15 all ridge 7780  0.0071  0.0456      0.1436  [0.011, 0.272]    773     -0.1786 [-0.304, -0.049]    627
       -5         15 all   gbm 7780 -0.0281  0.0375      0.1156 [-0.142, 0.399]    480     -0.1302  [-0.336, 0.095]    434
       -5         30 60s ridge 7780 -0.0031  0.0180     -0.1189  [-0.323, 0.09]    883     -0.2299 [-0.394, -0.056]    572
       -5         30 60s   gbm 7780 -0.0262 -0.0031     -0.0974 [-0.399, 0.181]    508     -0.2769  [-0.539, 0.014]    484
       -5         30 all ridge 7780  0.0047  0.0321      0.0339 [-0.193, 0.242]    752     -0.2037 [-0.397, -0.024]    648
       -5         30 all   gbm 7780 -0.0327  0.0244     -0.1392  [-0.478, 0.23]    474     -0.4711 [-0.815, -0.134]    398
       -5         60 60s ridge 7780  0.0007  0.0056     -0.0818 [-0.465, 0.315]    727     -0.2605   [-0.58, 0.052]    526
       -5         60 60s   gbm 7780 -0.0272  0.0060     -0.0605 [-0.334, 0.263]    537     -0.0082  [-0.303, 0.346]    552
       -5         60 all ridge 7780  0.0067  0.0097      0.2617 [-0.043, 0.583]    705     -0.2361 [-0.462, -0.032]    667
       -5         60 all   gbm 7780 -0.0370  0.0178      0.0039 [-0.369, 0.424]    509     -0.0463    [-0.5, 0.381]    432
        0          5 60s ridge 7780 -0.0062  0.0585      0.1075 [-0.116, 0.358]    586     -0.0580    [-0.13, 0.01]    853
        0          5 60s   gbm 7780 -0.0375  0.0223      0.0291 [-0.125, 0.209]    532      0.0302  [-0.047, 0.116]    546
        0          5 all ridge 7780 -0.0002  0.0782      0.1835 [-0.006, 0.363]    556     -0.1422  [-0.24, -0.043]    763
        0          5 all   gbm 7780 -0.0369  0.0292      0.1388 [-0.037, 0.331]    436      0.0184  [-0.137, 0.158]    462
        0         15 60s ridge 7780  0.0018  0.0333     -0.0158 [-0.107, 0.072]   1359     -0.1695 [-0.277, -0.063]    528
        0         15 60s   gbm 7780 -0.0227  0.0160      0.0717 [-0.148, 0.286]    579     -0.1124  [-0.289, 0.071]    525
        0         15 all ridge 7780  0.0118  0.0733      0.1391 [-0.074, 0.351]    744     -0.2343 [-0.378, -0.105]    589
        0         15 all   gbm 7780 -0.0401  0.0126      0.0171 [-0.151, 0.208]    498     -0.0822   [-0.35, 0.156]    432
        0         30 60s ridge 7780  0.0000  0.0176      0.0537 [-0.182, 0.316]    949     -0.4102 [-0.633, -0.189]    512
        0         30 60s   gbm 7780 -0.0198 -0.0074      0.0839 [-0.227, 0.473]    560     -0.1670  [-0.339, 0.027]    485
        0         30 all ridge 7780  0.0041  0.0351      0.0863 [-0.162, 0.339]    776     -0.3128 [-0.551, -0.064]    601
        0         30 all   gbm 7780 -0.0377  0.0122     -0.0835 [-0.483, 0.282]    461     -0.1385  [-0.445, 0.234]    408
        0         60 60s ridge 7780  0.0009  0.0086      0.0449 [-0.337, 0.486]    680     -0.0490   [-0.491, 0.34]    520
        0         60 60s   gbm 7780 -0.0287 -0.0119      0.1579 [-0.193, 0.576]    554     -0.2118   [-0.561, 0.12]    517
        0         60 all ridge 7780  0.0003  0.0186      0.1254 [-0.211, 0.473]    662     -0.2366 [-0.495, -0.008]    617
        0         60 all   gbm 7780 -0.0365  0.0154     -0.1529  [-0.52, 0.185]    507      0.0883  [-0.336, 0.531]    402

-- paired MSE: 60s-window set vs all windows --
 offset_s  horizon_s model  sessions  mse_gain_pct  t_sessions   ci_lo   ci_hi  b_better_sessions
      -30          5 ridge        20       -0.4895     -1.5950 -0.0090  0.0007             0.4000
      -30          5   gbm        20       -0.7487     -1.1052 -0.0176  0.0035             0.4500
      -30         15 ridge        20       -0.1584     -1.4857 -0.0089  0.0010             0.4000
      -30         15   gbm        20       -0.0824     -0.0888 -0.0451  0.0405             0.5000
      -30         30 ridge        20       -0.0968     -0.2790 -0.0313  0.0276             0.3500
      -30         30   gbm        20       -1.0522     -0.9094 -0.1518  0.0398             0.3000
      -30         60 ridge        20        0.3022      0.2919 -0.1364  0.2108             0.5500
      -30         60   gbm        20       -1.5986     -1.6239 -0.3312 -0.0079             0.3500
      -15          5 ridge        20       -0.1201     -0.5701 -0.0034  0.0017             0.4000
      -15          5   gbm        20        0.0016      0.0022 -0.0101  0.0089             0.4500
      -15         15 ridge        20       -0.0295     -0.1088 -0.0101  0.0113             0.3500
      -15         15   gbm        20        1.0585      1.5252 -0.0047  0.0501             0.6000
      -15         30 ridge        20        0.1156      0.2772 -0.0294  0.0434             0.4000
      -15         30   gbm        20       -0.5620     -0.8004 -0.0907  0.0321             0.5500
      -15         60 ridge        20       -0.1131     -0.2585 -0.0774  0.0786             0.3000
      -15         60   gbm        20       -0.7940     -1.4815 -0.1743  0.0180             0.5500
       -5          5 ridge        20       -0.8258     -2.8845 -0.0100 -0.0022             0.3000
       -5          5   gbm        20        0.0587      0.1109 -0.0069  0.0079             0.4500
       -5         15 ridge        20        0.7176      1.3242 -0.0082  0.0466             0.6000
       -5         15   gbm        20       -0.1201     -0.1220 -0.0543  0.0438             0.5500
       -5         30 ridge        20        0.7731      1.1879 -0.0163  0.1003             0.5000
       -5         30   gbm        20       -0.6333     -0.8150 -0.1116  0.0361             0.5500
       -5         60 ridge        20        0.5949      0.8635 -0.0554  0.1848             0.4500
       -5         60   gbm        20       -0.9589     -1.2948 -0.2217  0.0366             0.4000
        0          5 ridge        20        0.5959      1.8261 -0.0001  0.0138             0.6500
        0          5   gbm        20        0.0616      0.0821 -0.0148  0.0184             0.5000
        0         15 ridge        20        1.0048      1.5587 -0.0047  0.0641             0.6000
        0         15   gbm        20       -1.7009     -2.1448 -0.0879 -0.0038             0.3500
        0         30 ridge        20        0.4094      0.5942 -0.0401  0.0887             0.6000
        0         30   gbm        20       -1.7546     -2.9079 -0.1453 -0.0341             0.2500
        0         60 ridge        20       -0.0614     -0.2285 -0.0549  0.0417             0.5000
        0         60   gbm        20       -0.7587     -1.2462 -0.1776  0.0353             0.3500
```

#### reports/transition_diag_RGTI.log

```
== significant tests by feature (count of offset x horizon cells, mean IC, sign agreement)
                              cells  mean_ic  min_ic  max_ic  best_q
kind         feature                                                
raw          px_vs_mid_sp        16   0.0638  0.0328  0.1091  0.0025
             dmid_15s_c          13  -0.0384 -0.0483 -0.0252  0.0025
             dmid_30s_c          13  -0.0409 -0.0640 -0.0238  0.0025
             dmid_5s_c           13  -0.0370 -0.0582 -0.0243  0.0025
             dmid_60s_c           8  -0.0271 -0.0342 -0.0228  0.0025
             dpx_30s_c            6  -0.0389 -0.0463 -0.0306  0.0025
             imb_5s               6   0.0260  0.0234  0.0304  0.0042
             dpx_15s_c            5  -0.0285 -0.0326 -0.0239  0.0025
             dpx_60s_c            1  -0.0220 -0.0220 -0.0220  0.0496
             logn_15s             1   0.0230  0.0230  0.0230  0.0194
             logn_30s             1   0.0237  0.0237  0.0237  0.0042
             sec_since_print      1  -0.0253 -0.0253 -0.0253  0.0254
resid_on_60s dmid_30s_c           4  -0.0515 -0.0658 -0.0345  0.0025
             dpx_30s_c            4  -0.0492 -0.0655 -0.0326  0.0025
             imb_5s               4   0.0245  0.0206  0.0289  0.0025
             dmid_15s_c           3  -0.0384 -0.0405 -0.0354  0.0042
             dmid_5s_c            3  -0.0413 -0.0460 -0.0338  0.0025
             dpx_5s_c             3  -0.0367 -0.0410 -0.0322  0.0060
             dpx_15s_c            2  -0.0359 -0.0376 -0.0341  0.0130
             flips_30s            2  -0.0474 -0.0513 -0.0434  0.0072

== every significant test, horizon 5s and 15s
 offset_s  horizon_s         kind      feature      ic   ci_lo   ci_hi   q_bh  blocks_same_sign
      -30          5          raw    dmid_5s_c -0.0307 -0.0508 -0.0105 0.0072                 5
      -30          5          raw       imb_5s  0.0255  0.0121  0.0392 0.0087                 4
      -30          5          raw px_vs_mid_sp  0.1091  0.0933  0.1254 0.0025                 5
      -30          5 resid_on_60s       imb_5s  0.0229  0.0115  0.0346 0.0116                 5
      -15          5          raw    dmid_5s_c -0.0582 -0.0746 -0.0417 0.0025                 5
      -15          5          raw   dmid_15s_c -0.0425 -0.0654 -0.0207 0.0025                 5
      -15          5          raw   dmid_30s_c -0.0294 -0.0500 -0.0094 0.0181                 4
      -15          5          raw       imb_5s  0.0238  0.0111  0.0360 0.0216                 5
      -15          5          raw px_vs_mid_sp  0.1070  0.0878  0.1260 0.0025                 5
      -15          5 resid_on_60s    dmid_5s_c -0.0460 -0.0693 -0.0230 0.0042                 5
      -15          5 resid_on_60s     dpx_5s_c -0.0410 -0.0633 -0.0194 0.0060                 5
      -15          5 resid_on_60s   dmid_15s_c -0.0392 -0.0633 -0.0142 0.0168                 5
      -15          5 resid_on_60s    dpx_15s_c -0.0376 -0.0590 -0.0157 0.0130                 5
       -5          5          raw    dmid_5s_c -0.0415 -0.0654 -0.0188 0.0025                 5
       -5          5          raw       imb_5s  0.0234  0.0082  0.0389 0.0130                 5
       -5          5          raw px_vs_mid_sp  0.1042  0.0894  0.1200 0.0025                 5
        0          5          raw   dmid_30s_c -0.0545 -0.0764 -0.0314 0.0025                 4
        0          5          raw    dmid_5s_c -0.0517 -0.0733 -0.0277 0.0025                 4
        0          5          raw   dmid_15s_c -0.0410 -0.0644 -0.0173 0.0025                 4
        0          5          raw    dpx_30s_c -0.0365 -0.0580 -0.0135 0.0042                 4
        0          5          raw px_vs_mid_sp  0.0827  0.0658  0.0987 0.0025                 5
        0          5 resid_on_60s   dmid_30s_c -0.0588 -0.0883 -0.0297 0.0025                 5
        0          5 resid_on_60s    dpx_30s_c -0.0583 -0.0865 -0.0296 0.0025                 5
        0          5 resid_on_60s   dmid_15s_c -0.0405 -0.0714 -0.0116 0.0042                 5
      -30         15          raw   dmid_15s_c -0.0263 -0.0482 -0.0047 0.0254                 5
      -30         15          raw   dmid_30s_c -0.0238 -0.0428 -0.0054 0.0496                 4
      -30         15          raw       imb_5s  0.0271  0.0100  0.0446 0.0060                 4
      -30         15          raw px_vs_mid_sp  0.0859  0.0708  0.1004 0.0025                 5
      -30         15 resid_on_60s       imb_5s  0.0257  0.0102  0.0403 0.0025                 5
      -15         15          raw   dmid_15s_c -0.0364 -0.0568 -0.0166 0.0025                 5
      -15         15          raw   dmid_30s_c -0.0300 -0.0504 -0.0093 0.0116                 5
      -15         15          raw    dmid_5s_c -0.0287 -0.0425 -0.0147 0.0116                 5
      -15         15          raw   dmid_60s_c -0.0280 -0.0451 -0.0113 0.0142                 5
      -15         15          raw       imb_5s  0.0256  0.0110  0.0413 0.0072                 5
      -15         15          raw px_vs_mid_sp  0.0658  0.0502  0.0816 0.0025                 5
      -15         15 resid_on_60s       imb_5s  0.0206  0.0062  0.0360 0.0328                 5
       -5         15          raw   dmid_30s_c -0.0486 -0.0669 -0.0303 0.0025                 5
       -5         15          raw    dmid_5s_c -0.0424 -0.0639 -0.0203 0.0025                 5
       -5         15          raw   dmid_15s_c -0.0369 -0.0555 -0.0183 0.0025                 5
       -5         15          raw    dpx_30s_c -0.0306 -0.0492 -0.0124 0.0042                 5
       -5         15          raw   dmid_60s_c -0.0237 -0.0391 -0.0066 0.0425                 4
       -5         15          raw px_vs_mid_sp  0.0643  0.0487  0.0812 0.0025                 5
       -5         15 resid_on_60s   dmid_30s_c -0.0468 -0.0818 -0.0139 0.0025                 4
       -5         15 resid_on_60s    dpx_30s_c -0.0406 -0.0720 -0.0108 0.0104                 4
       -5         15 resid_on_60s    dmid_5s_c -0.0338 -0.0641 -0.0045 0.0293                 5
       -5         15 resid_on_60s     dpx_5s_c -0.0322 -0.0606 -0.0052 0.0321                 5
        0         15          raw   dmid_30s_c -0.0640 -0.0818 -0.0455 0.0025                 5
        0         15          raw    dmid_5s_c -0.0487 -0.0635 -0.0326 0.0025                 5
        0         15          raw   dmid_15s_c -0.0483 -0.0680 -0.0295 0.0025                 5
        0         15          raw    dpx_30s_c -0.0463 -0.0651 -0.0272 0.0025                 5
        0         15          raw    dpx_15s_c -0.0239 -0.0409 -0.0063 0.0449                 4
        0         15          raw px_vs_mid_sp  0.0719  0.0561  0.0879 0.0025                 5
        0         15 resid_on_60s   dmid_30s_c -0.0658 -0.0938 -0.0383 0.0025                 5
        0         15 resid_on_60s    dpx_30s_c -0.0655 -0.0915 -0.0398 0.0025                 5
        0         15 resid_on_60s    dmid_5s_c -0.0440 -0.0719 -0.0153 0.0025                 5
        0         15 resid_on_60s     dpx_5s_c -0.0368 -0.0627 -0.0099 0.0072                 5
        0         15 resid_on_60s   dmid_15s_c -0.0354 -0.0670 -0.0064 0.0408                 5

== target distribution by offset (cents of MID). top/bot means in the OOS table are NOT relative to these
 offset_s  horizon_s     n  mean_c   sd_c  mean_abs_c  nonzero   p05_c  p95_c
      -30          5 15171 -0.0059 0.9921      0.5152   0.3918 -1.0000 1.0000
      -30         15 15171  0.0050 1.6495      0.9835   0.5907 -2.0000 2.0000
      -30         30 15171  0.0314 2.2758      1.4304   0.7066 -3.0000 3.0000
      -30         60 15171  0.0060 3.3158      2.1239   0.8005 -5.0000 5.0000
      -15          5 15171  0.0027 0.8742      0.4553   0.3639 -1.0000 1.0000
      -15         15 15171  0.0264 1.5520      0.9488   0.5833 -2.0000 2.0000
      -15         30 15171  0.0265 2.3838      1.5183   0.7224 -3.0000 3.5000
      -15         60 15171  0.0041 3.2882      2.1420   0.7996 -5.0000 5.0000
       -5          5 15171 -0.0017 0.9189      0.4910   0.3824 -1.0000 1.0000
       -5         15 15171  0.0027 1.8198      1.1129   0.6306 -3.0000 3.0000
       -5         30 15171 -0.0051 2.4519      1.5587   0.7261 -4.0000 3.7500
       -5         60 15171 -0.0009 3.3136      2.1538   0.8019 -5.0000 5.0000
        0          5 15171  0.0189 1.2097      0.6628   0.4623 -2.0000 2.0000
        0         15 15171  0.0001 1.8735      1.1365   0.6343 -3.0000 3.0000
        0         30 15171 -0.0254 2.5061      1.5784   0.7282 -4.0000 3.5000
        0         60 15171  0.0002 3.3316      2.1653   0.8051 -5.0000 5.0000

== staleness: seconds since the last print at the anchor (mid is only observed at prints)
           count  mean   std   min   50%   90%   99%    max
offset                                                     
-30    15171.000 0.798 0.938 0.000 0.488 1.936 4.321 12.968
-15    15171.000 0.820 0.970 0.000 0.504 1.948 4.798  9.662
-5     15171.000 0.810 0.929 0.000 0.510 1.915 4.439 12.779
 0     15171.000 0.814 0.951 0.000 0.496 1.948 4.633 11.120

== per-session mean of y_5s (drift check), first/last 5 sessions and summary
count   39.0000
mean     0.0035
std      0.0360
min     -0.0598
25%     -0.0138
50%      0.0016
75%      0.0180
max      0.0987
```

#### reports/transition_diag2_RGTI.log

```
== RGTI: 60,684 anchors, 39 sessions

A. last-print position vs its attached NBBO (share of anchors)
px_bucket
below bid (<-0.55)   0.0214
at bid               0.1551
inside               0.6468
at ask               0.1555
above ask (>0.55)    0.0212
   outside the quote = the attached quote was already stale at the print

B. mid change next 5s (cents) by last-print position, offset -15s
            bucket    n  share  mean_c   ci_lo   ci_hi  minus_all_c    d_lo    d_hi
below bid (<-0.55)  317 0.0209 -0.0063 -0.0765  0.0625      -0.0090 -0.0792  0.0593
            at bid 2335 0.1539 -0.1683 -0.2061 -0.1311      -0.1710 -0.2009 -0.1397
            inside 9857 0.6497  0.0065 -0.0095  0.0222       0.0038 -0.0050  0.0128
            at ask 2331 0.1536  0.1529  0.1228  0.1838       0.1502  0.1226  0.1778
 above ask (>0.55)  331 0.0218  0.0453 -0.0392  0.1296       0.0426 -0.0445  0.1264

B. mid change next 5s (cents) by last-print position, offset 0s
            bucket    n  share  mean_c   ci_lo   ci_hi  minus_all_c    d_lo    d_hi
below bid (<-0.55)  279 0.0184 -0.0806 -0.2079  0.0383      -0.0996 -0.2173  0.0159
            at bid 2302 0.1517 -0.1064 -0.1678 -0.0398      -0.1253 -0.1704 -0.0777
            inside 9941 0.6553  0.0178 -0.0257  0.0633      -0.0012 -0.0165  0.0137
            at ask 2346 0.1546  0.1590  0.1022  0.2132       0.1401  0.0950  0.1860
 above ask (>0.55)  303 0.0200  0.0165 -0.1052  0.1483      -0.0024 -0.1372  0.1380

B. mid change next 15s (cents) by last-print position, offset -15s
            bucket    n  share  mean_c   ci_lo   ci_hi  minus_all_c    d_lo    d_hi
below bid (<-0.55)  317 0.0209 -0.0426 -0.1835  0.0952      -0.0690 -0.2106  0.0723
            at bid 2335 0.1539 -0.1060 -0.1725 -0.0427      -0.1324 -0.1966 -0.0719
            inside 9857 0.6497  0.0139 -0.0134  0.0459      -0.0124 -0.0277  0.0043
            at ask 2331 0.1536  0.2027  0.1389  0.2668       0.1763  0.1173  0.2313
 above ask (>0.55)  331 0.0218  0.1556  0.0216  0.2920       0.1292 -0.0000  0.2589

B. mid change next 15s (cents) by last-print position, offset 0s
            bucket    n  share  mean_c   ci_lo   ci_hi  minus_all_c    d_lo    d_hi
below bid (<-0.55)  279 0.0184 -0.0735 -0.2417  0.0950      -0.0736 -0.2397  0.1013
            at bid 2302 0.1517 -0.1412 -0.2458 -0.0378      -0.1413 -0.2330 -0.0456
            inside 9941 0.6553 -0.0055 -0.0521  0.0432      -0.0056 -0.0287  0.0154
            at ask 2346 0.1546  0.1677  0.0919  0.2468       0.1676  0.1069  0.2268
 above ask (>0.55)  303 0.0200  0.0281 -0.1912  0.2228       0.0280 -0.1873  0.2277

C. rank IC of px_vs_mid_sp with y_5s, split by whether the print sat at or
   inside its quote (|x|<=0.55) and by seconds since the last print
 offset_s                    subset     n     ic   ci_lo  ci_hi
      -30                       all 15171 0.1091  0.0931 0.1248
      -30 at/inside quote |x|<=0.55 14460 0.1169  0.1006 0.1343
      -30    outside quote |x|>0.55   711 0.0027 -0.0661 0.0740
      -30         print <=0.25s old  4736 0.1007  0.0764 0.1274
      -30             print >1s old  3878 0.0916  0.0650 0.1174
      -15                       all 15171 0.1070  0.0887 0.1260
      -15 at/inside quote |x|<=0.55 14523 0.1133  0.0942 0.1314
      -15    outside quote |x|>0.55   648 0.0175 -0.0654 0.1061
      -15         print <=0.25s old  4581 0.1166  0.0928 0.1465
      -15             print >1s old  3948 0.0822  0.0512 0.1144
       -5                       all 15171 0.1042  0.0911 0.1213
       -5 at/inside quote |x|<=0.55 14526 0.1065  0.0917 0.1224
       -5    outside quote |x|>0.55   645 0.0690 -0.0086 0.1531
       -5         print <=0.25s old  4563 0.1054  0.0833 0.1267
       -5             print >1s old  3982 0.0929  0.0625 0.1223
        0                       all 15171 0.0827  0.0677 0.0980
        0 at/inside quote |x|<=0.55 14589 0.0862  0.0696 0.1023
        0    outside quote |x|>0.55   582 0.0357 -0.0439 0.1192
        0         print <=0.25s old  4604 0.0789  0.0529 0.1097
        0             print >1s old  3951 0.0832  0.0577 0.1119
   bootstrap CIs in B-D are per row and uncorrected across rows.

D1. mid change next 5s by mid change over last 5s, offset -15s
bucket    n  share  mean_c   ci_lo   ci_hi  minus_all_c    d_lo    d_hi
 <=-1c 2680 0.1767  0.0731  0.0384  0.1068       0.0704  0.0410  0.1000
 -0.5c  147 0.0097 -0.0714 -0.3160  0.1645      -0.0741 -0.3161  0.1612
     0 9428 0.6214 -0.0008 -0.0158  0.0133      -0.0035 -0.0167  0.0095
 +0.5c  152 0.0100  0.1053 -0.1395  0.3237       0.1026 -0.1353  0.3151
 >=+1c 2764 0.1822 -0.0554 -0.0994 -0.0156      -0.0581 -0.0937 -0.0256

D2. mid change next 15s by mid change over last 30s, offset -15s
     bucket    n  share  mean_c   ci_lo  ci_hi  minus_all_c    d_lo   d_hi
      <=-2c 2612 0.1722  0.0580 -0.0089 0.1253       0.0316 -0.0282 0.0929
-1.5..-0.5c 2885 0.1902  0.0312 -0.0116 0.0743       0.0048 -0.0290 0.0384
          0 4311 0.2842  0.0155 -0.0184 0.0475      -0.0109 -0.0400 0.0163
+0.5..+1.5c 2787 0.1837  0.0022 -0.0492 0.0547      -0.0242 -0.0725 0.0263
      >=+2c 2576 0.1698  0.0334 -0.0457 0.1129       0.0070 -0.0623 0.0782

D3. mid change next 5s by signed-volume imbalance quintile (last 5s), offset -15s
 bucket    n  share  mean_c   ci_lo  ci_hi  minus_all_c    d_lo    d_hi
q1 sell 3035 0.2001 -0.0193 -0.0434 0.0052      -0.0220 -0.0443 -0.0002
     q2 3034 0.2000  0.0036 -0.0231 0.0308       0.0009 -0.0250  0.0262
     q3 3034 0.2000 -0.0157 -0.0624 0.0271      -0.0184 -0.0551  0.0183
     q4 3034 0.2000  0.0147 -0.0186 0.0473       0.0120 -0.0195  0.0412
 q5 buy 3034 0.2000  0.0302  0.0099 0.0505       0.0275  0.0134  0.0412

D1. mid change next 5s by mid change over last 5s, offset 0s
bucket    n  share  mean_c   ci_lo  ci_hi  minus_all_c    d_lo    d_hi
 <=-1c 2738 0.1805  0.0904  0.0230 0.1637       0.0715  0.0136  0.1307
 -0.5c  140 0.0092  0.1143 -0.2465 0.4837       0.0954 -0.2556  0.4443
     0 9369 0.6176  0.0138 -0.0182 0.0502      -0.0051 -0.0233  0.0134
 +0.5c  131 0.0086 -0.0115 -0.4559 0.3937      -0.0304 -0.4607  0.3693
 >=+1c 2793 0.1841 -0.0374 -0.1119 0.0364      -0.0563 -0.1051 -0.0109

D2. mid change next 15s by mid change over last 30s, offset 0s
     bucket    n  share  mean_c   ci_lo   ci_hi  minus_all_c    d_lo    d_hi
      <=-2c 2425 0.1598  0.1515  0.0441  0.2594       0.1514  0.0604  0.2382
-1.5..-0.5c 2803 0.1848  0.0863  0.0198  0.1567       0.0862  0.0346  0.1383
          0 4451 0.2934 -0.0112 -0.0506  0.0327      -0.0113 -0.0468  0.0220
+0.5..+1.5c 2940 0.1938 -0.0551 -0.1268  0.0228      -0.0552 -0.1139  0.0024
      >=+2c 2552 0.1682 -0.1552 -0.2310 -0.0759      -0.1553 -0.2245 -0.0880

D3. mid change next 5s by signed-volume imbalance quintile (last 5s), offset 0s
 bucket    n  share  mean_c   ci_lo  ci_hi  minus_all_c    d_lo    d_hi
q1 sell 3035 0.2001 -0.0214 -0.0622 0.0199      -0.0403 -0.0723 -0.0094
     q2 3034 0.2000  0.0417 -0.0218 0.1095       0.0228 -0.0259  0.0716
     q3 3034 0.2000 -0.0031 -0.0596 0.0600      -0.0220 -0.0615  0.0200
     q4 3034 0.2000  0.0254 -0.0273 0.0835       0.0065 -0.0326  0.0453
 q5 buy 3034 0.2000  0.0521  0.0069 0.1001       0.0332  0.0033  0.0607
```

#### reports/transition2_open_RGTI.log

```
== RGTI OPEN: 90,792 rows (388 minutes x 6 N x 39 sessions)
  sanity y_rest_px_c            nonzero 0.920  unique 2,179  nan 0.0000
  sanity y_rest_c               nonzero 0.706  unique 172  nan 0.0000
  sanity y_next_c               nonzero 0.805  unique 236  nan 0.0000
  sanity y_restnext_c           nonzero 0.834  unique 256  nan 0.0000
  sanity first_dmid_c           nonzero 0.728  unique 190  nan 0.0000
  sanity prior_dmid_60s_c       nonzero 0.803  unique 246  nan 0.0026

-- targets (cents) by N --
 N       target     n  mean_c   sd_c  mean_abs_c  nonzero   p05_c  p95_c
 5  y_rest_px_c 15132 -0.0205 3.1556      2.1079   0.9478 -4.8045 4.5000
 5     y_rest_c 15132 -0.0171 3.0853      2.0246   0.7937 -4.5000 4.0000
 5     y_next_c 15132 -0.0097 3.2406      2.1407   0.8046 -5.0000 5.0000
 5 y_restnext_c 15132 -0.0268 4.3576      2.9450   0.8605 -7.0000 6.0000
10  y_rest_px_c 15132 -0.0021 3.0197      2.0095   0.9423 -4.5000 4.5000
10     y_rest_c 15132 -0.0028 2.9330      1.9139   0.7790 -4.0000 4.0000
10     y_next_c 15132 -0.0097 3.2406      2.1407   0.8046 -5.0000 5.0000
10 y_restnext_c 15132 -0.0126 4.2429      2.8670   0.8559 -6.0000 6.0000
15  y_rest_px_c 15132  0.0028 2.8403      1.8898   0.9408 -4.1700 4.0000
15     y_rest_c 15132  0.0015 2.7675      1.7935   0.7684 -4.0000 4.0000
15     y_next_c 15132 -0.0097 3.2406      2.1407   0.8046 -5.0000 5.0000
15 y_restnext_c 15132 -0.0082 4.1466      2.7888   0.8493 -6.0000 6.0000
20  y_rest_px_c 15132 -0.0105 2.6886      1.7894   0.9335 -4.0000 4.0000
20     y_rest_c 15132 -0.0065 2.5981      1.6738   0.7481 -4.0000 4.0000
20     y_next_c 15132 -0.0097 3.2406      2.1407   0.8046 -5.0000 5.0000
20 y_restnext_c 15132 -0.0163 4.0360      2.7117   0.8478 -6.0000 6.0000
30  y_rest_px_c 15132  0.0352 2.3611      1.5620   0.9199 -3.5000 3.5000
30     y_rest_c 15132  0.0268 2.2215      1.4142   0.7060 -3.0000 3.0000
30     y_next_c 15132 -0.0097 3.2406      2.1407   0.8046 -5.0000 5.0000
30 y_restnext_c 15132  0.0171 3.8343      2.5576   0.8341 -6.0000 6.0000
45  y_rest_px_c 15132  0.0262 1.6963      1.1263   0.8925 -2.5000 2.5000
45     y_rest_c 15132  0.0222 1.5235      0.9383   0.5822 -2.0000 2.0000
45     y_next_c 15132 -0.0097 3.2406      2.1407   0.8046 -5.0000 5.0000
45 y_restnext_c 15132  0.0125 3.5429      2.3502   0.8212 -5.0000 5.0000
  N=5s done (51s)
  N=10s done (94s)
  N=15s done (135s)
  N=20s done (178s)
  N=30s done (220s)
  N=45s done (264s)

-- CLOSE PRINT vs MID CLOSE as the target (rest of minute), raw IC --
   the trade-price version carries bid-ask bounce; it is NOT evidence of prediction
                   ic_tradeclose                                         ic_midclose                                        
N                             5       10      15      20      30      45          5       10      15      20      30      45
feature                                                                                                                     
first_dmid_c             -0.0086 -0.0179 -0.0066 -0.0033 -0.0076 -0.0143     -0.0246 -0.0314 -0.0213 -0.0229 -0.0249 -0.0299
first_dpx_c              -0.0758 -0.0854 -0.0735 -0.0755 -0.0801 -0.0802     -0.0046 -0.0102  0.0002 -0.0103 -0.0131 -0.0125
first_empty               0.0020  0.0046     NaN     NaN     NaN     NaN      0.0014  0.0066     NaN     NaN     NaN     NaN
first_flips               0.0058  0.0134  0.0132  0.0092  0.0126  0.0142      0.0143  0.0166  0.0147  0.0110  0.0127  0.0130
first_imb                -0.0168 -0.0055 -0.0064 -0.0049 -0.0055 -0.0083     -0.0017 -0.0037 -0.0054 -0.0048 -0.0058 -0.0066
first_logn                0.0050  0.0062  0.0069  0.0061  0.0154  0.0138      0.0079  0.0062  0.0109  0.0078  0.0160  0.0130
first_pos_in_range       -0.0977 -0.1101 -0.1103 -0.1259 -0.1255 -0.1365     -0.0060 -0.0042 -0.0063 -0.0221 -0.0179 -0.0195
first_px_vs_mid_sp       -0.1262 -0.1229 -0.1290 -0.1619 -0.1722 -0.2301      0.0465  0.0626  0.0686  0.0449  0.0601  0.0662
first_range_c            -0.0027 -0.0002  0.0011 -0.0013  0.0122  0.0125      0.0045 -0.0004  0.0013  0.0040  0.0098  0.0122

-- IC summary: significant = q_bh<0.05 and >=4/5 blocks same sign --
                                tests  significant  max_abs_ic
N  target       kind                                          
5  y_next_c     raw                 9            0      0.0218
                resid_on_prior      9            0      0.0148
   y_rest_c     raw                 9            1      0.0465
                resid_on_prior      9            0      0.0163
   y_restnext_c raw                 9            1      0.0261
                resid_on_prior      9            0      0.0267
10 y_next_c     raw                 9            0      0.0183
                resid_on_prior      9            0      0.0097
   y_rest_c     raw                 9            2      0.0626
                resid_on_prior      9            1      0.0264
   y_restnext_c raw                 9            1      0.0596
                resid_on_prior      9            0      0.0232
15 y_next_c     raw                 9            0      0.0163
                resid_on_prior      9            0      0.0146
   y_rest_c     raw                 9            1      0.0686
                resid_on_prior      9            1      0.0462
   y_restnext_c raw                 9            1      0.0444
                resid_on_prior      9            1      0.0309
20 y_next_c     raw                 9            0      0.0210
                resid_on_prior      9            0      0.0162
   y_rest_c     raw                 9            1      0.0449
                resid_on_prior      9            0      0.0190
   y_restnext_c raw                 9            0      0.0214
                resid_on_prior      9            0      0.0090
30 y_next_c     raw                 9            0      0.0176
                resid_on_prior      9            0      0.0136
   y_rest_c     raw                 9            1      0.0601
                resid_on_prior      9            1      0.0280
   y_restnext_c raw                 9            1      0.0350
                resid_on_prior      9            0      0.0168
45 y_next_c     raw                 9            0      0.0154
                resid_on_prior      9            0      0.0170
   y_rest_c     raw                 9            2      0.0662
                resid_on_prior      9            1      0.0427
   y_restnext_c raw                 9            1      0.0377
                resid_on_prior      9            0      0.0158

-- every significant test --
 N       target           kind            feature      ic   ci_lo   ci_hi   q_bh  blocks_same_sign
 5     y_rest_c            raw first_px_vs_mid_sp  0.0465  0.0336  0.0590 0.0043                 5
 5 y_restnext_c            raw first_px_vs_mid_sp  0.0261  0.0116  0.0414 0.0247                 5
10     y_rest_c            raw       first_dmid_c -0.0314 -0.0489 -0.0132 0.0267                 4
10     y_rest_c            raw first_px_vs_mid_sp  0.0626  0.0446  0.0792 0.0043                 5
10     y_rest_c resid_on_prior first_px_vs_mid_sp  0.0264  0.0114  0.0440 0.0120                 5
10 y_restnext_c            raw first_px_vs_mid_sp  0.0596  0.0446  0.0761 0.0043                 5
15     y_rest_c            raw first_px_vs_mid_sp  0.0686  0.0537  0.0844 0.0043                 5
15     y_rest_c resid_on_prior first_px_vs_mid_sp  0.0462  0.0292  0.0636 0.0043                 5
15 y_restnext_c            raw first_px_vs_mid_sp  0.0444  0.0288  0.0609 0.0043                 5
15 y_restnext_c resid_on_prior first_px_vs_mid_sp  0.0309  0.0150  0.0473 0.0043                 5
20     y_rest_c            raw first_px_vs_mid_sp  0.0449  0.0301  0.0591 0.0043                 5
30     y_rest_c            raw first_px_vs_mid_sp  0.0601  0.0431  0.0760 0.0043                 5
30     y_rest_c resid_on_prior first_px_vs_mid_sp  0.0280  0.0145  0.0418 0.0043                 4
30 y_restnext_c            raw first_px_vs_mid_sp  0.0350  0.0183  0.0498 0.0043                 5
45     y_rest_c            raw       first_dmid_c -0.0299 -0.0466 -0.0130 0.0187                 5
45     y_rest_c            raw first_px_vs_mid_sp  0.0662  0.0504  0.0824 0.0043                 5
45     y_rest_c resid_on_prior first_px_vs_mid_sp  0.0427  0.0267  0.0593 0.0043                 5
45 y_restnext_c            raw first_px_vs_mid_sp  0.0377  0.0202  0.0550 0.0043                 5

-- out of sample --
 N       target         set model    n  r2_oos  ic_oos  top_mean_c           top_ci  n_top  bot_mean_c           bot_ci  n_bot
 5     y_rest_c       prior ridge 7760  0.0003  0.0092     -0.0909   [-0.37, 0.226]    616     -0.4006 [-0.798, -0.067]    513
 5     y_rest_c       prior   gbm 7760 -0.0202  0.0018      0.0246  [-0.383, 0.395]    629     -0.0407  [-0.345, 0.247]    528
 5     y_rest_c prior+first ridge 7760 -0.0014 -0.0075     -0.1413  [-0.377, 0.136]    644     -0.3142  [-0.597, -0.05]    514
 5     y_rest_c prior+first   gbm 7760 -0.0208  0.0324      0.2376  [-0.073, 0.566]    526     -0.2911  [-0.656, 0.086]    438
 5     y_next_c       prior ridge 7760 -0.0009 -0.0206     -0.1433  [-0.557, 0.239]    499      0.0283    [-0.1, 0.165]    882
 5     y_next_c       prior   gbm 7760 -0.0264  0.0006     -0.4190 [-0.707, -0.081]    574     -0.0623  [-0.256, 0.119]    530
 5     y_next_c prior+first ridge 7760 -0.0023  0.0025      0.1327   [-0.183, 0.44]    633     -0.0514  [-0.299, 0.118]    808
 5     y_next_c prior+first   gbm 7760 -0.0375 -0.0008     -0.1921  [-0.487, 0.075]    453     -0.0806  [-0.435, 0.314]    515
 5 y_restnext_c       prior ridge 7760 -0.0001  0.0011     -0.3295  [-0.911, 0.266]    560     -0.6217 [-0.907, -0.277]    534
 5 y_restnext_c       prior   gbm 7760 -0.0255 -0.0132     -0.0910    [-0.46, 0.33]    577     -0.1269  [-0.549, 0.305]    520
 5 y_restnext_c prior+first ridge 7760 -0.0015  0.0010     -0.0556   [-0.436, 0.37]    648     -0.2164  [-0.585, 0.166]    587
 5 y_restnext_c prior+first   gbm 7760 -0.0262  0.0052      0.1158   [-0.36, 0.537]    505     -0.3071  [-0.788, 0.116]    464
10     y_rest_c       prior ridge 7760 -0.0010  0.0050     -0.0793  [-0.357, 0.229]    624     -0.1340  [-0.532, 0.215]    515
10     y_rest_c       prior   gbm 7760 -0.0292 -0.0117     -0.1445  [-0.376, 0.096]    602      0.1472  [-0.186, 0.499]    564
10     y_rest_c prior+first ridge 7760 -0.0032  0.0129     -0.0297  [-0.302, 0.254]    623      0.0669  [-0.375, 0.463]    531
10     y_rest_c prior+first   gbm 7760 -0.0243  0.0231      0.0561  [-0.326, 0.457]    517     -0.1247  [-0.408, 0.128]    425
10     y_next_c       prior ridge 7760 -0.0009 -0.0206     -0.1433  [-0.557, 0.239]    499      0.0283    [-0.1, 0.165]    882
10     y_next_c       prior   gbm 7760 -0.0264  0.0006     -0.4190 [-0.707, -0.081]    574     -0.0623  [-0.256, 0.119]    530
10     y_next_c prior+first ridge 7760 -0.0019 -0.0117     -0.0157  [-0.305, 0.276]    604     -0.1047  [-0.408, 0.151]    659
10     y_next_c prior+first   gbm 7760 -0.0343  0.0062     -0.1743   [-0.481, 0.18]    502     -0.1511  [-0.625, 0.267]    460
10 y_restnext_c       prior ridge 7760 -0.0007 -0.0032     -0.2059  [-0.813, 0.488]    556     -0.5168 [-0.882, -0.155]    567
10 y_restnext_c       prior   gbm 7760 -0.0301 -0.0217     -0.1609   [-0.516, 0.19]    603      0.1137   [-0.36, 0.609]    519
10 y_restnext_c prior+first ridge 7760 -0.0037  0.0046     -0.1741   [-0.59, 0.268]    632     -0.1678  [-0.537, 0.226]    569
10 y_restnext_c prior+first   gbm 7760 -0.0313  0.0082     -0.0956  [-0.467, 0.361]    523     -0.2060  [-0.585, 0.147]    398
15     y_rest_c       prior ridge 7760 -0.0004  0.0180      0.0298  [-0.296, 0.376]    570     -0.1360  [-0.464, 0.165]    559
15     y_rest_c       prior   gbm 7760 -0.0282 -0.0202     -0.0226  [-0.355, 0.324]    553      0.1060  [-0.234, 0.506]    566
15     y_rest_c prior+first ridge 7760 -0.0015  0.0469      0.0489  [-0.203, 0.337]    614     -0.2326  [-0.475, 0.001]    561
15     y_rest_c prior+first   gbm 7760 -0.0282  0.0171      0.2080   [-0.146, 0.59]    488     -0.0321  [-0.354, 0.302]    421
15     y_next_c       prior ridge 7760 -0.0009 -0.0206     -0.1433  [-0.557, 0.239]    499      0.0283    [-0.1, 0.165]    882
15     y_next_c       prior   gbm 7760 -0.0264  0.0006     -0.4190 [-0.707, -0.081]    574     -0.0623  [-0.256, 0.119]    530
15     y_next_c prior+first ridge 7760 -0.0021 -0.0187     -0.3594 [-0.566, -0.129]    665      0.2016  [-0.035, 0.451]    568
15     y_next_c prior+first   gbm 7760 -0.0244  0.0258      0.0551  [-0.225, 0.431]    490     -0.1322   [-0.468, 0.17]    450
15 y_restnext_c       prior ridge 7760 -0.0010 -0.0020     -0.1152  [-0.554, 0.421]    538     -0.1924  [-0.533, 0.143]    725
15 y_restnext_c       prior   gbm 7760 -0.0314 -0.0114     -0.2341   [-0.664, 0.22]    583      0.1519  [-0.315, 0.637]    530
15 y_restnext_c prior+first ridge 7760 -0.0025  0.0157      0.0139  [-0.306, 0.374]    612     -0.3046  [-0.696, 0.036]    614
15 y_restnext_c prior+first   gbm 7760 -0.0363  0.0045     -0.0132  [-0.489, 0.421]    491      0.1238   [-0.626, 0.81]    428
20     y_rest_c       prior ridge 7760 -0.0004  0.0127     -0.0879  [-0.353, 0.207]    597     -0.1416  [-0.485, 0.158]    512
20     y_rest_c       prior   gbm 7760 -0.0242 -0.0051     -0.0082   [-0.27, 0.267]    552      0.1143    [-0.258, 0.5]    586
20     y_rest_c prior+first ridge 7760 -0.0018  0.0237     -0.0219  [-0.182, 0.163]    707     -0.0760  [-0.292, 0.142]    559
20     y_rest_c prior+first   gbm 7760 -0.0370 -0.0108      0.1140  [-0.122, 0.314]    478      0.3104   [0.088, 0.503]    443
20     y_next_c       prior ridge 7760 -0.0009 -0.0206     -0.1433  [-0.557, 0.239]    499      0.0283    [-0.1, 0.165]    882
20     y_next_c       prior   gbm 7760 -0.0264  0.0006     -0.4190 [-0.707, -0.081]    574     -0.0623  [-0.256, 0.119]    530
20     y_next_c prior+first ridge 7760 -0.0020 -0.0179     -0.2515 [-0.443, -0.058]    670      0.0587   [-0.25, 0.372]    682
20     y_next_c prior+first   gbm 7760 -0.0336  0.0142     -0.0626  [-0.358, 0.228]    455     -0.0044  [-0.397, 0.385]    452
20 y_restnext_c       prior ridge 7760 -0.0007 -0.0022     -0.1268   [-0.735, 0.48]    544     -0.4148  [-0.75, -0.068]    575
20 y_restnext_c       prior   gbm 7760 -0.0331 -0.0118     -0.2657   [-0.622, 0.14]    574      0.4578   [0.068, 0.873]    509
20 y_restnext_c prior+first ridge 7760 -0.0029 -0.0038     -0.0170  [-0.339, 0.329]    677     -0.0451  [-0.513, 0.377]    576
20 y_restnext_c prior+first   gbm 7760 -0.0379 -0.0120     -0.1649  [-0.519, 0.227]    470      0.1220  [-0.247, 0.514]    422
30     y_rest_c       prior ridge 7760 -0.0014 -0.0005     -0.0158  [-0.289, 0.252]    568     -0.0203   [-0.27, 0.198]    517
30     y_rest_c       prior   gbm 7760 -0.0275 -0.0141     -0.0314  [-0.249, 0.158]    557      0.0965  [-0.133, 0.341]    596
30     y_rest_c prior+first ridge 7760 -0.0030  0.0087      0.1088   [-0.039, 0.27]    662      0.0601  [-0.154, 0.277]    607
30     y_rest_c prior+first   gbm 7760 -0.0285  0.0083      0.2118  [-0.083, 0.472]    465      0.0058   [-0.266, 0.25]    430
30     y_next_c       prior ridge 7760 -0.0009 -0.0206     -0.1433  [-0.557, 0.239]    499      0.0283    [-0.1, 0.165]    882
30     y_next_c       prior   gbm 7760 -0.0264  0.0006     -0.4190 [-0.707, -0.081]    574     -0.0623  [-0.256, 0.119]    530
30     y_next_c prior+first ridge 7760 -0.0007 -0.0090     -0.1316  [-0.361, 0.099]    665     -0.0550  [-0.237, 0.119]    773
30     y_next_c prior+first   gbm 7760 -0.0302  0.0007     -0.3140  [-0.497, -0.11]    492      0.0746  [-0.243, 0.397]    362
30 y_restnext_c       prior ridge 7760 -0.0011 -0.0087     -0.0470  [-0.633, 0.497]    553     -0.1276  [-0.327, 0.067]    921
30 y_restnext_c       prior   gbm 7760 -0.0341 -0.0191     -0.3295 [-0.578, -0.083]    560      0.1573  [-0.206, 0.513]    569
30 y_restnext_c prior+first ridge 7760 -0.0024 -0.0098     -0.1593  [-0.469, 0.204]    631      0.1437  [-0.243, 0.536]    654
30 y_restnext_c prior+first   gbm 7760 -0.0336  0.0020     -0.2490 [-0.455, -0.046]    482      0.3672  [-0.018, 0.811]    418
45     y_rest_c       prior ridge 7760 -0.0051 -0.0015     -0.1188  [-0.281, 0.044]    568     -0.0813  [-0.181, 0.022]    880
45     y_rest_c       prior   gbm 7760 -0.0295 -0.0078     -0.1696 [-0.304, -0.025]    616      0.0375  [-0.078, 0.159]    600
45     y_rest_c prior+first ridge 7760 -0.0087  0.0312     -0.0740  [-0.242, 0.095]    608     -0.1004    [-0.23, 0.02]    727
45     y_rest_c prior+first   gbm 7760 -0.0341  0.0344     -0.0414  [-0.315, 0.203]    471      0.0393  [-0.112, 0.184]    471
45     y_next_c       prior ridge 7760 -0.0009 -0.0206     -0.1433  [-0.557, 0.239]    499      0.0283    [-0.1, 0.165]    882
45     y_next_c       prior   gbm 7760 -0.0264  0.0006     -0.4190 [-0.707, -0.081]    574     -0.0623  [-0.256, 0.119]    530
45     y_next_c prior+first ridge 7760 -0.0012 -0.0164     -0.2110  [-0.513, 0.149]    557     -0.1589  [-0.339, 0.011]    815
45     y_next_c prior+first   gbm 7760 -0.0241  0.0151     -0.0848  [-0.431, 0.253]    454     -0.3125  [-0.612, -0.02]    456
45 y_restnext_c       prior ridge 7760 -0.0021 -0.0130     -0.3625  [-0.866, 0.172]    509     -0.0264   [-0.13, 0.059]   1741
45 y_restnext_c       prior   gbm 7760 -0.0296 -0.0047     -0.2995  [-0.725, 0.103]    591      0.2376  [-0.125, 0.584]    585
45 y_restnext_c prior+first ridge 7760 -0.0030  0.0014      0.0227   [-0.37, 0.415]    550     -0.0793  [-0.278, 0.099]    983
45 y_restnext_c prior+first   gbm 7760 -0.0288  0.0042      0.2261  [-0.248, 0.686]    491     -0.0110  [-0.347, 0.341]    454
  top/bot CIs per row, uncorrected. top/bot are NOT relative to the target mean (see targets table).

-- paired MSE (positive = larger set better) --
 N       target model     a           b  sessions  mse_gain_pct  t_sessions   ci_lo   ci_hi  b_better_sessions
 5     y_rest_c ridge prior prior+first        20       -0.1666     -1.3818 -0.0309  0.0050             0.4000
 5     y_rest_c   gbm prior prior+first        20       -0.0548     -0.1022 -0.0921  0.0751             0.5000
 5     y_next_c ridge prior prior+first        20       -0.1458     -1.0814 -0.0361  0.0094             0.5000
 5     y_next_c   gbm prior prior+first        20       -1.0790     -1.9537 -0.1929 -0.0005             0.4000
 5 y_restnext_c ridge prior prior+first        20       -0.1436     -1.3355 -0.0565  0.0074             0.4000
 5 y_restnext_c   gbm prior prior+first        20       -0.0654     -0.1231 -0.1655  0.1490             0.5500
10     y_rest_c ridge prior prior+first        20       -0.2217     -1.4597 -0.0391  0.0007             0.5500
10     y_rest_c   gbm prior prior+first        20        0.4686      0.5604 -0.0790  0.1455             0.5000
10     y_next_c ridge prior prior+first        20       -0.0985     -1.3315 -0.0211  0.0036             0.3000
10     y_next_c   gbm prior prior+first        20       -0.7736     -0.9236 -0.2159  0.0750             0.4000
10 y_restnext_c ridge prior prior+first        20       -0.2959     -1.9683 -0.0896 -0.0026             0.4000
10 y_restnext_c   gbm prior prior+first        20       -0.1092     -0.2076 -0.1549  0.1419             0.4500
15     y_rest_c ridge prior prior+first        20       -0.1136     -0.7029 -0.0292  0.0110             0.5000
15     y_rest_c   gbm prior prior+first        20        0.0022      0.0028 -0.0971  0.0907             0.6000
15     y_next_c ridge prior prior+first        20       -0.1233     -1.7331 -0.0216  0.0017             0.3000
15     y_next_c   gbm prior prior+first        20        0.1931      0.3300 -0.0799  0.1221             0.4500
15 y_restnext_c ridge prior prior+first        20       -0.1457     -1.3110 -0.0541  0.0084             0.4000
15 y_restnext_c   gbm prior prior+first        20       -0.4716     -0.6534 -0.2769  0.1399             0.5500
20     y_rest_c ridge prior prior+first        20       -0.1403     -1.1474 -0.0221  0.0042             0.5500
20     y_rest_c   gbm prior prior+first        20       -1.2541     -1.5768 -0.1601  0.0174             0.2000
20     y_next_c ridge prior prior+first        20       -0.1103     -1.6291 -0.0212  0.0016             0.3500
20     y_next_c   gbm prior prior+first        20       -0.7034     -1.1471 -0.1604  0.0503             0.2000
20 y_restnext_c ridge prior prior+first        20       -0.2140     -1.7535 -0.0628  0.0029             0.3000
20 y_restnext_c   gbm prior prior+first        20       -0.4590     -0.8653 -0.2119  0.0694             0.4500
30     y_rest_c ridge prior prior+first        20       -0.1588     -1.2303 -0.0172  0.0031             0.5000
30     y_rest_c   gbm prior prior+first        20       -0.0985     -0.1212 -0.0667  0.0618             0.5500
30     y_next_c ridge prior prior+first        20        0.0214      0.1684 -0.0172  0.0240             0.4000
30     y_next_c   gbm prior prior+first        20       -0.3699     -0.5391 -0.1504  0.0865             0.5000
30 y_restnext_c ridge prior prior+first        20       -0.1284     -0.8446 -0.0538  0.0203             0.4500
30 y_restnext_c   gbm prior prior+first        20        0.0522      0.1142 -0.1039  0.1265             0.4500
45     y_rest_c ridge prior prior+first        20       -0.3514     -0.8761 -0.0243  0.0067             0.5500
45     y_rest_c   gbm prior prior+first        20       -0.4465     -0.3896 -0.0575  0.0319             0.5000
45     y_next_c ridge prior prior+first        20       -0.0343     -0.1424 -0.0389  0.0408             0.2500
45     y_next_c   gbm prior prior+first        20        0.2258      0.3227 -0.0915  0.1495             0.4500
45 y_restnext_c ridge prior prior+first        20       -0.0951     -0.8344 -0.0341  0.0132             0.4500
45 y_restnext_c   gbm prior prior+first        20        0.0701      0.1282 -0.1013  0.1344             0.3500
```

#### reports/transition2_grid_RGTI.log

```
== RGTI GRID: 181,623 points every 5 s, 39 sessions
  sanity y_5s_c                 nonzero 0.390  unique 170  nan 0.0000
  sanity y_15s_c                nonzero 0.602  unique 247  nan 0.0000
  sanity y_30s_c                nonzero 0.718  unique 319  nan 0.0000
  sanity y_60s_c                nonzero 0.802  unique 401  nan 0.0000
  sanity dmid_5s_c              nonzero 0.390  unique 170  nan 0.0000
  sanity px_vs_mid_sp           nonzero 0.714  unique 4,905  nan 0.0000

-- activity by second within the minute (next-5s mid change, cents) --
 sec_in_min target     n  mean_c   sd_c  mean_abs_c  nonzero   p05_c  p95_c
          0 y_5s_c 15171  0.0189 1.2097      0.6628   0.4623 -2.0000 2.0000
          5 y_5s_c 15132 -0.0143 1.0533      0.5590   0.4112 -1.5000 1.0000
         10 y_5s_c 15132 -0.0043 0.9909      0.5284   0.3970 -1.5000 1.0000
         15 y_5s_c 15132  0.0080 1.0136      0.5271   0.3923 -1.0000 1.0000
         20 y_5s_c 15132 -0.0111 0.9648      0.5110   0.3902 -1.0000 1.0000
         25 y_5s_c 15132 -0.0223 0.9430      0.4864   0.3748 -1.0000 1.0000
         30 y_5s_c 15132 -0.0056 0.9766      0.5101   0.3904 -1.0000 1.0000
         35 y_5s_c 15132  0.0018 0.9202      0.4795   0.3710 -1.0000 1.0000
         40 y_5s_c 15132  0.0083 0.9160      0.4833   0.3770 -1.0000 1.0000
         45 y_5s_c 15132  0.0019 0.8597      0.4499   0.3626 -1.0000 1.0000
         50 y_5s_c 15132  0.0220 0.9122      0.4709   0.3670 -1.0000 1.0000
         55 y_5s_c 15132 -0.0017 0.9092      0.4866   0.3810 -1.0000 1.0000
  y_5s_c done (37s)
  y_15s_c done (38s)
  y_30s_c done (39s)
  y_60s_c done (40s)

-- by second within the minute: IC with next 5s / 15s mid change --
feature             dmid_30s_c  dmid_5s_c  imb_5s  px_vs_mid_sp
target  sec_in_min                                             
y_15s_c 0              -0.0640    -0.0487  0.0133        0.0719
        5              -0.0573    -0.0427 -0.0018        0.0780
        10             -0.0379    -0.0425  0.0221        0.0759
        15             -0.0390    -0.0323  0.0149        0.0896
        20             -0.0254    -0.0344  0.0251        0.0725
        25             -0.0291    -0.0242  0.0237        0.0638
        30             -0.0239    -0.0228  0.0269        0.0855
        35             -0.0148    -0.0261  0.0231        0.0693
        40             -0.0233    -0.0539  0.0242        0.0826
        45             -0.0320    -0.0293  0.0255        0.0662
        50             -0.0364    -0.0311  0.0205        0.0826
        55             -0.0488    -0.0436  0.0096        0.0637
y_5s_c  0              -0.0545    -0.0517  0.0188        0.0827
        5              -0.0549    -0.0357  0.0159        0.0970
        10             -0.0247    -0.0365  0.0184        0.0964
        15             -0.0326    -0.0384  0.0257        0.1217
        20             -0.0297    -0.0448  0.0253        0.1010
        25             -0.0155    -0.0310  0.0339        0.0830
        30             -0.0194    -0.0334  0.0251        0.1085
        35             -0.0413    -0.0485  0.0263        0.1020
        40             -0.0124    -0.0416  0.0289        0.1075
        45             -0.0312    -0.0595  0.0240        0.1073
        50             -0.0238    -0.0408  0.0347        0.1161
        55             -0.0151    -0.0417  0.0232        0.1045
  significant (q<0.05, >=4/5 blocks) per feature/target:
target   feature     
y_15s_c  dmid_30s_c      11
         dmid_5s_c       11
         imb_5s           8
         px_vs_mid_sp    12
y_5s_c   dmid_30s_c       9
         dmid_5s_c       12
         imb_5s          11
         px_vs_mid_sp    12

-- IC summary: significant = q_bh<0.05 and >=4/5 blocks same sign --
                      tests  significant  max_abs_ic
target  kind                                        
y_15s_c raw              24           14      0.0751
        resid_on_60s     17            8      0.0197
y_30s_c raw              24           12      0.0552
        resid_on_60s     17            5      0.0133
y_5s_c  raw              24           10      0.1020
        resid_on_60s     17            9      0.0197
y_60s_c raw              24            8      0.0406
        resid_on_60s     17            2      0.0094

-- every significant test --
 target         kind         feature      ic   ci_lo   ci_hi   q_bh  blocks_same_sign
y_15s_c          raw      dmid_30s_c -0.0362 -0.0431 -0.0287 0.0008                 5
y_15s_c          raw       dmid_5s_c -0.0361 -0.0431 -0.0288 0.0008                 5
y_15s_c          raw      dmid_15s_c -0.0350 -0.0438 -0.0256 0.0008                 5
y_15s_c          raw      dmid_60s_c -0.0251 -0.0337 -0.0167 0.0008                 5
y_15s_c          raw       dpx_30s_c -0.0187 -0.0247 -0.0120 0.0008                 5
y_15s_c          raw       dpx_15s_c -0.0111 -0.0184 -0.0040 0.0136                 4
y_15s_c          raw       dpx_60s_c -0.0110 -0.0190 -0.0031 0.0187                 4
y_15s_c          raw         logn_5s  0.0078  0.0028  0.0131 0.0353                 5
y_15s_c          raw        flips_5s  0.0084  0.0032  0.0137 0.0333                 5
y_15s_c          raw        logn_15s  0.0092  0.0032  0.0153 0.0243                 5
y_15s_c          raw        logn_30s  0.0109  0.0040  0.0177 0.0201                 5
y_15s_c          raw         imb_15s  0.0113  0.0058  0.0171 0.0064                 5
y_15s_c          raw          imb_5s  0.0189  0.0135  0.0244 0.0008                 5
y_15s_c          raw    px_vs_mid_sp  0.0751  0.0696  0.0802 0.0008                 5
y_15s_c resid_on_60s       dmid_5s_c -0.0197 -0.0291 -0.0102 0.0008                 5
y_15s_c resid_on_60s        dpx_5s_c -0.0187 -0.0269 -0.0102 0.0008                 5
y_15s_c resid_on_60s      dmid_30s_c -0.0173 -0.0312 -0.0038 0.0068                 4
y_15s_c resid_on_60s       dpx_30s_c -0.0170 -0.0301 -0.0038 0.0068                 4
y_15s_c resid_on_60s      dmid_15s_c -0.0156 -0.0272 -0.0034 0.0109                 5
y_15s_c resid_on_60s       dpx_15s_c -0.0139 -0.0247 -0.0030 0.0179                 5
y_15s_c resid_on_60s         imb_15s  0.0128  0.0088  0.0170 0.0008                 5
y_15s_c resid_on_60s          imb_5s  0.0129  0.0087  0.0173 0.0008                 5
y_30s_c          raw      dmid_30s_c -0.0364 -0.0456 -0.0261 0.0008                 5
y_30s_c          raw      dmid_15s_c -0.0350 -0.0429 -0.0266 0.0008                 5
y_30s_c          raw       dmid_5s_c -0.0304 -0.0362 -0.0240 0.0008                 5
y_30s_c          raw      dmid_60s_c -0.0272 -0.0392 -0.0152 0.0008                 5
y_30s_c          raw       dpx_30s_c -0.0219 -0.0303 -0.0123 0.0008                 5
y_30s_c          raw       dpx_15s_c -0.0175 -0.0240 -0.0103 0.0008                 5
y_30s_c          raw       dpx_60s_c -0.0153 -0.0270 -0.0038 0.0074                 5
y_30s_c          raw         logn_5s  0.0095  0.0030  0.0162 0.0301                 5
y_30s_c          raw        logn_15s  0.0120  0.0037  0.0202 0.0301                 5
y_30s_c          raw        logn_30s  0.0139  0.0038  0.0234 0.0302                 4
y_30s_c          raw          imb_5s  0.0151  0.0111  0.0192 0.0008                 5
y_30s_c          raw    px_vs_mid_sp  0.0552  0.0501  0.0608 0.0008                 5
y_30s_c resid_on_60s      dmid_15s_c -0.0133 -0.0273  0.0004 0.0492                 4
y_30s_c resid_on_60s       dmid_5s_c -0.0130 -0.0208 -0.0053 0.0016                 5
y_30s_c resid_on_60s        dpx_5s_c -0.0120 -0.0191 -0.0052 0.0047                 5
y_30s_c resid_on_60s         imb_15s  0.0091  0.0054  0.0127 0.0120                 5
y_30s_c resid_on_60s          imb_5s  0.0120  0.0089  0.0153 0.0008                 5
 y_5s_c          raw       dmid_5s_c -0.0419 -0.0509 -0.0326 0.0008                 5
 y_5s_c          raw      dmid_15s_c -0.0352 -0.0424 -0.0276 0.0008                 5
 y_5s_c          raw      dmid_30s_c -0.0299 -0.0360 -0.0238 0.0008                 5
 y_5s_c          raw      dmid_60s_c -0.0200 -0.0250 -0.0145 0.0008                 5
 y_5s_c          raw       dpx_30s_c -0.0079 -0.0134 -0.0020 0.0338                 4
 y_5s_c          raw sec_since_print -0.0062 -0.0104 -0.0020 0.0261                 5
 y_5s_c          raw       flips_15s  0.0063  0.0025  0.0103 0.0279                 5
 y_5s_c          raw         imb_15s  0.0108  0.0060  0.0156 0.0008                 5
 y_5s_c          raw          imb_5s  0.0249  0.0201  0.0302 0.0008                 5
 y_5s_c          raw    px_vs_mid_sp  0.1020  0.0950  0.1084 0.0008                 5
 y_5s_c resid_on_60s      dmid_15s_c -0.0197 -0.0298 -0.0096 0.0008                 5
 y_5s_c resid_on_60s       dmid_5s_c -0.0189 -0.0291 -0.0095 0.0008                 5
 y_5s_c resid_on_60s       dpx_15s_c -0.0182 -0.0273 -0.0093 0.0008                 5
 y_5s_c resid_on_60s        dpx_5s_c -0.0179 -0.0264 -0.0100 0.0008                 5
 y_5s_c resid_on_60s      dmid_30s_c -0.0141 -0.0223 -0.0063 0.0008                 5
 y_5s_c resid_on_60s       dpx_30s_c -0.0136 -0.0219 -0.0060 0.0008                 5
 y_5s_c resid_on_60s         imb_30s  0.0048  0.0019  0.0076 0.0492                 5
 y_5s_c resid_on_60s         imb_15s  0.0100  0.0060  0.0139 0.0008                 5
 y_5s_c resid_on_60s          imb_5s  0.0178  0.0141  0.0218 0.0008                 5
y_60s_c          raw      dmid_30s_c -0.0259 -0.0382 -0.0137 0.0008                 5
y_60s_c          raw      dmid_15s_c -0.0237 -0.0320 -0.0151 0.0008                 5
y_60s_c          raw       dmid_5s_c -0.0213 -0.0264 -0.0160 0.0008                 5
y_60s_c          raw      dmid_60s_c -0.0202 -0.0365 -0.0046 0.0052                 5
y_60s_c          raw       dpx_30s_c -0.0149 -0.0261 -0.0037 0.0058                 5
y_60s_c          raw       dpx_15s_c -0.0105 -0.0179 -0.0031 0.0092                 4
y_60s_c          raw          imb_5s  0.0086  0.0039  0.0133 0.0052                 4
y_60s_c          raw    px_vs_mid_sp  0.0406  0.0348  0.0465 0.0008                 5
y_60s_c resid_on_60s         imb_15s  0.0078  0.0040  0.0116 0.0140                 5
y_60s_c resid_on_60s          imb_5s  0.0085  0.0052  0.0120 0.0008                 5

-- out of sample --
 target set model      n  r2_oos  ic_oos  top_mean_c          top_ci  n_top  bot_mean_c           bot_ci  n_bot
 y_5s_c 60s ridge 153681  0.0014  0.0860      0.1050  [0.081, 0.132]  14749     -0.1100 [-0.123, -0.097]  14910
 y_5s_c 60s   gbm 153681 -0.0042  0.0829      0.1283  [0.107, 0.148]  12650     -0.1138 [-0.137, -0.093]  14552
 y_5s_c all ridge 153681  0.0018  0.0787      0.0963  [0.073, 0.119]  14797     -0.1103 [-0.132, -0.086]  15214
 y_5s_c all   gbm 153681 -0.0044  0.0881      0.1462  [0.123, 0.169]  12487     -0.1161  [-0.14, -0.093]  14690
y_15s_c 60s ridge 153681  0.0003  0.0555      0.0868   [0.03, 0.148]  13580     -0.1080 [-0.136, -0.074]  16769
y_15s_c all ridge 153681  0.0002  0.0525      0.1181  [0.058, 0.178]  14469     -0.1037  [-0.139, -0.07]  15934
y_30s_c 60s ridge 153681 -0.0007  0.0267     -0.0074 [-0.118, 0.115]  12052     -0.0644  [-0.136, 0.013]  20518
y_30s_c all ridge 153681 -0.0012  0.0369      0.0732 [-0.018, 0.168]  14029     -0.1112  [-0.17, -0.061]  17345
y_60s_c 60s ridge 153681 -0.0007  0.0137     -0.0194  [-0.162, 0.14]  11295     -0.0395  [-0.189, 0.116]  20380
y_60s_c all ridge 153681 -0.0011  0.0158     -0.0076 [-0.132, 0.126]  11920     -0.0944  [-0.208, 0.029]  19425
  top/bot CIs per row, uncorrected. top/bot are NOT relative to the target mean (see targets table).

-- paired MSE (positive = larger set better) --
 target model   a   b  sessions  mse_gain_pct  t_sessions   ci_lo  ci_hi  b_better_sessions
 y_5s_c ridge 60s all        33        0.0311      0.7598 -0.0004 0.0010             0.7273
 y_5s_c   gbm 60s all        33       -0.0197     -0.1328 -0.0030 0.0026             0.6364
y_15s_c ridge 60s all        33       -0.0105     -0.1619 -0.0037 0.0031             0.6061
y_30s_c ridge 60s all        33       -0.0441     -0.7322 -0.0089 0.0036             0.5152
y_60s_c ridge 60s all        33       -0.0344     -1.4459 -0.0086 0.0008             0.5455
```
