# Revs

How work lands in this repository (ADR-0006).

## Rules

1. **One rev does one thing that can be seen working.** If you cannot say how to observe it, it is not a rev yet.
2. **Bump the version** in the root `package.json` (patch for fixes, minor for new capability; 1.0.0 is the first PROD release).
3. **Write the CHANGELOG section first**: what it delivers, how to observe it, and what is deliberately left for later.
4. **Update the registry**: add or change elements in `architecture/elements/`; anything marked `is` needs evidence that exists. A new decision gets an ADR.
5. **Run `pnpm rev`.** It must pass. It writes `proofs/revs/<version>/` and appends a run to `proofs/manifest.json`.
6. **Commit the rev with its proofs** and tag it `v<version>`.

Re-running `pnpm rev` for the same version replaces that version's folder and adds another run to the manifest, so the history of runs (including the platform each ran on) is kept. Versions never go backwards.

## What `pnpm rev` checks

| Step | Passes when |
|---|---|
| version | The version is x.y.z, not behind the manifest, and has a CHANGELOG section |
| architecture | Every element has one home, known dependencies, existing ADRs, and (if it exists) evidence on disk |
| typecheck | `tsc --noEmit` is clean |
| tests | Every test passes |
| specs | OpenAPI, AsyncAPI, and JSON Schema generate from the contracts |
| smoke | PROD and DEV run side by side; every service reports the rev's version; the guard decides correctly per mode; tokens do not cross instances; a stream survives a restart; no artifact contains a credential |

## Milestones

The stages and where each stands are in [ROADMAP.md](ROADMAP.md) (from demo-reel's `docs/plan-of-action-r01.md` §5): **A0** architecture, **R0** harness, **R1** loop v0 on RGTI, **R2** widen, **R3** agent, **R4** level 2. Each milestone is a series of revs; each element in the registry names its milestone.
