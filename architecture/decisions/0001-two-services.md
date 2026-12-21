# ADR-0001: Two services — a separate order engine and a master

- **Status:** Accepted (owner decision D1, plan-of-action-r01 §4)
- **Date:** 2026-12-21
- **Elements:** svc.order-engine, svc.master

## Context

Trader, tradeTutor, and tradeAgent each carry their own copy of order logic, market data, keys, and ledger. Every shared guarantee in the moat plan (one store, one fetch, one hub, one record, keys in one place) needs a shared process. The money path must not depend on that shared process: nothing shared may block, slow, or restart an order.

## Decision

The platform runs as two services.

**Order engine.** The only process that may place, change, or cancel an order. It holds the trading keys, the broker adapter, the live runtime, the rules and risk gate, the quote source (hub stream, then broker REST, then refuse, as Trader's `quoteSource.ts` does today), and the append-only execution journal, which it alone writes.

**Master.** The gateway, configuration, health, and callbacks, plus the shared components: market hub, data, record, jobs, and stats. It holds the market-data keys.

Allowed calls:

- Apps may call both services.
- The master may read from the order engine (journal, positions, status). It never places, changes, or cancels an order, and it never starts, stops, or restarts the order engine.
- The order engine may read the master's market stream and keeps working without it.

The master's components start as modules inside the master process, each behind its own contract, so any of them can move to its own process later without changing a client.

## Consequences

- A master restart never touches an order; the order engine falls back to the broker's REST quote while the stream returns.
- Each service has its own port, token, lock, log, and run record (rev 0.1.0 proves this).
- Two processes to run. `pnpm dev` starts both; PROD launch is a later rev.
