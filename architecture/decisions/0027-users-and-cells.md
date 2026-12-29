# ADR-0027: Every person a user, with a cell of their own; one front door

- **Status:** Accepted (owner, 2026-12-26: "this is a product platform and my family is the first test group — they must all be able to use all of the tools from within their own accounts THEN we move it all to AWS"; Alpaca "own keys for now"; "paper first, live later — this needs to be architected incredibly well"; the owner may look into a member's cell to help, "yes"; practice from a member's own days, "yes"; "not all family members will have SIP … they must be able to fall back to IEX or use MY SIP subscription if I allow")
- **Date:** 2026-12-26
- **Elements:** svc.gateway (new), cap.cells (new), svc.community, svc.master, svc.order-engine, svc.stats, cap.keychain
- **Implements on the home network:** ADR-0025 (hosted, a store per user). **Changes:** ADR-0026's rule "family practise only, no path to the tools".

## Context

ADR-0025 is the product: every user has their own Alpaca connection, their own data store, their own record and studies, kept apart by design and by test. The platform today serves one person. Its services trust the loopback interface and service tokens, and its data has no user dimension. ADR-0026 put a household on the community, but kept the tools to the owner.

The family test must be ADR-0025 running on the owner's Mac. Then moving to AWS changes where things run, not what they are.

## Decision

### 1. A cell per user (silo isolation)

A **cell** is one user's complete platform: their own master, order engine and stats service, run as their own processes. It already exists in the code as an *instance* (ADR-0002). Instances are kept apart by root folder, credential namespace, run records, locks and data folders. A user cell is an instance with a user in its address:

| | Owner (unchanged) | Another user |
|---|---|---|
| Instance root | `…/trader-platform/<mode>` | `…/trader-platform/<mode>/users/<userId>` |
| Credential namespace | `trader-platform.<mode>` | `trader-platform.<mode>.u.<userId>` |
| Data (store, record, stats) | `~/trader-platform-data/…` | `~/trader-platform-data/users/<userId>/…` |
| Ports | the fixed block (47510…) | loopback, chosen at start (port 0), found through the cell's run record |

- The owner's cell is the existing instance. No data moves, and the owner's tools, scripts and recordings work as today.
- The code inside a cell does not change. A service only knows its own instance. No service has to filter records by user, so no `where user = …` can ever be forgotten.
- Every cell's `/health` and every record line carry its `userId`, so data copied out of a cell still says whose it is. This is what AWS needs when cells are consolidated.

**Rejected: one shared process with a user id on every row (pooled tenancy).** Every module (record, lots, recorder, catalog, stats jobs, simulator, the market hub's one stream) would need a user filter, and isolation would depend on never missing one. A cell makes isolation structural. Each cell can then be tested on its own and moved on its own: on AWS it becomes one task per user, as ADR-0025 §2 already says.

### 2. One front door: the gateway

A new service, **`gateway`**, is the only listener on the home network (DEV 47545, PROD 47445, the ports the community uses now). On AWS it becomes the load balancer plus its authorizer. It does three things:

1. **Identity.** Accounts, passcodes (scrypt), invitations, sessions (HttpOnly, SameSite=Strict cookies; hashes only) and lockouts stay in the community's account store, unchanged, so nobody signs up again. The gateway keeps no accounts: it asks the community who a session belongs to (`/api/me`, with the person's own cookie; cached 10 s). That keeps the gateway stateless, which is how it scales behind a load balancer. Roles: owner, member. Cognito replaces the community's accounts on AWS (ADR-0025 §2) and the gateway asks it instead.
2. **Routing by session, never by request.** For a signed-in person, `/c/master/…`, `/c/order-engine/…` and `/c/stats/…` (HTTP and WebSocket) go to **their own cell**, which is looked up from the session's user id. No path, header or parameter names a user, so no request can reach another person's cell. The gateway adds that cell's service token on the way in and strips any authorization the browser sent. Browsers never hold a service token.
3. **The apps.** It serves the community, Live Trader, Tutor, tradeStat (with trendstat) and the Desk to every signed-in person. The apps gain a *same-origin* mode: base paths `/c/<service>` and no token (the client already takes a base URL; the token becomes optional). The fragment-token mode stays for scripts on the Mac (`pnpm trader`, `pnpm desk`).

