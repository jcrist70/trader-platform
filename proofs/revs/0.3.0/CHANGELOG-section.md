## [0.3.0] — 2026-12-21 — A0: credentials in the OS credential store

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
