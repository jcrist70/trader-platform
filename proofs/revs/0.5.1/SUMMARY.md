# Rev 0.5.1 — PASS

- **Recorded:** 2026-12-21T17:08:28.268Z
- **Node:** v24.14.1 on darwin 25.6.0 arm64
- **Commit:** `4f6d7520525b7e940827e1724481ee1d6ebaaafe` (uncommitted changes present)
- **Credential store:** macOS Keychain

## Steps

| Step | Result | Time | Note |
|---|---|---|---|
| version | pass | 0.0 s | new rev 0.5.1 |
| architecture | pass | 0.0 s | 20 existing, 7 planned |
| typecheck | pass | 0.5 s |  |
| tests | pass | 2.7 s | 63 passed, 0 failed |
| specs | pass | 0.1 s | 38 documents |
| smoke | pass | 2.6 s | 29 checks |

## Observed in the smoke run

- ✅ pnpm secrets imports keys into macOS Keychain
- ✅ prod master is healthy and reports version 0.5.1
- ✅ prod master keeps its credentials in macOS Keychain
- ✅ prod master wrote no credential file
- ✅ prod master sees both of its services running
- ✅ prod status page names both services
- ✅ prod order-engine is healthy and reports version 0.5.1
- ✅ prod order-engine keeps its credentials in macOS Keychain
- ✅ prod order-engine wrote no credential file
- ✅ prod order engine accepts the live profile
- ✅ dev master is healthy and reports version 0.5.1
- ✅ dev master keeps its credentials in macOS Keychain
- ✅ dev master wrote no credential file
- ✅ dev master sees both of its services running
- ✅ dev status page names both services
- ✅ dev order-engine is healthy and reports version 0.5.1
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

- **A key without SIP falls back to IEX automatically.** When Alpaca refuses SIP (the stream's 409, or REST refusing recent SIP data), the hub switches the stream, snapshots, and bars to IEX together, so everything on screen comes from one feed. The fallback is saved in `market.json`, so a restart goes straight to IEX.
- **Back to SIP by itself:** every 30 minutes the hub asks Alpaca's REST API whether SIP works for the key (this does not use the key's one stream connection) and switches back when it does.
- **A persistent banner on the desk** while IEX is in use, saying what IEX means for prices and volume; the feed pill reads *feed IEX (no SIP)*, with when and why in its tooltip. The chart and quote reload when the feed changes.
- `MarketStatus.fallback` (contracts 0.4.1). The stream URL override is now `TP_ALPACA_STREAM_BASE` (the feed is appended).

### Observe it

- With your current key: `pnpm desk` shows the banner, *Alpaca live*, *feed IEX (no SIP)*, and a live quote, trades, and chart.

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
