/**
 * `pnpm open` — the one way in for the owner (0.18.9, ADR-0026). `pnpm dev` and `pnpm start` run it once the
 * services answer; run it yourself any time.
 *
 * Waits for the master and the community, then opens one browser tab: the master's /signin page (with the
 * master's token in the URL fragment, which browsers never send to a server) signs this browser in for the
 * community's Tools links, then goes on to the community. The first time, that is the community's setup page,
 * with a fresh setup code; afterwards, the community itself (you stay signed in there for 30 days).
 *
 *   pnpm open [--mode dev|prod] [--print] [--wait <seconds>]
 */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { platform } from 'node:os';
import { join } from 'node:path';
import type { Mode } from '@tp/contracts';
import { instanceRoot, openSecretStore, readServiceRecord, resolveMode } from '@tp/instance';

const argv = process.argv.slice(2);
const flag = (n: string) => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : undefined);
const mode: Mode = resolveMode({ TP_MODE: flag('mode') ?? process.env.TP_MODE ?? 'dev' });
const root = instanceRoot(mode, process.env);
const waitS = Number(flag('wait') ?? 0);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function answering(service: 'master' | 'community' | 'gateway'): Promise<number | undefined> {
  const rec = readServiceRecord(root, service);
  if (!rec) return undefined;
  const ok = await fetch(`http://127.0.0.1:${rec.port}/health`, { signal: AbortSignal.timeout(1500) }).then((r) => r.ok, () => false);
  return ok ? rec.port : undefined;
}

const until = Date.now() + waitS * 1000;
let master: number | undefined;
let community: number | undefined;
let gateway: number | undefined;
for (;;) {
  master = await answering('master');
  community = await answering('community');
  gateway = await answering('gateway');
  if ((master && community && gateway) || Date.now() >= until) break;
  await sleep(500);
}
if (!master) {
  console.error(`The ${mode.toUpperCase()} master is not running. Start the platform with: ${mode === 'dev' ? 'pnpm dev' : 'pnpm start'}`);
  process.exit(1);
}
const store = openSecretStore(mode, root, process.env);
const token = store.get('token.master');
if (!token) {
  console.error('The master has no token yet; it makes one on its first start.');
  process.exit(1);
}

// Where to go after signing in: the community (its setup page the first time), or the desk if it is not running.
let next = '';
if (community) {
  const ctoken = store.get('token.community');
  // Through the gateway (0.20.0, ADR-0027), where the tools are; the community's own listener without it.
  const file = gateway ? 'gateway-lan.json' : 'community-lan.json';
  const lan = JSON.parse(readFileSync(join(root, 'run', file), 'utf8')) as { port: number };
  const local = `http://127.0.0.1:${lan.port}/`;
  next = local;
  if (ctoken) {
    const api = (method: string, path: string) => fetch(`http://127.0.0.1:${community}${path}`, { method, headers: { authorization: `Bearer ${ctoken}`, 'content-type': 'application/json' }, signal: AbortSignal.timeout(3000) }).then((r) => r.json() as Promise<Record<string, unknown>>);
    const info = (await api('GET', '/v1/community')) as { owner: string | null; lan: { addresses: string[] } };
    if (!info.owner) {
      const r = (await api('POST', '/v1/community/setup')) as { code: string };
      next = `${local}setup?code=${encodeURIComponent(r.code)}`;
      console.log('First time: choose your name and passcode on the page that opens.');
    }
    console.log('Your family opens the community on the home Wi-Fi at:');
    for (const a of info.lan.addresses) console.log(`  ${a}`);
  }
} else console.log('The community is not running; opening the desk.');

const frag = new URLSearchParams({ t: token, ...(community ? { to: 'community', next } : { to: 'desk' }) });
const url = `http://127.0.0.1:${master}/signin#${frag.toString()}`;
if (argv.includes('--print')) console.log(url);
else {
  const p = platform();
  const [cmd, args] = p === 'darwin' ? ['open', [url]] : p === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  spawn(cmd, args as string[], { stdio: 'ignore', detached: true, windowsHide: true }).unref();
  console.log(`Opened the ${mode.toUpperCase()} platform in your browser, signed in.`);
}
