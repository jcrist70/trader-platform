# Rev 0.6.3 — PASS

- **Recorded:** 2026-12-21T18:56:39.755Z
- **Node:** v24.14.1 on darwin 25.6.0 arm64
- **Commit:** `ec6004f2c523bd0c2f5553c8d810630ea6336f3f` (uncommitted changes present)
- **Credential store:** macOS Keychain

## Steps

| Step | Result | Time | Note |
|---|---|---|---|
| version | pass | 0.0 s | new rev 0.6.3 |
| architecture | pass | 0.0 s | 21 existing, 7 planned |
| typecheck | pass | 0.5 s |  |
| tests | pass | 2.6 s | 71 passed, 0 failed |
| specs | pass | 0.1 s | 39 documents |
| smoke | pass | 2.6 s | 29 checks |

## Observed in the smoke run

- ✅ pnpm secrets imports keys into macOS Keychain
- ✅ prod master is healthy and reports version 0.6.3
- ✅ prod master keeps its credentials in macOS Keychain
- ✅ prod master wrote no credential file
- ✅ prod master sees both of its services running
- ✅ prod status page names both services
- ✅ prod order-engine is healthy and reports version 0.6.3
- ✅ prod order-engine keeps its credentials in macOS Keychain
- ✅ prod order-engine wrote no credential file
- ✅ prod order engine accepts the live profile
- ✅ dev master is healthy and reports version 0.6.3
- ✅ dev master keeps its credentials in macOS Keychain
- ✅ dev master wrote no credential file
- ✅ dev master sees both of its services running
- ✅ dev status page names both services
- ✅ dev order-engine is healthy and reports version 0.6.3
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

- The day P/L breakdown says how many shares the realized P/L is on (shares closed), with shares traded in brackets: *RGTI: realized +$2.00 on 100 shares closed (200 traded)*. `DayPnl.perSymbol` has `closed` and `traded` in place of `shares` (contracts 0.4.3).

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
