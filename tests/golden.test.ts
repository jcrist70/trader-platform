/**
 * Golden tapes (0.9.2, ADR-0014): a recorded day frozen under its content hash, refused by every reader
 * once it no longer matches; replayed by the master and built into trendstat bars by the stats service.
 * Also the coverage rule: a day with a few seconds of restart gaps still counts as whole.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { StatsJob } from '@tp/contracts';
import { freezeGolden, listGolden, verifyGolden } from '../services/master/src/market/golden.ts';
import { findPython } from '../services/stats/src/python.ts';
import { REPO, spawnService, tempHome, tokenFor } from './helpers.ts';

const py = findPython(fileURLToPath(new URL('..', import.meta.url)), tempHome());

/** A December IEX day for RGTI: a trade and a quote every 2 s from `from` to `to` ET; recording segments as given. */
function writeTape(store: string, day: string, from: string, to: string, segments: [string, string][]): void {
  const et = (hhmmss: string) => {
    const [h, m, s = 0] = hhmmss.split(':').map(Number);
    return Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)), h! + 5, m!, s); // December: ET = UTC-5
  };
  const dir = join(store, 'tapes', 'iex', day, 'RGTI');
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
  const seg = (event: string, hhmmss: string) => JSON.stringify({ event, ts: new Date(et(hhmmss)).toISOString(), mode: 'test', note: 'test' });
  writeFileSync(join(store, 'tapes', 'iex', day, 'segments.jsonl'), segments.flatMap(([a, b]) => [seg('start', a), seg('stop', b)]).join('\n') + '\n');
}

test('a recorded day freezes under its content hash, read-only; the same data gives the same id; a change is caught', () => {
  const store = join(tempHome(), 'store');
  writeTape(store, '2026-12-17', '09:30', '10:00', [['09:25', '10:05']]);
  const m = freezeGolden(store, 'iex', '2026-12-17', { note: 'test day' });
  assert.match(m.id, /^iex-2026-12-17-[0-9a-f]{12}$/);
  assert.equal(m.id.slice(-12), m.sha256.slice(0, 12));
  assert.deepEqual(m.files.map((f) => f.path), ['segments.jsonl', 'RGTI/quotes.jsonl', 'RGTI/trades.jsonl']);
  assert.equal(m.files.find((f) => f.path === 'RGTI/trades.jsonl')!.lines, 900);
  assert.equal(freezeGolden(store, 'iex', '2026-12-17').id, m.id, 'freezing the same data again gives the same tape');
  assert.deepEqual(listGolden(store).map((g) => g.id), [m.id]);
  assert.equal(verifyGolden(store, m.id).ok, true);
  const trades = join(store, 'golden', m.id, 'RGTI', 'trades.jsonl');
  if (process.platform !== 'win32') assert.equal(statSync(trades).mode & 0o222, 0, 'written read-only');

  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  mkdirSync(join(store, 'tapes', 'iex', today, 'RGTI'), { recursive: true });
  writeFileSync(join(store, 'tapes', 'iex', today, 'RGTI', 'trades.jsonl'), '');
  assert.throws(() => freezeGolden(store, 'iex', today), /is today/);

  // pnpm tapes shows and verifies it.
  const run = (...a: string[]) => spawnSync(process.execPath, ['--import', 'tsx', 'tools/tapes.ts', ...a], { cwd: REPO, encoding: 'utf8', env: { ...process.env, TP_STORE: store } });
  assert.match(run().stdout, new RegExp(`golden tapes\\n  ${m.id}  RGTI .*"test day"`));
  assert.match(run('verify', m.id).stdout, /OK, 3 files match their hashes/);

  chmodSync(trades, 0o644);
  appendFileSync(trades, '{"rx":"x"}\n');
  const v = verifyGolden(store, m.id);
  assert.equal(v.ok, false);
  assert.deepEqual(v.problems, ['RGTI/trades.jsonl: changed since it was frozen']);
  const bad = run('verify', m.id);
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /CHANGED\n  RGTI\/trades.jsonl: changed since it was frozen/);
});

