# Chart drift: the 1-minute candles each tool builds

Generated 2026-12-22T15:48:27.139Z by `pnpm drift charts` (ADR-0017). Day: SIP day tape in the store, RGTI 2026-08-03 (390 bars from mdx-embed (MDX bundle), 147,190 trades, 0 quotes). Each builder's candles are compared minute by minute with the tape's own bars over the regular session (09:30–16:00 New York time, 390 minutes). A difference is half a cent or more.

| Builder | Minutes it draws (first–last, ET) | Session minutes missing | Minutes outside the session | Minutes that differ (open / high / low / close) | Largest difference | Volume vs tape |
|---|---|---|---|---|---|---|
| **tape**: the day tape's own bars (mdx-embed (MDX bundle)); the reference | 390 (09:30–15:59) | 0 | 0 | 0 (0 / 0 / 0 / 0) | — | +0% |
| **all prints**: every trade, no condition filter | 390 (09:30–15:59) | 0 | 0 | 112 (27 / 34 / 36 / 27) | $0.94 | +0% |
| **mdx-embed**: trading-tools buildBars with its bar rules (numeric condition codes) | 390 (09:30–15:59) | 0 | 0 | 0 (0 / 0 / 0 / 0) | — | +0% |
| **tradeTutor v01 replay**: bars its replay loads for the day (alpacaBars.ts); asked Alpaca for 05:10–20:00 UTC | 390 (09:30–15:59) | 0 | 0 | 0 (0 / 0 / 0 / 0) | — | +0% |
| **tradeAgent v01 replay**: bars its replay loads for the day (alpacaBars.ts); asked Alpaca for 05:10–20:00 UTC | 390 (09:30–15:59) | 0 | 0 | 0 (0 / 0 / 0 / 0) | — | +0% |

## Examples (builder vs tape, open/high/low/close)

- all prints: 09:30: 14.91/14.98/14.70/14.76 vs 14.91/14.98/14.70/14.75; 09:34: 14.93/15.03/14.90/14.99 vs 14.90/15.03/14.90/14.99; 09:35: 14.99/15.09/14.90/15.08 vs 14.99/15.09/14.97/15.08

Trader v01’s chart needs quotes for the day (its live candle is drawn from quote mids); this tape has none, so it is not in the table. `pnpm tapes fill` fetches them.
