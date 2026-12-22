/**
 * Smoke run for `pnpm rev` (ADR-0006): starts PROD and DEV side by side in a temporary TP_HOME,
 * captures what each service serves, streams heartbeats, restarts the DEV master under a live
 * subscriber, and writes everything it saw to the output folder. Exits 1 if any check fails.
 *
 *   node --import tsx tools/smoke.ts --out <dir>
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { platform } from 'node:os';
import { createClient } from '@tp/client';
import type { Mode, ServiceName, StreamEvent, StreamReset } from '@tp/contracts';
import { openSecretStore, osStoreName } from '@tp/instance';
import { REPO, spawnService, tempHome, tokenFor, waitFor, type Spawned } from '../tests/helpers.ts';

const outIdx = process.argv.indexOf('--out');
const out = outIdx > 0 ? process.argv[outIdx + 1]! : 'smoke-out';
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const version = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;

const checks: { name: string; ok: boolean; detail?: unknown }[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => checks.push({ name, ok, ...(detail === undefined ? {} : { detail }) });
const save = (file: string, data: unknown) =>
  writeFileSync(join(out, file), typeof data === 'string' ? data : JSON.stringify(data, null, 2) + '\n');

const home = tempHome();
const profiles = [
  { id: 'paper-1', broker: 'alpaca', account: 'paper', credentialRef: 'broker.paper-1' },
  { id: 'live-1', broker: 'alpaca', account: 'live', credentialRef: 'broker.live-1' },
];
const running: Spawned[] = [];
// On macOS and Windows the smoke run uses the real OS credential store, in namespaces of its own (ADR-0010),
// and removes everything it wrote at the end. Elsewhere (Linux CI) it uses the file store.
const backend: 'os' | 'file' = platform() === 'darwin' || platform() === 'win32' ? 'os' : 'file';
const storeName = backend === 'os' ? osStoreName() : 'file in the instance folder';
const env = { TP_HEARTBEAT_MS: '200', TP_SECRET_STORE: backend };
// Dummy keys for the import check; the leak check makes sure neither appears in any artifact.
const DUMMY = { keyId: `PKSMOKE${randomUUID().slice(0, 8).toUpperCase()}`, secret: `smoke-secret-${randomUUID()}` };
const ITEMS = ['token.master', 'token.order-engine', 'token.stats', 'broker.paper-1', 'data.alpaca'];

try {
  const svc: Record<string, Spawned> = {};
  for (const mode of ['prod', 'dev'] as Mode[]) {
    mkdirSync(join(home, mode, 'config'), { recursive: true });
    writeFileSync(join(home, mode, 'config', 'profiles.json'), JSON.stringify(profiles, null, 2));
    for (const s of ['master', 'order-engine', 'stats'] as ServiceName[]) {
      const sp = await spawnService(s, mode, home, env);
      running.push(sp);
      svc[`${mode}.${s}`] = sp;
    }
  }

  // Import keys into DEV the way an owner would, from a v01-style .env.
  const envFile = join(home, 'v01.env');
  writeFileSync(envFile, `ALPACA_KEY=${DUMMY.keyId}\nALPACA_SECRET=${DUMMY.secret}\nALPACA_DATA_FEED=sip\n`);
  const imp = spawnSync(process.execPath, ['--import', 'tsx', 'tools/secrets.ts', 'import', envFile, '--mode', 'dev', '--broker', 'paper-1', '--data', 'alpaca'], {
    cwd: REPO,
    encoding: 'utf8',
    env: { ...process.env, TP_HOME: home, TP_SECRET_STORE: backend },
  });
  save('dev.secrets-import.txt', imp.stdout + imp.stderr);
  check(`pnpm secrets imports keys into ${storeName}`, imp.status === 0 && /stored {2}broker\.paper-1/.test(imp.stdout), imp.status);

  // What each service serves.
  for (const [key, s] of Object.entries(svc)) {
    const [mode, service] = key.split('.') as [Mode, ServiceName];
    const token = tokenFor(s.root, mode, service, backend);
    const c = createClient({ baseUrl: s.base, token });
    const health = await c.health();
    save(`${mode}.${service}.health.json`, health);
    check(`${mode} ${service} is healthy and reports version ${version}`, health.ok && health.version === version && health.mode === mode, {
      version: health.version,
      mode: health.mode,
    });
    const info = await c.instance();
    save(`${mode}.${service}.instance.json`, info);
    check(`${mode} ${service} keeps its credentials in ${storeName}`, info.credentials.backend === backend && info.credentials.store === storeName, info.credentials);
    if (backend === 'os') {
      check(`${mode} ${service} wrote no credential file`, !existsSync(join(s.root, 'secrets', 'store.json')));
    }
    if (service === 'master') {
      const view = await c.get<{ services: { service: string; running: boolean }[] }>('/v1/services');
      save(`${mode}.master.services.json`, view);
      check(`${mode} master sees all three of its services running`, view.services.length === 3 && view.services.every((x) => x.running), view.services);
      const html = await (await fetch(`${s.base}/`)).text();
      save(`${mode}.status.html`, html);
      check(`${mode} status page names all three services`, html.includes('master') && html.includes('order-engine') && html.includes('stats'));
    } else if (service === 'stats') {
      const st = await c.get<{ python: { ok: boolean; path?: string; version?: string; message?: string }; source: { commit: string } }>('/v1/stats');
      save(`${mode}.stats.status.json`, st);
      // Whether a Python is installed is the machine's business; the service must start and say which.
      check(`${mode} stats service reports trendstat ${st.source.commit} and its Python (${st.python.ok ? `${st.python.version} at ${st.python.path}` : st.python.message})`, st.source.commit.length > 0);
    } else {
      const status = await c.get<{ profiles: { id: string; accepted: boolean; reason?: string }[] }>('/v1/status');
      save(`${mode}.order-engine.status.json`, status);
      const live = status.profiles.find((p) => p.id === 'live-1');
      check(
        mode === 'prod' ? 'prod order engine accepts the live profile' : 'dev order engine refuses the live profile',
        mode === 'prod' ? live?.accepted === true : live?.accepted === false,
        live,
      );
      if (mode === 'dev') {
        const keys = Object.fromEntries(status.profiles.map((p) => [p.id, (p as { keys?: string }).keys]));
        check('dev order engine sees the imported keys for paper-1 and none for live-1', keys['paper-1'] === 'present' && keys['live-1'] === 'missing', keys);
      }
    }
  }

  // Isolation between PROD and DEV.
  const ports = Object.fromEntries(Object.entries(svc).map(([k, s]) => [k, s.port]));
  check('six services on six ports', new Set(Object.values(ports)).size === 6, ports);
  const devTok = tokenFor(svc['dev.master']!.root, 'dev', 'master', backend);
  const crossStatus = (await fetch(`${svc['prod.master']!.base}/v1/instance`, { headers: { authorization: `Bearer ${devTok}` } })).status;
  const noTokStatus = (await fetch(`${svc['prod.master']!.base}/v1/instance`)).status;
  save('auth.json', { devTokenOnProdMaster: crossStatus, noTokenOnProdMaster: noTokStatus });
  check('a DEV token cannot open PROD', crossStatus === 401, crossStatus);
  check('no token, no /v1', noTokStatus === 401, noTokStatus);

  // Streams across a restart: a subscriber on the DEV master keeps going while the master restarts.
  let master = svc['dev.master']!;
  const port = master.port;
  const c = createClient({ baseUrl: master.base, token: devTok });
  const log: (StreamEvent | StreamReset | { kind: 'note'; at: string; note: string })[] = [];
  const note = (n: string) => log.push({ kind: 'note', at: new Date().toISOString(), note: n });
  const sub = c.subscribe('health', { onEvent: (e) => log.push(e), onReset: (r) => log.push(r) }, { backoffMs: 50 });
  await waitFor(() => (log.filter((m) => m.kind === 'event').length >= 5 ? true : undefined));
  const bootBefore = master.bootId;
  note(`restarting dev master (boot ${bootBefore})`);
  await master.stop();
  running.splice(running.indexOf(master), 1);
  master = await spawnService('master', 'dev', home, { ...env, TP_PORT_MASTER: String(port) });
  running.push(master);
  note(`dev master is back (boot ${master.bootId})`);
  const bootAfter = master.bootId;
  await waitFor(() => (log.filter((m) => m.kind === 'event' && m.bootId === bootAfter).length >= 3 ? true : undefined), 10000);
  sub.close();
  save('dev.master.stream.jsonl', log.map((m) => JSON.stringify(m)).join('\n') + '\n');
  const before = log.filter((m): m is StreamEvent => m.kind === 'event' && m.bootId === bootBefore);
  const after = log.filter((m): m is StreamEvent => m.kind === 'event' && m.bootId === bootAfter);
  const reset = log.find((m): m is StreamReset => m.kind === 'reset');
  const inOrder = (xs: StreamEvent[]) => xs.every((e, i) => i === 0 || e.seq === xs[i - 1]!.seq + 1);
  check('heartbeats arrive in sequence before the restart', before.length >= 5 && inOrder(before), before.map((e) => e.seq));
  check('the subscriber is told about the new boot', reset?.reason === 'new-boot' && reset.bootId === bootAfter, reset);
  check('heartbeats continue in sequence from the new boot without the caller doing anything', after.length >= 3 && inOrder(after), after.map((e) => e.seq));
  const prodUntouched = await createClient({ baseUrl: svc['prod.master']!.base, token: '' }).health();
  check('PROD kept running while DEV restarted', prodUntouched.bootId === svc['prod.master']!.bootId, prodUntouched.bootId);
  // Proofs are committed, so nothing written here may contain a credential.
  const tokens = (['prod', 'dev'] as Mode[]).flatMap((m) => (['master', 'order-engine', 'stats'] as ServiceName[]).map((sv) => tokenFor(join(home, m), m, sv, backend)));
  const secrets = [...tokens, DUMMY.keyId, DUMMY.secret];
  const leaked = readdirSync(out).filter((f) => secrets.some((t) => readFileSync(join(out, f), 'utf8').includes(t)));
  check('no artifact contains a token or a key', leaked.length === 0, leaked);
} catch (err) {
  check('smoke run completed', false, (err as Error).stack ?? String(err));
} finally {
  for (const s of running) await s.stop();
  // Remove everything this run put in the credential store.
  const left: string[] = [];
  for (const m of ['prod', 'dev'] as Mode[]) {
    const store = openSecretStore(m, join(home, m), { TP_SECRET_STORE: backend });
    for (const item of ITEMS) {
      store.delete(item);
      if (store.get(item) !== undefined) left.push(`${store.namespace}/${item}`);
    }
  }
  check(`the smoke run left nothing in ${storeName}`, left.length === 0, left);
  rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

const ok = checks.every((c) => c.ok);
save('checks.json', { ok, version, credentialStore: storeName, checks });
for (const c of checks) console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.name}`);
process.exit(ok ? 0 : 1);
