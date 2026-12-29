/**
 * Filling recordings from Alpaca history (0.9.4, ADR-0015): gaps found from the recorder's coverage,
 * fetched on the day's own feed by the master (which holds the data key), written beside the live tape,
 * read by the replay, trendstat's reader, and golden tapes; the SIP 15-minute rule for keys without SIP;
 * the automatic fill after the close.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { HistoryJob, StatsJob } from '@tp/contracts';
import { openSecretStore } from '@tp/instance';
import { freezeGolden } from '../services/master/src/market/golden.ts';
import { gapsIn, sessionOf } from '../services/master/src/market/history.ts';
import { etToEpoch } from '../services/master/src/market/replay.ts';
import { findPython } from '../services/stats/src/python.ts';
import { spawnService, tempHome, tokenFor } from './helpers.ts';
import { MOCK_KEYS, startMockAlpaca } from './mock-alpaca.ts';

const py = findPython(fileURLToPath(new URL('..', import.meta.url)), tempHome());
const DAY = '2026-12-17';
const at = (hhmmss: string) => etToEpoch(DAY, hhmmss);

/** A live tape of DAY on `feed`: a trade and a quote every 2 s inside each recorded span, with its segments. */
function writeLive(store: string, feed: string, spans: [string, string][]): void {
  const dir = join(store, 'tapes', feed, DAY, 'RGTI');
  mkdirSync(dir, { recursive: true });
  const T: string[] = [];
  const Q: string[] = [];
  const segs: string[] = [];
  for (const [a, b] of spans) {
    segs.push(JSON.stringify({ event: 'start', ts: new Date(at(a)).toISOString(), mode: 'test', note: 'x' }), JSON.stringify({ event: 'stop', ts: new Date(at(b)).toISOString(), mode: 'test', note: 'x' }));
    for (let t = at(a); t < at(b); t += 2000) {
      const ts = new Date(t + 100).toISOString().replace('Z', '000Z');
      const rx = new Date(t + 105).toISOString();
      T.push(JSON.stringify({ rx, type: 'trade', symbol: 'RGTI', price: 12.5, size: 100, ts, exchange: 'V' }));
      Q.push(JSON.stringify({ rx, type: 'quote', symbol: 'RGTI', bid: 12.49, bidSize: 3, ask: 12.51, askSize: 4, ts }));
    }
  }
  writeFileSync(join(dir, 'trades.jsonl'), T.join('\n') + '\n');
  writeFileSync(join(dir, 'quotes.jsonl'), Q.join('\n') + '\n');
  writeFileSync(join(store, 'tapes', feed, DAY, 'segments.jsonl'), segs.join('\n') + '\n');
}

test('gaps are the parts of 09:30–16:00 ET nothing covers; seams under a second are not gaps', () => {
  const s = sessionOf(DAY);
  assert.equal(new Date(s.from).toISOString(), '2026-12-17T14:30:00.000Z');
  const g = gapsIn(s, [
    { from: at('09:25'), to: at('11:00') },
    { from: at('11:00') + 500, to: at('12:00') },
    { from: at('12:00:08'), to: at('16:05') },
  ]);
  assert.deepEqual(g.map((x) => [x.from, x.to]), [[at('12:00'), at('12:00:08')]]);
  assert.deepEqual(gapsIn(s, []).map((x) => [x.from, x.to]), [[s.from, s.to]], 'never recorded: the whole session');
});

