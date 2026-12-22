# ADR-0007: App shape — separate apps under apps/

- **Status:** Accepted (owner decision D3, 2026-12-21)
- **Date:** 2026-12-21

## Decision

The owner: "i do not want to be changing a massive spagetti ball app every time one app needs a tweak --- separate apps under apps/".

**Separate apps,** each in its own folder under `apps/` (desk for Trader, tutor for tradeTutor, agent for tradeAgent, stat for tradeStat, the explorer of everything the platform records), each built, versioned, and released on its own. They share only what lives in `packages/` (contracts, client, rules, chart, and so on) and the services (master, order engine, stats). A change to one app touches only that app's folder; a change to a shared package is tested against every app in the same commit (ADR-0003).

The quick-dev desk served by the master stays as it is (ADR-0012).

## Consequences

- Each app has its own entry point, window, and release; nothing app-specific goes into `packages/`.
- Code that two apps need moves into a package rather than being copied.
- The architecture check enforces that an app never imports another app.

## Options considered

One desktop app with Live, Practice, Develop, Review, and Data modes. Not chosen: every tweak to one mode would change and re-release the whole app.
