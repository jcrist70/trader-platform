import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Mode, ServiceName } from '@tp/contracts';
import { openSecretStore } from '@tp/instance';

export const REPO = fileURLToPath(new URL('..', import.meta.url));

export function tempHome(): string {
  return mkdtempSync(join(tmpdir(), 'tp-home-'));
}

export interface Spawned {
  proc: ChildProcess;
  port: number;
  root: string;
  bootId: string;
  base: string;
  stop: (how?: 'clean' | 'crash') => Promise<void>;
}

/** Start a service as its own process (as in production) and wait for its ready line. */
export function spawnService(service: ServiceName, mode: Mode, home: string, extra: Record<string, string> = {}): Promise<Spawned> {
  const entry = join(REPO, 'services', service, 'src', 'main.ts');
  const proc = spawn(process.execPath, ['--import', 'tsx', entry], {
    cwd: REPO,
    env: {
      ...process.env,
      TP_MODE: mode,
      TP_HOME: home,
      TP_PORT_MASTER: '0',
      TP_PORT_ORDER_ENGINE: '0',
      TP_PORT_STATS: '0',
      TP_HEARTBEAT_MS: '50',
      TP_STOP_ON_STDIN_CLOSE: '1',
      TP_SECRET_STORE: 'file', // tests are not about the store; tests/secrets.test.ts and the smoke run cover the OS store
      ...extra,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  return new Promise((resolve, reject) => {
    let buf = '';
    let err = '';
    proc.stderr!.on('data', (d) => (err += d));
    proc.stdout!.on('data', (d) => {
      buf += d;
      const line = buf.split(/\r?\n/)[0];
      if (!buf.includes('\n') || !line) return;
      const msg = JSON.parse(line) as { ready: boolean; port: number; root: string; bootId: string; error?: string };
      if (!msg.ready) return reject(new Error(msg.error ?? 'service failed to start'));
      resolve({
        proc,
        port: msg.port,
        root: msg.root,
        bootId: msg.bootId,
        base: `http://127.0.0.1:${msg.port}`,
        // A clean stop closes the service's stdin (the one stop that works on Windows too, ADR-0009).
        // `crash` kills the process outright, as a crash or power loss would.
        stop: (how: 'clean' | 'crash' = 'clean') =>
          new Promise((r) => {
            if (proc.exitCode !== null || proc.signalCode !== null) return r();
            const force = setTimeout(() => proc.kill('SIGKILL'), 5000);
            proc.once('exit', () => {
              clearTimeout(force);
              r();
            });
            if (how === 'crash') proc.kill('SIGKILL');
            else proc.stdin!.end();
          }),
      });
    });
    proc.once('exit', (code) => reject(new Error(`exited ${code} before ready: ${err.slice(0, 500)}`)));
  });
}

/**
 * A service's API token, read the way the service stores it. Test instances use the file store unless a
 * caller starts them with TP_SECRET_STORE=os (the rev smoke run does, on macOS and Windows).
 */
export function tokenFor(root: string, mode: Mode, service: ServiceName, backend: 'file' | 'os' = 'file'): string {
  const t = openSecretStore(mode, root, { TP_SECRET_STORE: backend }).get(`token.${service}`);
  if (!t) throw new Error(`no token for ${service} in ${root}`);
  return t;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function waitFor<T>(fn: () => T | undefined, timeoutMs = 5000, stepMs = 20): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = fn();
    if (v !== undefined && v !== false) return v;
    if (Date.now() > end) throw new Error('timed out');
    await sleep(stepMs);
  }
}
