## [0.3.1] — 2026-12-21 — profiles and a complete credentials list

### Delivers

- **`pnpm secrets list` shows every item you stored**, including a broker key no profile names yet, and says why a token is missing (a service makes its token when it first starts). The tool keeps an index of item names (never values) next to the instance config, because the OS stores cannot list their items portably.
- **`pnpm profiles list | add | remove`** manages `<instance>/config/profiles.json`. `add paper-1 --account paper` creates a profile that names `broker.paper-1`. The list shows, per profile, whether this mode accepts it and whether its keys are present. No restart is needed: the order engine reads profiles on every status request.
- After an import, `pnpm secrets` prints the `pnpm profiles add` command to run next.

### Observe it

- `pnpm secrets list`: `broker.paper-1` appears with *no profile names it yet*.
- `pnpm profiles add paper-1 --account paper`: `paper-1  paper  accepted  keys present  broker.paper-1`.
- `pnpm dev`, then `pnpm secrets list`: both tokens present.
