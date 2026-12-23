# ADR-0008: Statistics home — the full trendstat capability, in this monorepo

- **Status:** Accepted (owner decision D4, 2026-12-21)
- **Date:** 2026-12-21
- **Elements:** comp.stats

## Decision

The owner: "yes in the monorepo -- ... we must have the full blown trendstat capability in the platform for any of the apps to reach and use if i want them to".

**A stats service in this monorepo** (`python/stats`), carrying trendstat's whole harness, not a selection of studies: order-flow bars from trades and quotes with quote-rule aggressor classification, the data-quality gate, the causally filtered HMM, the bar-close features, CUSUM events with triple-barrier labels and uniqueness weights, purged walk-forward validation with embargo, training, and its ablations and null tests. It runs as a service like the master and the order engine (REST, WSS, DEV and PROD modes, restart freely), so any app can call it; no app embeds it.

**Data fetched once and stored once:** inside the platform the stats service reads trades, quotes, and bars from the platform's market-data store (ADR-0011) instead of pulling them itself. trendstat's own pull becomes an importer into that store.

trendstat moves in module by module, each recording the trendstat commit it came from, with trendstat's synthetic smoke test (a planted signal it must find, and a shuffled null it must reject) as the first proof. atlas-qflow can later depend on the published service contract.

## As built (0.9.0)

- `services/stats` is the service (Node, the same service kit as the master and the order engine: modes, ports 47430/47530, run records, token, REST, WSS `stats` channel, clean stop). It runs trendstat's Python code from `python/stats` as jobs, one at a time, with the Python it finds on the machine; it does not embed Python.
- Jobs run with a clean environment: no keys, `QFLOW_DATA`/`QFLOW_REPORTS` in the instance folder. `qflow.pull` and `qflow.diagnose` are refused. The credential scope of `stats` is its own token only.
- First proof: trendstat's synthetic smoke run through the service, judged by trendstat's own verdicts (`survives walk-forward` on the planted signal, `NOT AN EDGE` on shuffled labels).
- 0.9.1: `tpstats.tapes` builds trendstat's bars from the platform's tapes with trendstat's own classification and aggregation functions, one data folder per feed; days the recording does not cover from the open to the close are skipped unless asked for, because trendstat's session features would be wrong on them. trendstat's own `pull` never runs inside the platform.

## Consequences

- ADR-0003 is amended: trendstat's capability is in the monorepo, not just its productized studies.
- trendstat is built for SIP. On an IEX-only key the service runs, but its order-flow results carry the feed they were computed on, and the store keeps IEX and SIP tapes apart (ADR-0011).
- Needed before R1, where the first study runs on RGTI.
