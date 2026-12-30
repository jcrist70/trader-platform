# ADR-0006: Every rev is versioned, testable, observable, and leaves artifacts

- **Status:** Accepted (owner direction: "every update must be rev'd and accomplish something testable and observable - creating artifacts along the way")
- **Date:** 2026-12-21

## Decision

A rev is a version bump in the root `package.json` with a matching `## [x.y.z]` section in `docs/CHANGELOG.md`. That section lists what the rev delivers and how each item is observed.

`pnpm rev` is the only way a rev is recorded. It runs, in order:

1. version and changelog check;
2. architecture registry check;
3. typecheck;
4. the test suite (TAP output kept);
5. spec generation;
6. a smoke run that starts PROD and DEV side by side, captures what each serves, streams heartbeats, restarts a service, and captures the reset;

then writes `proofs/revs/<version>/` with every output, a `SUMMARY.md`, and the generated specs, and appends a run entry with file hashes, Node version, platform, and git commit to `proofs/manifest.json`. Any failed step fails the rev, and the summary records which step failed.

Rules (details in `docs/REVS.md`):

- A rev does one thing that can be seen working.
- The version never goes backwards; re-running the same version adds a run to the manifest and replaces that version's folder.
- Proof artifacts are committed with the rev.

## Consequences

- demo-reel and the pitch cite proofs by version and file hash.
- Every rev's evidence can be re-created from its commit.
