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
  - Long, Short and Flatten fill 1,000 shares at the touch of the latest quote; pressing Long while long (or Short while short) adds another 1,000 at the average price (0.18.3); a trade runs from the first entry to flat, and its result counts per 1,000-share lot, with the dollars shown too; no limit on the number of trades or entries unless whoever opens the session sets one (0.18.7); after a losing trade the next one waits 15 minutes of day time, and "trade anyway" is allowed but counted as a broken rule. Published score: 60% result, 40% share of trades kept within the rules.
  - The chart carries Live Trader's base studies in its colours (0.18.3): EMA 9, 20 and 100, VWAP (session RTH), Bollinger Bands (16, 2σ), Dual Volume Lee–Ready (quote vs mid) and MACD (12, 26, 9 EMA), each switchable. A recorded day's buy and sell volume comes from Lee–Ready on the recorded trades and quotes; a made-up day makes its own.
  - Trade cards in chat and the feed are built by the server from the member's own trade, never from what a client sends.
- **The community is the owner's hub for the tools too (0.18.5)**, without holding a token:
  - The owner's Tools menu (and a row on Home) links to Live Trader, the tutor, tradeStat, trendstat's studies and the desk. The community only reads where the master answers (its run record: a port) and links to the master's `/open` page. The links work on the platform's Mac only; family members never see them.
  - The master signs the owner's browser in with its own cookie (HttpOnly, SameSite=Strict, on 127.0.0.1): `pnpm desk|trader|tutor|stat` now go through `/signin`, which hands the tokens from the URL fragment to `POST /v1/session` (with the master's token). The master keeps them in memory, so a restart signs the browser out. `/open` asks `GET /v1/session/tokens`, which answers only the master's own pages (cookie, a custom header, same origin) and then opens the tool with the tokens in its fragment, as pnpm would.
  - So the Wi-Fi-facing community page never sees a token that can place an order, even if a chat message tried to make it.
- **Sharing (0.18.5):** a person shares a finished session once: one Feed post with every trade (side, size and entries, in and out with times and prices, result, dollars, rules) and their notes, plus a line in #practice. The open position shows on the chart as entry lines: each entry thin, the average solid with the side, size and open result.
- **Picking and repeating days (0.18.8):** a session's day can be made up, a recorded day from the added list, or picked at random. The owner's random pick draws from the store within what was fixed (symbol, date, start, or any of them; a length), taking only a window with real trading in it, and keeps the day secret from everyone, the owner included, until each person finishes; it is not listed among the added days. Anyone may pick at random among the added days. Every past session can be used again: its settings fill the form, with the very same day (the same seed or window) or the same random pick, to change and start.
- **Starting up and signing in (0.18.9):** `pnpm dev` (and `pnpm start` for PROD) start every service and, once the master and the community answer, open one browser tab through the master's `/signin`: the browser gets the master's cookie, then goes on to the community (its setup page with a fresh code the first time). `pnpm open` does the same any time. The master keeps only the cookie's hash, in its state, so restarts do not sign the browser out (30 days). For `/open` to answer after a restart without the launcher, the master may now read the order engine's and the stats service's tokens from the credential store, read only (`SECRET_READ_ONLY`); never a broker key, and the community still holds no token. Family members sign in to the community with their name and passcode, also for 30 days.
- **The coach (0.19.0)** runs in this service (`services/community/src/coach.ts`):
  - Providers: Claude via the owner's Anthropic key (`ai.anthropic` in the credential store), or OpenAI (`ai.openai`), or a local Ollama; the owner chooses provider and model in Settings, the model from the provider's own list (read with the key; Ollama's installed models). The owner adds a key in Settings (0.19.1), only from the platform's own Mac (a loopback request; never over the Wi-Fi): it goes straight into the credential store and is never sent back; `pnpm secrets set ai.anthropic` does the same from a terminal. The service reads and writes only `ai.*` and reads its own token.
  - A chat: each person's conversations are private; one per practice session they took part in (current or past) and general ones. *Ask the coach about it* and the session's *Coach* button open that session's conversation beside the session (0.19.1), without leaving it: you can talk while you play, and the session stays usable.
  - What it reads follows each person's switches: their own record (a session's trades, fills and the candles up to where their clock stands, or the whole day once revealed; their recent results) and, once a day is revealed to them, the others' trades on it. Never past their clock, never another person's chat. trendstat's findings and news are not connected to it yet.
  - It gives no buy or sell calls on real securities, no price predictions and no personal financial advice; it coaches process, timing, rules and habits.
  - No limits of the platform's own (0.19.3): this is proving the design, not a public service. Each answer may be as long as the model allows (the coach asks for 128,000 tokens; when a model takes fewer, the API names its maximum and the coach asks again with exactly that and remembers it); the model thinks at its own default effort unless the owner chooses one in Settings; the whole conversation and the person's whole record go with each question; no questions-per-hour cap. Claude's answers are streamed, as Anthropic advises for long answers, and may take up to 15 minutes.
  - Settings is in the left menu (0.19.3). The owner can also change the AI, the model, the effort and the keys from the coach itself (the ⚙ line under its title, or the set-up link when it is not ready).
  - **One coach across the tools (0.26.0).** Trade Agent has the same tab. Each question keeps the screen it was asked on.
  - **Chats (0.27.0).** A person has as many as they want, each with its own history, the same ones in the community, the Tutor and Trade Agent. In one chat the coach may also read the person's others: the person can switch that off, and the owner sets how much, per person, in tokens (no limit unless set). The part of the prompt that stays the same goes first and is cached by the provider.
  - **People in a chat (planned).** Every question already says who asked. When a chat can have more people: they see the chat from where they join, everyone's questions are named to the coach, the inviter's key answers, and nobody's private chats, record or screen go into it unless that person sends it there. What the tabs tell it never goes past the replay's clock: the forming candle goes as it stands on the screen.
  - The Tutor's *Coach* tab (next to *Ind*) frames the community's `/embed/coach` page; only that path may be framed, and only by the master's own address on this Mac. When the person sends from there, the coach page asks the Tutor page (by `postMessage`, checked both ways by origin) for what is on its screen: symbol, day, replay time, their ledger and the candles up to the replay's time.

## Consequences

- The platform has, for the first time, a listener off the Mac itself. It is the only one, it holds nothing that moves money, and tests check its guards.
- The state is one JSON file (`state/community.json`), sized for a household. A database comes with hosting.
- `pnpm install` is needed once after this rev, for the new workspace package.
