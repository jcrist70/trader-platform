# ADR-0007: App shape — one desktop app or three

- **Status:** Proposed (owner decision D3, open)
- **Date:** 2026-12-21

## Options

1. **One desktop app** with Live, Practice, Develop, Review, and Data workspaces. Trader, tradeTutor, and tradeAgent remain the names of its modes in the pitch.
2. **Three apps** (desk, tutor, agent) on the same shared packages, plus a Data Library window.

## Recommendation

One app. With the order engine running as its own service, separate apps add installs and windows without adding isolation; one app makes "progress anywhere carries everywhere" visible in a single window.

## Needed before R2

The desk moves into the monorepo in R2, so this decision is needed before then.
