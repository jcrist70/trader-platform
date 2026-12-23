/**
 * MDX bundles into the store (0.10.0, ADR-0016): checked against their hashes, converted exactly (ticks to
 * prices, nanoseconds kept), written beside any live tape with their source, imported once; a later fill
 * from history fetches only the kinds the bundle lacks (quotes).
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { HistoryJob } from '@tp/contracts';
import { openSecretStore } from '@tp/instance';
import { History } from '../services/master/src/market/history.ts';
import { importMdx, nsToIso, ticksToPrice } from '../services/master/src/market/mdx.ts';
import { etToEpoch } from '../services/master/src/market/replay.ts';
import { REPO, spawnService, tempHome, tokenFor } from './helpers.ts';
import { MOCK_KEYS, startMockAlpaca } from './mock-alpaca.ts';

const DAY = '2026-08-03';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/** An MDX bundle as mdx-embed writes it: trades in ticks and ns, 1m bars, manifest with SHA-256s, no quotes. */
function writeBundle(dir: string): string {
  const root = join(dir, `RGTI_${DAY}.mdx`);
  mkdirSync(join(root, 'bars'), { recursive: true });
  const open = BigInt(etToEpoch(DAY, '09:30')) * 1_000_000n;
  const trades = Array.from({ length: 120 }, (_, i) => JSON.stringify({ t: 'T', p: 1491 + (i % 5), s: 100, x: 'V', c: ['@', 'I'], i: String(i) }).replace('"T"', String(open + BigInt(i) * 1_000_000_000n + 46_000_123n)));
  const bars = [0, 1].map((m) => JSON.stringify({ t: 'T', o: 1491, h: 1495, l: 1491, c: 1493, v: 6000, n: 60, vw: 1493.25 }).replace('"T"', String(open + BigInt(m) * 60_000_000_000n)));
  const tradesText = trades.join('\n') + '\n';
  const barsText = bars.join('\n') + '\n';
  writeFileSync(join(root, 'trades.jsonl'), tradesText);
  writeFileSync(join(root, 'bars', '1m.jsonl'), barsText);
  writeFileSync(join(root, 'manifest.json'), JSON.stringify({ id: `RGTI_${DAY}`, symbol: 'RGTI', date: DAY, tick_size: { num: 1, den: 100 }, adjustment: { mode: 'raw' }, provider: 'alpaca', request: { feed: 'sip', extended: false, withQuotes: false }, files: { 'trades.jsonl': { sha256: sha(tradesText) }, 'bars/1m.jsonl': { sha256: sha(barsText) } } }));
  return root;
}

test('nanoseconds and ticks convert exactly', () => {
  assert.equal(nsToIso('1785763800046000123'), '2026-08-03T13:30:00.046000123Z');
  assert.equal(ticksToPrice(1491, { num: 1, den: 100 }), 14.91);
  assert.equal(ticksToPrice(149105, { num: 1, den: 10000 }), 14.9105);
});

test('an MDX bundle imports once, checked against its hashes; then only quotes are missing', async () => {
  const home = tempHome();
  const store = join(home, 'store');
  const mdx = join(home, 'mdx');
  const bundle = writeBundle(mdx);

  const res = await importMdx(store, mdx);
  assert.deepEqual(res.map((r) => [r.bundle, r.state, r.feed, r.trades, r.bars]), [[`RGTI_${DAY}`, 'imported', 'sip', 120, 2]]);
  const dir = join(store, 'tapes', 'sip', DAY);
  const t0 = JSON.parse(readFileSync(join(dir, 'RGTI', 'trades.fill.jsonl'), 'utf8').split('\n')[0]!) as Record<string, unknown>;
  assert.deepEqual(t0, { type: 'trade', symbol: 'RGTI', price: 14.91, size: 100, ts: '2026-08-03T13:30:00.046000123Z', exchange: 'V', conditions: ['@', 'I'], id: '0', src: `mdx:RGTI_${DAY}` });
  const b0 = JSON.parse(readFileSync(join(dir, 'RGTI', 'bars.fill.jsonl'), 'utf8').split('\n')[0]!) as Record<string, unknown>;
  assert.deepEqual([b0.t, b0.o, b0.h, b0.vw], ['2026-08-03T13:30:00Z', 14.91, 14.95, 14.9325]);
  assert.equal((await importMdx(store, mdx))[0]!.state, 'already imported');

  // What a fill would fetch now: quotes only, for the whole session.
  const h = new History(store, { base: 'http://x', keys: () => undefined, sipPlan: () => true, log: () => {} }, () => {});
  const p = h.plan('sip', DAY);
  assert.deepEqual(p.gaps.map((g) => [new Date(g.from).toISOString(), new Date(g.to).toISOString(), g.kinds]), [['2026-08-03T13:30:00.000Z', '2026-08-03T20:00:00.000Z', ['quotes']]]);

  // pnpm tapes import-mdx says so; a bundle that changed is refused.
  appendFileSync(join(bundle, 'trades.jsonl'), '{}\n');
  const cli = spawnSync(process.execPath, ['--import', 'tsx', 'tools/tapes.ts', 'import-mdx', '--dir', mdx], { cwd: REPO, encoding: 'utf8', env: { ...process.env, TP_STORE: join(home, 'store2') } });
  assert.equal(cli.status, 1);
  assert.match(cli.stdout, /RGTI_2026-08-03 +refused: trades.jsonl does not match its SHA-256 in the manifest/);
});

