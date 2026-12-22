/**
 * `pnpm stats` — drive the running stats service from a terminal (0.9.1).
 *
 *   pnpm stats                          what the service runs on: Python, trendstat commit, store, bars
 *   pnpm stats bars                     trendstat bar files per feed and symbol, with session coverage
 *   pnpm stats build iex [--partial] [--force] [--days D ...] [--symbols S ...]
 *                                       build trendstat bars from the platform's recordings
 *   pnpm stats build --golden <id>      build them from a golden tape (pnpm tapes freeze)
 *   pnpm stats smoke                    trendstat's synthetic proof (about two minutes)
 *   pnpm stats run qflow.<module> [--feed iex|sip | --golden <id>] [args ...]
 *                                       any trendstat module on one feed's bars
 *   pnpm stats jobs                     recent runs
 *   add --mode prod to use the PROD instance (default DEV)
 *
 * Runs wait for the job and print its output as it streams. The token is read from the instance's
 * credential store and never printed.
 */
import type { Mode, StatsJob } from '@tp/contracts';
import { instanceRoot, openSecretStore, readServiceRecord, resolveMode } from '@tp/instance';

const argv = process.argv.slice(2);
const take = (flag: string): string | undefined => {
  const i = argv.indexOf(flag);
  if (i < 0) return undefined;
  const v = argv[i + 1];
  argv.splice(i, 2);
  return v;
};
const has = (flag: string): boolean => {
  const i = argv.indexOf(flag);
  if (i < 0) return false;
  argv.splice(i, 1);
  return true;
};
/** Values after a flag up to the next flag. */
const list = (flag: string): string[] | undefined => {
  const i = argv.indexOf(flag);
  if (i < 0) return undefined;
  let j = i + 1;
  while (j < argv.length && !argv[j]!.startsWith('--')) j++;
  const vals = argv.slice(i + 1, j);
  argv.splice(i, j - i);
  return vals;
};

const mode: Mode = resolveMode({ TP_MODE: take('--mode') ?? 'dev' });
const root = instanceRoot(mode, process.env);
const rec = readServiceRecord(root, 'stats');
const fail = (msg: string): never => {
  console.error(msg);
  process.exit(1);
};
if (!rec) fail(`The ${mode.toUpperCase()} stats service is not running. Start it with: ${mode === 'dev' ? 'pnpm dev' : 'pnpm start:stats'}`);
const token = openSecretStore(mode, root, process.env).get('token.stats') ?? fail('The stats service has no token yet; it makes one on its first start.');
const base = `http://127.0.0.1:${rec!.port}`;
const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
  const r = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }).catch(() =>
    fail(`Nothing answers on port ${rec!.port}. Start the stats service with: ${mode === 'dev' ? 'pnpm dev' : 'pnpm start:stats'}`),
  );
  const out = (await r.json()) as T & { detail?: string };
  if (!r.ok) fail(`${r.status}: ${out.detail ?? JSON.stringify(out)}`);
  return out;
};

/** Lines of `next` that come after what `prev` already showed (the service keeps the last lines only). */
export function newLines(prev: string[], next: string[]): string[] {
  for (let k = Math.min(prev.length, next.length); k > 0; k--) {
    let same = true;
    for (let i = 0; i < k; i++) if (prev[prev.length - k + i] !== next[i]) { same = false; break; }
    if (same) return next.slice(k);
  }
  return next;
}

