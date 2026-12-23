# ADR-0019: Finished days compacted to Parquet

- **Status:** Accepted (R0 plan: store compaction to Parquet; owner chose the libraries and "delete after the check")
- **Date:** 2026-12-22
- **Elements:** comp.tape, comp.recorder, comp.history, comp.replay, comp.golden, comp.stats, comp.data

## Context

The store keeps day tapes as JSON lines: one line per trade, quote and bar. That suits writing (append a line as it arrives) and is far too large to keep: SIP quotes for one busy symbol run to gigabytes a day. trading-tools' STORAGE.md measured Parquet with ZSTD at a small fraction of JSON lines, with row groups a reader can skip. Neither this repo nor the build machines can download packages, so the libraries had to be installed by the owner.

## Decision

- **Writing stays JSON lines.** The recorder, fills and imports keep appending lines.
- **`pnpm tapes compact`** turns each finished day (never today) into `<symbol>/trades.parquet`, `quotes.parquet` and `bars.parquet`, ZSTD-compressed (Node's own zlib), times delta-encoded. It is written with hyparquet-writer and read with hyparquet (pure JavaScript, owner-installed); any Parquet reader (pyarrow, DuckDB) reads the files.
- **Lossless:** every field of every line, live and fill records alike, in their order. Times are kept as nanoseconds since the epoch and come back as RFC 3339 text with nine fraction digits. A line with a field the store does not know, or a time that is not UTC text, stops compaction before anything moves.
- **Checked before deleting:** the JSON line files are renamed (so anything arriving meanwhile goes to new files), the Parquet is written to a temporary file, read back and compared with the lines row for row in canonical form; only then does it replace the old Parquet, and the renamed lines are deleted (owner: delete after the check). `compacted.json` records each kind's rows and the hash of their canonical form, and each symbol's latest arrival time.
- **Later data** (a fill, an import, a correction) goes to new JSON lines beside the Parquet; the next compaction folds it in.
- **One reader.** `readTape()` (TypeScript) and `tpstats` (Python, pyarrow) read Parquet, renamed files of a compaction cut short, and JSON lines, and count a seam record held by both the live tape and a fill once. Replay, gap planning, the tape list, golden tapes and the drift tools all read through it.

## Consequences

- RGTI 2026-08-03 (147,190 trades, 390 bars): 23.8 MB of JSON lines became 0.5 MB of Parquet in about 2 seconds.
- The DuckDB catalog and the Data Library (comp.data) build on these files in R1.
- Retention (keeping derived quotes only, STORAGE.md) is not decided; nothing is thrown away.
