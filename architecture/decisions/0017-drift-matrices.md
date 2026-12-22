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
3. **Speeds and charts (0.11.2):** the tutor's replay at 1×, 2×, 5×, 10×, 30× and unthrottled, with a record hash per speed; and one golden day's 1-minute bars from each builder (Trader's chart, the tutor's replayer, trendstat, mdx-embed, Alpaca).

The repos are found through `TP_V01_TRADER`, `TP_V01_TUTOR`, `TP_V01_AGENT`, else `../PORTFOLIO/<repo>` beside this repo. `pnpm rev` runs the code step when the repos are there and says it skipped it when they are not.

## Consequences

- The matrices describe the v01 apps; they measure code and behaviour, never trading results.
- R1's rules package is accepted when the same suite gives one result in every runtime and at every speed.
