# Changelog

Every rev has a section here before `pnpm rev` will record it (ADR-0006). Each section says what the rev delivers and how to see it working.

## [0.2.0] — 2026-12-21 — A0: the same platform on macOS and Windows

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

## [0.1.0] — 2026-12-21 — A0, first slice: two services, three modes, four surfaces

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
