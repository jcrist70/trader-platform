# Rev 0.6.2 — PASS

- **Recorded:** 2026-12-21T18:53:44.768Z
- **Node:** v24.14.1 on darwin 25.6.0 arm64
- **Commit:** `ec6004f2c523bd0c2f5553c8d810630ea6336f3f` (uncommitted changes present)
- **Credential store:** macOS Keychain

## Steps

| Step | Result | Time | Note |
|---|---|---|---|
| version | pass | 0.0 s | new rev 0.6.2 |
| architecture | pass | 0.0 s | 21 existing, 7 planned |
| typecheck | pass | 0.6 s |  |
| tests | pass | 2.7 s | 71 passed, 0 failed |
| specs | pass | 0.1 s | 39 documents |
| smoke | pass | 2.6 s | 29 checks |

## Observed in the smoke run

- ✅ pnpm secrets imports keys into macOS Keychain
- ✅ prod master is healthy and reports version 0.6.2
- ✅ prod master keeps its credentials in macOS Keychain
- ✅ prod master wrote no credential file
- ✅ prod master sees both of its services running
- ✅ prod status page names both services
- ✅ prod order-engine is healthy and reports version 0.6.2
- ✅ prod order-engine keeps its credentials in macOS Keychain
- ✅ prod order-engine wrote no credential file
- ✅ prod order engine accepts the live profile
- ✅ dev master is healthy and reports version 0.6.2
- ✅ dev master keeps its credentials in macOS Keychain
- ✅ dev master wrote no credential file
- ✅ dev master sees both of its services running
- ✅ dev status page names both services
- ✅ dev order-engine is healthy and reports version 0.6.2
- ✅ dev order-engine keeps its credentials in macOS Keychain
- ✅ dev order-engine wrote no credential file
- ✅ dev order engine refuses the live profile
- ✅ dev order engine sees the imported keys for paper-1 and none for live-1
- ✅ four services on four ports
- ✅ a DEV token cannot open PROD
- ✅ no token, no /v1
- ✅ heartbeats arrive in sequence before the restart
- ✅ the subscriber is told about the new boot
- ✅ heartbeats continue in sequence from the new boot without the caller doing anything
- ✅ PROD kept running while DEV restarted
- ✅ no artifact contains a token or a key
- ✅ the smoke run left nothing in macOS Keychain

## What this rev delivers

### Delivers

- **Day P/L in the Positions header,** whether or not anything is open: realized P/L from today's fills plus open P/L at live prices. Hover it for realized and open per symbol and shares traded.
- **The order engine computes realized P/L** (`GET /v1/pnl`, and a `pnl` event on the `orders` channel after each fill): today's fills matched first in, first out per symbol, long and short. A position carried from a previous day enters at its previous close; without one, those shares are left out and the result says so. Contracts 0.4.2 (`DayPnl`, `Position.lastdayPrice`).

### Observe it

- After today's RGTI short at 12.85 and cover at 12.83: *Day +$2.00*.

## Files

| File | What it shows |
|---|---|
| `CHANGELOG-section.md` | The rev's own description |
| `architecture.json`, `REGISTRY.md` | Registry check result and the generated registry |
| `typecheck.txt` | Compiler output (empty when clean) |
| `tests.tap` | Every test and its result |
| `specs/` | OpenAPI, AsyncAPI, and JSON Schema as served by this rev |
| `smoke/` | Health, instance, services, and status pages from PROD and DEV; order-engine profile decisions; the auth check; the heartbeat stream across a restart; `checks.json` |
| `env.json` | Node, platform, commit |
