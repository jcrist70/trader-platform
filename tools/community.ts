/**
 * `pnpm community` — the owner's way into the community (0.18.0, ADR-0026). Needs the community service
 * running (pnpm dev starts it).
 *
 *   pnpm community                 first time: a setup code and the setup page; later: opens the community
 *   pnpm community reset           a code to set a new owner passcode
 *   pnpm community invite <name>   an invitation link to send (also in the app, under Family)
 *   pnpm community --print         print, do not open the browser
 *
 * The addresses printed are the ones the family uses on the home Wi-Fi. Never prints a passcode or a token.
 */
import { spawn } from 'node:child_process';
import { platform } from 'node:os';
import { instanceRoot, openSecretStore, readServiceRecord, resolveMode } from '@tp/instance';

const argv = process.argv.slice(2);
const flag = (n: string) => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : undefined);
const positional = argv.filter((a, i) => !a.startsWith('--') && !argv[i - 1]?.startsWith('--mode'));
const [command, arg] = positional;
const mode = resolveMode({ TP_MODE: flag('mode') ?? 'dev' });
const root = instanceRoot(mode, process.env);
const rec = readServiceRecord(root, 'community');
const fail = (m: string): never => {
  console.error(m);
  process.exit(1);
};
if (!rec) fail(`The ${mode.toUpperCase()} community service is not running. Start it with: ${mode === 'dev' ? 'pnpm dev' : 'pnpm start:community'}`);
const token = openSecretStore(mode, root, process.env).get('token.community') ?? fail('The community service has no token yet; start it once, then run this again.');
const api = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
  const r = await fetch(`http://127.0.0.1:${rec!.port}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(5000) }).catch(() => undefined);
  if (!r) fail(`Nothing answers on the community service's port ${rec!.port}. Start it with: pnpm dev`);
  const j = (await r!.json()) as T & { error?: string; detail?: string };
  if (!r!.ok) fail(j.detail ?? j.error ?? `${r!.status}`);
  return j;
};
const open = (url: string) => {
  if (argv.includes('--print')) return;
  const p = platform();
  const [cmd, args] = p === 'darwin' ? ['open', [url]] : p === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  spawn(cmd, args as string[], { stdio: 'ignore', detached: true, windowsHide: true }).unref();
};

const info = await api<{ lan: { port: number; addresses: string[]; local: string }; owner: string | null; members: number; online: number }>('GET', '/v1/community');
const where = () => {
  console.log('On your home Wi-Fi, the community is at:');
  for (const a of info.lan.addresses) console.log(`  ${a}`);
  if (!info.lan.addresses.length) console.log('  (this computer has no network address right now: connect it to your Wi-Fi)');
  console.log(`On this computer: ${info.lan.local}`);
};

if (command === 'invite') {
  if (!info.owner) fail('Set up the owner first: pnpm community');
  const r = await api<{ invite: { code: string; expiresAt: string }; links: string[] }>('POST', '/v1/community/invites', arg ? { forName: arg } : {});
  console.log(`Invitation${arg ? ` for ${arg}` : ''}: code ${r.invite.code}, works once, expires ${new Date(r.invite.expiresAt).toLocaleString()}.`);
  console.log('Send them one of these links (they open it on your home Wi-Fi):');
  for (const l of r.links) console.log(`  ${l}`);
} else if (!info.owner || command === 'reset') {
  const r = await api<{ code: string; owner: string | null; url: string }>('POST', '/v1/community/setup');
  console.log(r.owner ? `Code to set a new passcode for ${r.owner}: ${r.code} (valid 15 minutes, once).` : `Setup code: ${r.code} (valid 15 minutes, once). Choose your name and passcode on the page that opens.`);
  where();
  open(r.url);
} else {
  console.log(`Community: owner ${info.owner}, ${info.members} member${info.members === 1 ? '' : 's'}, ${info.online} online.`);
  where();
  // Through the master's sign-in when it runs, so the Tools links work too (0.18.9).
  if (argv.includes('--print')) console.log(info.lan.local);
  else spawn(process.execPath, ['--import', 'tsx', 'tools/open.ts', '--mode', mode], { stdio: 'inherit' });
}
