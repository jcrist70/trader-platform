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
- **Practice together (0.18.1)** runs in this service, with no account and no broker:
  - each session is a day fabricated from a seed the server keeps, labelled synthetic on every screen and never mixed with recorded data;
  - one clock for everyone: the server reveals one candle at a time (5×, 10× or 30×), so nobody can look ahead; whoever opened a session (or the owner) starts, pauses and resumes it;
  - Long, Short and Flatten fill 100 shares at the touch of the latest quote; at most 5 trades; after a losing trade the next one waits 15 session minutes, and "trade anyway" is allowed but counted as a broken rule;
  - the published score is 60% result and 40% share of trades kept within the rules; a competition takes people only before it starts;
  - trade cards in chat and the feed are built by the server from the member's own trade, never from what a client sends.
- **The coach (0.18.2)** runs in this service with a provider interface:
  - providers are Claude via the owner's Anthropic key first (`ai.anthropic` in the credential store), then OpenAI or a local Ollama;
  - it reads only what each member allows (their own record, the community, trendstat's findings, news once a source is connected);
  - it gives no buy or sell calls and no predictions.

## Consequences

- The platform has, for the first time, a listener off the Mac itself. It is the only one, it holds nothing that moves money, and tests check its guards.
- The state is one JSON file (`state/community.json`), sized for a household. A database comes with hosting.
- `pnpm install` is needed once after this rev, for the new workspace package.
