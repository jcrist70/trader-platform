# ADR-0005: Architecture principles P1–P8

- **Status:** Accepted (plan-of-action-r01 §2.1)
- **Date:** 2026-12-21

| # | Principle | What it means in this repository |
|---|---|---|
| P1 | The money path is isolated. | The order engine is its own process with its own keys and journal (ADR-0001). |
| P2 | Restart-safe everywhere. | Any process can be killed at any time. Locks are taken over from dead owners; boot ids and stream sequence numbers let clients resume; the order engine reconciles with the broker before accepting orders (R2). |
| P3 | Modes are isolated instances of the same code. | PROD, DEV, and TEST share no ports, credentials, journals, records, or configuration (ADR-0002). |
| P4 | Single writer per store. | Each store has exactly one writing process; others read or ask the writer. |
| P5 | Contracts first. | Every boundary is a schema in `packages/contracts`; services and apps depend on contracts, never on each other's code. |
| P6 | Sources are swappable behind one interface. | Live SIP, another instance's hub, or a recorded session; a broker or a simulator. Each event is labelled with its source. |
| P7 | One implementation per capability. | One service shell (`service-kit`), one client, one rules package, one desk. |
| P8 | Local-first. | Data, records, and keys stay on the machine; anything that leaves it is an explicit setting. |

`tools/check-architecture.mjs` enforces the registry side of these: every element has one home, its dependencies exist, and anything marked as existing points at files that exist.
