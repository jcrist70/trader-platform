# Rev 0.6.0 — PASS

- **Recorded:** 2026-12-21T18:36:30.649Z
- **Node:** v24.14.1 on darwin 25.6.0 arm64
- **Commit:** `ec6004f2c523bd0c2f5553c8d810630ea6336f3f` (uncommitted changes present)
- **Credential store:** macOS Keychain

## Steps

| Step | Result | Time | Note |
|---|---|---|---|
| version | pass | 0.0 s | new rev 0.6.0 |
| architecture | pass | 0.0 s | 21 existing, 7 planned |
| typecheck | pass | 0.5 s |  |
| tests | pass | 2.7 s | 65 passed, 0 failed |
| specs | pass | 0.1 s | 38 documents |
| smoke | pass | 2.6 s | 29 checks |

## Observed in the smoke run

- ✅ pnpm secrets imports keys into macOS Keychain
- ✅ prod master is healthy and reports version 0.6.0
- ✅ prod master keeps its credentials in macOS Keychain
- ✅ prod master wrote no credential file
- ✅ prod master sees both of its services running
- ✅ prod status page names both services
- ✅ prod order-engine is healthy and reports version 0.6.0
- ✅ prod order-engine keeps its credentials in macOS Keychain
- ✅ prod order-engine wrote no credential file
- ✅ prod order engine accepts the live profile
- ✅ dev master is healthy and reports version 0.6.0
- ✅ dev master keeps its credentials in macOS Keychain
- ✅ dev master wrote no credential file
- ✅ dev master sees both of its services running
- ✅ dev status page names both services
- ✅ dev order-engine is healthy and reports version 0.6.0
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

- **Session recorder in the master** (ADR-0011): every trade, every raw quote (not the coalesced stream), and every bar the hub receives for the watch list goes on tape, with the exchange time to the nanosecond and the time it arrived.
- **One market-data store per machine,** shared by all instances: `~/Library/Application Support/trader-platform/store` (Windows `%LOCALAPPDATA%\trader-platform\store`). Tapes are append-only JSON lines under `tapes/<feed>/<date>/<SYMBOL>/`, with `segments.jsonl` recording when recording was live and why it stopped.
- **One writer at a time:** a lock in the store; another master shows *REC standby* and takes over when the recorder stops.
- **REC pill on the desk:** a blinking dot and the event count while recording; hover for per-symbol counts, size, feed, and the store path.
- `pnpm tapes` lists what is recorded; `GET /v1/recorder` and `GET /v1/tapes`; `TP_RECORD=0` turns recording off.

### Observe it

- Restart `pnpm dev`, reload the desk: *REC* blinks and counts up with every print.
- `pnpm tapes`: today's RGTI with its trades, quotes, and bars.

### Not yet

- DEV playing back a recorded session; Parquet compaction; the Data Library.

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
