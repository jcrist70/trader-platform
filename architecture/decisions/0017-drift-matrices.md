# ADR-0017: Drift matrices for the v01 apps

- **Status:** Accepted (R0 plan: "drift matrices for engines, speeds, and charts", the "before" picture of where the three tools disagree today)
- **Date:** 2026-12-22
- **Elements:** comp.drift

## Context

Trader v01, tradeTutor v01 and tradeAgent v01 began from shared code (fill engine, bracket targets, session assist, bar clock, chart, indicators) and were changed separately. R1's rules package and session clock replace those copies with one. Before that, the platform records where the copies stand, so that R1's conformance and speed-invariance proofs have a measured starting point.

## Decision

The drift is measured in three steps, each its own rev, all reading the v01 repos and never changing them:

1. **Code (0.11.0):** `pnpm drift sources` compares every module the apps have in common (the same file name under `src/` or `packages/`, and named counterparts such as Trader's `orderEngine.ts` and the fill engines' `FillEngineCore.ts`) line by line against a reference copy (Trader's, else the tutor's). Formatting, quote style, `.js` on imports and import lines that only name each app's own packages do not count. Output: `sources.md` and `sources.json`, with each repo's commit and its uncommitted file count.
2. **Engines (0.11.1):** `pnpm drift engines` runs one data-driven scenario list (`drift/engines/scenarios.ts`: entry, fill, tolerance cancels, price moving before the submit, partial fills, exits, an exit when the broker holds less than the ledger, a double exit, a closed session) through Trader's `OrderEngine`, the tutor's and the agent's `FillEngineCore`, each with its own ports supplied by one scripted broker. What is compared: orders sent, cancels and when, ledger rows, refusals and the broker's final position. The engines are vendored unchanged in `drift/v01/<app>/` with a `SOURCE.json` of commit and SHA-256 per file, checked before every run, so the matrix runs in `pnpm rev` without the v01 repos. Bracket engines and the tutor's historic fill model on a golden tape follow with the speed matrix.
3. **Speeds (0.11.2):** `pnpm drift speeds` replays one recorded session (a golden tape, a day tape in the store, or a seeded made-up one) through the tutor's and the agent's own practice stack (BarReplayer, HistoricQuoteSource, FillEngineCore, HistoricOrderAdapter, wired as each app's deskRuntime wires them) at 1×, 2×, 5×, 10×, 30× and 100× (the fastest the replayer allows), with fill delay 0 and 2 s, and the same clicks at the same session times. A virtual clock stands in for setTimeout, setInterval and Date, so a whole session at 1× runs in seconds and every wall-clock dependency behaves as it would in real time. Compared per speed: the bars and ticks shown, the fills (price, quantity, session time), and the time each app's ledger stamps.
4. **Charts (0.11.3):** `pnpm drift charts` compares, minute by minute over the regular session, the day tape's own bars (Alpaca's, or an MDX bundle's) with the candles each tool builds from the same day: every print unfiltered; mdx-embed's `buildBars` with its bar rules (ported; it reproduces the August bundles' bars exactly); Trader v01's chart (its quote-mid live candle merged with polled bars, run from the vendored `chartBars.ts`); and the bars the tutor's and agent's replay load for the day (their `fetchAlpacaSessionBars`, run against a stand-in for Alpaca that serves the tape). trendstat's bars are not 1-minute candles and are compared in R1's stats work instead.

The repos are found through `TP_V01_TRADER`, `TP_V01_TUTOR`, `TP_V01_AGENT`, else `../PORTFOLIO/<repo>` beside this repo. `pnpm rev` runs the code step when the repos are there and says it skipped it when they are not.

While building the chart matrix, the platform's own readers were found to drop distinct trades that share time, price, size and exchange (13% of RGTI's trades on 2026-08-03). Every reader now counts instead (a fill record is dropped only as many times as the live tape holds it, records within one file are all kept), and trades keep the feed's trade id from 0.11.3 on.

## Consequences

- The matrices describe the v01 apps; they measure code and behaviour, never trading results.
- R1's rules package is accepted when the same suite gives one result in every runtime and at every speed.
