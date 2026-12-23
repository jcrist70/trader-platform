/**
 * Stats service (0.9.0, ADR-0008): trendstat's harness as a platform service. The synthetic proof runs
 * through the service: trendstat must find the planted signal and reject the shuffled null, in its own
 * words. The proof takes about two minutes, so it runs as its own rev step (TP_STATS_PROOF=1, which also
 * saves the result to TP_STATS_PROOF_OUT), not in the 30-second test pass. Skipped, with the reason, where
 * this machine has no Python with numpy, pandas, and scikit-learn.
 */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createClient } from '@tp/client';
import type { StatsEvent, StatsJob, StatsStatus, StreamEvent } from '@tp/contracts';
import { MemoryKeyring, OsSecretStore, scopedStore } from '@tp/instance';
import { readTrain, refuse } from '../services/stats/src/jobs.ts';
import { findPython } from '../services/stats/src/python.ts';
import { spawnService, tempHome, tokenFor } from './helpers.ts';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const py = findPython(REPO, tempHome());

test('the stats service can read only its own token: no market-data or trading keys', () => {
  const store = new OsSecretStore('trader-platform.test', new MemoryKeyring());
  store.set('data.alpaca', 'x');
  store.set('broker.paper-1', 'y');
  const stats = scopedStore(store, 'stats');
  assert.throws(() => stats.get('data.alpaca'), /may not use credential/);
  assert.throws(() => stats.get('broker.paper-1'), /may not use credential/);
  stats.set('token.stats', 't');
  assert.equal(stats.get('token.stats'), 't');
});

test('trendstat modules that fetch data themselves are refused; its verdicts are read in its own words', () => {
  assert.match(refuse({ kind: 'module', module: 'qflow.pull' })!, /comes from the store/);
  assert.match(refuse({ kind: 'module', module: 'qflow.diagnose' })!, /comes from the store/);
  assert.match(refuse({ kind: 'module', module: 'qflow.intrabar', args: ['pull'] })!, /comes from the store/);
  assert.equal(refuse({ kind: 'module', module: 'qflow.train', args: ['--shuffle'] }), undefined);
  const out = `  EXCESS EV: +9.4 bps   median +9.8   folds positive 5/5   sd 1.0   mean AUC 0.729\n  -> survives walk-forward with real discrimination. Next: --shuffle (must go flat), then --cross-symbol.`;
  assert.deepEqual(readTrain(out), { excessBps: 9.4, foldsPositive: '5/5', auc: 0.729, verdict: 'survives walk-forward with real discrimination. Next: --shuffle (must go flat), then --cross-symbol.', passed: false });
});

