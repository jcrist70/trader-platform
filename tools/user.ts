/**
 * `pnpm user` — everyone's own services (0.20.0, ADR-0027), from the Mac.
 *
 *   pnpm user          each person's cell: running or not, where its folders are
 *   pnpm user --mode prod
 *
 * Starting and stopping happen by themselves (a cell starts when its person opens a tool and stops after 30
 * minutes unused); the owner can also restart or stop one on the community's Family page. Never prints a key or
 * a token.
 */
import { cellRoot, instanceRoot, openSecretStore, readServiceRecord, resolveMode } from '@tp/instance';

const argv = process.argv.slice(2);
const flag = (n: string) => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : undefined);
const mode = resolveMode({ TP_MODE: flag('mode') ?? 'dev' });
const root = instanceRoot(mode, { ...process.env, TP_USER: '' });
const rec = readServiceRecord(root, 'gateway');
if (!rec) {
  console.error(`The ${mode.toUpperCase()} gateway is not running. Start the platform with: ${mode === 'dev' ? 'pnpm dev' : 'pnpm start'}`);
  process.exit(1);
}
const token = openSecretStore(mode, root, process.env).get('token.gateway');
const r = await fetch(`http://127.0.0.1:${rec.port}/v1/cells`, { headers: { authorization: `Bearer ${token ?? ''}` }, signal: AbortSignal.timeout(5000) }).catch(() => undefined);
if (!r?.ok) {
  console.error('The gateway did not answer. Is the platform running (pnpm dev)?');
  process.exit(1);
}
const { cells } = (await r.json()) as { cells: { user: string | null; running: boolean; services: Record<string, { running: boolean; version?: string }>; lastUsed?: string }[] };
for (const c of cells) {
  const where = c.user ? cellRoot(root, c.user) : root;
  const svc = Object.entries(c.services).map(([k, v]) => `${k} ${v.running ? 'up' : 'down'}`).join(', ');
  console.log(`${c.user ?? 'owner'}  ${c.running ? 'running' : 'stopped'}  (${svc})${c.lastUsed ? `  last used ${c.lastUsed}` : ''}\n  ${where}`);
}
