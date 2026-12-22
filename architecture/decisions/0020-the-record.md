# ADR-0020: The record

- **Status:** Accepted (R1 plan: data and record subsystems; owner: "we are copying into the trader-platform not changing the original" code)
- **Date:** 2026-12-22
- **Elements:** comp.record, comp.journal, svc.master, svc.order-engine

## Context

tradeStat, the tutor's review and every later study need one place that holds what the trader decided and what came of it: the click and its request, each state of the order, each fill and lot, with their times. The order engine already journals all of that per instance. The record collects it for the whole platform, per day, in the data folder.

## Decision

- **The master keeps the record**: `<data folder>/record/<mode>/<New York day>/events.jsonl`, one line per event as the app sent it, plus `rx`, when the master took it. Lines are only ever added.
- **Apps append through `POST /v1/record`**: batches of `RecordEvent` (id, app, appVersion, account, kind, ts, symbol, payload). An id already held that day is counted as a duplicate and not written, so an app can resend anything it is not sure arrived. A payload field named like a credential is refused. `GET /v1/record?day=` reads a day back (filters: app, kind, symbol, account); the `record` stream carries events as they are added.
- **A narrow token**: apps append with `token.record`, kept in the OS credential store like every token; it opens no other route. The master makes it; the order engine may read it.
- **Kinds**: `decision` (what the trader asked for), `order-state` (sent, accepted, refused, broker updates), `journal` (fills and lots: lot opened, lot filled, pair closed), `note` (notices, reconciliation).
- **Never in the way**: an app writes through `RecordWriter` (`@tp/client/record`), which appends each event to a local spool and posts in the background; the spool is rewritten only after the master acknowledges. A stopped master delays the record, never an order.
- **The desk first**: the order engine sends every journal line, as the desk's (`app: desk`, account = broker profile). The tutor and the agent will write through the same writer.
- **Trader v01 is not changed.** The platform carries its logic over; Trader's own exported fill journal may later be read, read-only, for comparison.

## Consequences

- The order engine's journal and the record hold the same lines; the journal stays the engine's own account, the record is what the platform's tools read.
- tradeStat v0 reads decisions and fills from the record with the recorded candles.
