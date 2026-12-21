# ADR-0009: macOS and Windows run the same platform

- **Status:** Accepted (owner direction: "this must also be usable on Windows machines"; "I don't want different services for different OSes")
- **Date:** 2026-12-21
- **Elements:** cap.portable, pkg.instance, pkg.service-kit

## Decision

macOS and Windows are both supported, with the same code, the same two services, the same modes, the same APIs, and the same rev process. Linux is used for CI and development tooling only.

Differences between the systems are allowed in exactly two places, and nowhere else:

1. **`packages/instance`**: where an instance lives, and which OS credential store backs `SecretStore`.

   | | macOS | Windows |
   |---|---|---|
   | Instance root | `~/Library/Application Support/trader-platform/<mode>` | `%LOCALAPPDATA%\trader-platform\<mode>` |
   | Credential store (from 0.3.0) | Keychain | Credential Manager |
   | Secrets folder protection (TEST file store) | 0700 / 0600 | per-user profile folder |

2. **The OS launcher** that starts the services in PROD (later rev): launchd on macOS, the Windows Service Control Manager on Windows. The launcher only starts and restarts processes; the services it runs are identical.

## Rules for code (enforced by `tests/portability.test.ts`)

- Package scripts contain no shell syntax: no `VAR=value`, no `&&`, no POSIX commands, no unquoted globs. Modes are set by `tools/run.mjs`.
- Paths come from `fileURLToPath` and `path.join`, never `URL.pathname` or hard-coded separators.
- A process is never stopped only with SIGTERM. Windows has no catchable termination signal for a child process, so every launcher that owns a service (tests, the rev smoke run, `pnpm dev`) stops it by closing its stdin (`TP_STOP_ON_STDIN_CLOSE=1`); Ctrl-C (SIGINT) and Ctrl-Break (SIGBREAK) also stop cleanly. A hard kill is handled by stale-lock takeover (P2).
- Shared files are replaced through `replaceFile`, which retries while Windows holds the target open.
- Port errors say which port, why (in use, or reserved by Windows for Hyper-V, WSL, or Docker), and which setting to change.
- The repository pins LF line endings (`.gitattributes`).

## Consequences

- A rev counts as done only when `pnpm rev` passes on macOS, and from 0.2.0 on Windows too; each run lands in `proofs/manifest.json` with its platform.
- Separating trading keys from market-data keys at the OS level (not only in code) is decided with PROD packaging and is applied the same way on both systems.
