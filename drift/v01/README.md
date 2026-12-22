# Vendored v01 engines (read-only)

Copies of the order engines of Trader v01, tradeTutor v01 and tradeAgent v01, with every file they import, taken unchanged from each repo at the commit in its `SOURCE.json` (ADR-0017). They exist so `pnpm drift engines` can run the same scenarios through each app's own rules, here and in `pnpm rev`, without the v01 repos.

Do not edit them. `pnpm drift engines` checks every file against its SHA-256 in `SOURCE.json` and refuses to run if one changed. To measure a newer v01 commit, copy the files again and replace `SOURCE.json`.

They are not part of the platform's typecheck (`drift/tsconfig.json` only resolves their package names for running).
