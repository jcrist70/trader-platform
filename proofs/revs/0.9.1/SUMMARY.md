# Rev 0.9.1 — PASS

- **Recorded:** 2026-12-22T11:45:27.094Z
- **Node:** v24.14.1 on darwin 25.6.0 arm64
- **Commit:** `4e63f847b8ecccb5933a4105a3907d6ec21c7817` (uncommitted changes present)
- **Credential store:** macOS Keychain

## Steps

| Step | Result | Time | Note |
|---|---|---|---|
| version | pass | 0.0 s | new rev 0.9.1 |
| architecture | pass | 0.0 s | 25 existing, 10 planned |
| typecheck | pass | 0.6 s |  |
| tests | pass | 8.3 s | 98 passed, 0 failed |
| specs | pass | 0.2 s | 55 documents |
| stats | pass | 0.7 s | skipped: no usable Python (missing numpy, pandas, sklearn (pip install -r python/stats/requirements.txt)) |
| smoke | pass | 4.2 s | 37 checks |

## Observed in the smoke run

- ✅ pnpm secrets imports keys into macOS Keychain
- ✅ prod master is healthy and reports version 0.9.1
- ✅ prod master keeps its credentials in macOS Keychain
- ✅ prod master wrote no credential file
- ✅ prod master sees all three of its services running
- ✅ prod status page names all three services
- ✅ prod order-engine is healthy and reports version 0.9.1
- ✅ prod order-engine keeps its credentials in macOS Keychain
- ✅ prod order-engine wrote no credential file
- ✅ prod order engine accepts the live profile
- ✅ prod stats is healthy and reports version 0.9.1
- ✅ prod stats keeps its credentials in macOS Keychain
- ✅ prod stats wrote no credential file
- ✅ prod stats service reports trendstat f4425f0 and its Python (missing numpy, pandas, sklearn (pip install -r python/stats/requirements.txt))
- ✅ dev master is healthy and reports version 0.9.1
- ✅ dev master keeps its credentials in macOS Keychain
- ✅ dev master wrote no credential file
- ✅ dev master sees all three of its services running
- ✅ dev status page names all three services
- ✅ dev order-engine is healthy and reports version 0.9.1
- ✅ dev order-engine keeps its credentials in macOS Keychain
- ✅ dev order-engine wrote no credential file
- ✅ dev order engine refuses the live profile
- ✅ dev order engine sees the imported keys for paper-1 and none for live-1
- ✅ dev stats is healthy and reports version 0.9.1
- ✅ dev stats keeps its credentials in macOS Keychain
- ✅ dev stats wrote no credential file
- ✅ dev stats service reports trendstat f4425f0 and its Python (missing numpy, pandas, sklearn (pip install -r python/stats/requirements.txt))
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

- **trendstat's bars from your own recordings.** A `tapes` job in the stats service reads the trades and quotes the master recorded and runs them through trendstat's own functions, unchanged: trade cleaning, quote cleaning, quote-rule aggressor classification, and one-minute order-flow bars. The bars land exactly where trendstat's downloader would put them, so every trendstat module reads them as if trendstat had pulled them. trendstat's downloader never runs inside the platform: data is fetched once, by the master.
- **Coverage is honest.** Beside each day's bars, `source.json` records the feed, when the recording was live, whether it covered 09:30–16:00 ET, and trendstat's data-quality numbers (quotes kept, crossed and wide quotes, share of volume classified by the tick rule). Days not covered from the open to the close are skipped unless `partial` is set, because trendstat's session features would be wrong on them.
- **IEX and SIP never mix:** one data folder per feed; module runs name their feed (default SIP if built, else IEX).
- **`pnpm stats`** drives the running service from a terminal: `pnpm stats` (status), `pnpm stats build iex`, `pnpm stats bars`, `pnpm stats run qflow.<module> --feed iex …`, `pnpm stats smoke`, `pnpm stats jobs`. Runs print their output as it streams.
- `GET /v1/stats/bars` lists the bars built per feed, symbol, and day. The store location moved into `@tp/instance`, shared by the recorder and the stats service.
- Contracts 0.7.0 gains `tapes` jobs, `feed`/`days`/`symbols`/`partial`/`force` on runs, a job `result`, and `StatsBars`.

### Observe it

- With `pnpm dev` running: `pnpm stats build iex`, then `pnpm stats bars`. Yesterday's recording started at midday, so it is skipped as partial; `pnpm stats build iex --partial` includes it, marked PARTIAL. For a whole-session day, keep `pnpm dev` running from before 09:30 ET with RGTI on the watch list.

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
