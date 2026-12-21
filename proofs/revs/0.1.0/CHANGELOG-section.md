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
