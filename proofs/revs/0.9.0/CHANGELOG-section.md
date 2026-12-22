## [0.9.0] — 2026-12-22 — R0 begins: the stats service carries trendstat

### Delivers

- **The stats service** (`services/stats`), the platform's third service beside the master and the order engine: the same modes, ports (PROD 47430, DEV 47530), run records, token, REST, WSS, and clean stop. `pnpm dev` starts it; the master's status page lists it.
- **trendstat's whole harness is in the platform**, `python/stats`: all 66 `qflow` modules, `smoke.py`, and trendstat's documents, carried from trendstat commit `f4425f0`. One change, recorded in `python/stats/SOURCE.md`: the reports folder can be set from outside.
- **Runs as jobs**, one at a time, with the Python the service finds (`TP_PYTHON`, `python/.venv`, `~/.venv`, `python3`/`python`, `py -3` on Windows). `GET /v1/stats` says which Python and which packages; `POST /v1/stats/jobs` runs trendstat's synthetic proof (`kind: smoke`) or any trendstat module (`kind: module`); progress streams on the `stats` channel.
- **First proof:** trendstat's synthetic smoke run through the service. It found the planted signal (+9.4 bps excess, 5 of 5 folds, AUC 0.73, *survives walk-forward*) and rejected the shuffled null (−0.3 bps, AUC 0.49, *NOT AN EDGE*), judged by trendstat's own verdicts.
- **No keys in the stats service.** Its credential scope is its own token; jobs run with a clean environment; `qflow.pull` and `qflow.diagnose` are refused because inside the platform the data comes from the store.
- **A0 is complete.** TLS on loopback moves to R2 with the apps, which can pin a local certificate; a browser cannot without changing the system trust store (ADR-0004).
- Contracts 0.7.0 (`stats` service name, `StatsStatus`, `StatsJob`, `StatsRunRequest`, `StatsEvent`, `PythonRuntime`, `SmokeVerdict`).

### Observe it

- `pnpm dev`, then `curl -s -H "Authorization: Bearer <stats token>" http://127.0.0.1:47530/v1/stats` (or the status page at <http://127.0.0.1:47510/>) shows the stats service and the Python it found.
