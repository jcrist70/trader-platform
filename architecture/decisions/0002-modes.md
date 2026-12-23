# ADR-0002: PROD, DEV, and TEST are isolated instances of the same code

- **Status:** Accepted (owner direction: "we need DEV and PROD modes"; plan-of-action-r01 §2.6)
- **Date:** 2026-12-21
- **Elements:** cap.modes, cap.live-guard, cap.restart-safe, pkg.instance

## Context

The platform is upgraded and restarted continually, including while the market is open. Development must never reach a live account, collide with PROD's ports or keys, or write PROD's records.

## Decision

`TP_MODE` selects the mode: `prod`, `dev` (the default), or `test`. Each mode is a separate instance:

| | PROD | DEV | TEST |
|---|---|---|---|
| Root | `<app data>/trader-platform/prod` (macOS `~/Library/Application Support`, Windows `%LOCALAPPDATA%`; ADR-0009) | `…/dev` | a new temporary folder per run |
| Ports (master, order engine) | 47410, 47420 | 47510, 47520 | random free ports |
| Credential namespace | `trader-platform.prod` | `trader-platform.dev` | `trader-platform.test` |
| Broker profiles | paper or live | **paper only**, enforced by the order engine | paper only; fake broker in a later rev |
| Journal, record, config, logs | own | own | own, discarded |

`TP_HOME` moves every root (used by tests and the rev tool). `TP_PORT_MASTER` and `TP_PORT_ORDER_ENGINE` override a port.

Within an instance, one process per service: a lock file in `run/` refuses a second copy and is taken over when its owner is dead, so a crash never blocks a restart.

Restarting is normal. Every boot gets a new boot id. Stream clients that see a new boot id get a reset and continue from the new boot (ADR-0004).

Market data in DEV (later rev): the DEV hub subscribes to the PROD hub, uses its own data key, or plays back a recorded session. PROD writes the raw store; DEV reads it and writes only its own derived sets. (Refined by ADR-0011: the one writer is whichever master holds the key's live stream, decided by a lock.)

Promotion (later rev): a release build from a tagged commit with all TEST gates green, installed as PROD; migrations run only on PROD start after an automatic backup; the previous release stays installed for rollback.

## Consequences

- PROD and DEV run side by side on one Mac; rev 0.1.0 runs them together and shows that a DEV token cannot open PROD.
- The live-account guard lives in the order engine, so no configuration mistake can reach a live account from DEV.
