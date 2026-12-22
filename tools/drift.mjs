#!/usr/bin/env node
/**
 * Drift between the v01 apps (R0; ADR-0017).
 *
 *   pnpm drift sources [--out <dir>]    shared code that has drifted apart (default proofs/drift)
 *   pnpm drift engines [--out <dir>]    the same order scenarios through each app's engine
 *   pnpm drift speeds --golden <id> | --day YYYY-MM-DD | --synthetic
 *                                       the tutor's and agent's replay at every speed
 *   pnpm drift charts --day YYYY-MM-DD | --golden <id> | --synthetic
 *                                       each tool's 1-minute candles against the tape's bars
 */
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const [cmd, ...rest] = process.argv.slice(2);
const tools = { sources: ['drift-sources.mjs'], engines: ['--import', 'tsx', 'drift-engines.ts'], speeds: ['--import', 'tsx', 'drift-speeds.ts'], charts: ['--import', 'tsx', 'drift-charts.ts'] };
if (!tools[cmd]) {
  console.error(`usage: pnpm drift ${Object.keys(tools).join('|')} [--out <dir>]`);
  process.exit(1);
}
const args = tools[cmd].map((a) => (a.endsWith('.mjs') || a.endsWith('.ts') ? join(here, a) : a));
const env = { ...process.env, TSX_TSCONFIG_PATH: join(here, '..', 'drift', 'tsconfig.json') };
process.exit(spawnSync(process.execPath, [...args, ...rest], { stdio: 'inherit', cwd: join(here, '..'), env }).status ?? 1);
