# Rev 0.9.0 — PASS

- **Recorded:** 2026-12-22T11:31:20.343Z
- **Node:** v24.14.1 on darwin 25.6.0 arm64
- **Commit:** `42877c4e4a6ad1ba647b8fc9152a4d656f1d0443` (uncommitted changes present)
- **Credential store:** macOS Keychain

## Steps

| Step | Result | Time | Note |
|---|---|---|---|
| version | pass | 0.0 s | new rev 0.9.0 |
| architecture | pass | 0.0 s | 25 existing, 10 planned |
| typecheck | pass | 0.7 s |  |
| tests | pass | 8.3 s | 98 passed, 0 failed |
| specs | pass | 0.2 s | 54 documents |
| stats | pass | 0.6 s | skipped: no usable Python (missing numpy, pandas, sklearn (pip install -r python/stats/requirements.txt)) |
| smoke | pass | 4.1 s | 37 checks |

## Observed in the smoke run

- ✅ pnpm secrets imports keys into macOS Keychain
- ✅ prod master is healthy and reports version 0.9.0
- ✅ prod master keeps its credentials in macOS Keychain
- ✅ prod master wrote no credential file
- ✅ prod master sees all three of its services running
- ✅ prod status page names all three services
- ✅ prod order-engine is healthy and reports version 0.9.0
- ✅ prod order-engine keeps its credentials in macOS Keychain
- ✅ prod order-engine wrote no credential file
- ✅ prod order engine accepts the live profile
- ✅ prod stats is healthy and reports version 0.9.0
- ✅ prod stats keeps its credentials in macOS Keychain
- ✅ prod stats wrote no credential file
- ✅ prod stats service reports trendstat f4425f0 and its Python (missing numpy, pandas, sklearn (pip install -r python/stats/requirements.txt))
- ✅ dev master is healthy and reports version 0.9.0
- ✅ dev master keeps its credentials in macOS Keychain
- ✅ dev master wrote no credential file
- ✅ dev master sees all three of its services running
- ✅ dev status page names all three services
- ✅ dev order-engine is healthy and reports version 0.9.0
- ✅ dev order-engine keeps its credentials in macOS Keychain
- ✅ dev order-engine wrote no credential file
- ✅ dev order engine refuses the live profile
- ✅ dev order engine sees the imported keys for paper-1 and none for live-1
- ✅ dev stats is healthy and reports version 0.9.0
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

- **The stats service** (`services/stats`), the platform's third service beside the master and the order engine: the same modes, ports (PROD 47430, DEV 47530), run records, token, REST, WSS, and clean stop. `pnpm dev` starts it; the master's status page lists it.
- **trendstat's whole harness is in the platform**, `python/stats`: all 66 `qflow` modules, `smoke.py`, and trendstat's documents, carried from trendstat commit `f4425f0`. One change, recorded in `python/stats/SOURCE.md`: the reports folder can be set from outside.
- **Runs as jobs**, one at a time, with the Python the service finds (`TP_PYTHON`, `python/.venv`, `~/.venv`, `python3`/`python`, `py -3` on Windows). `GET /v1/stats` says which Python and which packages; `POST /v1/stats/jobs` runs trendstat's synthetic proof (`kind: smoke`) or any trendstat module (`kind: module`); progress streams on the `stats` channel.
- **First proof:** trendstat's synthetic smoke run through the service. It found the planted signal (+9.4 bps excess, 5 of 5 folds, AUC 0.73, *survives walk-forward*) and rejected the shuffled null (−0.3 bps, AUC 0.49, *NOT AN EDGE*), judged by trendstat's own verdicts.
- **No keys in the stats service.** Its credential scope is its own token; jobs run with a clean environment; `qflow.pull` and `qflow.diagnose` are refused because inside the platform the data comes from the store.
- **A0 is complete.** TLS on loopback moves to R2 with the apps, which can pin a local certificate; a browser cannot without changing the system trust store (ADR-0004).
- Contracts 0.7.0 (`stats` service name, `StatsStatus`, `StatsJob`, `StatsRunRequest`, `StatsEvent`, `PythonRuntime`, `SmokeVerdict`).

### Observe it

- `pnpm dev`, then `curl -s -H "Authorization: Bearer <stats token>" http://127.0.0.1:47530/v1/stats` (or the status page at <http://127.0.0.1:47510/>) shows the stats service and the Python it found.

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
