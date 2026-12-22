# Speed drift: tradeTutor v01 and tradeAgent v01 replay

Generated 2026-12-22T13:55:13.182Z by `pnpm drift speeds` (ADR-0017). Session: SIP day tape in the store, RGTI 2026-08-03 09:30:00–16:00:00 ET (390 bars, 127,689 trades). Each app's own replayer, quote model, fill engine and historic fill adapter, unchanged, run on a virtual clock at 1×, 2×, 5×, 10×, 30×, 100× (100× is the fastest its replayer allows). The same 38 clicks happen at the same session times at every speed: every 20 minutes a long or short of 100 with a one-cent tolerance, flattened 8 minutes later. Fill delay is the apps' "fill delay" setting (0 is their default).

| App | Fill delay | Chart shown (bars, ticks) | Fills: price, quantity, session time | Record as the app’s ledger stamps it |
|---|---|---|---|---|
| tradeTutor v01 | 0 s | same | same | **differs** |
| tradeTutor v01 | 2 s | same | **differs** | **differs** |
| tradeAgent v01 | 0 s | same | same | same |
| tradeAgent v01 | 2 s | same | **differs** | **differs** |

## Where a speed differs from 1×

- tradeTutor v01, fill delay 0 s: no difference in fills.
- tradeTutor v01, fill delay 2 s:
  - 2×: event 29 open long 100 @ 16.24 at 14:15:02.025 where 1× has open long 100 @ 16.24 at 14:15:02.029
  - 5×: event 7 open short 100 @ 15.93 at 10:35:03.030 where 1× has open short 100 @ 15.93 at 10:35:03.033
  - 10×: event 2 close long 100 @ 15.09 at 09:43:02.229 where 1× has close long 100 @ 15.09 at 09:43:02.067
  - 30×: event 1 open long 100 @ 15 at 09:35:04.462 where 1× has open long 100 @ 15 at 09:35:03.633
  - 100×: event 1 cancel (Price drifted past tolerance) at 09:35:05.052 where 1× has open long 100 @ 15 at 09:35:03.633
- tradeAgent v01, fill delay 0 s: no difference in fills.
- tradeAgent v01, fill delay 2 s:
  - 2×: event 29 open long 100 @ 16.24 at 14:15:02.025 where 1× has open long 100 @ 16.24 at 14:15:02.029
  - 5×: event 7 open short 100 @ 15.93 at 10:35:03.030 where 1× has open short 100 @ 15.93 at 10:35:03.033
  - 10×: event 2 close long 100 @ 15.09 at 09:43:02.229 where 1× has close long 100 @ 15.09 at 09:43:02.067
  - 30×: event 1 open long 100 @ 15 at 09:35:04.462 where 1× has open long 100 @ 15 at 09:35:03.633
  - 100×: event 1 cancel (Price drifted past tolerance) at 09:35:05.052 where 1× has open long 100 @ 15 at 09:35:03.633

## How long each replay takes, and the speed it really runs at

| App | Fill delay | 1× | 2× | 5× | 10× | 30× | 100× |
|---|---|---|---|---|---|---|---|
| tradeTutor v01 | 0 s | 23442 s (1.0×) | 11738 s (2.0×) | 4718 s (5.0×) | 2382 s (9.8×) | 831 s (28.2×) | 308 s (76.1×) |
| tradeTutor v01 | 2 s | 23442 s (1.0×) | 11738 s (2.0×) | 4718 s (5.0×) | 2382 s (9.8×) | 831 s (28.2×) | 308 s (76.1×) |
| tradeAgent v01 | 0 s | 23442 s (1.0×) | 11738 s (2.0×) | 4718 s (5.0×) | 2382 s (9.8×) | 831 s (28.2×) | 308 s (76.1×) |
| tradeAgent v01 | 2 s | 23442 s (1.0×) | 11738 s (2.0×) | 4718 s (5.0×) | 2382 s (9.8×) | 831 s (28.2×) | 308 s (76.1×) |

The record column compares the time each app’s ledger writes on a row. The agent’s engine passes the replayed session time; the tutor’s passes none, so its ledger writes this machine’s clock, and a faster replay writes earlier times. Fill delay is checked by the historic adapter every 50 ms of this machine’s time, which is more session time at a higher speed, so with a delay the fill lands later in the session, after more ticks of tolerance checks.
