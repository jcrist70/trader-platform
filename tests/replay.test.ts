/** Session replay (0.8.0): a recorded day played back through the master's market channel. */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { createClient } from '@tp/client';
import type { MarketEvent, StreamEvent } from '@tp/contracts';
import { etToEpoch, replayAllowed } from '../services/master/src/market/replay.ts';
import { spawnService, tempHome, tokenFor } from './helpers.ts';

const DAY = '2026-12-18';
const at = (hhmmss: string, extraMs = 0) => new Date(etToEpoch(DAY, hhmmss) + extraMs).toISOString();

/** A small tape: 60 trades and quotes over one minute from 10:00:00 ET, and one bar per minute 09:58–10:00. */
function writeTape(home: string): void {
  const dir = join(home, 'store', 'tapes', 'iex', DAY, 'RGTI');
  mkdirSync(dir, { recursive: true });
  const trades: string[] = [];
  const quotes: string[] = [];
  for (let i = 0; i < 60; i++) {
    const ts = at('10:00:00', i * 1000);
    trades.push(JSON.stringify({ rx: at('10:00:00', i * 1000 + 5), type: 'trade', symbol: 'RGTI', price: 12 + i / 100, size: 100, ts, exchange: 'V' }));
    quotes.push(JSON.stringify({ rx: at('10:00:00', i * 1000 + 2), type: 'quote', symbol: 'RGTI', bid: 11.99 + i / 100, bidSize: 3, ask: 12.01 + i / 100, askSize: 4, ts }));
  }
  const bars = ['09:58:00', '09:59:00', '10:00:00'].map((t, i) =>
    JSON.stringify({ rx: at(t, 60_000 + 500), type: 'bar', symbol: 'RGTI', t: at(t), o: 11.9 + i / 10, h: 12 + i / 10, l: 11.8 + i / 10, c: 11.95 + i / 10, v: 1000 * (i + 1) }),
  );
  writeFileSync(join(dir, 'trades.jsonl'), trades.join('\n') + '\n');
  writeFileSync(join(dir, 'quotes.jsonl'), quotes.join('\n') + '\n');
  writeFileSync(join(dir, 'bars.jsonl'), bars.join('\n') + '\n');
}

test('ET wall times convert across daylight time, and PROD never replays', () => {
  assert.equal(new Date(etToEpoch('2026-12-18', '09:30')).toISOString(), '2026-12-18T14:30:00.000Z');
  assert.equal(new Date(etToEpoch('2026-07-01', '09:30')).toISOString(), '2026-07-01T13:30:00.000Z');
  assert.equal(replayAllowed('prod', {}), false);
  assert.equal(replayAllowed('prod', { TP_PRACTICE: '1' }), true, 'the hosted platform (0.21.1)');
  assert.equal(replayAllowed('dev'), true);
});

test('a recorded day plays back in arrival order from the chosen time, with pause, speed, end, and stop', async () => {
  const home = tempHome();
  writeTape(home);
  const master = await spawnService('master', 'test', home);
  const token = tokenFor(master.root, 'test', 'master');
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`${master.base}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  };
  const events: MarketEvent[] = [];
  const sub = createClient({ baseUrl: master.base, token }).subscribe('market', { onEvent: (e: StreamEvent) => events.push(e.data as MarketEvent) });
  try {
    const list = await call('GET', '/v1/replay');
    assert.equal(list.body.allowed, true);
    assert.deepEqual(list.body.days, [{ feed: 'iex', day: DAY, symbols: ['RGTI'] }]);
    assert.equal((list.body.status as { state: string }).state, 'off');

    assert.equal((await call('POST', '/v1/replay/start', { day: '2026-12-17' })).status, 400, 'nothing recorded that day');
    assert.equal((await call('POST', '/v1/replay/start', { day: DAY, speed: 7 })).status, 400, 'speeds are 1, 2, 5, 10, 30');

    // From 10:00:30 at 30×: the first 30 seconds are applied silently, the other 30 play in about a second.
    const started = await call('POST', '/v1/replay/start', { day: DAY, from: '10:00:30', speed: 30 });
    assert.equal(started.status, 201);
    assert.equal(started.body.state, 'playing');

    // Asked for the replay (0.24.6): the chart seed and the header come from the tape, never past the replay clock.
    const bars = await call('GET', '/v1/market/bars?symbol=RGTI&replay=1');
    assert.equal(bars.body.feed, 'iex');
    assert.deepEqual((bars.body.bars as { t: string }[]).map((b) => b.t), [at('09:58:00'), at('09:59:00')], 'the 10:00 bar arrives at 10:01');
    const snap = await call('GET', '/v1/market/snapshot?symbol=RGTI&replay=1');
    assert.equal(snap.body.dayOpen, 11.9);
    const market = await call('GET', '/v1/market');
    assert.deepEqual((market.body.status as { symbols: string[] }).symbols, [], 'the live watch list stays the live one while a replay plays (0.24.6)');
    assert.deepEqual(Object.keys((await call('GET', '/v1/market?replay=1')).body.latest as object), ['RGTI'], 'the replay’s book, when asked for');

    const end = Date.now() + 8000;
    while (Date.now() < end && !events.some((e) => e.type === 'replay' && e.state === 'ended')) await new Promise((r) => setTimeout(r, 50));
    const trades = events.filter((e): e is Extract<MarketEvent, { type: 'trade' }> => e.type === 'trade');
    assert.equal(trades.length, 30, 'only the trades from 10:00:30 on are played');
    assert.equal(trades[0]!.ts, at('10:00:30'));
    assert.deepEqual(trades.map((t) => t.ts), [...trades.map((t) => t.ts)].sort(), 'in the order they arrived');
    assert.ok(events.some((e) => e.type === 'quote'));
    assert.ok(events.some((e) => e.type === 'replay' && e.state === 'ended'));

    assert.equal((await call('POST', '/v1/replay/control', { action: 'speed', speed: 5 })).status, 200);
    const stopped = await call('POST', '/v1/replay/control', { action: 'stop' });
    assert.equal(stopped.body.state, 'off');
    assert.equal((await call('POST', '/v1/replay/control', { action: 'pause' })).status, 409, 'nothing to pause');
    assert.deepEqual(((await call('GET', '/v1/market')).body.status as { symbols: string[] }).symbols, [], 'back to the (empty) live watch list');

    // Pause holds the clock; resume continues from it.
    await call('POST', '/v1/replay/start', { day: DAY, from: '10:00:00', speed: 1 });
    await new Promise((r) => setTimeout(r, 300));
    const paused = await call('POST', '/v1/replay/control', { action: 'pause' });
    assert.equal(paused.body.state, 'paused');
    await new Promise((r) => setTimeout(r, 400));
    const still = (await call('GET', '/v1/replay')).body.status as { clock: string; state: string };
    assert.equal(still.state, 'paused');
    assert.equal(still.clock, paused.body.clock, 'the clock does not move while paused');
    assert.equal((await call('POST', '/v1/replay/control', { action: 'resume' })).body.state, 'playing');
    await call('POST', '/v1/replay/control', { action: 'stop' });
  } finally {
    sub.close();
    await master.stop();
  }
});
