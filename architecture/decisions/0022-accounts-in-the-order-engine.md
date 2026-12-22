# ADR-0022: Several broker accounts in one order engine

- **Status:** Accepted (owner, 2026-12-22: "one Trader window with a switch between them … readd the switch down in this panel")
- **Date:** 2026-12-22
- **Elements:** svc.order-engine, comp.trading, app.trader

## Context

Trader v01 runs two paper accounts (its `.env` holds `ALPACA_KEY_2` and `ALPACA_SECRET_2`; v01 switches its controls between them). Up to 0.15.3 the platform's order engine traded only the first usable broker profile.

## Decision

- **One account per broker profile, in the one order engine.** Each usable profile (accepted in this mode, keys in the credential store) gets its own trading state: broker connection, trade-updates stream, lots, P/L, reconcile and record spool. The first account keeps its files (`state/lots.json`, `record/`); each further account has `state/lots.<id>.json` and `record/<id>/`. A profile added while the engine runs is picked up within `TP_PROFILE_POLL_MS`.
- **Every request names its account** with `?profile=<id>`; without it, the first account answers, so the desk and older clients are unchanged. An unknown or unusable account is refused (404).
- **Every event on the `orders` channel carries `profileId`** (contracts 0.10.0); each execution-journal line carries `account`. The desk shows the first account and skips the others' events.
- **Trader's screens switch accounts** with a switch in the Account card. Trader's account n is the n-th usable profile, with v01's per-account accent and header colours. The switch is locked while an order is in flight.
- **Keys:** `pnpm secrets import <.env> --broker paper-2 --account 2` reads v01's second account into `broker.paper-2`; `pnpm profiles add paper-2 --account paper` makes it usable. Keys stay readable only by the order engine (ADR-0010).

## Consequences

- Two accounts trade from one window, each with its own lots and P/L; nothing is shared between them but the process.
- Each account holds its own trade-updates connection to the broker.