test('the stats service runs trendstat’s synthetic proof: planted signal found, shuffled null rejected', { skip: !process.env.TP_STATS_PROOF ? 'runs as the rev\'s stats step (TP_STATS_PROOF=1)' : py.ok ? false : `no usable Python here: ${py.message}`, timeout: 600_000 }, async () => {
  const home = tempHome();
  const svc = await spawnService('stats', 'test', home);
  const token = tokenFor(svc.root, 'test', 'stats');
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`${svc.base}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  };
  const events: StatsEvent[] = [];
  const sub = createClient({ baseUrl: svc.base, token }).subscribe('stats', { onEvent: (e: StreamEvent) => events.push(e.data as StatsEvent) });
  try {
    const st = (await call('GET', '/v1/stats')).body as unknown as StatsStatus;
    assert.equal(st.python.ok, true);
    assert.deepEqual(st.source, { repo: 'trendstat', commit: 'f4425f0' });

    assert.equal((await call('POST', '/v1/stats/jobs', { kind: 'module', module: 'qflow.pull' })).status, 403);
    assert.equal((await call('POST', '/v1/stats/jobs', { kind: 'module', module: 'os.system' })).status, 400, 'only qflow modules');

    const started = await call('POST', '/v1/stats/jobs', { kind: 'smoke' });
    assert.equal(started.status, 201);
    const id = (started.body as unknown as StatsJob).id;
    let job: StatsJob | undefined;
    const end = Date.now() + 540_000;
    while (Date.now() < end) {
      job = (await call('GET', `/v1/stats/jobs?id=${id}`)).body as unknown as StatsJob;
      if (job.state === 'done' || job.state === 'failed') break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    if (process.env.TP_STATS_PROOF_OUT) writeFileSync(process.env.TP_STATS_PROOF_OUT, JSON.stringify({ python: st.python, source: st.source, job }, null, 2) + '\n');
    assert.equal(job!.state, 'done', `${job!.error ?? ''}\n${job!.tail.join('\n')}`);
    assert.equal(job!.smoke!.passed, true);
    assert.match(job!.smoke!.signal.verdict!, /^survives walk-forward/);
    assert.ok(job!.smoke!.signal.excessBps! > 0);
    assert.match(job!.smoke!.null.verdict!, /^NOT AN EDGE/);
    assert.ok(events.some((e) => e.type === 'job' && e.job.id === id && e.job.step === 'null'), 'progress streams on the stats channel');
  } finally {
    sub.close();
    await svc.stop();
  }
});

/** A recorded day on the IEX feed: a trade and a quote every 2 s from `from` to `to` ET, with its coverage segment. */
function writeTape(home: string, day: string, from: string, to: string, seg: [string, string | undefined]): void {
  const et = (hhmm: string) => {
    const [h, m] = hhmm.split(':').map(Number);
    return Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)), h! + 5, m!); // December: ET = UTC-5
  };
  const dir = join(home, 'store', 'tapes', 'iex', day, 'RGTI');
  mkdirSync(dir, { recursive: true });
  const T: string[] = [];
  const Q: string[] = [];
  let px = 12.5;
  for (let t = et(from), i = 0; t < et(to); t += 2000, i++) {
    px = Math.round((px + [-0.01, 0, 0.01][i % 3]!) * 100) / 100;
    const ts = new Date(t).toISOString().replace('Z', '123456Z');
    const rx = new Date(t + 5).toISOString();
    Q.push(JSON.stringify({ rx, type: 'quote', symbol: 'RGTI', bid: px - 0.01, bidSize: 3, ask: px + 0.01, askSize: 4, ts }));
    T.push(JSON.stringify({ rx, type: 'trade', symbol: 'RGTI', price: [px - 0.01, px + 0.01, px][i % 3], size: 100, ts, exchange: 'V' }));
  }
  writeFileSync(join(dir, 'trades.jsonl'), T.join('\n') + '\n');
  writeFileSync(join(dir, 'quotes.jsonl'), Q.join('\n') + '\n');
  const segLine = (event: string, hhmm: string) => JSON.stringify({ event, ts: new Date(et(hhmm)).toISOString(), mode: 'test', note: 'test' });
  writeFileSync(join(home, 'store', 'tapes', 'iex', day, 'segments.jsonl'), [segLine('start', seg[0]), ...(seg[1] ? [segLine('stop', seg[1])] : [])].join('\n') + '\n');
}

test('the stats service builds trendstat’s bars from the platform’s recordings, and trendstat reads them', { skip: py.ok ? false : `no usable Python here: ${py.message}`, timeout: 120_000 }, async () => {
  const home = tempHome();
  writeTape(home, '2026-12-17', '09:30', '16:00', ['09:25', '16:05']);
  writeTape(home, '2026-12-18', '12:00', '16:00', ['12:00', undefined]);
  const svc = await spawnService('stats', 'test', home);
  const token = tokenFor(svc.root, 'test', 'stats');
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`${svc.base}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  };
  const finish = async (id: string) => {
    const end = Date.now() + 100_000;
    for (;;) {
      const job = (await call('GET', `/v1/stats/jobs?id=${id}`)).body as unknown as StatsJob;
      if (job.state === 'done' || job.state === 'failed' || Date.now() > end) return job;
      await new Promise((r) => setTimeout(r, 300));
    }
  };
  try {
    assert.equal(((await call('GET', '/v1/stats')).body as unknown as StatsStatus).store, join(home, 'store'));
    assert.equal((await call('POST', '/v1/stats/jobs', { kind: 'tapes' })).status, 400, 'tapes needs a feed');

    const job = await finish(((await call('POST', '/v1/stats/jobs', { kind: 'tapes', feed: 'iex' })).body as unknown as StatsJob).id);
    assert.equal(job.state, 'done', job.tail.join('\n'));
    const result = job.result as { built: { day: string; bars: number; complete: boolean }[]; skipped: { day: string; reason: string }[] };
    assert.deepEqual(result.built.map((b) => [b.day, b.bars, b.complete]), [['2026-12-17', 390, true]], 'one bar a minute over the regular session');
    assert.equal(result.skipped.length, 1);
    assert.match(result.skipped[0]!.reason, /s of the regular session not recorded, more than 120 s/);

    const bars = (await call('GET', '/v1/stats/bars')).body as { feeds: Record<string, Record<string, { day: string; bars: number; complete: boolean; coverage: string; gapSeconds: number; fromStore: boolean }[]>> };
    assert.deepEqual(bars.feeds.iex!.RGTI, [{ day: '2026-12-17', bars: 390, complete: true, coverage: '09:25:00–16:05:00', gapSeconds: 0, fromStore: true }]);
    assert.deepEqual(bars.feeds.sip, {}, 'IEX and SIP stay apart');

    // A second run builds nothing new; the partial day comes in only when asked.
    const again = await finish(((await call('POST', '/v1/stats/jobs', { kind: 'tapes', feed: 'iex', partial: true })).body as unknown as StatsJob).id);
    assert.deepEqual((again.result as typeof result).built.map((b) => [b.day, b.complete]), [['2026-12-18', false]]);

    // trendstat's own build reads the bars as if it had pulled them.
    const built = await finish(((await call('POST', '/v1/stats/jobs', { kind: 'module', module: 'qflow.build', feed: 'iex', args: ['--symbols', 'RGTI'] })).body as unknown as StatsJob).id);
    assert.equal(built.state, 'done', built.tail.join('\n'));
    assert.ok(built.tail.some((l) => /RGTI/.test(l)), built.tail.join('\n'));

    // tradeStat's Studies (0.17.0). The day as trendstat sees it: its indicators, walks and bounces, as a result.
    const marks = await finish(((await call('POST', '/v1/stats/jobs', { kind: 'module', module: 'tpstats.marks', feed: 'iex', args: ['--symbol', 'RGTI', '--day', '2026-12-17'] })).body as unknown as StatsJob).id);
    assert.equal(marks.state, 'done', marks.tail.join('\n'));
    const md = (marks.result as { days: { day: string; bars: { t: string; ema9: number | null }[]; walks: unknown[]; lines: string[] }[] }).days;
    assert.deepEqual([md.length, md[0]!.day, md[0]!.bars.length, md[0]!.bars[0]!.t], [1, '2026-12-17', 390, '2026-12-17T14:30:00Z'], 'one day, labelled by the minute’s start like the platform’s candles');
    assert.ok(md[0]!.lines.includes('ema9') && md[0]!.lines.includes('vwap') && Array.isArray(md[0]!.walks));
    assert.ok(!marks.tail.some((l) => l.startsWith('RESULT ')), 'the result line is kept out of the output tail');
    const out = await fetch(`${svc.base}/v1/stats/output?id=${marks.id}`, { headers: { authorization: `Bearer ${token}` } });
    assert.match(await out.text(), /RGTI 2026-12-17: 390 bars/);
    // Walk-forward on one made-up day: trendstat cannot test it, and the result never says it passed (even when the run fails).
    const train = await finish(((await call('POST', '/v1/stats/jobs', { kind: 'module', module: 'qflow.train', feed: 'iex' })).body as unknown as StatsJob).id);
    assert.equal((train.result as { train: { passed: boolean } }).train.passed, false, train.tail.join('\n'));
    assert.equal((await call('POST', '/v1/stats/jobs', { kind: 'module', module: 'tpstats.tapes', feed: 'iex' })).status, 403, 'only tpstats.marks runs as a module');
    // Every module with its options, read from the source; trendstat's documents.
    const mods = (await call('GET', '/v1/stats/modules')).body as { modules: { module: string; runnable: boolean; options: { names: string[]; default?: unknown }[]; refused?: string }[] };
    const walks = mods.modules.find((m) => m.module === 'qflow.walks')!;
    assert.ok(walks.runnable && walks.options.some((o) => o.names.includes('--min-len') && o.default === 5));
    assert.ok(mods.modules.find((m) => m.module === 'qflow.pull')!.refused);
    const docs = (await call('GET', '/v1/stats/docs')).body as { docs: { name: string; title: string }[] };
    assert.ok(docs.docs.some((d) => d.name === 'trendstat-FINDINGS.md'));
    const reports = (await call('GET', '/v1/stats/reports')).body as { files: unknown[] };
    assert.ok(Array.isArray(reports.files));
    assert.equal((await fetch(`${svc.base}/v1/stats/report?path=../jobs`, { headers: { authorization: `Bearer ${token}` } })).status, 400, 'only files inside the reports folder');
  } finally {
    await svc.stop();
  }
});
