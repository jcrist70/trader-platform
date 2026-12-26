#!/usr/bin/env node
/**
 * Start one service in a given mode, the same way on macOS and Windows (ADR-0009).
 *
 *   node tools/run.mjs <master|order-engine|stats|community> [--mode prod|dev|test] [--watch]
 *
 * Package scripts use this instead of `TP_MODE=dev node …`, which Windows shells do not understand.
 * The service inherits this terminal: Ctrl-C stops it cleanly on both systems.
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const service = args.find((a) => !a.startsWith('--'));
const modeIdx = args.indexOf('--mode');
const mode = modeIdx >= 0 ? args[modeIdx + 1] : (process.env.TP_MODE ?? 'dev');
if (!['master', 'order-engine', 'stats', 'community', 'gateway'].includes(service ?? '') || !['prod', 'dev', 'test'].includes(mode ?? '')) {
  console.error('usage: node tools/run.mjs <master|order-engine|stats|community> [--mode prod|dev|test] [--watch]');
  process.exit(2);
}
const nodeArgs = ['--import', 'tsx', ...(args.includes('--watch') ? ['--watch'] : []), `services/${service}/src/main.ts`];
const child = spawn(process.execPath, nodeArgs, { cwd: ROOT, env: { ...process.env, TP_MODE: mode }, stdio: 'inherit' });
// Ctrl-C reaches the child directly from the shared console; just follow its exit.
process.on('SIGINT', () => {});
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
