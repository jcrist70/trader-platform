## [0.6.0] — 2026-12-21 — the session recorder

### Delivers

- **Session recorder in the master** (ADR-0011): every trade, every raw quote (not the coalesced stream), and every bar the hub receives for the watch list goes on tape, with the exchange time to the nanosecond and the time it arrived.
- **One market-data store per machine,** shared by all instances: `~/Library/Application Support/trader-platform/store` (Windows `%LOCALAPPDATA%\trader-platform\store`). Tapes are append-only JSON lines under `tapes/<feed>/<date>/<SYMBOL>/`, with `segments.jsonl` recording when recording was live and why it stopped.
- **One writer at a time:** a lock in the store; another master shows *REC standby* and takes over when the recorder stops.
- **REC pill on the desk:** a blinking dot and the event count while recording; hover for per-symbol counts, size, feed, and the store path.
- `pnpm tapes` lists what is recorded; `GET /v1/recorder` and `GET /v1/tapes`; `TP_RECORD=0` turns recording off.

### Observe it

- Restart `pnpm dev`, reload the desk: *REC* blinks and counts up with every print.
- `pnpm tapes`: today's RGTI with its trades, quotes, and bars.

### Not yet

- DEV playing back a recorded session; Parquet compaction; the Data Library.
