# Rev 0.1.0 — PASS

- **Recorded:** 2026-12-21T13:14:44.362Z
- **Node:** v24.14.1 on darwin 25.6.0 arm64
- **Commit:** not a git repository yet

## Steps

| Step | Result | Time | Note |
|---|---|---|---|
| version | pass | 0.0 s | re-run of 0.1.0 |
| architecture | pass | 0.0 s | 13 existing, 10 planned |
| typecheck | pass | 0.5 s |  |
| tests | pass | 5.7 s | 27 passed, 0 failed |
| specs | pass | 0.1 s | 20 documents |
| smoke | pass | 2.1 s | 18 checks |

## Observed in the smoke run

- ✅ prod master is healthy and reports version 0.1.0
- ✅ prod master sees both of its services running
- ✅ prod status page names both services
- ✅ prod order-engine is healthy and reports version 0.1.0
- ✅ prod order engine accepts the live profile
- ✅ dev master is healthy and reports version 0.1.0
- ✅ dev master sees both of its services running
- ✅ dev status page names both services
- ✅ dev order-engine is healthy and reports version 0.1.0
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

- **Two services as separate processes.** The order engine and the master each run on their own port, with their own token, lock, log, and run record (ADR-0001). The master reads the order engine's health and never controls it.
- **PROD, DEV, and TEST instances.** Each mode has its own root, port block, and credential namespace; PROD and DEV run side by side on one machine (ADR-0002).
- **The live-account guard.** The order engine refuses live broker profiles in DEV and TEST, whatever the configuration says. Broker profiles hold a reference to a Keychain item and reject any other field, so a key cannot be placed in configuration.
- **Restart at any time.** A second copy of a service refuses to start; a crashed service's lock is taken over on restart; every boot has a new boot id.
- **REST.** `/health` (open) and `/v1/instance` on both services; `/v1/services` on the master; `/v1/status` (broker profiles and the guard's decisions) on the order engine; `/openapi.json` on both.
- **WSS.** A `health` channel on both services with sequence numbers. Reconnecting with `from` and `boot` resumes exactly where the client left off, or sends a reset on a gap or a new boot.
- **Web URL.** The master's status page at `/` shows both services in its instance and refreshes itself.
- **Callbacks.** `@tp/client` delivers events, resets, and connection state to handlers and reconnects and resumes on its own.
- **Contracts and specs.** zod schemas in `packages/contracts`; OpenAPI 3.1, AsyncAPI 3.0, and JSON Schema generated into `specs/`.
- **Architecture as data.** ADRs 0001–0008 and an element registry with a checker that generates `architecture/REGISTRY.md`.
- **Rev tooling.** `pnpm rev` runs every check, a PROD and DEV smoke run, and writes `proofs/revs/0.1.0/`.

### Observe it

- `pnpm dev`, then open <http://127.0.0.1:47510/>: the DEV status page lists the master and the order engine. Stop and start either one and watch the page.
- `curl http://127.0.0.1:47520/health` shows the order engine's mode, version, and boot id; restart it and the boot id changes.
- `proofs/revs/0.1.0/smoke/dev.master.stream.jsonl` shows the heartbeat stream, the reset, and the stream continuing from the new boot.
- `proofs/revs/0.1.0/smoke/dev.order-engine.status.json` shows the live profile refused in DEV; the PROD file shows it accepted.

### Not yet (next revs in A0)

- Keys in the macOS Keychain (the file store sits behind the same interface).
- TLS on loopback.
- The DEV market hub reading the PROD hub or a recorded session.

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
