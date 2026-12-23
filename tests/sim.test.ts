/**
 * The simulator (0.16.0, ADR-0023): the order engine's "sim" account fills against the session the master
 * replays, by the stated rules, through the same order path, lots and record as a broker account.
 */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { LotsView } from '@tp/contracts';
import { etToEpoch } from '../services/master/src/market/replay.ts';
import { spawnService, tempHome, tokenFor } from './helpers.ts';

const DAY = '2026-12-18';
const at = (hhmmss: string, extraMs = 0) => new Date(etToEpoch(DAY, hhmmss) + extraMs).toISOString();

/** 60 s of RGTI from 10:00:00 ET: the quote rises a cent a second, bid 11.99 / ask 12.01 first. */
function writeTape(home: string): void {
  const dir = join(home, 'store', 'tapes', 'iex', DAY, 'RGTI');
  mkdirSync(dir, { recursive: true });
  const trades: string[] = [];
  const quotes: string[] = [];
  for (let i = 0; i < 60; i++) {
    const ts = at('10:00:00', i * 1000);
    quotes.push(JSON.stringify({ rx: at('10:00:00', i * 1000 + 2), type: 'quote', symbol: 'RGTI', bid: +(11.99 + i / 100).toFixed(2), bidSize: 3, ask: +(12.01 + i / 100).toFixed(2), askSize: 4, ts }));
    trades.push(JSON.stringify({ rx: at('10:00:00', i * 1000 + 5), type: 'trade', symbol: 'RGTI', price: +(12 + i / 100).toFixed(2), size: 100, ts, exchange: 'V' }));
  }
  writeFileSync(join(dir, 'quotes.jsonl'), quotes.join('\n') + '\n');
  writeFileSync(join(dir, 'trades.jsonl'), trades.join('\n') + '\n');
}

