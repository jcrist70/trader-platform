# ADR-0008: Statistics home

- **Status:** Proposed (owner decision D4, open)
- **Date:** 2026-12-21
- **Elements:** comp.stats

## Options

1. **A Python sidecar in this monorepo** (`python/stats`), built from trendstat's studies behind tradeStat's StudySpec contract; atlas-qflow later imports the published kernel.
2. **Home it in atlas-qflow's kernel** and depend on it from here.

## Recommendation

The sidecar in this monorepo. The record, the store, and the stats contract change together in R1, and the proof for "one finding opened on its candles" needs them in one commit.

## Needed before R1

The first study runs in R1, so this decision is needed before then.
