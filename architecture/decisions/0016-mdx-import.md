# ADR-0016: MDX bundles imported into the store

- **Status:** Accepted (R0 plan: "MDX bundles and trendstat's data imported into the store"; data fetched once and stored once)
- **Date:** 2026-12-22
- **Elements:** comp.mdx, comp.history, comp.recorder, comp.replay, comp.golden, comp.stats

## Context

trading-tools' mdx-embed wrote one bundle per symbol-session (`SYMBOL_YYYY-MM-DD.mdx/`): SIP trades in integer ticks with nanosecond times, 1-second and 1-minute bars built from them, derived labels, and a manifest with a SHA-256 for every file. The owner's folder holds RGTI from 2026-08-03 to 2026-08-11. None of these bundles has quotes (`withQuotes: false`). They are data already fetched; fetching them again would break "fetched once, stored once".

## Decision

- `pnpm tapes import-mdx` reads each bundle, checks `trades.jsonl` and `bars/1m.jsonl` against the manifest's SHA-256s (a bundle that does not match is refused), and writes them into the store the same way a history fill does (ADR-0015): `tapes/<feed>/<day>/<SYMBOL>/{trades,bars}.fill.jsonl` marked `src: "mdx:<bundle id>"`, and a span in the day's `fills.jsonl` with `source: "mdx"`, the bundle id, the trades hash and `kinds: ["trades","bars"]`.
- Prices are converted exactly (ticks × num / den, rounded to the tick); times keep all nine digits of the nanoseconds. Only raw (unadjusted) bundles are imported.
- **Fill spans now say which kinds they hold.** The gap planner works per kind: a span from an MDX bundle covers trades and bars, not quotes, so `pnpm tapes fill sip <day>` afterwards fetches the quotes alone. trendstat's reader counts a span as covered only when it holds trades and quotes. Spans written before 0.10.0 have no `kinds` and mean all three.
- Importing a bundle a second time does nothing. The bundle folder is only read.
- The 1-second bars and the derived labels stay in the bundle: the platform builds its own bars, and labels belong to the stats studies.

## Consequences

- Replay, golden tapes, trendstat's reader and `pnpm tapes` read imported days with no change.
- An imported day becomes usable by trendstat after one quotes-only fill from history (the owner's key has SIP).
