# Start here: picking up trader-platform in a new chat

Written 2026-12-30 at platform **0.25.1**, from the long build chat (rev 0.1.0 → 0.25.1) and the repository. These docs are for an AI assistant, or a person, continuing the work without that chat.

## Read in this order

| # | Doc | What it holds |
|---|---|---|
| 1 | [01-owner-rules.md](01-owner-rules.md) | How the owner works and what must never happen: security rules, read-only folders, style. **Read fully before doing anything.** |
| 2 | [02-goals-and-roadmap.md](02-goals-and-roadmap.md) | What the platform is for, where its parts came from, the stages (R0–R4, H1) and what is left |
| 3 | [03-architecture.md](03-architecture.md) | Services, ports, modes, cells, gateway, credentials, replay, the record, the apps |
| 4 | [04-deployment-aws.md](04-deployment-aws.md) | The live AWS deployment: ids, Terraform, shipping, CORE1 commands, GitHub OIDC, costs |
| 5 | [05-working-method.md](05-working-method.md) | How to change code: the Mac as the source, revs, tests, browser checks, the checksum-guarded sync |
| 6 | [06-state-and-history.md](06-state-and-history.md) | Where things stand, recent versions and the lessons from their bugs, open items |

The repository's own documents go deeper and stay authoritative:
- `README.md`: everyday commands.
- `docs/CHANGELOG.md`: every rev, with how to see it.
- `docs/REVS.md` and ADR-0006: the rev rules.
- `docs/ROADMAP.md`.
- `architecture/decisions/0001`–`0028`: the ADRs.
- `architecture/REGISTRY.md`: every element, with its status and evidence.
- `infra/aws/README.md`.
- `docs/ToDos/`: the open lists.
- `apps/*/REVIEW.md`: the v01 parity items per app.

## A first message for a new chat

> I'm continuing work on trader-platform, at ~/Downloads/CURSOR-2026-C/trader-platform on my Mac. Read docs/Ai/00-START-HERE.md and every doc it lists before doing anything, follow 01-owner-rules.md exactly, then tell me in one line that you're ready.

## Where things are

- **Repository (source of truth):** the Mac at `~/Downloads/CURSOR-2026-C/trader-platform`. It's also on GitHub at `jcrist70/trader-platform` (public; main ships PROD). Through the desktop bridge, it's at `$HOME/mnt/trader-platform`.
- **Recorded market data:** `/Users/jcrist/trader-platform-data` (read-only to the assistant).
- **Live site:** https://trader.coindrivendev.com (AWS, PROD). CORE1 runs from 06:00 to 18:00 ET.
- **Version:** root `package.json` `version`, also shown in every screen's title.
