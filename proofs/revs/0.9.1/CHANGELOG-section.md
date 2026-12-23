## [0.9.1] — 2026-12-22 — trendstat reads the platform's recordings

### Delivers

- **trendstat's bars from your own recordings.** A `tapes` job in the stats service reads the trades and quotes the master recorded and runs them through trendstat's own functions, unchanged: trade cleaning, quote cleaning, quote-rule aggressor classification, and one-minute order-flow bars. The bars land exactly where trendstat's downloader would put them, so every trendstat module reads them as if trendstat had pulled them. trendstat's downloader never runs inside the platform: data is fetched once, by the master.
- **Coverage is honest.** Beside each day's bars, `source.json` records the feed, when the recording was live, whether it covered 09:30–16:00 ET, and trendstat's data-quality numbers (quotes kept, crossed and wide quotes, share of volume classified by the tick rule). Days not covered from the open to the close are skipped unless `partial` is set, because trendstat's session features would be wrong on them.
- **IEX and SIP never mix:** one data folder per feed; module runs name their feed (default SIP if built, else IEX).
- **`pnpm stats`** drives the running service from a terminal: `pnpm stats` (status), `pnpm stats build iex`, `pnpm stats bars`, `pnpm stats run qflow.<module> --feed iex …`, `pnpm stats smoke`, `pnpm stats jobs`. Runs print their output as it streams.
- `GET /v1/stats/bars` lists the bars built per feed, symbol, and day. The store location moved into `@tp/instance`, shared by the recorder and the stats service.
- Contracts 0.7.0 gains `tapes` jobs, `feed`/`days`/`symbols`/`partial`/`force` on runs, a job `result`, and `StatsBars`.

### Observe it

- With `pnpm dev` running: `pnpm stats build iex`, then `pnpm stats bars`. Yesterday's recording started at midday, so it is skipped as partial; `pnpm stats build iex --partial` includes it, marked PARTIAL. For a whole-session day, keep `pnpm dev` running from before 09:30 ET with RGTI on the watch list.
