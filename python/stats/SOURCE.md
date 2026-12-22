# Where this code comes from

`qflow/`, `smoke.py`, and `requirements.txt` are trendstat's harness, carried into trader-platform by ADR-0008 ("we must have the full blown trendstat capability in the platform").

- **Source:** trendstat, commit `f4425f0` (Merge pull request #1 from jcrist70/jcrist/dev-1a), copied 2026-12-22.
- **Copied:** all 66 modules of `qflow/`, `smoke.py`, `requirements.txt`. trendstat's documents are in `docs/` as `trendstat-*.md`.
- **Not copied:** trendstat's `ledgers/`, `reports/`, `pine/`, `.env`, and data. Ledgers come in through the platform's record; data comes from the platform's store.

## Changes from trendstat

1. `qflow/config.py`: `REPORTS` reads `QFLOW_REPORTS` (default unchanged), so the stats service writes reports into the instance folder instead of the code folder.

Every other file is byte for byte trendstat `f4425f0`. Record each further change here.

## How the platform runs it

The stats service (`services/stats`) runs these modules as jobs with a clean environment: no keys, `QFLOW_DATA` and `QFLOW_REPORTS` in the instance's `stats/` folder, this folder as the working directory. `qflow.pull` and `qflow.diagnose` are refused (they fetch data themselves).
