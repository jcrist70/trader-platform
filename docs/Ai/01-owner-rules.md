# The owner's rules

The owner is **jcrist** (GitHub `jcrist70`). He is an expert engineer and trader. These rules came from him during the build, many of them after something went wrong. They are not suggestions.

## Never

1. **Never modify an original repository.** Trader v01, tradeTutor v01, tradeAgent v01 and every other source repository are copied into the platform. The platform's copies (`apps/trader`, `apps/tutor`, `apps/stat`, `apps/agent`) may be changed; the originals never. In his words: "why would you modify trader?? we are copying into the trader-platform not changing the original … code".
2. **Never write to these read-only folders:**
   - CURSOR-2026/TRADER-v01
   - CURSOR-2026-B/tradeTutor-v01
   - PORTFOLIO/TRADER-v01, PORTFOLIO/tradeTutor-v01, PORTFOLIO/tradeAgent-v01, PORTFOLIO/trendstat, PORTFOLIO/fleet-demo, PORTFOLIO/atlas-qflow
   - CURSOR-2026-B/tradeStat-v01, CURSOR-2026-B/trading-tools, CURSOR-2026-B/audioTrader
   - `_DATA/mdx-data`
   - `~/trader-platform-data`
3. **Never open a real `.env`.** Only `.env.example` may be read. The `.env` in CURSOR-2026/TRADER-v01 is never opened by the assistant. The owner imports keys himself, for example: `pnpm secrets import ~/Downloads/CURSOR-2026/TRADER-v01/.env --broker paper-1 --data alpaca`, then `--broker paper-2 --account 2`.
4. **Never print, log or put a secret into content,** proofs or chat. Keys live only in the credential store: the macOS Keychain on the Mac, and AWS SSM SecureString on AWS.
5. **Never type a password, and never hold AWS credentials.** The owner runs `terraform` and `aws` commands himself. The assistant gives him exact commands.
6. **Never delete on his Mac without asking.** He has declined delete permission, so move things to `_to_delete/` instead.
7. **Never fabricate a price, a fill or data.** No mock data in product paths, and a price is never made up.
8. **Never claim certification or prediction**, for example that a strategy "works" or that results will continue.
9. **Never artificially limit features.** "PROVING THIS IMPLEMENTATION AND DESIGN NOT RELEASING IT TO THE MASSES."
10. **`.github/` is protected for device writes.** Workflow files are delivered elsewhere, such as `infra/aws/ship-prod.yml`, and the owner moves them himself.

## Credential boundaries (enforced in code; keep them)

- **Trading keys** (`broker.*`): the order engine only.
- **Market-data keys** (`data.*`): the master only.
- **Service tokens:**
  - Stats reads only `token.stats`.
  - `token.record`: the master and the order engine.
  - The master may read `token.order-engine` and `token.stats`.
- **Community:** `token.community`, `ai.*` (coach keys, per person as `ai.<provider>-<memberid>`), and `mfa.*`.
- **Gateway:** reads tokens read-only; may **write but never read** `broker.*` and `data.*`; has `tls.*`.
- **Reach:** the community service never reaches the order engine, the broker, market-data keys or the master and cells. Members reach only their own cell, through the gateway.
- **AI keys** come only from the platform's own Mac or over https.
- **Trader's keys** stay in the trusted process, never in page content.

## How he works

- **Rev every update,** keep it testable, and deliver as soon as it passes. He wants speed: "accelerate".
- **Communicate before big changes.** Ask instead of spinning out on assumptions, but don't ask about things you can check yourself.
- **Answer briefly.** "Summarize" means one line. Don't repeat his words back, and give expert help, not novice help.
- **Shell commands for him:** one command per code block, with no inline `#` comments. When several are pasted at once, his prompt can mangle them.
- **Don't tell him to commit.** State the fact neutrally: "once it's in a commit, ship with …". Read the code before answering about it.
- **Fetch once, store once.** Data is fetched one time and kept.
- **Cost-sensitive:** the AWS bill was about $15 a month before CORE1, and CORE1 adds about $8. Check the cost of anything that runs on AWS.
- **Seamless UX,** with naming kept consistent across screens. The current names are Live Trader, Tutor, Trade Stats, Trend Stats, Trade Agent and Desk.
- **The Tutor must be available to everyone from AWS.** Practice runs in PROD (`TP_PRACTICE=1`).
- **Live is only ever what he chooses.** The Tutor and Trade Agent never show or trade the live market. Live Trader is always live.
- **Don't make claims about things he has done.** He was annoyed when told something was unshipped that he had shipped. Check, for example with `git log` on the Mac, or ask.
- **When he reports a bug,** find the cause in the code, fix it, prove it with a test that fails without the fix, and say plainly if it was your own mistake.
- **Until he says otherwise (2026-12-30), work on strategies is nondestructive:** new ways to build one (rules, sketch, playbook, form, code) are added as modes with buttons to switch, and nothing there is replaced or removed. He is comparing them to choose what goes into the final one. **All of them always show the same strategy** (0.37.0, ADR-0031): a change in one, or by the coach, is in all, and the drawing moves to where the script does it.
- **Ordering by a strategy (2026-12-31): his decision, not built.** A person may let their own strategy order in Live Trader, by explicit permission, with a stop loss they set, and with pause, unpause and stop. How is ADR-0033, accepted 2026-12-31: always paper first, then live when he says so; pause takes the script's hands off entirely (only the stop at the broker stays, the person gets out by hand). Until it is built, Trade Agent and the Tutor stay on `sim` and the order engine's refusal stays.
