# ADR-0011: One market-data store per machine; the session recorder writes it

- **Status:** Accepted (owner direction: "data must be fetched once and stored once"; "start the session recorder now")
- **Date:** 2026-12-21
- **Elements:** comp.recorder, comp.data, comp.market-hub

## Decision

**One store per machine**, shared by every instance: `~/trader-platform-data/store` from 0.12.0 (ADR-0018; before, `<app data>/trader-platform/store`), with TP_STORE or `<TP_HOME>/store` overriding. Modes keep separate instances (ADR-0002), but the market is the same market, so its tape is stored once.

**One writer at a time** (P4): a lock file in the store decides it. The master that holds the key's live stream records; any other master stands by and takes over when the writer stops or dies. In steady state that is PROD; while only DEV runs, DEV records. This refines ADR-0002's "PROD writes the raw store": the writer is whichever instance owns the live stream, never two at once.

**What is recorded:** everything the hub receives for its watch list: every trade, every raw quote (the published stream is coalesced; the tape is not), and every bar, each with the exchange time as Alpaca sent it and the receive time (`rx`). Coverage segments record when recording was live and why it stopped, so playback knows the gaps.

**Layout (0.6.0):** append-only JSON lines, `tapes/<feed>/<New York date>/<SYMBOL>/{trades,quotes,bars}.jsonl` and `tapes/<feed>/<date>/segments.jsonl`. The feed is part of the path, so IEX and SIP tapes of the same day never mix. R1 compacts finished days into Parquet with DuckDB (trading-tools `STORAGE.md`) behind the same catalog; the JSONL stays the write-ahead form.

## Consequences

- DEV can play back a recorded session instead of holding its own stream (next rev).
- Golden tapes for R0 come from the recorder.
- IEX-only tapes are recorded as IEX; tutor realism needs SIP tapes.
