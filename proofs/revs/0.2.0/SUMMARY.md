# Rev 0.2.0 — PASS

- **Recorded:** 2026-12-21T16:04:11.355Z
- **Node:** v24.14.1 on darwin 25.6.0 arm64
- **Commit:** `4f6d7520525b7e940827e1724481ee1d6ebaaafe` (uncommitted changes present)

## Steps

| Step | Result | Time | Note |
|---|---|---|---|
| version | pass | 0.0 s | new rev 0.2.0 |
| architecture | pass | 0.0 s | 14 existing, 10 planned |
| typecheck | pass | 0.5 s |  |
| tests | pass | 1.9 s | 36 passed, 0 failed |
| specs | pass | 0.1 s | 20 documents |
| smoke | pass | 2.1 s | 18 checks |

## Observed in the smoke run

- ✅ prod master is healthy and reports version 0.2.0
- ✅ prod master sees both of its services running
- ✅ prod status page names both services
- ✅ prod order-engine is healthy and reports version 0.2.0
- ✅ prod order engine accepts the live profile
- ✅ dev master is healthy and reports version 0.2.0
- ✅ dev master sees both of its services running
- ✅ dev status page names both services
- ✅ dev order-engine is healthy and reports version 0.2.0
- ✅ dev order engine refuses the live profile
- ✅ four services on four ports
- ✅ a DEV token cannot open PROD
- ✅ no token, no /v1
- ✅ heartbeats arrive in sequence before the restart
- ✅ the subscriber is told about the new boot
- ✅ heartbeats continue in sequence from the new boot without the caller doing anything
- ✅ PROD kept running while DEV restarted
- ✅ no artifact contains a service token

## What this rev delivers

### Delivers

- **One code base for macOS and Windows** (ADR-0009). The services, modes, APIs, and rev process are identical; OS differences live only in `packages/instance` and, later, the PROD launcher.
- **Instance folders per OS:** `~/Library/Application Support/trader-platform/<mode>` on macOS, `%LOCALAPPDATA%\trader-platform\<mode>` on Windows.
- **Clean stop without POSIX signals.** Launchers stop a service by closing its stdin, which works on Windows; Ctrl-C and Ctrl-Break also stop cleanly. A clean stop removes the service's lock and run record.
- **Scripts that run in any shell.** `tools/run.mjs` starts one service in a mode; package scripts have no `VAR=value` syntax and no unquoted globs.
- **Windows-safe file handling.** Shared files are replaced with retries while Windows holds them open; a lock being written is not mistaken for a stale one; the proof folder is removed with retries.
- **Plain port errors** that name the port, the reason (in use, or reserved by Hyper-V, WSL, or Docker), and the setting to change; the lock is released when a port fails.
- **Preflight in `pnpm rev`:** a clear message for Node older than 22.4 or a missing `pnpm install`.
- **A portability test** that fails the rev if a POSIX-only pattern comes back; LF line endings pinned in `.gitattributes`.
- **`WINDOWS.md`:** the first-run checklist and what to do for each likely problem.

### Observe it

- `pnpm rev` on macOS passes; `proofs/manifest.json` records the run with its platform.
- On Windows, follow `WINDOWS.md`; `pnpm rev` passes and adds a `win32` run to the manifest.
- `pnpm dev`, then Ctrl-C: both services log `stopping` and `stopped`, and `run/` in the DEV instance folder is empty afterwards.
- Start `pnpm dev:master` twice: the second says the master is already running. Set `TP_PORT_MASTER` to a port in use: the message names the port and the setting.

### Not yet

- The OS credential store (0.3.0).
- TLS on loopback; the DEV market hub.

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
