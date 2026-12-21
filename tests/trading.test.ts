/**
 * Paper trading through the order engine (0.5.0) against a simulated Alpaca: orders, fills, positions,
 * cancels, the rules and risk gate, broker refusals, the execution journal, and browser access limited to
 * the instance's own master.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { createClient } from '@tp/client';
import type { OrdersEvent, StreamEvent } from '@tp/contracts';
import { openSecretStore } from '@tp/instance';
import { spawnService, tempHome, tokenFor, waitFor, type Spawned } from './helpers.ts';
import { MOCK_KEYS } from './mock-alpaca.ts';
import { startMockTrading, type MockTrading } from './mock-trading.ts';

const setup = (home: string, withProfile = true) => {
  openSecretStore('test', join(home, 'test'), { TP_SECRET_STORE: 'file' }).set('broker.paper-1', JSON.stringify(MOCK_KEYS));
  if (withProfile) writeFileSync(join(home, 'test', 'config', 'profiles.json'), JSON.stringify([{ id: 'paper-1', broker: 'alpaca', account: 'paper', credentialRef: 'broker.paper-1' }]));
};
const envFor = (m: MockTrading) => ({ TP_ALPACA_TRADING_URL: m.url, TP_ALPACA_TRADING_STREAM_URL: m.streamUrl, TP_ALPACA_DATA_URL: m.url, TP_PROFILE_POLL_MS: '200' });

function engineApi(e: Spawned) {
  const token = tokenFor(e.root, 'test', 'order-engine');
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`${e.base}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  };
  return { token, get: (p: string) => call('GET', p), post: (p: string, b: unknown) => call('POST', p, b) };
}

async function pollBroker(a: ReturnType<typeof engineApi>, want: string) {
  const end = Date.now() + 5000;
  for (;;) {
    const r = await a.get('/v1/broker');
    if (r.body.state === want) return r.body;
    if (Date.now() > end) throw new Error(`broker stayed ${String(r.body.state)}: ${String(r.body.message ?? '')}`);
    await new Promise((x) => setTimeout(x, 100));
  }
}

const journal = (e: Spawned) => {
  const dir = join(e.root, 'journal');
  return readdirSync(dir).flatMap((f) => readFileSync(join(dir, f), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>));
};

describe('paper trading', () => {
  const home = tempHome();
  let mock: MockTrading;
  let engine: Spawned;
  let master: Spawned;
  before(async () => {
    mock = await startMockTrading();
    master = await spawnService('master', 'test', home);
    setup(home);
    engine = await spawnService('order-engine', 'test', home, envFor(mock));
  });
  after(async () => {
    await engine?.stop();
    await master?.stop();
    await mock?.stop();
  });

  test('the order engine connects to the paper account and reports it', async () => {
    const b = await pollBroker(engineApi(engine), 'live');
    assert.equal((b.profile as { id: string }).id, 'paper-1');
    assert.equal((b.account as { buyingPower: number }).buyingPower, 400000);
  });

  test('a market buy is sent, filled, and shows as a position; every step is journaled with its time', async () => {
    const a = engineApi(engine);
    const c = createClient({ baseUrl: engine.base, token: a.token });
    const got: OrdersEvent[] = [];
    const sub = c.subscribe('orders', { onEvent: (e: StreamEvent) => got.push(e.data as OrdersEvent) });
    await new Promise((r) => setTimeout(r, 150));
    const clientTs = new Date().toISOString();
    const r = await a.post('/v1/orders', { symbol: 'RGTI', side: 'buy', qty: 100, type: 'market', clientTs });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const orderId = (r.body.order as { id: string }).id;
    await waitFor(() => (got.some((e) => e.type === 'positions' && e.positions.some((p) => p.symbol === 'RGTI' && p.qty === 100)) ? true : undefined));
    sub.close();
    const fill = got.find((e) => e.type === 'fill');
    assert.deepEqual(fill && fill.type === 'fill' && [fill.orderId, fill.qty, fill.price, fill.positionQty], [orderId, 100, 10.5, 100]);
    assert.ok(got.some((e) => e.type === 'order' && e.event === 'new'));

    const j = journal(engine).filter((x) => x.clientOrderId === (r.body.order as { clientOrderId: string }).clientOrderId);
    assert.deepEqual(j.map((x) => x.kind === 'update' ? `update:${x.event}` : x.kind), ['request', 'sent', 'accepted', 'update:new', 'update:fill']);
    assert.ok(j.every((x) => x.kind === 'accepted' || x.clientTs === clientTs), 'the click time travels with the order');
    assert.equal(typeof j.find((x) => x.kind === 'accepted')!.ackMs, 'number');
    assert.equal(j.find((x) => x.event === 'fill')!.price, 10.5);
    const pos = await a.get('/v1/positions');
    assert.deepEqual((pos.body.positions as { symbol: string; qty: number }[]).map((p) => [p.symbol, p.qty]), [['RGTI', 100]]);
  });

  test('a resting limit order can be canceled', async () => {
    const a = engineApi(engine);
    const r = await a.post('/v1/orders', { symbol: 'RGTI', side: 'buy', qty: 10, type: 'limit', limitPrice: 9.5 });
    assert.equal(r.status, 201);
    const id = (r.body.order as { id: string }).id;
    const open = await a.get('/v1/orders?status=open');
    assert.ok((open.body.orders as { id: string }[]).some((o) => o.id === id));
    assert.equal((await a.post('/v1/orders/cancel', { id })).status, 202);
    await waitFor(() => (journal(engine).some((x) => x.orderId === id && x.event === 'canceled') ? true : undefined));
  });

  test('the rules and risk gate refuse before anything reaches the broker', async () => {
    const a = engineApi(engine);
    const before = mock.ordersReceived();
    const cases: [unknown, RegExp][] = [
      [{ symbol: 'RGTI', side: 'buy', qty: 5000, type: 'market' }, /over this instance's limit of 1000 shares/],
      [{ symbol: 'RGTI', side: 'buy', qty: 100, type: 'limit', limitPrice: 600 }, /order value \$60000 is over .* \$50000/],
      [{ symbol: 'RGTI', side: 'buy', qty: 10, type: 'limit' }, /needs a limit price/],
      [{ symbol: 'RGTI', side: 'buy', qty: 10, type: 'market', extendedHours: true }, /extended hours needs a limit order/],
      [{ symbol: 'rgti!', side: 'buy', qty: 10, type: 'market' }, /symbol/],
      [{ symbol: 'RGTI', side: 'buy', qty: 1.5, type: 'market' }, /qty/],
    ];
    for (const [body, why] of cases) {
      const r = await a.post('/v1/orders', body);
      assert.equal(r.status, 422, JSON.stringify(body));
      assert.match(String(r.body.detail), why);
    }
    assert.equal(mock.ordersReceived(), before, 'no refused order reached the broker');
    assert.ok(journal(engine).filter((x) => x.kind === 'refused').length >= 4);
  });

  test('a broker refusal comes back in the broker’s words and is journaled', async () => {
    const a = engineApi(engine);
    const r = await a.post('/v1/orders', { symbol: 'REJECT', side: 'buy', qty: 1, type: 'limit', limitPrice: 1 });
    assert.equal(r.status, 422);
    assert.match(String(r.body.detail), /insufficient buying power/);
    assert.ok(journal(engine).some((x) => x.kind === 'broker_error'));
  });

  test('flatten closes a long, cover closes a short, flatten all closes everything and cancels open orders', async () => {
    const a = engineApi(engine);
    const positions = async () => ((await a.get('/v1/positions')).body.positions as { symbol: string; qty: number }[]).map((p) => [p.symbol, p.qty]);
    const settle = async (want: unknown[]) => {
      const end = Date.now() + 3000;
      let got: unknown[] = [];
      while (Date.now() < end) {
        got = await positions();
        if (JSON.stringify(got) === JSON.stringify(want)) return;
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.deepEqual(got, want);
    };
    await settle([['RGTI', 100]]); // from the market buy above
    const r = await a.post('/v1/positions/close', { symbol: 'RGTI', clientTs: new Date().toISOString() });
    assert.equal(r.status, 201);
    assert.deepEqual([(r.body.order as { side: string }).side, (r.body.order as { qty: number }).qty], ['sell', 100]);
    await settle([]);
    assert.equal((await a.post('/v1/positions/close', { symbol: 'RGTI' })).status, 404, 'nothing to close');

    assert.equal((await a.post('/v1/orders', { symbol: 'IONQ', side: 'sell', qty: 50, type: 'market' })).status, 201);
    await settle([['IONQ', -50]]);
    const cover = await a.post('/v1/positions/close', { symbol: 'IONQ' });
    assert.deepEqual([(cover.body.order as { side: string }).side, (cover.body.order as { qty: number }).qty], ['buy', 50], 'a short is covered with a buy');
    await settle([]);

    await a.post('/v1/orders', { symbol: 'RGTI', side: 'buy', qty: 20, type: 'market' });
    await a.post('/v1/orders', { symbol: 'IONQ', side: 'sell', qty: 10, type: 'market' });
    const resting = await a.post('/v1/orders', { symbol: 'RGTI', side: 'buy', qty: 5, type: 'limit', limitPrice: 9 });
    await settle([['RGTI', 20], ['IONQ', -10]]);
    const all = await a.post('/v1/positions/close-all', {});
    assert.equal(all.status, 201);
    await settle([]);
    const restingId = (resting.body.order as { id: string }).id;
    await waitFor(() => (journal(engine).some((x) => x.orderId === restingId && x.event === 'canceled') ? true : undefined));
    const kinds = journal(engine).map((x) => x.kind);
    for (const k of ['flatten_request', 'flatten_all_request', 'flatten_all_sent']) assert.ok(kinds.includes(k), k);
    assert.ok(journal(engine).some((x) => x.kind === 'sent' && x.what === 'flatten'));
    const pnl = await a.get('/v1/pnl');
    assert.equal(pnl.status, 200);
    assert.equal(pnl.body.total, 0, 'the simulator fills everything at 10.50, so the day nets to zero');
    assert.ok((pnl.body.perSymbol as { symbol: string }[]).some((x) => x.symbol === 'IONQ'));
  });

  test('browsers: only this instance’s master page may call the order engine', async () => {
    const pre = (origin: string) => fetch(`${engine.base}/v1/orders`, { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'POST' } });
    const good = await pre(`http://127.0.0.1:${master.port}`);
    assert.equal(good.status, 204);
    assert.equal(good.headers.get('access-control-allow-origin'), `http://127.0.0.1:${master.port}`);
    assert.equal((await pre('https://evil.example')).status, 403);
    const blocked = await new Promise<string>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${engine.port}/ws?channel=orders&token=${engineApi(engine).token}`, { headers: { origin: 'https://evil.example' } } as never);
      ws.onopen = () => {
        ws.close();
        resolve('open');
      };
      ws.onerror = () => resolve('refused');
    });
    assert.equal(blocked, 'refused');
  });
});

test('without a usable profile the order engine says what to run', async () => {
  const mock = await startMockTrading();
  const home = tempHome();
  const engine = await spawnService('order-engine', 'test', home, envFor(mock));
  try {
    const a = engineApi(engine);
    const r = await a.post('/v1/orders', { symbol: 'RGTI', side: 'buy', qty: 1, type: 'market' });
    assert.equal(r.status, 409);
    assert.match(String(r.body.detail), /pnpm profiles add paper-1 --account paper/);
    setup(home);
    await pollBroker(a, 'live');
  } finally {
    await engine.stop();
    await mock.stop();
  }
});
