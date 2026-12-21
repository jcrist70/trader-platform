# Rev 0.7.2 — PASS

- **Recorded:** 2026-12-21T20:19:13.772Z
- **Node:** v24.14.1 on darwin 25.6.0 arm64
- **Commit:** `19feafc5059fafff470e1aee1d2478db0169bd78` (uncommitted changes present)
- **Credential store:** macOS Keychain

## Steps

| Step | Result | Time | Note |
|---|---|---|---|
| version | pass | 0.0 s | new rev 0.7.2 |
| architecture | pass | 0.0 s | 22 existing, 7 planned |
| typecheck | pass | 0.6 s |  |
| tests | pass | 7.7 s | 92 passed, 0 failed |
| specs | pass | 0.1 s | 45 documents |
| smoke | pass | 2.6 s | 29 checks |

## Observed in the smoke run

- ✅ pnpm secrets imports keys into macOS Keychain
- ✅ prod master is healthy and reports version 0.7.2
- ✅ prod master keeps its credentials in macOS Keychain
- ✅ prod master wrote no credential file
- ✅ prod master sees both of its services running
- ✅ prod status page names both services
- ✅ prod order-engine is healthy and reports version 0.7.2
- ✅ prod order-engine keeps its credentials in macOS Keychain
- ✅ prod order-engine wrote no credential file
- ✅ prod order engine accepts the live profile
- ✅ dev master is healthy and reports version 0.7.2
- ✅ dev master keeps its credentials in macOS Keychain
- ✅ dev master wrote no credential file
- ✅ dev master sees both of its services running
- ✅ dev status page names both services
- ✅ dev order-engine is healthy and reports version 0.7.2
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

### Fixes

- **A restart counted a finished order a second time.** The day cleanup forgot any finished order that no open lot named, such as a cover that closed an imported short. The next check with Alpaca then took that order for new and opened a phantom lot. 0.7.1 showed this as a long 100 @ 12.83 that did not exist. Finished orders are now kept for their whole day, and orders are also matched by Alpaca's order id. A test reproduces the restart and fails without the fix.
- **The desk broke on windows narrower than about 1440 px:** the bottom tables pushed the chart over the order ticket. Columns now shrink instead, and the side columns narrow on smaller windows.
- **Open orders moved to the right column**, under the order ticket. Lots and Trades today share the bottom. Lots drops its Last column (the quote bar shows it; hover a lot's P/L to see it), and Trades shows symbol and side in one cell.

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
