# Rev 0.7.1 — PASS

- **Recorded:** 2026-12-21T19:42:08.357Z
- **Node:** v24.14.1 on darwin 25.6.0 arm64
- **Commit:** `19feafc5059fafff470e1aee1d2478db0169bd78` (uncommitted changes present)
- **Credential store:** macOS Keychain

## Steps

| Step | Result | Time | Note |
|---|---|---|---|
| version | pass | 0.0 s | new rev 0.7.1 |
| architecture | pass | 0.0 s | 22 existing, 7 planned |
| typecheck | pass | 0.6 s |  |
| tests | pass | 6.0 s | 91 passed, 0 failed |
| specs | pass | 0.1 s | 45 documents |
| smoke | pass | 2.6 s | 29 checks |

## Observed in the smoke run

- ✅ pnpm secrets imports keys into macOS Keychain
- ✅ prod master is healthy and reports version 0.7.1
- ✅ prod master keeps its credentials in macOS Keychain
- ✅ prod master wrote no credential file
- ✅ prod master sees both of its services running
- ✅ prod status page names both services
- ✅ prod order-engine is healthy and reports version 0.7.1
- ✅ prod order-engine keeps its credentials in macOS Keychain
- ✅ prod order-engine wrote no credential file
- ✅ prod order engine accepts the live profile
- ✅ dev master is healthy and reports version 0.7.1
- ✅ dev master keeps its credentials in macOS Keychain
- ✅ dev master wrote no credential file
- ✅ dev master sees both of its services running
- ✅ dev status page names both services
- ✅ dev order-engine is healthy and reports version 0.7.1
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

- **Every execution is shown as Alpaca reported it.** Under each lot an *in* line lists its pieces (shares @ price, time); under each closed trade an *in* and an *out* line. A flatten or exit that fills in two transactions shows both, and the trade's exit price is their average. An exit that fills in pieces is one trade, not one per piece. An order that ends short shows *unfilled N*; for an exit, those shares stay open in the lot. A piece recovered from the order's totals because the update stream missed it is marked with *.
- **Reconciliation trimmed to the core:** detect, tell you at once, and correct only from Alpaca's own order reports. Removed: taking unexplained shares into a lot after a quiet minute, and undoing it later. Shares held from before today now show in the banner (*no order today*), and Flatten on that symbol closes them.
- Exit shares waiting for a late report no longer count as a disagreement, never pair with your own new entries, and expire at the end of the day.
- Contracts 0.5.1: `FillPiece`; `Lot.fills` and `Lot.unfilled`; `TradePair.entryFills`, `exitFills`, `unfilled`, `closedBy`.

### Observe it

- Buy or flatten during a fast market: the lot or trade lists each piece with its own price and time.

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
