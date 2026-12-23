# Rev 0.6.1 — PASS

- **Recorded:** 2026-12-21T18:44:36.139Z
- **Node:** v24.14.1 on darwin 25.6.0 arm64
- **Commit:** `ec6004f2c523bd0c2f5553c8d810630ea6336f3f` (uncommitted changes present)
- **Credential store:** macOS Keychain

## Steps

| Step | Result | Time | Note |
|---|---|---|---|
| version | pass | 0.0 s | new rev 0.6.1 |
| architecture | pass | 0.0 s | 21 existing, 7 planned |
| typecheck | pass | 0.5 s |  |
| tests | pass | 2.7 s | 67 passed, 0 failed |
| specs | pass | 0.1 s | 38 documents |
| smoke | pass | 2.6 s | 29 checks |

## Observed in the smoke run

- ✅ pnpm secrets imports keys into macOS Keychain
- ✅ prod master is healthy and reports version 0.6.1
- ✅ prod master keeps its credentials in macOS Keychain
- ✅ prod master wrote no credential file
- ✅ prod master sees both of its services running
- ✅ prod status page names both services
- ✅ prod order-engine is healthy and reports version 0.6.1
- ✅ prod order-engine keeps its credentials in macOS Keychain
- ✅ prod order-engine wrote no credential file
- ✅ prod order engine accepts the live profile
- ✅ dev master is healthy and reports version 0.6.1
- ✅ dev master keeps its credentials in macOS Keychain
- ✅ dev master wrote no credential file
- ✅ dev master sees both of its services running
- ✅ dev status page names both services
- ✅ dev order-engine is healthy and reports version 0.6.1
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

- **Cover or Flatten on every position row:** closes that position at market for its whole quantity (buy to cover a short, sell a long).
- **Flatten all** in the Positions header: cancels every open order, then closes every position at market, after one confirmation.
- **The order ticket** shows *Cover 100 RGTI MKT (buy)* or *Flatten 10 RGTI MKT (sell)* whenever the selected symbol has a position.
- **Order engine:** `POST /v1/positions/close` and `POST /v1/positions/close-all`, through Alpaca's own close-position calls, so the closing order is always exactly the opposite quantity. Closing reduces risk, so the risk gate does not limit it; every flatten is journaled with its click time. A live account asks before each flatten.
- **The published OpenAPI documents** now list the market, recorder, and trading routes added since 0.4.0, and a test keeps them complete.

### Observe it

- Sell 100 RGTI: the position row shows *Cover*; click it and the position closes, with the buy in *Fills today*.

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
