# Working method

How the build chat changed code. Keep doing it this way unless the owner says otherwise.

## The Mac is the source of truth

The owner works in `~/Downloads/CURSOR-2026-C/trader-platform` (Cursor) and commits and ships from there. The assistant usually works on a copy in its cloud workspace, runs everything there, and writes the result back to the Mac through the desktop bridge. On the bridge the Mac folder is `$HOME/mnt/trader-platform`, under `device_bash`. Writes go through `device_commit_files` with `devicePath` `~/Downloads/CURSOR-2026-C/trader-platform/<path>`.

**Starting a new chat:** get a working copy that matches the Mac, including uncommitted work. Either:
- in `device_bash`, `tar czf` the repository without `node_modules`, `proofs`, `specs` and `.git` into the writable `_to_delete/` folder, stage that one file, and unpack it in the workspace; or
- clone `jcrist70/trader-platform` (public), then stage the files `git status` shows as changed on the Mac.

Then install packages (`pnpm install --frozen-lockfile`, with pnpm 10.12.1). If the workspace has no network for packages, say so rather than working around it.

**The owner may change things on the Mac between turns.** For example, he moved the root docs into `docs/`, and commits as "naming", "adding agent" and so on. Check before writing.

## Every change is a rev (ADR-0006, `docs/REVS.md`)

1. Make the change, with a test that proves it. For a bug, the test must **fail without the fix**: run it once with the fix reverted.
2. Bump `version` in the root `package.json`. Patch for fixes, minor for new capability.
3. Write the `## [x.y.z] — date — title` section at the top of `docs/CHANGELOG.md`, with `### Fixed/Added/Changed` and `### How to see it`.
4. Run `node tools/rev.mjs`. It takes 3–4 minutes, so give it a 590 s timeout. It checks:
   - version
   - typecheck
   - architecture
   - specs
   - tests (`--test-timeout=300000`)
   - smoke

   It writes `proofs/revs/<v>/SUMMARY.md` and regenerates `architecture/REGISTRY.md`. If it fails, read `proofs/revs/<v>/tests.tap`, fix, and run it again with the **same** version.
5. Update `architecture/elements/*.json` when an element changes state. Statuses are `is`, `will` and `can`; add evidence files and `rev`.
6. Copied apps: record platform edits in `SOURCE.json` `changedOnPlatform`, and open items in `REVIEW.md`.

- **Quick checks while working:**
  - `node node_modules/typescript/bin/tsc --noEmit -p tsconfig.json`
  - `node --import tsx --test --test-name-pattern="..." tests/x.test.ts`
- **Test helpers** (`tests/helpers.ts`): `spawnService(name, 'test', home, env)`, `tempHome()`, `tokenFor(root, 'test', service)`, `waitFor`.
- **Mocks:** `tests/mock-alpaca.ts` (`startMockAlpaca`, `MOCK_KEYS`, `md.send`, `md.subscribed`). Tests write their own tape files under `<home>/store/tapes/sip/<DAY>/<SYM>/`.
- **Check screens through the gateway** for anything a person opens from the community, not only straight at the master. Trade Agent's tile broke in 0.25.0 because only the master path was tested. `tests/gateway.test.ts` opens each tool page as a member.

## Browser checks

- **Tools:** Playwright from `/opt/npm-tools` with `executablePath: '/usr/bin/google-chrome'`, `--no-sandbox`.
- **Setup:** start the services in test mode with a tape written to a temporary home. Open `<master>/<app>#t=<token>&op=<enginePort>&ot=<engineToken>`, or go through the community's `/setup?code=` and the gateway.
- **Record** page errors and console errors. Take screenshots and look at them before saying a screen works.

## Writing to the Mac: the checksum-guarded sync

The bridge can overwrite the owner's edits, so every write is guarded:

1. List the workspace files changed since the last sync (`find -newer <stamp>`). Exclude `node_modules`, `proofs`, `specs`, `drift/v01`, `python/stats` and `*.tsbuildinfo`.
2. Copy them under `/mnt/user-data/outputs/tp-syncN/<path>`. Only files under outputs can be committed.
3. On the Mac (`device_bash`), print each target's md5 and mtime (ms). The md5 must equal the version last written, or the original before your edit. If one differs, the owner changed it: stop, look, and merge or ask.
4. Run `device_commit_files` with `expectedMtimeMs` for every existing file (new files without it), at most 50 per call.
5. Check the Mac's md5s match the staged copies, then touch the new stamp.

Never `rm` on the Mac. Deletion isn't granted; use `_to_delete/`.

## Answering the owner

- **When it's done:** say what changed and how to see it, then the ship line ("once it's in a commit, `pnpm ship --env prod`"). No recap of steps.
- **Shell commands:** one per block, with no `#` comments.
- **CORE1 hours:** it runs 06:00–18:00 ET. Outside them, shipping needs `pnpm core1 start` first.
- **Big changes** (a new app, a design change across services): say the plan in a few lines and wait for "do".
