#!/usr/bin/env node
/**
 * Drift between the v01 apps (R0; ADR-0017).
 *
 *   pnpm drift sources [--out <dir>]    shared code that has drifted apart (default proofs/drift)
 *   pnpm drift engines [--out <dir>]    the same order scenarios through each app's engine
 *
 * The speed and chart matrices join here in 0.11.2.
 */
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const [cmd, ...rest] = process.argv.slice(2);
const tools = { sources: ['drift-sources.mjs'], engines: ['--import', 'tsx', 'drift-engines.ts'] };
if (!tools[cmd]) {
  console.error(`usage: pnpm drift ${Object.keys(tools).join('|')} [--out <dir>]`);
  process.exit(1);
}
const args = tools[cmd].map((a) => (a.endsWith('.mjs') || a.endsWith('.ts') ? join(here, a) : a));
const env = { ...process.env, TSX_TSCONFIG_PATH: join(here, '..', 'drift', 'tsconfig.json') };
process.exit(spawnSync(process.execPath, [...args, ...rest], { stdio: 'inherit', cwd: join(here, '..'), env }).status ?? 1);
