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
