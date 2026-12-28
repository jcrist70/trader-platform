#!/usr/bin/env node
/**
 * `pnpm dev` — the services in DEV with file watching, on macOS and Windows (ADR-0009). Each service
 * restarts by itself when its code changes; the others keep running (P2). Output is prefixed per service.
 * `pnpm start` (--prod, 0.18.9) — the same in PROD, without watching. TP_NO_WATCH=1: DEV without watching (a
 * DEV server on AWS, ADR-0028).
 * Once the master and the community answer, it opens your browser once, signed in (tools/open.ts); --no-open
 * (or TP_NO_OPEN=1) skips that.
 * Ctrl-C stops both cleanly: the services are stopped by closing their stdin, which works on Windows
 * where a child process cannot be sent SIGTERM.
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const prod = process.argv.includes('--prod');
const mode = prod ? 'prod' : (process.env.TP_MODE ?? 'dev');
const services = ['master', 'order-engine', 'stats', 'community', 'gateway'];
const children = services.map((svc) => {
  const child = spawn(process.execPath, ['--import', 'tsx', ...(prod || process.env.TP_NO_WATCH === '1' ? [] : ['--watch']), `services/${svc}/src/main.ts`], {
    cwd: ROOT,
    env: { ...process.env, TP_MODE: mode, TP_STOP_ON_STDIN_CLOSE: '1' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const tag = `[${mode}:${svc}]`.padEnd(22);
  const pipe = (stream, out) => {
    let buf = '';
    stream.on('data', (d) => {
      buf += d;
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? '';
      for (const l of lines) out.write(`${tag} ${l}\n`);
    });
  };
  pipe(child.stdout, process.stdout);
  pipe(child.stderr, process.stderr);
  return child;
});

// One browser tab, signed in, once everything answers (not again when a service restarts on a code change).
if (!process.argv.includes('--no-open') && process.env.TP_NO_OPEN !== '1') {
  const opener = spawn(process.execPath, ['--import', 'tsx', 'tools/open.ts', '--mode', mode, '--wait', '90'], { cwd: ROOT, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  const tag = '[open]'.padEnd(22);
  for (const [stream, out] of [[opener.stdout, process.stdout], [opener.stderr, process.stderr]]) stream.on('data', (d) => out.write(String(d).split(/\r?\n/).filter(Boolean).map((l) => `${tag} ${l}\n`).join('')));
}

let stopping = false;
const stop = () => {
  if (stopping) return;
  stopping = true;
  for (const c of children) c.stdin.end();
  // Watch mode keeps its own process alive after the service exits; end it once the services have stopped.
  setTimeout(() => {
    for (const c of children) if (c.exitCode === null) c.kill();
    process.exit(0);
  }, 1500);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
process.on('SIGBREAK', stop);