test('the sim account fills against the replay: market at the touch, a resting limit when the replay reaches it, fill-or-kill canceled, nothing without a replay', async () => {
  const home = tempHome();
  writeTape(home);
  const master = await spawnService('master', 'test', home);
  const engine = await spawnService('order-engine', 'test', home, { TP_PROFILE_POLL_MS: '150', TP_RECONCILE_FAST_MS: '150', TP_RECONCILE_SLOW_MS: '300' });
  const mTok = tokenFor(master.root, 'test', 'master');
  const eTok = tokenFor(engine.root, 'test', 'order-engine');
  const req = async (base: string, tok: string, method: string, path: string, body?: unknown) => {
    const r = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  };
  const m = (method: string, path: string, body?: unknown) => req(master.base, mTok, method, path, body);
  const e = (method: string, path: string, body?: unknown) => req(engine.base, eTok, method, path, body);
  const until = async <T>(f: () => T | undefined | Promise<T | undefined>, what: string, ms = 8000): Promise<T> => {
    const end = Date.now() + ms;
    for (;;) {
      const v = await f();
      if (v) return v;
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
      await new Promise((r) => setTimeout(r, 40));
    }
  };
  const lots = async () => (await e('GET', '/v1/lots?profile=sim')).body as unknown as LotsView;
  try {
    const status = (await e('GET', '/v1/status')).body as { profiles: { id: string; broker?: string; accepted: boolean }[] };
    assert.deepEqual(status.profiles.map((p) => [p.id, p.broker, p.accepted]), [['sim', 'sim', true]], 'built in, in TEST');
    await until(async () => ((await e('GET', '/v1/broker?profile=sim')).body.state === 'live' ? true : undefined), 'sim account live');
    assert.equal((await e('GET', '/v1/broker')).body.state, 'idle', 'the first (desk) account never takes the simulator');

    // Rule 1: no replay, no fills.
    const none = await e('POST', '/v1/orders?profile=sim', { symbol: 'RGTI', side: 'buy', qty: 100, type: 'limit', limitPrice: 12 });
    assert.equal(none.status, 422);
    assert.match(String(none.body.detail), /start a replay/);
    assert.equal(((await e('GET', '/v1/clock?profile=sim')).body as { isOpen: boolean }).isOpen, false);

    // Start the replay at 10:00 and pause it on its first quotes.
    assert.equal((await m('POST', '/v1/replay/start', { day: DAY, from: '10:00:00', speed: 1 })).status, 201);
    await until(async () => (((await m('GET', '/v1/sim')).body as { quotes: Record<string, unknown> }).quotes.RGTI ? true : undefined), 'first replayed quote');
    await m('POST', '/v1/replay/control', { action: 'pause' });
    await new Promise((r) => setTimeout(r, 100));
    const q = ((await m('GET', '/v1/sim')).body as { quotes: Record<string, { bid: number; ask: number }> }).quotes.RGTI!;
    assert.equal(((await e('GET', '/v1/clock?profile=sim')).body as { isOpen: boolean }).isOpen, true, 'open while a replay is loaded');

    // Rule 2: a market buy fills whole at the replayed ask.
    const mk = await e('POST', '/v1/orders?profile=sim', { symbol: 'RGTI', side: 'buy', qty: 100, type: 'market' });
    assert.equal(mk.status, 201, JSON.stringify(mk.body));
    const v1 = await until(async () => {
      const v = await lots();
      return v.lots.length === 1 ? v : undefined;
    }, 'lot from the market fill');
    assert.deepEqual([v1.lots[0]!.side, v1.lots[0]!.qty, v1.lots[0]!.entryPrice], ['long', 100, q.ask]);

    // Rule 4: fill-or-kill below the ask is canceled at once; nothing fills.
    const fok = await e('POST', '/v1/orders?profile=sim', { symbol: 'RGTI', side: 'buy', qty: 100, type: 'limit', limitPrice: +(q.ask - 0.1).toFixed(2), allowPartialFill: false });
    assert.equal(fok.status, 201);
    const fokId = String((fok.body.order as { id: string }).id);
    await until(async () => {
      const os = (await e('GET', '/v1/orders?profile=sim&status=all')).body.orders as { id: string; status: string }[];
      return os.find((o) => o.id === fokId && o.status === 'canceled');
    }, 'fill-or-kill canceled');
    assert.equal((await lots()).lots[0]!.qty, 100, 'still the one lot');

    // Rule 4: a resting limit exit above the bid fills at its limit when the rising replay reaches it.
    const target = +(q.bid + 0.05).toFixed(2);
    const ex = await e('POST', '/v1/orders?profile=sim', { intent: 'exit', lotId: v1.lots[0]!.id, symbol: 'RGTI', side: 'sell', qty: 100, type: 'limit', limitPrice: target });
    assert.equal(ex.status, 201, JSON.stringify(ex.body));
    await new Promise((r) => setTimeout(r, 200));
    assert.equal((await lots()).lots.length, 1, 'paused: the replay has not reached it');
    await m('POST', '/v1/replay/control', { action: 'speed', speed: 30 });
    await m('POST', '/v1/replay/control', { action: 'resume' });
    const v2 = await until(async () => {
      const v = await lots();
      return v.lots.length === 0 && v.pairs.length === 1 ? v : undefined;
    }, 'exit filled at its limit');
    assert.deepEqual([v2.pairs[0]!.entryPrice, v2.pairs[0]!.exitPrice, v2.pairs[0]!.pl], [q.ask, target, Math.round((target - q.ask) * 100 * 100) / 100]);

    // The account: cash moved by the two fills; nothing held.
    const acct = ((await e('GET', '/v1/broker?profile=sim')).body.account as { cash: number; equity: number });
    assert.equal(acct.cash, Math.round((100_000 - 100 * q.ask + 100 * target) * 10_000) / 10_000);
    assert.equal(acct.equity, acct.cash);
  } finally {
    await engine.stop();
    await master.stop();
  }
});
