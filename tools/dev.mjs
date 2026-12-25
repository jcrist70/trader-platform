#!/usr/bin/env node
/**
 * `pnpm dev` — both services in DEV with file watching, on macOS and Windows (ADR-0009). Each service
 * restarts by itself when its code changes; the other keeps running (P2). Output is prefixed per service.
 * Ctrl-C stops both cleanly: the services are stopped by closing their stdin, which works on Windows
 * where a child process cannot be sent SIGTERM.
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const mode = process.env.TP_MODE ?? 'dev';
const services = ['master', 'order-engine', 'stats', 'community'];
const children = services.map((svc) => {
  const child = spawn(process.execPath, ['--import', 'tsx', '--watch', `services/${svc}/src/main.ts`], {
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
