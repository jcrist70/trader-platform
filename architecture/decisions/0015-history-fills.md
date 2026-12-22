# ADR-0015: Filling recordings from history, on both feeds

- **Status:** Accepted (owner: "cant any gaps be filled in after ?"; "for customers this must work with both IEX and SIP")
- **Date:** 2026-12-22
- **Elements:** comp.history, comp.recorder, comp.replay, comp.golden, comp.stats

## Context

Every restart of the master drops the live stream for a few seconds, and a recording started after the open misses the morning. Alpaca's historical API holds the same trades and quotes. Alpaca's Basic plan serves historical SIP data except the latest 15 minutes, at 200 calls a minute; Algo Trader Plus has no restriction (Alpaca's market-data documentation, checked 2026-12-22). Customers will have either plan.

## Decision

**One operation, `fill`.** A day's gaps are the parts of 09:30–16:00 ET covered neither by the live recording (`segments.jsonl`) nor by an earlier fill. A day never recorded is all gap, so fetching a past day is the same operation (symbols then named).

- **The master fetches**: it alone holds the market-data key (ADR-0010). `POST /v1/history/fill`, `GET /v1/history`; `pnpm tapes gaps|fill <feed> <day> [--symbols …]` asks the running master.
- **On the day's own feed**: an IEX day is filled from IEX history, a SIP day from SIP history. A day never mixes feeds.
- **Beside the live tape, never in it**: `<SYMBOL>/{trades,quotes,bars}.fill.jsonl` with `src: "history"` and no arrival time; `fills.jsonl` lists every filled span. The live recording is never rewritten.
- **Plans**: without SIP on the key, SIP data younger than 15 minutes is not requested (the rest of the gap waits, and the fill says so), and calls stay under 190 a minute; with SIP, 9,000 a minute and no limit on recency. `TP_HISTORY_RPM` overrides.
- **After the close** (16:20 ET), the master holding the recorder lock fills the day's gaps by itself, once a day, for the feed and symbols it recorded.
- **Readers**: the replay plays filled spans in exchange-time order (they have no arrival time; a bar at the end of its minute) and plays an event both sources hold once; trendstat's reader counts filled spans as covered and lists them under `filled` in `source.json`; golden tapes include `fills.jsonl` and the fill files; `pnpm tapes` shows filled counts.

## Consequences

- Restart gaps and late starts are repaired the same day; yesterday's tape can be repaired with `pnpm tapes fill`.
- Filled spans carry exchange time only; latency-sensitive analysis (click-to-fill against arrival) uses live spans.
- **A fill cut short leaves nothing behind** (0.10.1): a gap's rows wait in `*.fill.jsonl.part` and join the fill file only when the whole gap is fetched, just before its span is recorded. A restart mid-fill leaves only the part files, removed when the fill runs again, so running it again fetches each event once.
- Large SIP days (quotes) are stored as JSON lines for now; compaction is part of R0's store work (ADR-0011).
