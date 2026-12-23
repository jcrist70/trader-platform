# ADR-0003: One monorepo, built alongside the v01 repositories

- **Status:** Accepted (owner decision D2, plan-of-action-r01 §3)
- **Date:** 2026-12-21

## Context

Every tool shares the services' contracts. Separate repositories have already let the studies, the chart, session assist, and the bar clock drift apart. The conformance and speed-invariance proofs need the desk, tutor, and agent to build and test from one commit.

## Decision

`trader-platform` is a pnpm workspace with Node 22 and TypeScript, built as a new repository alongside the v01 repositories.

```
packages/   contracts, instance, service-kit, client   (later: rules, live-runtime, sim-runtime, adapters, store-client, desk, audio)
services/   order-engine, master
apps/       desk, tutor, agent, library                (separate apps, ADR-0007)
python/     stats service: trendstat's full capability (ADR-0008)
tools/      rev, specs, architecture check, importers
architecture/  decisions, element registry
proofs/     one folder per rev, and a manifest
specs/      generated OpenAPI, AsyncAPI, JSON Schema
```

The v01 repositories are frozen except for hotfixes and Trader's edit-list UI items. Code moves in package by package; each moved package records the v01 repository and commit it came from.

Out of the monorepo: atlas-qflow (its own product), demo-reel (reads proofs and content), trading-tools (references; mdx-embed's `/search` and `/resolve` contract is adopted), and audioTrader once its engine moves in as the audio module.

Amended 2026-12-21: trendstat's full capability moves in as the stats service (ADR-0008); the apps are separate apps under `apps/` (ADR-0007).

## Consequences

- One implementation per capability (P7) becomes the default.
- Every contract change and the tools that use it ship in one commit.
