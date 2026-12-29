# ADR-0024: tradeStat v0 reads the store and the record; studies run in the stats service

- **Status:** Accepted (owner, 2026-12-23: "do – tradeStat v0 … Data catalog: a DuckDB index over the stored tapes"; "trendstat needs a UI/UX!"; "Built-in index now, DuckDB later"; "add as much functionality as possible we will refine later")
- **Date:** 2026-12-23
- **Elements:** app.stat, comp.catalog, comp.stats, comp.record

## Context

R1 asks for tradeStat v0: browse the store, open each trade on its candles, timing and decision measures from the record, and the first trendstat study on RGTI. tradeStat v01 is a written specification with no screens to copy, so the screens are the platform's own. trendstat ran only from the command line.

## Decision

- **Screens at `/stat`** (`pnpm stat`), built and served by the master like Live Trader's and the tutor's. The page reads the master (catalog, record, candles) and calls the stats service directly (its port and `token.stats` in the URL fragment); the stats service accepts the master's origin, as the order engine does.
- **The catalog is built in, DuckDB-ready.** DuckDB is a native package that could not be installed or tested where this rev was built. The built-in index gives the same rows behind `CatalogEngine`; DuckDB replaces it once `@duckdb/node-api` is added, without changing the routes or the screens. It is incremental and agrees with the history planner on gaps.
- **Measures come from the record and the store only.** Click to fill and click to send are wall-clock differences. Slippage is against the quote in force at the click: the recorded quote for live trades; for practice trades the replayed quote at the replay time the order was placed (practice fills and placements carry the replay's clock in the record from 0.17.0), else the button's price. Best and worst while held come from the 1-minute candles. A measure without its inputs is left out, with the reason. A pair recorded again as it grows counts once. Rewound practice trades are shown and not counted.
- **trendstat runs unchanged.** The platform adds two readers of its own in `python/stats/tpstats`: `modules` (the module list and options, read from the source without running it) and `marks` (trendstat's own indicators and walk finder, unchanged, returned as data for the chart). Any run may end with a `RESULT {json}` line, kept as its result; `qflow.train` runs carry their verdict in trendstat's own words; a run lists the reports it wrote, served only from the reports folder.
- **No claims.** The screens show what happened and what trendstat's own tests say, with sample sizes. One day is labelled as one day; trendstat's validate already refuses it ("thin for the sample size you need") and walk-forward has no folds.

## Consequences

- The first study is descriptive (walks and bounces on the Dec 22 golden tape); the model test becomes meaningful as days accumulate.
- Studies that read the trader's ledgers need the record exported in trendstat's ledger format: next in R1.
