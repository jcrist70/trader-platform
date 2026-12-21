# trader-platform

Rev2 of the Trader platform: Trader, tradeTutor, and tradeAgent on one order engine, one master, and one set of contracts.

## Shape

```
apps (later)  ──REST · WSS · web URLs · callbacks──▶  order engine   orders, fills, positions, rules, trading keys, journal
                                                  └▶  master         gateway, config, health, callbacks;
                                                                     market hub · data · record · jobs · stats (later revs)
```

- The **order engine** is the only process that touches money. The master reads it and never controls it (ADR-0001).
- **PROD, DEV, and TEST** are separate instances of the same code, with their own folders, ports, and credentials; DEV can never reach a live account (ADR-0002).
- Every boundary is a schema in `packages/contracts`, published as OpenAPI, AsyncAPI, and JSON Schema in `specs/` (ADR-0004).
- Any process can be restarted at any time; clients resume their streams on their own.

`architecture/REGISTRY.md` lists every element, what exists, and what is planned. `architecture/decisions/` holds the ADRs.

## First run

Requires Node 22.4 or later and pnpm 10, on macOS or Windows (ADR-0009). On Windows, follow [WINDOWS.md](WINDOWS.md).

```sh
pnpm install
pnpm rev
pnpm dev
```

`pnpm rev` runs the typecheck, tests, specs, and a PROD + DEV smoke run, and writes `proofs/revs/<version>/`. `pnpm dev` runs the master and order engine in DEV, restarting each on file changes. Then open <http://127.0.0.1:47510/> for the DEV status page.

| Mode | Master | Order engine | Instance folder (macOS) | Instance folder (Windows) |
|---|---|---|---|---|
| PROD | 47410 | 47420 | `~/Library/Application Support/trader-platform/prod` | `%LOCALAPPDATA%\trader-platform\prod` |
| DEV | 47510 | 47520 | `~/Library/Application Support/trader-platform/dev` | `%LOCALAPPDATA%\trader-platform\dev` |
| TEST | random | random | temporary | temporary |

`TP_MODE` picks the mode (default `dev`); `TP_HOME` moves the instance folders; `TP_PORT_MASTER` and `TP_PORT_ORDER_ENGINE` change a port.

## Using the API

```ts
import { createClient } from '@tp/client';

const master = createClient({ baseUrl: 'http://127.0.0.1:47510', token });
await master.health();
master.subscribe('health', {
  onEvent: (e) => console.log(e.seq, e.data),
  onReset: (r) => console.log('reset', r.reason),
});
```

The token for each service is in its instance's credential store (`secrets/` in the instance folder until the Keychain lands in A0).

## Scripts

| Script | Does |
|---|---|
| `pnpm dev` | Both services in DEV with watch and restart |
| `pnpm start:master`, `pnpm start:order-engine` | One service in PROD |
| `pnpm dev:master`, `pnpm dev:order-engine` | One service in DEV with watch |
| `pnpm test` | The test suite |
| `pnpm typecheck` | TypeScript, no emit |
| `pnpm specs` | Regenerate `specs/` |
| `pnpm check:architecture` | Validate the registry and ADRs; regenerate `architecture/REGISTRY.md` |
| `pnpm rev` | Record a rev (see `REVS.md`) |

## Layout

```
packages/contracts     zod schemas → types, OpenAPI, AsyncAPI, JSON Schema
packages/instance      modes, folders, ports, credential store, locks, run records
packages/service-kit   the one service shell: REST, WSS with resume, auth, lock, log, shutdown
packages/client        typed client: REST, stream callbacks with resume, view URLs
services/order-engine  the money path (rev 0.1.0: shell, profiles, live-account guard)
services/master        gateway and shared components (rev 0.1.0: shell, discovery, status page)
architecture/          ADRs, element registry, generated REGISTRY.md
specs/                 generated API documents
proofs/                one folder per rev, and the manifest
tools/                 rev, smoke, specs, architecture check, run and dev launchers
tests/                 node:test suites
```
