# ADR-0026: The community runs on the owner's Mac and answers on the home network

- **Status:** Accepted (owner, 2026-12-24: "implement this so it is in my platform project also", "the first real test will be me practicing with my family"; family joins from "Home Wi-Fi, own devices"; AI "Claude for now but any (ollama, openai)", reading "all of the above with selectable restrictions")
- **Date:** 2026-12-24
- **Elements:** svc.community, app.community, comp.competitions, cap.keychain; follows ADR-0025 (hosted later)

## Context

ADR-0025 (proposed) puts the community in AWS. The owner's first real test is practising with his family at home, before any hosting. Every service so far binds to 127.0.0.1 (ADR-0004) and serves one owner.

## Decision

- **A fourth service, `community`,** with the same shape as the others: modes, run record, its own token, a loopback API (status, the owner's setup code, invitations from `pnpm community`). DEV 47540, PROD 47440 for that API.
- **It alone answers on the home network**, on a second listener: DEV 47545, PROD 47445 (`TP_COMMUNITY_HOST`, `TP_COMMUNITY_PORT`). In TEST it listens on loopback only. That listener serves the community app and its API to signed-in members, and nothing else.
- **No path from it to money or market data.** It holds no broker or market-data keys (`SECRET_SCOPES`: `token.community` and `ai.*` only) and never calls the order engine or the master. Live Trader, the order engine and the broker stay loopback-only on the owner's Mac. Family members practise on the community's own practice sessions (0.18.1), not the owner's accounts.
- **Accounts for a household.**
  - The owner is created with a one-time setup code from `pnpm community` (15 minutes); the same command resets the owner's passcode.
  - Everyone else joins with a single-use invitation, valid 7 days, created by the owner in the app or with `pnpm community invite <name>`.
  - Members sign in with a name and a passcode of at least 6 characters. Passcodes are kept only as salted scrypt hashes.
  - Sessions are random tokens in HttpOnly, SameSite=Strict cookies; the service keeps only their SHA-256.
  - Five wrong passcodes lock a name for a minute.
  - The owner can remove a member, which signs them out at once.
- **Guards on the network side.**
  - Every state-changing request needs the `x-tpc` header and, when the browser sends one, an Origin equal to the host.
  - The WebSocket checks the Origin the same way.
  - There is no CORS.
  - The Content-Security-Policy is strict; frames are denied; nothing is cached.
- **Plain HTTP for now, on a home network only.** TLS for this listener comes with the hosted stage (ADR-0025), or earlier with a local certificate if the owner wants it.
- **Milestones are measured, never typed in.**
  - Each goal names a metric that the service counts from its own records: chat, posts, replies, cheers, days active, and from 0.18.1 practice sessions and their trades.
  - A list of suggestions comes first, then "write your own" (pick what to count and how many).
  - Reaching one is told only to its member, who chooses to share it (feed and #wins) or keep it private.
- **Direction first.**
  - Home always shows one next step and the whole "Start here" path; each menu item says what it is for.
  - The chat's message box stays in view.
  - On a phone the menu becomes a bottom bar.
- **Practice (0.18.1; reworked in 0.18.2)** runs in this service, with no account and no broker:
  - **On your own time** is the default: someone opens a session and each person plays it when they have time, at their own speed (1×, 2×, 5×, 10×, 30×, 60×, pause). Each person's clock is kept by the server and only moves forward, so nobody sees past it or goes back. A session can stay open for 1, 3 or 7 days, or without limit. **Everyone at once** stays as an option: one clock, run by whoever opened the session (or the owner).
  - **Made-up days** come from a seed the server keeps, labelled made-up on every screen and never mixed with recorded data.
  - **Recorded days** (for example 09:30–10:30 ET on Dec 9, 2026): the owner picks a stored day, symbol and window in the app, and the service copies that window once into 5-second steps beside its state. Prices are exactly as recorded: a step with no trade has no price, and before the first quote there is nothing to trade at. For this the service **reads the store folder, read-only** (owner's choice, 0.18.2): only the owner can browse it, it needs no keys and no network, and it still never calls the master. Members get only the copied window. In the family one copy is shared; when hosted (ADR-0025), each person's own store fetches the window and the copies are checked to match before scoring.
  - Entries and exits (0.18.4): every fill (entry, add, exit) is kept with its moment on the day and its price. You see your own on the chart as you play. Once you have finished, you see the whole day and everyone's entries and exits, on the chart (each person in their own colour, chosen by you) and in a table per person (side, size, in and out with times and prices, time held, result, dollars, rules), so strategies can be compared on the same day.
  - Results show to each person once they have finished (or the session has ended); until then the board shows who has started and finished. A competition on a recorded day keeps the day secret until each person finishes (on by default).
  - Long, Short and Flatten fill 1,000 shares at the touch of the latest quote; pressing Long while long (or Short while short) adds another 1,000, up to 5 entries, at the average price (0.18.3); a trade runs from the first entry to flat, and its result counts per 1,000-share lot, with the dollars shown too; at most 5 trades; after a losing trade the next one waits 15 minutes of day time, and "trade anyway" is allowed but counted as a broken rule. Published score: 60% result, 40% share of trades kept within the rules.
  - The chart carries Live Trader's base studies in its colours (0.18.3): EMA 9, 20 and 100, VWAP (session RTH), Bollinger Bands (16, 2σ), Dual Volume Lee–Ready (quote vs mid) and MACD (12, 26, 9 EMA), each switchable. A recorded day's buy and sell volume comes from Lee–Ready on the recorded trades and quotes; a made-up day makes its own.
  - Trade cards in chat and the feed are built by the server from the member's own trade, never from what a client sends.
- **The coach (0.18.5)** runs in this service with a provider interface:
  - providers are Claude via the owner's Anthropic key first (`ai.anthropic` in the credential store), then OpenAI or a local Ollama;
  - it reads only what each member allows (their own record, the community, trendstat's findings, news once a source is connected);
  - it gives no buy or sell calls and no predictions.

## Consequences

- The platform has, for the first time, a listener off the Mac itself. It is the only one, it holds nothing that moves money, and tests check its guards.
- The state is one JSON file (`state/community.json`), sized for a household. A database comes with hosting.
- `pnpm install` is needed once after this rev, for the new workspace package.