test('after an MDX import, the master’s fill fetches only the quotes', async () => {
  const mock = await startMockAlpaca({ feeds: ['sip', 'iex'] });
  const home = tempHome();
  openSecretStore('test', join(home, 'test'), { TP_SECRET_STORE: 'file' }).set('data.alpaca', JSON.stringify(MOCK_KEYS));
  writeBundle(join(home, 'mdx'));
  await importMdx(join(home, 'store'), join(home, 'mdx'));
  const master = await spawnService('master', 'test', home, { TP_ALPACA_STREAM_BASE: mock.streamBase, TP_ALPACA_DATA_URL: mock.dataUrl, TP_HISTORY_RPM: '60000' });
  try {
    const token = tokenFor(master.root, 'test', 'master');
    const call = async (method: string, path: string, body?: unknown) =>
      (await (await fetch(`${master.base}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })).json()) as HistoryJob;
    let job = await call('POST', '/v1/history/fill', { feed: 'sip', day: DAY });
    while (job.state === 'queued' || job.state === 'running') {
      await new Promise((r) => setTimeout(r, 100));
      job = await call('GET', `/v1/history?id=${job.id}`);
    }
    assert.equal(job.state, 'done', job.error ?? '');
    assert.deepEqual([job.counts.trades, job.counts.quotes, job.counts.bars], [0, 23400, 0]);
    assert.deepEqual([...new Set(mock.historyCalls.map((c) => c.kind))], ['quotes']);
    const plan = (await (await fetch(`${master.base}/v1/history?feed=sip&day=${DAY}`, { headers: { authorization: `Bearer ${token}` } })).json()) as { gaps: unknown[] };
    assert.deepEqual(plan.gaps, [], 'complete now');
  } finally {
    await master.stop();
    await mock.stop();
  }
});

test('a fill cut short leaves nothing behind; the next fill fetches the gap once', async () => {
  const mock = await startMockAlpaca({ feeds: ['sip', 'iex'] });
  const home = tempHome();
  openSecretStore('test', join(home, 'test'), { TP_SECRET_STORE: 'file' }).set('data.alpaca', JSON.stringify(MOCK_KEYS));
  writeBundle(join(home, 'mdx'));
  await importMdx(join(home, 'store'), join(home, 'mdx'));
  const master = await spawnService('master', 'test', home, { TP_ALPACA_STREAM_BASE: mock.streamBase, TP_ALPACA_DATA_URL: mock.dataUrl, TP_HISTORY_RPM: '60000' });
  const dir = join(home, 'store', 'tapes', 'sip', DAY);
  try {
    const token = tokenFor(master.root, 'test', 'master');
    const fill = async () => {
      const call = async (method: string, path: string, body?: unknown) =>
        (await (await fetch(`${master.base}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })).json()) as HistoryJob;
      let job = await call('POST', '/v1/history/fill', { feed: 'sip', day: DAY });
      while (job.state === 'queued' || job.state === 'running') {
        await new Promise((r) => setTimeout(r, 100));
        job = await call('GET', `/v1/history?id=${job.id}`);
      }
      return job;
    };
    mock.failHistory('quotes', 1);
    assert.equal((await fill()).state, 'failed');
    assert.ok(existsSync(join(dir, 'RGTI', 'quotes.fill.jsonl.part')), 'the fetched page waits in a part file');
    assert.ok(!existsSync(join(dir, 'RGTI', 'quotes.fill.jsonl')), 'nothing joined the fill file');
    assert.equal(readFileSync(join(dir, 'fills.jsonl'), 'utf8').trim().split('\n').length, 1, 'no span for the unfinished gap');

    mock.failHistory(null);
    const job = await fill();
    assert.equal(job.state, 'done', job.error ?? '');
    assert.ok(!existsSync(join(dir, 'RGTI', 'quotes.fill.jsonl.part')));
    const quotes = readFileSync(join(dir, 'RGTI', 'quotes.fill.jsonl'), 'utf8').trim().split('\n');
    assert.equal(quotes.length, 23400, 'each quote once');
    assert.equal(new Set(quotes.map((l) => (JSON.parse(l) as { ts: string }).ts)).size, 23400);
  } finally {
    await master.stop();
    await mock.stop();
  }
});
