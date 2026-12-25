# ADR-0025: Hosted by default, with an optional local order engine; Alpaca by OAuth; a store per user; a portal and a community on top

- **Status:** Proposed (owner, 2026-12-23: "write this up as an ADR (hosted and dual deploy, OAuth, per-user stores, and where the portal and community fit)")
- **Date:** 2026-12-23
- **Elements:** cap.hosted, cap.alpaca-oauth, comp.engine-link, app.portal, svc.community, comp.competitions; touches svc.master, svc.order-engine, svc.stats, comp.record, comp.tape, cap.keychain, cap.tls

## Context

The platform runs today on one machine for one owner. The services bind to 127.0.0.1, every service has its own token, broker keys live in the OS credential store and only the order engine can read them (ADR-0004, ADR-0010). Installing it takes Node, pnpm and Python, which is fine for a developer and too much for most traders.

The owner's aims (2026-12-23):

- **Ease of install, setup and use, without giving up the platform's power and flexibility.** "Not installing on every machine is a huge inter-operability gain."
- **Two ways to run.** "Allowing users to run the order engine on their own machine is a good dual deploy strategy … not all users will be able to run their own engine."
- **A top-level interface:** a navigation portal with user management.
- **A community:** "a place where multiple users can share successes and failures, pull together in chat and work together to improve, friendly competitions and celebrate wins together, supporting each other." Milestones such as earning enough to pay for Alpaca SIP or the platform's subscription, or personal goals, are set, reached and celebrated together.
- **Each user keeps their own data store.** "No each user would still have their own personalized data store."
- **Competitions on fair days:** the same real day for everyone, each competitor's copy checked to match; or "fabricated days that users could not practice."

## Decision

### 1. One codebase, three ways to run

