# ADR-0008: Statistics home — the full trendstat capability, in this monorepo

- **Status:** Accepted (owner decision D4, 2026-12-21)
- **Date:** 2026-12-21
- **Elements:** comp.stats

## Decision

The owner: "yes in the monorepo -- ... we must have the full blown trendstat capability in the platform for any of the apps to reach and use if i want them to".

**A stats service in this monorepo** (`python/stats`), carrying trendstat's whole harness, not a selection of studies: order-flow bars from trades and quotes with quote-rule aggressor classification, the data-quality gate, the causally filtered HMM, the bar-close features, CUSUM events with triple-barrier labels and uniqueness weights, purged walk-forward validation with embargo, training, and its ablations and null tests. It runs as a service like the master and the order engine (REST, WSS, DEV and PROD modes, restart freely), so any app can call it; no app embeds it.

**Data fetched once and stored once:** inside the platform the stats service reads trades, quotes, and bars from the platform's market-data store (ADR-0011) instead of pulling them itself. trendstat's own pull becomes an importer into that store.

trendstat moves in module by module, each recording the trendstat commit it came from, with trendstat's synthetic smoke test (a planted signal it must find, and a shuffled null it must reject) as the first proof. atlas-qflow can later depend on the published service contract.

## Consequences

- ADR-0003 is amended: trendstat's capability is in the monorepo, not just its productized studies.
- trendstat is built for SIP. On an IEX-only key the service runs, but its order-flow results carry the feed they were computed on, and the store keeps IEX and SIP tapes apart (ADR-0011).
- Needed before R1, where the first study runs on RGTI.