test('the master replays a golden tape after checking its hashes, and refuses one that changed', async () => {
  const home = tempHome();
  const store = join(home, 'store');
  writeTape(store, '2026-12-17', '09:30', '09:40', [['09:25', '09:45']]);
  const m = freezeGolden(store, 'iex', '2026-12-17');
  const master = await spawnService('master', 'test', home);
  const token = tokenFor(master.root, 'test', 'master');
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`${master.base}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  };
  try {
    const list = await call('GET', '/v1/replay');
    assert.deepEqual((list.body.golden as { id: string }[]).map((g) => g.id), [m.id]);
    const started = await call('POST', '/v1/replay/start', { golden: m.id, speed: 30 });
    assert.equal(started.status, 201);
    assert.equal(started.body.golden, m.id);
    assert.equal(started.body.day, '2026-12-17');
    await call('POST', '/v1/replay/control', { action: 'stop' });

    const trades = join(store, 'golden', m.id, 'RGTI', 'trades.jsonl');
    chmodSync(trades, 0o644);
    appendFileSync(trades, '\n');
    const refused = await call('POST', '/v1/replay/start', { golden: m.id });
    assert.equal(refused.status, 409);
    assert.match(String(refused.body.detail), /no longer matches its hashes/);
  } finally {
    await master.stop();
  }
});

test('trendstat bars: a few seconds of restart gaps still make a whole day; golden tapes build into their own folder', { skip: py.ok ? false : `no usable Python here: ${py.message}`, timeout: 120_000 }, async () => {
  const home = tempHome();
  const store = join(home, 'store');
  // Two restarts of 8 s and 12 s: whole. One gap of 5 minutes: not.
  writeTape(store, '2026-12-15', '09:30', '16:00', [['09:29', '11:00:00'], ['11:00:08', '14:00:00'], ['14:00:12', '16:01']]);
  writeTape(store, '2026-12-16', '09:30', '16:00', [['09:29', '11:00'], ['11:05', '16:01']]);
  const svc = await spawnService('stats', 'test', home);
  const token = tokenFor(svc.root, 'test', 'stats');
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`${svc.base}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  };
  const run = async (body: unknown) => {
    const started = await call('POST', '/v1/stats/jobs', body);
    assert.equal(started.status, 201, JSON.stringify(started.body));
    const id = (started.body as unknown as StatsJob).id;
    for (;;) {
      const job = (await call('GET', `/v1/stats/jobs?id=${id}`)).body as unknown as StatsJob;
      if (job.state === 'done' || job.state === 'failed') return job;
      await new Promise((r) => setTimeout(r, 300));
    }
  };
  try {
    const job = await run({ kind: 'tapes', feed: 'iex' });
    const r = job.result as { built: { day: string; complete: boolean; gap_seconds: number }[]; skipped: { day: string; reason: string }[] };
    assert.deepEqual(r.built.map((b) => [b.day, b.complete, b.gap_seconds]), [['2026-12-15', true, 20]]);
    assert.deepEqual(r.skipped.map((s) => s.day), ['2026-12-16']);
    assert.match(r.skipped[0]!.reason, /^300 s of the regular session not recorded, more than 120 s/);

    const m = freezeGolden(store, 'iex', '2026-12-15');
    const g = await run({ kind: 'tapes', golden: m.id });
    assert.equal(g.state, 'done', g.tail.join('\n'));
    assert.deepEqual((g.result as { golden: { id: string } }).golden.id, m.id);
    const bars = (await call('GET', '/v1/stats/bars')).body as { feeds: Record<string, Record<string, { day: string; bars: number; gapSeconds: number }[]>> };
    assert.deepEqual(bars.feeds[`golden:${m.id}`]!.RGTI!.map((d) => [d.day, d.bars, d.gapSeconds]), [['2026-12-15', 390, 20]]);
    assert.equal((await call('POST', '/v1/stats/jobs', { kind: 'tapes', golden: 'iex-2026-12-15-000000000000' })).status, 404);

    // A golden tape that changed is refused by trendstat's reader too.
    const quotes = join(store, 'golden', m.id, 'RGTI', 'quotes.jsonl');
    chmodSync(quotes, 0o644);
    appendFileSync(quotes, '\n');
    const refused = await run({ kind: 'tapes', golden: m.id, force: true });
    assert.equal(refused.state, 'failed');
    assert.ok(refused.tail.some((l) => /no longer matches its hashes/.test(l)), refused.tail.join('\n'));
  } finally {
    await svc.stop();
  }
});
