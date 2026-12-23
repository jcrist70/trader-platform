/**
 * Distinct trades can share time, price, size and exchange (13% of RGTI's trades on 2026-08-03). Every reader
 * keeps them all, and drops a fill record only as many times as the live tape holds it (0.11.3).
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readTape } from '../services/master/src/market/tape.ts';
import { normTrade } from '../services/master/src/market/alpaca.ts';
import { Replay } from '../services/master/src/market/replay.ts';
import { findPython } from '../services/stats/src/python.ts';
import { REPO, tempHome } from './helpers.ts';

const DAY = '2026-08-03';
const py = findPython(fileURLToPath(new URL('..', import.meta.url)), tempHome());

function tape() {
  const store = join(tempHome(), 'store');
  const day = join(store, 'tapes', 'sip', DAY);
  const dir = join(day, 'RGTI');
  mkdirSync(dir, { recursive: true });
  const k = { type: 'trade', symbol: 'RGTI', price: 14.93, size: 100, ts: '2026-08-03T13:30:00.147000000Z', exchange: 'D' };
  // Live: the trade once (it arrived live); the fill holds it and two more just like it, and one other.
  writeFileSync(join(dir, 'trades.jsonl'), JSON.stringify({ ...k, rx: '2026-08-03T13:30:00.150Z' }) + '\n');
  writeFileSync(join(dir, 'trades.fill.jsonl'), [k, k, k, { ...k, price: 14.94 }].map((t, i) => JSON.stringify({ ...t, id: String(i), src: 'history' })).join('\n') + '\n');
  writeFileSync(join(day, 'segments.jsonl'), JSON.stringify({ event: 'start', ts: '2026-08-03T13:30:00.100Z', mode: 'dev' }) + '\n');
  writeFileSync(join(day, 'fills.jsonl'), JSON.stringify({ from: '2026-08-03T13:30:00.000Z', to: '2026-08-03T20:00:00.000Z', feed: 'sip', symbols: ['RGTI'], kinds: ['trades'], source: 'history' }) + '\n');
  return { store, dir };
}

test('the feed’s trade id is kept on every trade', () => {
  assert.equal(normTrade({ T: 't', S: 'RGTI', p: 1, s: 1, t: 'x', i: 518 }).id, '518');
});

test('replay, drift loaders and trendstat’s reader keep same-looking trades and count a seam once', async () => {
  const { store, dir } = tape();
  const r = await Replay.open(store, { day: DAY, feed: 'sip', speed: 1 } as never, { emit: () => {}, status: () => {} } as never);
  const trades = (r as unknown as { events: { ev: { type: string; price: number } }[] }).events.filter((e) => e.ev.type === 'trade');
  r.stop();
  assert.deepEqual(trades.map((e) => e.ev.price).sort(), [14.93, 14.93, 14.93, 14.94], 'three at 14.93 (one live, two more from the fill) and one at 14.94');
  assert.equal((await readTape(dir, 'trades')).length, 4);
  if (py.ok && py.interpreter) {
    const res = spawnSync(py.interpreter.command, [...py.interpreter.prefix, '-c', `import sys; from pathlib import Path; from tpstats import tapes; print(len(tapes.read_trades(Path(sys.argv[1]))))`, join(dir, 'trades.jsonl')], { cwd: join(REPO, 'python', 'stats'), encoding: 'utf8' });
    assert.equal(res.stdout.trim(), '4', res.stderr);
  }
});