- **The community moves behind the gateway.** It keeps chat, feed, practice, milestones, the coach and the accounts. Its listener moves to loopback (DEV 47546, PROD 47446); the gateway passes its requests through as they came (cookie, host), with the device's real address in `x-forwarded-for`, so the coach's "only on this Mac" rule for AI keys still holds. It keeps no Alpaca keys and still never reaches any cell (ADR-0026's guard, kept).
- **Guards** stay as in ADR-0026: the `x-tpc` header plus an Origin check on every change, an Origin check on WebSockets, no CORS, a strict CSP, and frames only where allowed. Cells keep binding to 127.0.0.1 and accept only their own tokens, so the gateway is the only way in from the network.
- **What the gateway may hold:** each cell's service tokens, read only, to proxy. It may also **write but never read** a cell's `broker.*` and `data.*` items (a new write-only scope, §3). It holds no broker or market-data key it can use.

### 3. Each person's own Alpaca keys, paper first

- **Entering keys.** In Settings → *Your Alpaca account*, on their own device, a person pastes their Alpaca **paper** key and secret.
  - The gateway checks them once against Alpaca's paper API (`GET /v2/account` on `paper-api.alpaca.markets`) and then writes them into **that person's** cell. Paper keys only work there, so a live key is refused at the door.
  - The key goes in as `broker.paper` (for the order engine) and `data.alpaca` (the same key, for the master's market data; Alpaca's paper keys include market data, the free plan on IEX, which the hub already falls back to).
  - Nothing is ever sent back; Settings only says whether a key is stored, with a Remove button. `pnpm secrets` can do the same on the Mac for any user (`--user <name>`).
- **Paper first, enforced twice.**
  - Each cell has `config/policy.json` with `{ "live": false }`. Only the owner's tools can change it, and not before live is unlocked below. The order engine's guard refuses any live profile while `live` is false, in every mode. This joins today's rule that DEV and TEST never take a live account.
  - The gateway refuses live keys, as above.
- **Live, later, per person, needs three things:**
  1. TLS on the gateway, so keys never cross the Wi-Fi in clear (a local certificate, or the hosted stage).
  2. The owner switches that person to live.
  3. PROD mode.
  Until then, keys crossing the home Wi-Fi in plain HTTP are paper keys only, which move no money. This is the reason for the order.
### 3a. Market data per person: own SIP, the owner's SIP if allowed, or IEX

Not everyone pays for SIP (Alpaca's Algo Trader Plus). Each cell's master picks its source in this order, separately for live data and for history, and the tools always show which one is in use:

| | Live (stream, last 15 minutes) | History (older than 15 minutes) |
|---|---|---|
| 1. Their own key has SIP | their own SIP | their own SIP |
| 2. The owner shares SIP with them | **the owner's SIP, relayed** | their own key's SIP (below) |
| 3. Otherwise | their own IEX | their own key's SIP |

- **History is SIP for everyone.** Alpaca's free plan refuses only the most recent 15 minutes of SIP. Older SIP bars, trades and quotes come with any key. History fills and day bars ask for SIP and use IEX only for the last 15 minutes. Today the hub drops everything to IEX when SIP is refused; it is changed to fall back only for what was refused.
- **The owner's SIP, shared, never the owner's key (0.20.2).** The owner's key stays in the owner's cell. The owner's master serves its data to allowed cells in Alpaca's own format: REST under `/share/v2/stocks/…`, passed to Alpaca with the owner's key, and a stream at `/share/stream/<feed>`. Alpaca allows one stream connection per key, so the owner's one stream also subscribes the members' symbols and hands them on; symbols only members watch are not recorded or shown on the owner's side. A member's cell is started with the owner's master as its data provider (`TP_DATA_SHARE`, its share token as `data.share`), so nothing inside it changes; it records into its own store, so their own record of a day is complete. The share is per person, off by default, set on the owner's Family page, and revocable at once. When it is off or the owner's cell is down, the member falls back to their own IEX, without interruption, and the tools say so.
- **A member with no key yet** can still see the shared SIP if the owner allows it. Paper trading needs their own key.
- **The owner's terms with Alpaca.** Alpaca sells Algo Trader Plus to individual traders, and prices plans for platforms serving several people per device (Broker API plans). Relaying the owner's subscription to other people may not be covered by the owner's plan. The platform makes this possible, off by default, and records each share in the owner's audit log. Whether to turn it on is the owner's call; this is not legal advice.
- "Fetch once, store once" holds per user (ADR-0025 §4). The owner's store stays the owner's; the community's shared practice days come from the owner, as now.

### 3b. The owner can help inside a member's cell

- The owner can open any member's tools, **as that member's support**: the same pages, routed by the gateway to the member's cell, with a banner on every page naming whose cell it is.
- Looking is open. Anything that changes the member's account (orders, keys, settings) needs a second confirmation each time and is marked in the record as done by the owner for the member.
- Keys are never shown, to the owner or anyone.
- Every support visit (start, end, each change) goes into the member's own record, and the member sees a notice: "<owner> looked into your account at …".
- On AWS this becomes an admin role with the same audit; ADR-0025's roles (member, moderator, admin) already allow for it.

### 3c. Practice from one's own days

A member can start a practice session, alone or with others, from a day in their own store as well as the shared days the owner adds (0.20.3). Their own cell computes the day's steps (`/v1/practice/steps` on their own master, through the gateway) and their own browser brings them to the community, which checks them (shape, order, size, real prices only), stores them once as a practice day and labels them with whose data they came from. The community still holds no key and never reaches a cell.

### 4. Cells start when needed

- `pnpm dev` / `pnpm start` start the gateway, the community and the owner's cell, as today.
- A family member's cell starts when they sign in, and is stopped after 30 minutes with no session. The order engine resyncs with Alpaca on start (ADR-0012), so stopping it loses nothing.
  - **Consequence:** a person's market data is recorded only while their cell runs. An "always on" switch per person can come later.
- Each cell logs to its own `logs/`. The owner's Family page shows each person's cell (running or stopped, version, keys stored or not, paper or live) and can restart or stop it.
- A cell process runs as the owner's macOS user (one machine, one OS account). Isolation between people comes from separate processes, folders, credential namespaces and tokens, with the gateway's session routing as the only way in. Separate OS accounts per person would need administrator setup on the Mac; AWS gives each task its own IAM role instead.

### 5. Proof, in tests

- One person's session cannot reach another person's cell: each path, a WebSocket, a forged header, and a path that names another user id.
- A browser-sent `authorization` header never reaches a cell. A cell's token never reaches a page or a log.
- The gateway can write a cell's `broker.*` but cannot read it. The community has no key and no route to a cell.
- A live key is refused at entry. A live profile is refused by the order engine while `live` is false, in DEV and PROD.
- Two cells record, trade on paper (against a mock Alpaca) and run studies at the same time without touching each other's folders.

## AWS, later (ADR-0025)

| Home (this ADR) | AWS |
|---|---|
| gateway: sessions, routing | ALB + Cognito (or API Gateway authorizer); same routing rule |
| cell = 3 processes, loopback | one ECS task (or service) per user, private subnet |
| per-cell credential namespace | per-user secrets, KMS key; IAM roles per service |
| write-only key drop | the same rule, as an IAM policy: the front end puts, only the order engine's role gets |
| `users/<id>/` data folders | per-user S3 prefix with its own key; EFS or EBS for the live store |
| own keys, paper | Connect Alpaca by OAuth (ADR-0025 §3) |

## Revs

1. **0.20.0, delivered together for the family proof test:** user cells (roots, namespaces, data folders, ports; the user in health and logs; `pnpm user`); the gateway (identity from the community, routing by session over HTTP and WebSocket, the community behind it); each person's own Alpaca paper key with `policy.json` and the order engine's guard; the tools for everyone (same-origin mode in Live Trader, Tutor, tradeStat and the desk); cells starting on first use and stopping when idle; cells and support on the Family page. The user id on each record line follows with the record's next change.
2. **Next:** the data source order of §3a (SIP history for everyone, the owner's relayed SIP, IEX live); practice from one's own days (§3c); live per person once TLS is in.

The original plan, for reference:

1. **0.20.0 Cells:** user cells (roots, namespaces, data folders, ports); `pnpm user add|list|start|stop`; `userId` in health and record; isolation tests.
2. **0.20.1 Gateway:** the front door; accounts move from the community with sessions intact; the community behind it; proxy by session (HTTP and WS); routing tests.
3. **0.20.2 Alpaca keys and data:** Settings on one's own device; paper check; write-only into one's own cell; `policy.json` and the order engine's guard; the data source order (own SIP, owner's relayed SIP, IEX; SIP history for everyone).
4. **0.20.3 Tools for everyone:** Live Trader (paper), Tutor (one's own simulator), tradeStat and trendstat (one's own store), Desk; same-origin mode in the apps and the client.
5. **0.20.4 Lifecycle and support:** start on sign-in, stop when idle; cells on the Family page; the owner's SIP share switch; support visits with their audit; practice from one's own days.

## Open questions

1. ~~TLS on the gateway~~: done in 0.20.1 with the platform's own home CA, name-constrained to the home network, installed once per device from the page the device first sees; or a certificate from a public CA for a domain of the owner's (`TP_TLS_CERT`, `TP_TLS_KEY`), with nothing to install.
2. An "always on" cell per person, so their market data records while they are away (§4).