| | Where the services run | Where the broker credentials are | Who it is for |
|---|---|---|---|
| **Hosted** (the default) | All of them in AWS, per user | An OAuth token, encrypted in AWS (KMS), readable only by the order engine | Everyone: sign up in a browser, connect Alpaca, trade. Nothing to install. |
| **Hosted with a local order engine** | The master, stats and community in AWS; the order engine on the user's own machine | On the user's machine only (OS credential store, as today) | Users who want their keys and orders never to leave their machine |
| **Local** (today's) | All on one machine | OS credential store | Development, and anyone who wants no cloud at all |

- **The services, contracts and screens are the same in all three.** The master, order engine and stats service keep their roles. REST, WSS, web URLs and callbacks (ADR-0004) stay the only interfaces, and the published contracts stay the single source. The differences are in deployment, sign-in, and where credentials live.
- **The order engine stays the only order path** (ADR-0001, ADR-0021). In every mode, orders go through the same rules, risk gate, lots, record and reconcile.

### 2. Hosted: AWS, isolated per user, encrypted everywhere

- **Each user's data is kept apart, by design and by test.** Every record line, lot, account, store path and stats job carries the user's id. A user's session opens only that user's data, and a test proves that one user cannot read another's.
- **Sign-in and roles.** Users sign in with email and passkeys (and optionally an identity provider), through a managed identity service; Amazon Cognito is the first candidate. Roles are member, moderator and admin; invitations come first. Per-user session tokens replace the loopback service tokens for people. Services authenticate to each other with their own credentials (AWS IAM roles), never a user's.
- **TLS everywhere.** Certificates come from AWS. This settles cap.tls for hosted use; loopback TLS stays an R2 option for Local mode.
- **Secrets.** OAuth tokens are encrypted with KMS. Only the order engine's role can decrypt the trading token, and only the master's role the data token. Every use is logged (CloudTrail plus the platform's own audit log). No credential ever appears in a page, a log, the record or a proof (unchanged).
- **Each user owns their data.** They can export it all (record, store, studies) and delete it all.
- **Not decided here:** the compute shape (containers on ECS/Fargate or plain EC2), the AWS region, how stats jobs run (one container per job is likely), cost per user, and backups. These go in a follow-up ADR with numbers.

### 3. Alpaca by OAuth in Hosted mode

- **Connect, don't paste.** Users press "Connect Alpaca" and approve the platform on Alpaca's own page. The platform receives a revocable token with the scopes it needs (trading, data and account), never the user's API key and secret. The user can revoke it from Alpaca or from the portal.
- **Live trading for other users needs Alpaca's approval of the app.** Until then: the developer (the owner) can trade live, other users trade paper, and the tutor's simulator is open to all. The app is registered with Alpaca before live trading opens to anyone else.
- **Keys are entered only in Local mode and on a local order engine, and they stay on that machine.** Hosted mode never stores Alpaca keys.

### 4. A store per user

- **Each user's market data comes through that user's own Alpaca connection** and is stored in that user's own store: their own storage prefix with their own encryption key. "Fetch once, store once" holds per user. The recorder, history fills, golden tapes, Parquet compaction and the catalog (ADR-0011, 0014, 0015, 0019, 0024) work per user unchanged.
- **No user's market data is shown to another user.** Anything shared in the community is a snapshot the user chose to share (§6). Whether a shared trade card may show candles drawn from the user's feed is checked against Alpaca's market-data display terms before trade cards ship. Until then, cards show the trade and its measures, without candles.
- **Each user's record, lots, accounts and studies are theirs alone.** Statistics across users use only what users shared, or explicitly agreed to contribute, and never at the level of a single person unless that person shared it.

### 5. A local order engine that dials out

- **The engine connects out to the hosted platform over a secure WebSocket.** The user opens no ports and changes no router settings. Requests and events travel over that one connection in the existing contracts.
- **It is a one-click, signed installer** for macOS and Windows, with automatic updates. It shows a pairing code, and the user approves it in the portal. It is not pnpm.
- **When the user's machine is off, that user cannot trade from the hosted screens.** The portal shows "your order engine is offline", and the engine's own protections run where the engine runs. Positions stay at the broker, as always.
- **The hosted side never sees the keys** and cannot place an order without the engine.

### 6. Where the portal and the community fit

**The portal (app.portal)** is the top level in every mode:

- sign-in;
- links to Live Trader, Tutor, tradeStat and the desk;
- what's running, the mode, and today's recording;
- accounts: Connect Alpaca, paper and live, and the local engine's status;
- profile and goals;
- user management, for admins.

In Local mode it is the master's `/` page for the single owner, so it can be built now.

**The community (svc.community)** is a separate service, in Hosted mode only. It does not touch orders, keys or another user's store.

- **Members:** profiles, invitations, roles.
- **Chat:** rooms and direct messages.
- **Sharing:** shared posts, for example a trade card from tradeStat (the trade, its measures, and the user's post-mortem: what I saw, what I did, what I'd change), with comments.
- **Milestones and celebrations:**
  - personal goals (cover my SIP fee, cover the platform subscription, my own targets);
  - process goals (for example, twenty sessions with no re-entry within 15 minutes of a loss, trendstat's strongest finding; planned stops kept).
  
  Both are measured from the user's own record by the platform, not typed in. Reaching one posts a celebration if the user wants it.
- **Sharing rules:**
  - nothing leaves a user's space until they press Share, and they see exactly what will be sent first;
  - dollar amounts are optional (percent or per-share instead);
  - keys, order ids and account numbers are never shared;
  - a share is a snapshot.
- **Results labelled "measured by the platform"** are computed from the record in Hosted mode. A user on a local engine syncs their record to make that label apply. Typed-in claims carry no badge.
- **Moderation from the start:** a code of conduct, report, mute, block, and moderators.
- **No signals and no copy trading.** The community shares experience after the fact. It does not broadcast orders to follow.

**Competitions (comp.competitions)** are practice only, on the tutor's simulator with its stated fill rules (ADR-0023), so they are fair and nobody risks money. There are two kinds of day:

1. **A real past day.** Each competitor's own store fetches it through their own feed (§4). Before scoring, the platform checks that every competitor's copy matches: counts and content hash per kind, with any tolerance stated. A competitor whose copy differs is told why and can re-fetch.
2. **A fabricated day.** The platform generates a synthetic session from a seed and reveals it only when the competition starts, so nobody can have practised it. It is labelled synthetic everywhere and kept in its own store area, never mixed with recorded data. No market data is involved, so nothing is redistributed. The generator's rules (volatility, spreads, trends) are published with the competition.

Scores combine the outcome with process measures (rules kept, discipline), and the scoring rules are published before the start. Real-money leaderboards are out of scope here: they come back only after a legal review.

### 7. What does not change

- The order engine is the only order path; the rules, the record and reconcile are the same in every mode.
- "A price is never fabricated" still holds for real data. A fabricated competition day is fabricated openly, labelled as such, and kept separate. It is never presented as, or mixed with, a recorded day.
- No claim of prediction or certification. The community celebrates what happened and how it was done, not forecasts.

### 8. Out of scope here

- Billing and subscriptions.
- Real-money competitions.
- Mobile apps.
- The legal review needed before either of the first two.

## Consequences

- **Order of work** (each step its own rev and, where needed, its own ADR):
  1. **Now, inside R1, at no extra cost:** no hard-coded `127.0.0.1` in the screens; a user id carried through the record, the store paths and the order engine's state, with one user in Local mode; the portal as the master's `/` page in Local mode.
  2. **Hosted base:** identity, per-user isolation with its tests, per-user stores, TLS, KMS, deployment to AWS, export and deletion.
  3. **Alpaca OAuth:** register the app; paper for all users, live for the owner; apply for Alpaca's approval before live trading opens to others.
  4. **Local order engine:** the outbound link, pairing, the signed installer.
  5. **Community:** members, chat, sharing, milestones, moderation.
  6. **Competitions:** matched real days, then fabricated days.
  7. **Later:** subscriptions, after the legal review.
- **Security moves from the OS boundary to the platform's own isolation** in Hosted mode. That boundary is enforced in code and proved by tests on every rev, like the rest.
- **Operating it is the owner's responsibility:** uptime, backups, cost, incident handling and users' data.
- Most users get the full platform with nothing to install. Users who want their keys at home still can.

## Open questions

1. Where the hosted stage sits: after R1 or after R2 (the ROADMAP proposes stage **H1** after R2, its placement for the owner to confirm).
2. The identity service (Cognito or another) and whether to allow sign-in with Google or Apple.
3. AWS compute shape, region and a cost estimate per user.
4. Whether shared trade cards can show candles, under Alpaca's market-data display terms.
5. The fabricated-day generator: how realistic it must be, and how its realism is checked against recorded days.
6. Who moderates first, and the code of conduct.
