# Chart drift: the 1-minute candles each tool builds

Generated 2026-12-22T17:17:45.722Z by `pnpm drift charts` (ADR-0017). Day: a seeded made-up December day, SYNTH 2026-12-17 (450 bars from made-up, odd lots excluded from OHLC as Alpaca does, 18,492 trades, 18,492 quotes). Each builder's candles are compared minute by minute with the tape's own bars over the regular session (09:30–16:00 New York time, 390 minutes). A difference is half a cent or more.

| Builder | Minutes it draws (first–last, ET) | Session minutes missing | Minutes outside the session | Minutes that differ (open / high / low / close) | Largest difference | Volume vs tape |
|---|---|---|---|---|---|---|
| **tape**: the day tape's own bars (made-up, odd lots excluded from OHLC as Alpaca does); the reference | 450 (08:30–15:59) | 0 | 60 | 0 (0 / 0 / 0 / 0) | — | +0% |
| **all prints**: every trade, no condition filter | 450 (08:30–15:59) | 0 | 60 | 292 (30 / 193 / 214 / 28) | $0.07 | +0% |
| **mdx-embed**: trading-tools buildBars with its bar rules (numeric condition codes) | 450 (08:30–15:59) | 0 | 60 | 292 (30 / 193 / 214 / 28) | $0.07 | +0% |
| **Trader v01 chart**: live candle from quote mids merged with polled bars (chartBars.ts) | 450 (08:30–15:59) | 0 | 60 | 390 (390 / 21 / 389 / 1) | $0.01 | -0.24% |
| **tradeTutor v01 replay**: bars its replay loads for the day (alpacaBars.ts); asked Alpaca for 05:10–20:00 UTC | 390 (08:30–14:59) | 60 | 60 | 0 (0 / 0 / 0 / 0) | — | +0% |
| **tradeAgent v01 replay**: bars its replay loads for the day (alpacaBars.ts); asked Alpaca for 05:10–20:00 UTC | 390 (08:30–14:59) | 60 | 60 | 0 (0 / 0 / 0 / 0) | — | +0% |

## Examples (builder vs tape, open/high/low/close)

- all prints: 09:30: 14.59/14.63/14.55/14.56 vs 14.59/14.61/14.55/14.56; 09:31: 14.55/14.62/14.44/14.54 vs 14.55/14.56/14.50/14.54; 09:33: 14.52/14.54/14.43/14.47 vs 14.52/14.52/14.45/14.47
- mdx-embed: 09:30: 14.59/14.63/14.55/14.56 vs 14.59/14.61/14.55/14.56; 09:31: 14.55/14.62/14.44/14.54 vs 14.55/14.56/14.50/14.54; 09:33: 14.52/14.54/14.43/14.47 vs 14.52/14.52/14.45/14.47
- Trader v01 chart: 09:30: 14.59/14.61/14.54/14.56 vs 14.59/14.61/14.55/14.56; 09:31: 14.54/14.57/14.48/14.54 vs 14.55/14.56/14.50/14.54; 09:32: 14.54/14.57/14.50/14.52 vs 14.54/14.57/14.51/14.52


