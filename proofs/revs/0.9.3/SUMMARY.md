# Rev 0.9.3 — PASS

- **Recorded:** 2026-12-22T12:29:43.886Z
- **Node:** v24.14.1 on darwin 25.6.0 arm64
- **Commit:** `4e63f847b8ecccb5933a4105a3907d6ec21c7817` (uncommitted changes present)
- **Credential store:** macOS Keychain

## Steps

| Step | Result | Time | Note |
|---|---|---|---|
| version | pass | 0.0 s | new rev 0.9.3 |
| architecture | pass | 0.0 s | 26 existing, 10 planned |
| typecheck | pass | 0.7 s |  |
| tests | pass | 8.5 s | 102 passed, 0 failed |
| specs | pass | 0.2 s | 55 documents |
| stats | pass | 88.2 s | trendstat f4425f0 on Python 3.12.16: signal 9.4 bps (survives walk-forward with real discrimination), null -0.3 bps (NOT AN EDGE) |
| smoke | pass | 3.9 s | 37 checks |

## Observed in the smoke run

- ✅ pnpm secrets imports keys into macOS Keychain
- ✅ prod master is healthy and reports version 0.9.3
- ✅ prod master keeps its credentials in macOS Keychain
- ✅ prod master wrote no credential file
- ✅ prod master sees all three of its services running
- ✅ prod status page names all three services
- ✅ prod order-engine is healthy and reports version 0.9.3
- ✅ prod order-engine keeps its credentials in macOS Keychain
- ✅ prod order-engine wrote no credential file
- ✅ prod order engine accepts the live profile
- ✅ prod stats is healthy and reports version 0.9.3
- ✅ prod stats keeps its credentials in macOS Keychain
- ✅ prod stats wrote no credential file
- ✅ prod stats service reports trendstat f4425f0 and its Python (3.12.16 at /Users/jcrist/Downloads/CURSOR-2026-C/trader-platform/python/.venv/bin/python3)
- ✅ dev master is healthy and reports version 0.9.3
- ✅ dev master keeps its credentials in macOS Keychain
- ✅ dev master wrote no credential file
- ✅ dev master sees all three of its services running
- ✅ dev status page names all three services
- ✅ dev order-engine is healthy and reports version 0.9.3
- ✅ dev order-engine keeps its credentials in macOS Keychain
- ✅ dev order-engine wrote no credential file
- ✅ dev order engine refuses the live profile
- ✅ dev order engine sees the imported keys for paper-1 and none for live-1
- ✅ dev stats is healthy and reports version 0.9.3
- ✅ dev stats keeps its credentials in macOS Keychain
- ✅ dev stats wrote no credential file
- ✅ dev stats service reports trendstat f4425f0 and its Python (3.12.16 at /Users/jcrist/Downloads/CURSOR-2026-C/trader-platform/python/.venv/bin/python3)
- ✅ six services on six ports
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

- **A plan upgraded to SIP takes effect at the next start.** After a fallback to IEX, the master now checks SIP before it connects, and starts on SIP when the key allows it, instead of starting on IEX and switching half an hour later (which split the day's recording between two feeds). Keys without SIP still fall back to IEX exactly as before, with the banner; the half-hourly check continues while on IEX. Customers on either plan get the same behaviour.

### Observe it

- Restart before the open: the header shows `feed SIP` with no IEX banner, and `pnpm tapes` later shows today's tape under SIP.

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