async function follow(job: StatsJob): Promise<StatsJob> {
  let prev: string[] = [];
  let step = '';
  for (;;) {
    const cur = await call<StatsJob>('GET', `/v1/stats/jobs?id=${job.id}`);
    if (cur.step && cur.step !== step) {
      step = cur.step;
      console.log(`--- ${step}`);
    }
    for (const l of newLines(prev, cur.tail)) console.log(l);
    prev = cur.tail;
    if (cur.state === 'done' || cur.state === 'failed') {
      if (cur.state === 'failed') console.log(`FAILED: ${cur.error ?? ''}`);
      return cur;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
}

const cmd = argv.shift() ?? 'status';
if (cmd === 'status') {
  const st = await call<{ python: { ok: boolean; path?: string; version?: string; message?: string; packages: Record<string, string>; tried: string[] }; source: { commit: string }; store: string; dataDir: string; jobs: { running: number; queued: number } }>('GET', '/v1/stats?refresh=1');
  console.log(`stats service (${mode.toUpperCase()}) on port ${rec!.port}`);
  console.log(`  trendstat   ${st.source.commit}`);
  console.log(`  python      ${st.python.ok ? `${st.python.version} at ${st.python.path}` : `NOT READY${st.python.path ? ` (${st.python.version} at ${st.python.path})` : ''}: ${st.python.message}`}`);
  if (!st.python.ok) console.log(`  tried       ${st.python.tried.join(', ')}`);
  console.log(`  packages    ${Object.entries(st.python.packages).map(([k, v]) => `${k} ${v}`).join(', ') || '—'}`);
  console.log(`  store       ${st.store}`);
  console.log(`  data        ${st.dataDir}`);
  console.log(`  jobs        ${st.jobs.running} running, ${st.jobs.queued} queued`);
} else if (cmd === 'bars') {
  const b = await call<{ feeds: Record<string, Record<string, { day: string; bars?: number; complete?: boolean; coverage?: string; gapSeconds?: number }[]>> }>('GET', '/v1/stats/bars');
  let any = false;
  for (const [feed, syms] of Object.entries(b.feeds)) {
    for (const [sym, days] of Object.entries(syms)) {
      any = true;
      for (const d of days) console.log(`${feed.startsWith('golden:') ? feed : feed.toUpperCase()}  ${sym.padEnd(6)} ${d.day}  ${String(d.bars ?? '?').padStart(4)} bars  ${d.complete ? 'whole session' : 'PARTIAL'}${d.gapSeconds ? `, ${Math.round(d.gapSeconds)} s unrecorded` : ''}`);
    }
  }
  if (!any) console.log('No trendstat bars yet. Build them from your recordings with: pnpm stats build iex');
} else if (cmd === 'build') {
  const golden = take('--golden');
  const feed = golden ? undefined : argv.shift();
  if (!golden && feed !== 'iex' && feed !== 'sip') fail('usage: pnpm stats build iex|sip [--partial] [--force] [--days D ...] [--symbols S ...]\n       pnpm stats build --golden <id> [--partial] [--force]');
  const days = list('--days');
  const symbols = list('--symbols');
  const job = await call<StatsJob>('POST', '/v1/stats/jobs', { kind: 'tapes', ...(golden ? { golden } : { feed }), partial: has('--partial'), force: has('--force'), ...(days ? { days } : {}), ...(symbols ? { symbols } : {}) });
  const done = await follow(job);
  const r = done.result as { built?: unknown[]; skipped?: { day?: string; symbol?: string; reason: string }[] } | undefined;
  for (const s of r?.skipped ?? []) if (!/already built/.test(s.reason)) console.log(`  skipped ${s.symbol ?? ''} ${s.day ?? ''}: ${s.reason}`);
  process.exit(done.state === 'done' ? 0 : 1);
} else if (cmd === 'smoke') {
  const done = await follow(await call<StatsJob>('POST', '/v1/stats/jobs', { kind: 'smoke' }));
  if (done.smoke) {
    console.log(`\nplanted signal: ${done.smoke.signal.excessBps} bps, ${done.smoke.signal.verdict}`);
    console.log(`shuffled null:  ${done.smoke.null.excessBps} bps, ${done.smoke.null.verdict}`);
    console.log(done.smoke.passed ? 'PASS' : 'FAIL');
  }
  process.exit(done.state === 'done' ? 0 : 1);
} else if (cmd === 'run') {
  const module = argv.shift();
  if (!module) fail('usage: pnpm stats run qflow.<module> [--feed iex|sip] [args ...]');
  const feed = take('--feed');
  const golden = take('--golden');
  const done = await follow(await call<StatsJob>('POST', '/v1/stats/jobs', { kind: 'module', module, args: argv, ...(feed ? { feed } : {}), ...(golden ? { golden } : {}) }));
  process.exit(done.state === 'done' ? 0 : 1);
} else if (cmd === 'jobs') {
  const { jobs } = await call<{ jobs: StatsJob[] }>('GET', '/v1/stats/jobs');
  for (const j of jobs.slice(0, 20)) console.log(`${j.id}  ${j.state.padEnd(7)} ${j.kind}${j.module ? ` ${j.module}` : ''}${j.feed ? ` (${j.feed})` : ''}${j.error ? `  ${j.error}` : ''}`);
  if (!jobs.length) console.log('No runs yet.');
} else {
  fail('usage: pnpm stats [status|bars|build iex|sip|smoke|run qflow.<module>|jobs] [--mode dev|prod]');
}
