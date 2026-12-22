# Chart drift: the 1-minute candles each tool builds

Generated 2026-12-22T17:14:14.832Z by `pnpm drift charts` (ADR-0017). Day: SIP day tape in the store, RGTI 2026-12-22 (265 bars from Alpaca live stream, 48,415 trades, 163,522 quotes). Each builder's candles are compared minute by minute with the tape's own bars over the regular session (09:30–16:00 New York time, 163 minutes). A difference is half a cent or more.

| Builder | Minutes it draws (first–last, ET) | Session minutes missing | Minutes outside the session | Minutes that differ (open / high / low / close) | Largest difference | Volume vs tape |
|---|---|---|---|---|---|---|
| **tape**: the day tape's own bars (Alpaca live stream); the reference | 265 (07:25–12:12) | 0 | 102 | 0 (0 / 0 / 0 / 0) | — | +0% |
| **all prints**: every trade, no condition filter | 287 (07:25–12:13) | 0 | 123 | 140 (57 / 96 / 53 / 61) | $0.17 | -0.01% |
| **mdx-embed**: trading-tools buildBars with its bar rules (numeric condition codes) | 287 (07:25–12:13) | 0 | 123 | 117 (43 / 70 / 30 / 54) | $0.08 | -0.01% |
| **Trader v01 chart**: live candle from quote mids merged with polled bars (chartBars.ts) | 289 (07:25–12:13) | 0 | 125 | 88 (78 / 33 / 14 / 0) | $0.04 | +0% |
| **tradeTutor v01 replay**: bars its replay loads for the day (alpacaBars.ts); asked Alpaca for 05:10–20:00 UTC | 216 (08:30–12:12) | 0 | 53 | 0 (0 / 0 / 0 / 0) | — | +0% |
| **tradeAgent v01 replay**: bars its replay loads for the day (alpacaBars.ts); asked Alpaca for 05:10–20:00 UTC | 216 (08:30–12:12) | 0 | 53 | 0 (0 / 0 / 0 / 0) | — | +0% |

## Examples (builder vs tape, open/high/low/close)

- all prints: 09:30: 12.31/12.59/12.25/12.41 vs 12.31/12.58/12.25/12.40; 09:31: 12.40/12.44/12.24/12.27 vs 12.38/12.38/12.24/12.27; 09:32: 12.26/12.43/12.18/12.24 vs 12.28/12.30/12.18/12.25
- mdx-embed: 09:30: 12.31/12.59/12.25/12.41 vs 12.31/12.58/12.25/12.40; 09:31: 12.40/12.40/12.24/12.27 vs 12.38/12.38/12.24/12.27; 09:32: 12.26/12.30/12.18/12.24 vs 12.28/12.30/12.18/12.25
- Trader v01 chart: 09:30: 12.35/12.58/12.25/12.40 vs 12.31/12.58/12.25/12.40; 09:31: 12.41/12.41/12.24/12.27 vs 12.38/12.38/12.24/12.27; 09:32: 12.27/12.30/12.18/12.25 vs 12.28/12.30/12.18/12.25


