# Rev 0.13.0 — FAIL

- **Recorded:** 2026-12-22T17:15:07.326Z
- **Node:** v24.14.1 on darwin 25.6.0 arm64
- **Commit:** `9c63e5bcdb2f16cdbcac87b91e03264f77da402f` (uncommitted changes present)
- **Credential store:** macOS Keychain

## Steps

| Step | Result | Time | Note |
|---|---|---|---|
| version | pass | 0.0 s | new rev 0.13.0 |
| architecture | pass | 0.0 s | 31 existing, 10 planned |
| typecheck | pass | 0.8 s |  |
| tests | **FAIL** | 41.8 s | 124 passed, 1 failed |
| specs | pass | 0.2 s | 57 documents |
| stats | pass | 89.5 s | trendstat f4425f0 on Python 3.12.16: signal 9.4 bps (survives walk-forward with real discrimination), null -0.3 bps (NOT AN EDGE) |
| drift | pass | 26.0 s | 12 scenarios: engines agree on 6, differ on 6; speeds (made-up session): fills the same at every speed in 2, differ in 2; charts (made-up day): 5 draw different candles; 44 shared modules: 23 drifted, 19 same code, 2 identical |
| smoke | pass | 3.8 s | 37 checks |

## Observed in the smoke run

- ✅ pnpm secrets imports keys into macOS Keychain
- ✅ prod master is healthy and reports version 0.13.0
- ✅ prod master keeps its credentials in macOS Keychain
- ✅ prod master wrote no credential file
- ✅ prod master sees all three of its services running
- ✅ prod status page names all three services
- ✅ prod order-engine is healthy and reports version 0.13.0
- ✅ prod order-engine keeps its credentials in macOS Keychain
- ✅ prod order-engine wrote no credential file
- ✅ prod order engine accepts the live profile
- ✅ prod stats is healthy and reports version 0.13.0
- ✅ prod stats keeps its credentials in macOS Keychain
- ✅ prod stats wrote no credential file
- ✅ prod stats service reports trendstat f4425f0 and its Python (3.12.16 at /Users/jcrist/Downloads/CURSOR-2026-C/trader-platform/python/.venv/bin/python3)
- ✅ dev master is healthy and reports version 0.13.0
- ✅ dev master keeps its credentials in macOS Keychain
- ✅ dev master wrote no credential file
- ✅ dev master sees all three of its services running
- ✅ dev status page names all three services
- ✅ dev order-engine is healthy and reports version 0.13.0
- ✅ dev order-engine keeps its credentials in macOS Keychain
- ✅ dev order-engine wrote no credential file
- ✅ dev order engine refuses the live profile
- ✅ dev order engine sees the imported keys for paper-1 and none for live-1
- ✅ dev stats is healthy and reports version 0.13.0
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

- **`pnpm tapes compact`** (ADR-0019) turns each finished day (never today) into `trades.parquet`, `quotes.parquet` and `bars.parquet` per symbol, ZSTD-compressed: every field of every live and filled record, times to the nanosecond. The JSON lines are renamed first, the Parquet is read back and compared with them row for row, and only then are they deleted. `compacted.json` keeps row counts, hashes and the latest arrival time. A line the store could not keep exactly stops compaction before anything moves.
- RGTI 2026-08-03 (147,190 trades, 390 bars): **23.8 MB of JSON lines → 0.5 MB of Parquet**, in about 2 seconds.
- **Every reader reads compacted days:** one reader (`readTape`) behind the replay, gap planning, the tape list (`compacted` after the size), golden tapes and the drift tools; trendstat's reader reads Parquet with pyarrow. Data that arrives later for a compacted day goes beside it and is folded in by the next compaction.
- New dependencies: hyparquet and hyparquet-writer (pure JavaScript).

### Observe it

- `pnpm tapes compact`, then `pnpm tapes` (sizes drop, `compacted`), and `pnpm drift charts --day 2026-08-03` reads the compacted day.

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
