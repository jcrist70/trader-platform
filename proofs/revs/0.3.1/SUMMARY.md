# Rev 0.3.1 — PASS

- **Recorded:** 2026-12-21T16:39:58.863Z
- **Node:** v24.14.1 on darwin 25.6.0 arm64
- **Commit:** `4f6d7520525b7e940827e1724481ee1d6ebaaafe` (uncommitted changes present)
- **Credential store:** macOS Keychain

## Steps

| Step | Result | Time | Note |
|---|---|---|---|
| version | pass | 0.0 s | new rev 0.3.1 |
| architecture | pass | 0.0 s | 16 existing, 9 planned |
| typecheck | pass | 0.4 s |  |
| tests | pass | 1.7 s | 45 passed, 0 failed |
| specs | pass | 0.1 s | 20 documents |
| smoke | pass | 2.4 s | 29 checks |

## Observed in the smoke run

- ✅ pnpm secrets imports keys into macOS Keychain
- ✅ prod master is healthy and reports version 0.3.1
- ✅ prod master keeps its credentials in macOS Keychain
- ✅ prod master wrote no credential file
- ✅ prod master sees both of its services running
- ✅ prod status page names both services
- ✅ prod order-engine is healthy and reports version 0.3.1
- ✅ prod order-engine keeps its credentials in macOS Keychain
- ✅ prod order-engine wrote no credential file
- ✅ prod order engine accepts the live profile
- ✅ dev master is healthy and reports version 0.3.1
- ✅ dev master keeps its credentials in macOS Keychain
- ✅ dev master wrote no credential file
- ✅ dev master sees both of its services running
- ✅ dev status page names both services
- ✅ dev order-engine is healthy and reports version 0.3.1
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

- **`pnpm secrets list` shows every item you stored**, including a broker key no profile names yet, and says why a token is missing (a service makes its token when it first starts). The tool keeps an index of item names (never values) next to the instance config, because the OS stores cannot list their items portably.
- **`pnpm profiles list | add | remove`** manages `<instance>/config/profiles.json`. `add paper-1 --account paper` creates a profile that names `broker.paper-1`. The list shows, per profile, whether this mode accepts it and whether its keys are present. No restart is needed: the order engine reads profiles on every status request.
- After an import, `pnpm secrets` prints the `pnpm profiles add` command to run next.

### Observe it

- `pnpm secrets list`: `broker.paper-1` appears with *no profile names it yet*.
- `pnpm profiles add paper-1 --account paper`: `paper-1  paper  accepted  keys present  broker.paper-1`.
- `pnpm dev`, then `pnpm secrets list`: both tokens present.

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
