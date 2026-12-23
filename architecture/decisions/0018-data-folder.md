# ADR-0018: The data folder is in the home folder

- **Status:** Accepted (owner: "why the hell would we use this folder???? place it somewhere easily accessed")
- **Date:** 2026-12-22
- **Elements:** comp.data-folder, comp.recorder, comp.stats

## Context

The market-data store and trendstat's outputs were under the per-user application-data folder (macOS `~/Library/Application Support/trader-platform`, Windows `%LOCALAPPDATA%\trader-platform`). That folder is hidden in Finder and Explorer, macOS will not let a tool be granted access to it, and the owner works with this data directly: opening tapes, freezing golden days, giving analysis tools access.

## Decision

- **Data lives in `~/trader-platform-data`** (Windows `%USERPROFILE%\trader-platform-data`): `store/` (recordings, fills, imports, golden tapes) and `stats/<mode>/` (trendstat's built bars, reports, run logs). `TP_DATA` moves the whole folder; `TP_STORE` still moves the store alone.
- The instance folders keep what is not data: configuration, logs, run records and locks. Keys stay in the OS credential store.
- **No day is split.** Until `pnpm data move` has run, data from before 0.12.0 keeps being used where it is. `pnpm data move` moves it (a rename; a copy across volumes) and refuses while a master or stats service of either mode is running. If the new folder already holds data, that item is left for the owner to merge.
- `pnpm data` lists the folder, the store and the stats outputs with sizes, and anything left in the old place.
- Tests (TEST mode, TP_HOME) never use the owner's data folder.

## Consequences

- The owner can open, back up and grant tools access to the data like any other folder.
- The data folder is not inside `Documents`, so it is not swept into iCloud Drive's or OneDrive's document sync by default.
