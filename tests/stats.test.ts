/**
 * Stats service (0.9.0, ADR-0008): trendstat's harness as a platform service. The synthetic proof runs
 * through the service: trendstat must find the planted signal and reject the shuffled null, in its own
 * words. The proof takes about two minutes, so it runs as its own rev step (TP_STATS_PROOF=1, which also
 * saves the result to TP_STATS_PROOF_OUT), not in the 30-second test pass. Skipped, with the reason, where
 * this machine has no Python with numpy, pandas, and scikit-learn.
 */
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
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
