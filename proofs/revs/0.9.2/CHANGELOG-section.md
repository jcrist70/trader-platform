## [0.9.2] — 2026-12-22 — golden tapes; restart gaps no longer spoil a day

### Delivers

- **Golden tapes** (ADR-0014). `pnpm tapes freeze iex <day>` freezes a recorded day under its content hash: a read-only copy with a manifest of every file's SHA-256, id `iex-<day>-<hash>`. The same data always gets the same id. `pnpm tapes` lists them; `pnpm tapes verify <id>` re-hashes. Today's date is refused until the session is over.
- **Every reader checks the hashes first** and refuses a tape that changed: the desk's Replay picker lists golden tapes with ★ and the master replays them; `pnpm stats build --golden <id>` builds trendstat's bars from one into a folder of its own, with the golden id and hash in every bar file's `source.json`; `pnpm stats run … --golden <id>` runs trendstat on them.
- **A few seconds of restart gaps no longer spoil a day.** A day counts as whole when 09:30–16:00 ET is recorded with at most 120 s missing in total; every gap is listed, and `pnpm stats bars` shows the seconds missing. Yesterday's 20 short gaps came from restarts of `pnpm dev`.
- `pnpm stats` checks Python again each time, shows which Python it tried, and the not-ready message gives the `python/.venv` steps.

### Observe it

- After today's close: `pnpm tapes freeze iex 2026-12-22 --note "first whole session"`, then `pnpm stats build --golden <id>`, then ▶ Replay → ★ the golden tape.
