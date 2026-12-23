# Rev 0.3.0 — PASS

- **Recorded:** 2026-12-21T16:25:29.253Z
- **Node:** v24.14.1 on darwin 25.6.0 arm64
- **Commit:** `4f6d7520525b7e940827e1724481ee1d6ebaaafe` (uncommitted changes present)
- **Credential store:** macOS Keychain

## Steps

| Step | Result | Time | Note |
|---|---|---|---|
| version | pass | 0.0 s | new rev 0.3.0 |
| architecture | pass | 0.0 s | 15 existing, 9 planned |
| typecheck | pass | 0.4 s |  |
| tests | pass | 1.9 s | 43 passed, 0 failed |
| specs | pass | 0.1 s | 20 documents |
| smoke | pass | 2.5 s | 29 checks |

## Observed in the smoke run

- ✅ pnpm secrets imports keys into macOS Keychain
- ✅ prod master is healthy and reports version 0.3.0
- ✅ prod master keeps its credentials in macOS Keychain
- ✅ prod master wrote no credential file
- ✅ prod master sees both of its services running
- ✅ prod status page names both services
- ✅ prod order-engine is healthy and reports version 0.3.0
- ✅ prod order-engine keeps its credentials in macOS Keychain
- ✅ prod order-engine wrote no credential file
- ✅ prod order engine accepts the live profile
- ✅ dev master is healthy and reports version 0.3.0
- ✅ dev master keeps its credentials in macOS Keychain
- ✅ dev master wrote no credential file
- ✅ dev master sees both of its services running
- ✅ dev status page names both services
- ✅ dev order-engine is healthy and reports version 0.3.0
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

- **The OS credential store** (ADR-0010): the Keychain on macOS and Credential Manager on Windows hold every PROD and DEV credential. TEST keeps a file in its temporary folder. If the store cannot be loaded, a service refuses to start and says what to do.
- **Per-service scopes, enforced in code:** trading keys (`broker.<profile id>`) are readable only by the order engine; market-data keys (`data.<provider>`) only by the master; each service reads only its own API token.
- **Per-instance namespaces:** `trader-platform.prod` and `trader-platform.dev` for the standard instances; any other folder gets its own namespace, so tests and the rev smoke run never touch the real items.
- **`pnpm secrets`:** `list`, `import <.env> --broker <id> --data alpaca`, `set`, `delete`. Reads the v01 `ALPACA_KEY` / `ALPACA_SECRET`, names the other secrets it found but did not import, and never prints a value.
- **Broker profiles name their keys** with `credentialRef: "broker.<id>"` (replaces `keychainRef`); the order engine's status reports `keys: present | missing` per profile.
- **Where credentials live is visible:** `/v1/instance` reports the store and namespace, and the status page shows them.
- **Migration:** a file store left by 0.1.0 or 0.2.0 moves into the OS store on first start, and the file is removed.
- Contracts 0.2.0 (`credentials` on InstanceInfo, `credentialRef` on BrokerProfile, `keys` on ProfileStatus).

### Observe it

- `pnpm rev`: the summary names the credential store. On macOS and Windows the smoke run imports dummy keys into the real store, sees them as present on the order engine, checks no artifact contains them, and removes everything it wrote.
- `pnpm secrets import ../TRADER-v01/.env --broker paper-1 --data alpaca`, then `pnpm secrets list`: both items present. In Keychain Access (macOS) or Credential Manager (Windows), search for `trader-platform.dev`.
- `pnpm dev`, then the status page: *Credentials macOS Keychain · namespace trader-platform.dev*.

### Not yet

- OS-enforced separation between services (decided with PROD packaging, D6).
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
