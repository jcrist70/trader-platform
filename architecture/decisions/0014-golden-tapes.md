# ADR-0014: Golden tapes

- **Status:** Accepted (plan-of-action-r01 §5, R0: "golden tapes")
- **Date:** 2026-12-22
- **Elements:** comp.golden, comp.recorder, comp.replay, comp.stats

## Context

R0's proofs (drift matrices for engines, speeds, and charts; trendstat's results; later the tutor's simulator) compare tools against each other. That is only meaningful if every tool reads exactly the same data, and can show that it did. The recorder's day tapes keep growing while a session is recorded, and nothing stops a file from being edited afterwards.

## Decision

**A golden tape is a recorded day frozen under its content hash.**

- `pnpm tapes freeze <feed> <day> [--symbols …] [--note …]` copies the day's coverage record and each symbol's trades, quotes, and bars into `<store>/golden/<id>/`, hashes the copies with SHA-256, and writes `manifest.json` (every file's path, SHA-256, bytes, lines; the tape hash; the note). The tape hash is the SHA-256 of the sorted list of (path, file hash, bytes); the id is `<feed>-<day>-<first 12 hex of the tape hash>`, so the same data always gets the same id. Files are written read-only.
- Today's date is refused while the recorder may still be writing it.
- **Every reader checks the hashes first** and refuses a tape that no longer matches: the master's replay (409), the stats service's bar builder, and `pnpm tapes verify`.
- **Replay** plays a golden tape (`POST /v1/replay/start {golden}`, the ★ entries in the desk's Replay picker).
- **trendstat's bars** build from a golden tape into a data folder of their own (`<instance>/stats/data/golden/<id>`), and every bar file's `source.json` names the golden id and hash; module runs take `golden` to run on them.

**Coverage rule (amends 0.9.1):** a day counts as whole when the recording covers 09:30–16:00 ET with at most 120 s missing in total; every gap is listed in `source.json`. A restart of the master costs a few seconds; more than two minutes missing still needs `partial`.

## Consequences

- R0's drift matrices and the tutor's simulator name the golden tape they ran on.
- A golden tape is never edited; a corrected day is a new golden tape with a new id.
- Golden tapes are machine-local, in the one store per machine (ADR-0011). Sharing them between machines is a later decision.
