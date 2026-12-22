/**
 * Compaction to Parquet (0.13.0, ADR-0019): lossless, checked row for row before the JSON lines go, readable
 * by every reader, and new data after it is folded in next time.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { liveSpans } from '../services/master/src/market/history.ts';
import { listTapes } from '../services/master/src/market/recorder.ts';
import { Replay, replayDays } from '../services/master/src/market/replay.ts';
import { canonical, compactDay, isoToNs, nsToIso, readCompacted, readTape, TAPE_KINDS } from '../services/master/src/market/tape.ts';
import { fileURLToPath } from 'node:url';
import { findPython } from '../services/stats/src/python.ts';
import { REPO, tempHome } from './helpers.ts';

const DAY = '2026-08-03';
const lines = (rs: unknown[]) => rs.map((r) => JSON.stringify(r)).join('\n') + '\n';

function day() {
  const store = join(tempHome(), 'store');
  const dayDir = join(store, 'tapes', 'sip', DAY);
  const dir = join(dayDir, 'RGTI');
  mkdirSync(dir, { recursive: true });
  const t = (ts: string, price: number, extra: Record<string, unknown> = {}) => ({ type: 'trade', symbol: 'RGTI', price, size: 100, ts, exchange: 'V', conditions: ['@', 'I'], ...extra });
  writeFileSync(join(dir, 'trades.jsonl'), lines([t('2026-08-03T13:30:00.147000000Z', 14.93, { id: '1', rx: '2026-08-03T13:30:00.150Z' }), t('2026-08-03T13:30:01.5Z', 14.95, { rx: '2026-08-03T13:30:01.502Z' })]));
  writeFileSync(join(dir, 'trades.fill.jsonl'), lines([t('2026-08-03T13:30:00.147000000Z', 14.93, { src: 'history' }), t('2026-08-03T13:30:00.147000000Z', 14.93, { src: 'history' }), { type: 'trade', symbol: 'RGTI', price: 14.9, size: 3, ts: '2026-08-03T13:31:00.000000001Z', src: 'mdx:RGTI_2026-08-03' }]));
  writeFileSync(join(dir, 'quotes.jsonl'), lines([{ type: 'quote', symbol: 'RGTI', bid: 14.92, bidSize: 3, ask: 14.94, askSize: 5, ts: '2026-08-03T13:30:00.100123Z', rx: '2026-08-03T13:30:00.101Z' }]));
  writeFileSync(join(dir, 'bars.fill.jsonl'), lines([{ type: 'bar', symbol: 'RGTI', t: '2026-08-03T13:30:00Z', o: 14.91, h: 14.98, l: 14.7, c: 14.75, v: 512404, vw: 14.858, n: 2003, src: 'mdx:RGTI_2026-08-03' }, { type: 'bar', symbol: 'RGTI', t: '2026-08-03T13:31:00Z', o: 14.75, h: 14.8, l: 14.7, c: 14.79, v: 1000, corrected: true, src: 'history' }]));
  // A recording that never logged its stop: it runs to the last arrival time.
  writeFileSync(join(dayDir, 'segments.jsonl'), lines([{ event: 'start', ts: '2026-08-03T13:29:00.000Z', mode: 'dev' }]));
  return { store, dayDir, dir };
}

test('times keep their nanoseconds; anything not UTC text is refused', () => {
  assert.equal(nsToIso(isoToNs('2026-08-03T13:30:00.046000123Z')), '2026-08-03T13:30:00.046000123Z');
  assert.equal(nsToIso(isoToNs('2026-08-03T13:30:00Z')), '2026-08-03T13:30:00.000000000Z');
  assert.equal(isoToNs('2026-08-03T13:30:00.5Z'), isoToNs('2026-08-03T13:30:00.500000000Z'));
  assert.throws(() => isoToNs('2026-08-03T09:30:00-04:00'), /not a UTC timestamp/);
});

test('a finished day compacts to Parquet, checked row for row; every reader reads it the same', async () => {
  const { store, dayDir, dir } = day();
  const before = Object.fromEntries(await Promise.all(TAPE_KINDS.map(async (k) => [k, (await readTape(dir, k)).map((r) => canonical(k, r))] as const)));
  const replayBefore = (await Replay.open(store, { day: DAY, feed: 'sip', speed: 1 } as never, { trade: () => {}, quote: () => {}, bar: () => {}, status: () => {} })) as unknown as { events: unknown[]; stop(): void };
  const spansBefore = liveSpans(dayDir);

  const res = await compactDay(dayDir, { today: '2026-12-22' });
  assert.deepEqual(res.map((r) => [r.kind, r.rows]), [['trades', 5], ['quotes', 1], ['bars', 2]]);
  assert.deepEqual(readdirSync(dir).sort(), ['bars.parquet', 'quotes.parquet', 'trades.parquet'], 'the JSON lines are gone');
  assert.equal(readCompacted(dayDir)!.files.RGTI!.trades!.rows, 5);
  assert.equal(readCompacted(dayDir)!.lastRx.RGTI, '2026-08-03T13:30:01.502000000Z');

  for (const k of TAPE_KINDS) assert.deepEqual((await readTape(dir, k)).map((r) => canonical(k, r)), before[k], `${k} read back the same`);
  const trades = await readTape(dir, 'trades');
  assert.deepEqual(trades[0], { type: 'trade', symbol: 'RGTI', price: 14.93, size: 100, ts: '2026-08-03T13:30:00.147000000Z', exchange: 'V', conditions: ['@', 'I'], id: '1', rx: '2026-08-03T13:30:00.150000000Z' });
  assert.equal(trades.filter((r) => r.price === 14.93).length, 2, 'the fill’s second same-looking trade is kept, its first counted once with the live one');
  const replayAfter = (await Replay.open(store, { day: DAY, feed: 'sip', speed: 1 } as never, { trade: () => {}, quote: () => {}, bar: () => {}, status: () => {} })) as unknown as { events: unknown[]; stop(): void };
  assert.equal(replayAfter.events.length, replayBefore.events.length);
  replayBefore.stop();
  replayAfter.stop();
  assert.deepEqual(liveSpans(dayDir), spansBefore, 'an open recording still runs to its last arrival');
  assert.deepEqual(replayDays(store).map((d) => d.day), [DAY]);
  const listed = listTapes(store)[0]!;
  assert.equal(listed.files['trades.parquet']!.lines, 5);

  // Later data goes beside the Parquet, is read with it, and is folded in by the next compaction.
  writeFileSync(join(dir, 'quotes.fill.jsonl'), lines([{ type: 'quote', symbol: 'RGTI', bid: 14.9, bidSize: 1, ask: 14.95, askSize: 1, ts: '2026-08-03T13:35:00Z', src: 'history' }]));
  assert.equal((await readTape(dir, 'quotes')).length, 2);
  const again = await compactDay(dayDir, { today: '2026-12-22' });
  assert.deepEqual(again.map((r) => [r.kind, r.rows]), [['quotes', 2]]);
  assert.ok(!existsSync(join(dir, 'quotes.fill.jsonl')));
  assert.equal((await readTape(dir, 'quotes')).length, 2);
});

test('compaction refuses today, and a line it could not keep exactly, before anything moves', async () => {
  const { dayDir, dir } = day();
  await assert.rejects(compactDay(dayDir, { today: DAY }), /is today/);
  writeFileSync(join(dir, 'trades.jsonl'), readFileSync(join(dir, 'trades.jsonl'), 'utf8') + JSON.stringify({ type: 'trade', symbol: 'RGTI', price: 1, size: 1, ts: '2026-08-03T13:40:00Z', rx: '2026-08-03T13:40:00.001Z', tape: 'C' }) + '\n');
  await assert.rejects(compactDay(dayDir, { today: '2026-12-22' }), /field "tape" is not one the store keeps/);
  assert.ok(existsSync(join(dir, 'trades.jsonl')) && !readdirSync(dir).some((n) => n.endsWith('.parquet') || n.endsWith('.compacting')), 'nothing moved');
});

test('trendstat’s reader reads a compacted day the same (where Python has pyarrow)', async (t) => {
  const py = findPython(fileURLToPath(new URL('..', import.meta.url)), tempHome());
  const run = (code: string, ...args: string[]) => spawnSync(py.interpreter!.command, [...py.interpreter!.prefix, '-c', code, ...args], { cwd: join(REPO, 'python', 'stats'), encoding: 'utf8' });
  if (!py.ok || !py.interpreter || run('import pyarrow').status !== 0) return t.skip('no Python with pyarrow here');
  const { dayDir, dir } = day();
  const count = `import sys; from pathlib import Path; from tpstats import tapes; d = Path(sys.argv[1]); print(len(tapes.read_trades(d / "trades.jsonl")), len(tapes.read_quotes(d / "quotes.jsonl")), tapes.coverage(d.parent, d, "${DAY}")["segments"][0]["et"] if tapes.coverage(d.parent, d, "${DAY}")["segments"] else "")`;
  const before = run(count, dir);
  await compactDay(dayDir, { today: '2026-12-22' });
  const after = run(count, dir);
  assert.equal(after.stderr.trim().split('\n').at(-1) ?? '', before.stderr.trim().split('\n').at(-1) ?? '');
  assert.equal(after.stdout, before.stdout, after.stderr);
  assert.match(after.stdout, /^4 1 /);
});
