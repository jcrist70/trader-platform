/**
 * Smoke run for `pnpm rev` (ADR-0006): starts PROD and DEV side by side in a temporary TP_HOME,
 * captures what each service serves, streams heartbeats, restarts the DEV master under a live
 * subscriber, and writes everything it saw to the output folder. Exits 1 if any check fails.
 *
 *   node --import tsx tools/smoke.ts --out <dir>
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createClient } from '@tp/client';
import type { Mode, ServiceName, StreamEvent, StreamReset } from '@tp/contracts';
import { spawnService, tempHome, tokenFor, waitFor, type Spawned } from '../tests/helpers.ts';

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
  { id: 'paper-1', broker: 'alpaca', account: 'paper', keychainRef: 'trader-platform.<mode>/alpaca.paper-1' },
  { id: 'live-1', broker: 'alpaca', account: 'live', keychainRef: 'trader-platform.<mode>/alpaca.live-1' },
];
const running: Spawned[] = [];
const env = { TP_HEARTBEAT_MS: '200' };

try {
  const svc: Record<string, Spawned> = {};
  for (const mode of ['prod', 'dev'] as Mode[]) {
    mkdirSync(join(home, mode, 'config'), { recursive: true });
    writeFileSync(join(home, mode, 'config', 'profiles.json'), JSON.stringify(profiles, null, 2));
    for (const s of ['master', 'order-engine'] as ServiceName[]) {
      const sp = await spawnService(s, mode, home, env);
      running.push(sp);
      svc[`${mode}.${s}`] = sp;
    }
  }

  // What each service serves.
  for (const [key, s] of Object.entries(svc)) {
    const [mode, service] = key.split('.') as [Mode, ServiceName];
    const token = tokenFor(s.root, mode, service);
    const c = createClient({ baseUrl: s.base, token });
    const health = await c.health();
    save(`${mode}.${service}.health.json`, health);
    check(`${mode} ${service} is healthy and reports version ${version}`, health.ok && health.version === version && health.mode === mode, {
      version: health.version,
      mode: health.mode,
    });
    save(`${mode}.${service}.instance.json`, await c.instance());
    if (service === 'master') {
      const view = await c.get<{ services: { service: string; running: boolean }[] }>('/v1/services');
      save(`${mode}.master.services.json`, view);
      check(`${mode} master sees both of its services running`, view.services.every((x) => x.running), view.services);
      const html = await (await fetch(`${s.base}/`)).text();
      save(`${mode}.status.html`, html);
      check(`${mode} status page names both services`, html.includes('master') && html.includes('order-engine'));
    } else {
      const status = await c.get<{ profiles: { id: string; accepted: boolean; reason?: string }[] }>('/v1/status');
      save(`${mode}.order-engine.status.json`, status);
      const live = status.profiles.find((p) => p.id === 'live-1');
      check(
        mode === 'prod' ? 'prod order engine accepts the live profile' : 'dev order engine refuses the live profile',
        mode === 'prod' ? live?.accepted === true : live?.accepted === false,
        live,
      );
    }
  }

  // Isolation between PROD and DEV.
  const ports = Object.fromEntries(Object.entries(svc).map(([k, s]) => [k, s.port]));
  check('four services on four ports', new Set(Object.values(ports)).size === 4, ports);
  const devTok = tokenFor(svc['dev.master']!.root, 'dev', 'master');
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
  const tokens = (['prod', 'dev'] as Mode[]).flatMap((m) => (['master', 'order-engine'] as ServiceName[]).map((sv) => tokenFor(join(home, m), m, sv)));
  const leaked = readdirSync(out).filter((f) => tokens.some((t) => readFileSync(join(out, f), 'utf8').includes(t)));
  check('no artifact contains a service token', leaked.length === 0, leaked);
} catch (err) {
  check('smoke run completed', false, (err as Error).stack ?? String(err));
} finally {
  for (const s of running) await s.stop();
  rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

const ok = checks.every((c) => c.ok);
save('checks.json', { ok, version, checks });
for (const c of checks) console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.name}`);
process.exit(ok ? 0 : 1);