async function setup(feeds: string[]) {
  const mock = await startMockAlpaca({ feeds });
  const home = tempHome();
  for (const mode of ['test'] as const) openSecretStore(mode, join(home, mode), { TP_SECRET_STORE: 'file' }).set('data.alpaca', JSON.stringify(MOCK_KEYS));
  const master = await spawnService('master', 'test', home, { TP_ALPACA_STREAM_BASE: mock.streamBase, TP_ALPACA_DATA_URL: mock.dataUrl, TP_HISTORY_RPM: '60000' });
  const token = tokenFor(master.root, 'test', 'master');
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`${master.base}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  };
  const fill = async (body: unknown) => {
    const r = await call('POST', '/v1/history/fill', body);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    let job = r.body as unknown as HistoryJob;
    while (job.state === 'queued' || job.state === 'running') {
      await new Promise((res) => setTimeout(res, 100));
      job = (await call('GET', `/v1/history?id=${job.id}`)).body as unknown as HistoryJob;
    }
    return job;
  };
  return { mock, home, store: join(home, 'store'), master, call, fill, stop: async () => (await master.stop(), await mock.stop()) };
}

test('the master fills a recorded day’s gaps from history on its own feed, beside the live tape, and only once', async () => {
  const h = await setup(['sip', 'iex']);
  try {
    // Recorded from 12:25 with two restarts, as on Dec 21.
    writeLive(h.store, 'sip', [['12:25', '13:00'], ['13:00:10', '15:00'], ['15:00:06', '16:05']]);
    const plan = (await h.call('GET', `/v1/history?feed=sip&day=${DAY}`)).body as { symbols: string[]; gaps: { seconds: number }[] };
    assert.deepEqual(plan.symbols, ['RGTI']);
    assert.deepEqual(plan.gaps.map((g) => g.seconds), [10500, 10, 6], 'the morning, and the two restarts');

    const job = await h.fill({ feed: 'sip', day: DAY });
    assert.equal(job.state, 'done', job.error ?? '');
    assert.equal(job.counts.trades, 10500 + 10 + 6, 'one trade a second in the mock');
    assert.ok(h.mock.historyCalls.every((c) => c.feed === 'sip'), 'the day’s own feed');

    const dir = join(h.store, 'tapes', 'sip', DAY);
    const filled = readFileSync(join(dir, 'RGTI', 'trades.fill.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
    assert.equal(filled[0]!.src, 'history');
    assert.equal(filled[0]!.rx, undefined, 'no arrival time: it never arrived live');
    assert.equal(readFileSync(join(dir, 'fills.jsonl'), 'utf8').trim().split('\n').length, 3);

    const after = (await h.call('GET', `/v1/history?feed=sip&day=${DAY}`)).body as { gaps: unknown[] };
    assert.deepEqual(after.gaps, [], 'covered now');
    const again = await h.fill({ feed: 'sip', day: DAY });
    assert.equal(again.note, 'nothing to fill: the regular session is covered');

    // The replay plays the filled morning, in exchange-time order, then the live tape.
    const st = await h.call('POST', '/v1/replay/start', { day: DAY, feed: 'sip', from: '09:30', speed: 30 });
    assert.equal(st.status, 201);
    const bars = (await h.call('GET', '/v1/market/bars?symbol=RGTI')).body as { bars: unknown[] };
    assert.ok(Array.isArray(bars.bars));
    await h.call('POST', '/v1/replay/control', { action: 'stop' });

    // A golden tape of the day carries the fills.
    const g = freezeGolden(h.store, 'sip', DAY);
    assert.ok(g.files.some((f) => f.path === 'fills.jsonl') && g.files.some((f) => f.path === 'RGTI/trades.fill.jsonl'));
  } finally {
    await h.stop();
  }
});

test('a day never recorded is fetched whole for the symbols named; without symbols it is refused', async () => {
  const h = await setup(['sip', 'iex']);
  try {
    assert.equal((await h.call('POST', '/v1/history/fill', { feed: 'sip', day: DAY })).status, 400);
    const job = await h.fill({ feed: 'sip', day: DAY, symbols: ['RGTI'] });
    assert.equal(job.state, 'done', job.error ?? '');
    assert.equal(job.counts.trades, 23400, '09:30–16:00, one a second');
    assert.equal(job.counts.bars, 390);
    assert.ok(existsSync(join(h.store, 'tapes', 'sip', DAY, 'RGTI', 'quotes.fill.jsonl')));
    const list = (await h.call('GET', '/v1/replay')).body as { days: { day: string; feed: string }[] };
    assert.ok(list.days.some((d) => d.day === DAY && d.feed === 'sip'), 'a fetched day can be replayed');
  } finally {
    await h.stop();
  }
});

test('a key without SIP: old SIP history fills; the last 15 minutes are left for later, and said so', async () => {
  const h = await setup(['iex']);
  try {
    const old = await h.fill({ feed: 'sip', day: DAY, symbols: ['RGTI'] });
    assert.equal(old.state, 'done', old.error ?? '');
    assert.equal(old.counts.trades, 23400);

    // Today: a recording that stopped five minutes ago leaves a gap younger than 15 minutes.
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const dir = join(h.store, 'tapes', 'sip', today);
    mkdirSync(join(dir, 'RGTI'), { recursive: true });
    const s = sessionOf(today);
    const stop = Math.min(Date.now() - 5 * 60_000, s.to);
    if (stop > s.from) {
      writeFileSync(join(dir, 'segments.jsonl'), [JSON.stringify({ event: 'start', ts: new Date(s.from - 60_000).toISOString() }), JSON.stringify({ event: 'stop', ts: new Date(stop).toISOString() })].join('\n') + '\n');
      writeFileSync(join(dir, 'RGTI', 'trades.jsonl'), '');
      const recent = await h.fill({ feed: 'sip', day: today });
      assert.equal(recent.state, 'done', recent.error ?? '');
      // Only while the gap is real: from 16:00 to 16:05 ET the recording reaches the close and nothing is missing (0.24.8).
      if (stop < s.to && Date.now() < s.to + 15 * 60_000) assert.match(String(recent.note), /younger than 15 minutes/);
    }
  } finally {
    await h.stop();
  }
});

test('after the close the recording master fills the day’s gaps by itself', async () => {
  const mock = await startMockAlpaca({ feeds: ['sip', 'iex'] });
  const home = tempHome();
  openSecretStore('test', join(home, 'test'), { TP_SECRET_STORE: 'file' }).set('data.alpaca', JSON.stringify(MOCK_KEYS));
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const dir = join(home, 'store', 'tapes', 'iex', today);
  mkdirSync(join(dir, 'RGTI'), { recursive: true });
  writeFileSync(join(dir, 'segments.jsonl'), [JSON.stringify({ event: 'start', ts: new Date(etToEpoch(today, '09:20')).toISOString() }), JSON.stringify({ event: 'stop', ts: new Date(etToEpoch(today, '12:00')).toISOString() })].join('\n') + '\n');
  writeFileSync(join(dir, 'RGTI', 'trades.jsonl'), '');
  const master = await spawnService('master', 'test', home, { TP_ALPACA_STREAM_BASE: mock.streamBase, TP_ALPACA_DATA_URL: mock.dataUrl, TP_AFTER_CLOSE_AT: '00:00', TP_AFTER_CLOSE_POLL_MS: '200', TP_HISTORY_RPM: '60000' });
  try {
    const token = tokenFor(master.root, 'test', 'master');
    let jobs: HistoryJob[] = [];
    const end = Date.now() + 5000;
    while (Date.now() < end && !jobs.length) {
      jobs = ((await (await fetch(`${master.base}/v1/history`, { headers: { authorization: `Bearer ${token}` } })).json()) as { jobs: HistoryJob[] }).jobs;
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.equal(jobs.length, 1, 'once');
    assert.deepEqual([jobs[0]!.reason, jobs[0]!.feed, jobs[0]!.day, jobs[0]!.symbols], ['after-close', 'iex', today, ['RGTI']]);
  } finally {
    await master.stop();
    await mock.stop();
  }
});

test('trendstat’s bars count filled spans as recorded and list them', { skip: py.ok ? false : `no usable Python here: ${py.message}`, timeout: 120_000 }, async () => {
  const h = await setup(['sip', 'iex']);
  const stats = await spawnService('stats', 'test', h.home);
  try {
    writeLive(h.store, 'sip', [['12:25', '16:05']]);
    const job = await h.fill({ feed: 'sip', day: DAY });
    assert.equal(job.state, 'done', job.error ?? '');
    const token = tokenFor(stats.root, 'test', 'stats');
    const post = await fetch(`${stats.base}/v1/stats/jobs`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'tapes', feed: 'sip' }) });
    let sj = (await post.json()) as StatsJob;
    while (sj.state === 'queued' || sj.state === 'running') {
      await new Promise((r) => setTimeout(r, 300));
      sj = (await (await fetch(`${stats.base}/v1/stats/jobs?id=${sj.id}`, { headers: { authorization: `Bearer ${token}` } })).json()) as StatsJob;
    }
    assert.equal(sj.state, 'done', sj.tail.join('\n'));
    const built = (sj.result as { built: { day: string; bars: number; complete: boolean; gap_seconds: number }[] }).built;
    assert.deepEqual(built.map((b) => [b.day, b.complete, b.gap_seconds, b.bars]), [[DAY, true, 0, 390]]);
    const src = JSON.parse(readFileSync(join(stats.root, 'stats', 'data', 'sip', 'bars', 'RGTI', `${DAY}.source.json`), 'utf8')) as { coverage: { filled: { et: string }[] } };
    assert.deepEqual(src.coverage.filled.map((f) => f.et), ['09:30:00–12:25:00']);
  } finally {
    await stats.stop();
    await h.stop();
  }
});
