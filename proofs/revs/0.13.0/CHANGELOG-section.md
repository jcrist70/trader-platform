## [0.13.0] — 2026-12-22 — finished days compacted to Parquet

### Delivers

- **`pnpm tapes compact`** (ADR-0019) turns each finished day (never today) into `trades.parquet`, `quotes.parquet` and `bars.parquet` per symbol, ZSTD-compressed: every field of every live and filled record, times to the nanosecond. The JSON lines are renamed first, the Parquet is read back and compared with them row for row, and only then are they deleted. `compacted.json` keeps row counts, hashes and the latest arrival time. A line the store could not keep exactly stops compaction before anything moves.
- RGTI 2026-08-03 (147,190 trades, 390 bars): **23.8 MB of JSON lines → 0.5 MB of Parquet**, in about 2 seconds.
- **Every reader reads compacted days:** one reader (`readTape`) behind the replay, gap planning, the tape list (`compacted` after the size), golden tapes and the drift tools; trendstat's reader reads Parquet with pyarrow. Data that arrives later for a compacted day goes beside it and is folded in by the next compaction.
- New dependencies: hyparquet and hyparquet-writer (pure JavaScript).

### Observe it

- `pnpm tapes compact`, then `pnpm tapes` (sizes drop, `compacted`), and `pnpm drift charts --day 2026-08-03` reads the compacted day.
