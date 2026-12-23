# Rev 0.9.2 — PASS

- **Recorded:** 2026-12-22T12:12:29.772Z
- **Node:** v24.14.1 on darwin 25.6.0 arm64
- **Commit:** `4e63f847b8ecccb5933a4105a3907d6ec21c7817` (uncommitted changes present)
- **Credential store:** macOS Keychain

## Steps

| Step | Result | Time | Note |
|---|---|---|---|
| version | pass | 0.0 s | new rev 0.9.2 |
| architecture | pass | 0.0 s | 26 existing, 10 planned |
| typecheck | pass | 0.7 s |  |
| tests | pass | 8.4 s | 102 passed, 0 failed |
| specs | pass | 0.2 s | 55 documents |
| stats | pass | 103.6 s | trendstat f4425f0 on Python 3.12.16: signal 9.4 bps (survives walk-forward with real discrimination), null -0.3 bps (NOT AN EDGE) |
| smoke | pass | 3.9 s | 37 checks |

## Observed in the smoke run

- ✅ pnpm secrets imports keys into macOS Keychain
- ✅ prod master is healthy and reports version 0.9.2
- ✅ prod master keeps its credentials in macOS Keychain
- ✅ prod master wrote no credential file
- ✅ prod master sees all three of its services running
- ✅ prod status page names all three services
- ✅ prod order-engine is healthy and reports version 0.9.2
- ✅ prod order-engine keeps its credentials in macOS Keychain
- ✅ prod order-engine wrote no credential file
- ✅ prod order engine accepts the live profile
- ✅ prod stats is healthy and reports version 0.9.2
- ✅ prod stats keeps its credentials in macOS Keychain
- ✅ prod stats wrote no credential file
- ✅ prod stats service reports trendstat f4425f0 and its Python (3.12.16 at /Users/jcrist/Downloads/CURSOR-2026-C/trader-platform/python/.venv/bin/python3)
- ✅ dev master is healthy and reports version 0.9.2
- ✅ dev master keeps its credentials in macOS Keychain
- ✅ dev master wrote no credential file
- ✅ dev master sees all three of its services running
- ✅ dev status page names all three services
- ✅ dev order-engine is healthy and reports version 0.9.2
- ✅ dev order-engine keeps its credentials in macOS Keychain
- ✅ dev order-engine wrote no credential file
- ✅ dev order engine refuses the live profile
- ✅ dev order engine sees the imported keys for paper-1 and none for live-1
- ✅ dev stats is healthy and reports version 0.9.2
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

- **Golden tapes** (ADR-0014). `pnpm tapes freeze iex <day>` freezes a recorded day under its content hash: a read-only copy with a manifest of every file's SHA-256, id `iex-<day>-<hash>`. The same data always gets the same id. `pnpm tapes` lists them; `pnpm tapes verify <id>` re-hashes. Today's date is refused until the session is over.
- **Every reader checks the hashes first** and refuses a tape that changed: the desk's Replay picker lists golden tapes with ★ and the master replays them; `pnpm stats build --golden <id>` builds trendstat's bars from one into a folder of its own, with the golden id and hash in every bar file's `source.json`; `pnpm stats run … --golden <id>` runs trendstat on them.
- **A few seconds of restart gaps no longer spoil a day.** A day counts as whole when 09:30–16:00 ET is recorded with at most 120 s missing in total; every gap is listed, and `pnpm stats bars` shows the seconds missing. Yesterday's 20 short gaps came from restarts of `pnpm dev`.
- `pnpm stats` checks Python again each time, shows which Python it tried, and the not-ready message gives the `python/.venv` steps.

### Observe it

- After today's close: `pnpm tapes freeze iex 2026-12-22 --note "first whole session"`, then `pnpm stats build --golden <id>`, then ▶ Replay → ★ the golden tape.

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
