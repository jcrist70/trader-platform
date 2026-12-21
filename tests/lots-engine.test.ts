/**
 * Lots and reconciliation through the order engine (0.7.0, 0.7.1), against the simulated Alpaca:
 * entries and per-lot exits, one direction per symbol, partial fills and fill-or-kill, fills the stream
 * never reported, another program's fills, broker reports that lag, flatten, the import of earlier fills,
 * and day P/L from pairs.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { createClient } from '@tp/client';
import type { LotsView, OrdersEvent, StreamEvent } from '@tp/contracts';
import { openSecretStore } from '@tp/instance';
import { spawnService, tempHome, tokenFor, type Spawned } from './helpers.ts';
import { MOCK_KEYS } from './mock-alpaca.ts';
import { type MockTrading, startMockTrading } from './mock-trading.ts';

async function start(opts: { before?: (m: MockTrading) => Promise<void> | void; partialDefault?: boolean; env?: Record<string, string> } = {}) {
  const mock = await startMockTrading();
  const home = tempHome();
  openSecretStore('test', join(home, 'test'), { TP_SECRET_STORE: 'file' }).set('broker.paper-1', JSON.stringify(MOCK_KEYS));
  writeFileSync(join(home, 'test', 'config', 'profiles.json'), JSON.stringify([{ id: 'paper-1', broker: 'alpaca', account: 'paper', credentialRef: 'broker.paper-1' }]));
  if (opts.partialDefault === false) writeFileSync(join(home, 'test', 'config', 'trading.json'), JSON.stringify({ defaultAllowPartialFill: false }));
  await opts.before?.(mock);
  const engine = await spawnService('order-engine', 'test', home, {
    TP_ALPACA_TRADING_URL: mock.url,
    TP_ALPACA_TRADING_STREAM_URL: mock.streamUrl,
    TP_ALPACA_DATA_URL: mock.url,
    TP_RECONCILE_FAST_MS: '150',
    TP_RECONCILE_SLOW_MS: '300',
    ...opts.env,
  });
  let current: Spawned = engine;
  const tokenOf = () => tokenFor(current.root, 'test', 'order-engine');
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`${current.base}${path}`, { method, headers: { authorization: `Bearer ${tokenOf()}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  };
  const lots = async () => (await call('GET', '/v1/lots')).body as unknown as LotsView;
  const until = async (pred: (v: LotsView) => boolean, what: string, ms = 5000) => {
    const end = Date.now() + ms;
    let v = await lots();
    while (!pred(v)) {
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}: ${JSON.stringify(v)}`);
      await new Promise((r) => setTimeout(r, 50));
      v = await lots();
    }
    return v;
  };
  const events: OrdersEvent[] = [];
  const sub = createClient({ baseUrl: engine.base, token: tokenOf() }).subscribe('orders', { onEvent: (e: StreamEvent) => events.push(e.data as OrdersEvent) });
  // The engine is ready once the broker stream is live.
  const end = Date.now() + 5000;
  while ((await call('GET', '/v1/broker')).body.state !== 'live' && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
  const stop = async () => {
    sub.close();
    await current.stop();
    await mock.stop();
  };
  /** Stop the engine and start it again on the same instance (its saved lots), as a restart does. */
  const restart = async () => {
    await current.stop();
    current = await spawnService('order-engine', 'test', home, {
      TP_ALPACA_TRADING_URL: mock.url,
      TP_ALPACA_TRADING_STREAM_URL: mock.streamUrl,
      TP_ALPACA_DATA_URL: mock.url,
      TP_RECONCILE_FAST_MS: '150',
      TP_RECONCILE_SLOW_MS: '300',
      ...opts.env,
    });
    const t = tokenFor(current.root, 'test', 'order-engine');
    const r = await fetch(`${current.base}/v1/lots`, { headers: { authorization: `Bearer ${t}` } });
    return (await r.json()) as LotsView;
  };
  return { mock, engine, call, lots, until, events, stop, restart, get current() { return current; } };
}

const buy = (qty: number, extra: Record<string, unknown> = {}) => ({ symbol: 'RGTI', side: 'buy', qty, type: 'market', ...extra });
const journal = (e: Spawned) =>
  readdirSync(join(e.root, 'journal')).flatMap((f) => readFileSync(join(e.root, 'journal', f), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>));

test('buy several times, close the lot you choose at your price, the others stay; the other side is refused while lots are open', async () => {
  const h = await start();
  try {
    for (const q of [100, 50, 25]) assert.equal((await h.call('POST', '/v1/orders', buy(q))).status, 201);
    let v = await h.until((x) => x.lots.length === 3, 'three lots');
    assert.deepEqual(v.lots.map((l) => [l.qty, l.side, l.source]), [[100, 'long', 'platform'], [50, 'long', 'platform'], [25, 'long', 'platform']]);

    const refused = await h.call('POST', '/v1/orders', { symbol: 'RGTI', side: 'sell', qty: 10, type: 'market' });
    assert.equal(refused.status, 422);
    assert.match(String(refused.body.detail), /open long lots: exit them/);

    const middle = v.lots[1]!;
    const x = await h.call('POST', '/v1/orders', { symbol: 'RGTI', side: 'sell', qty: 1, type: 'limit', limitPrice: 10.75, intent: 'exit', lotId: middle.id });
    assert.equal(x.status, 201);
    assert.equal(h.mock.lastOrder()?.qty, '50', 'an exit is always the whole lot, whatever qty the client sent');
    v = await h.until((y) => y.lots.some((l) => l.exitWorking), 'exit working');
    const again = await h.call('POST', '/v1/orders', { symbol: 'RGTI', side: 'sell', qty: 50, type: 'market', intent: 'exit', lotId: middle.id });
    assert.match(String(again.body.detail), /already has a working exit/);

    h.mock.fillLimits('RGTI');
    v = await h.until((y) => y.pairs.length === 1, 'the pair');
    assert.deepEqual(v.pairs.map((p) => [p.lotId, p.qty, p.entryPrice, p.exitPrice, p.pl, p.source]), [[middle.id, 50, 10.5, 10.75, 12.5, 'platform']]);
    assert.deepEqual(v.lots.map((l) => l.qty), [100, 25], 'the other lots are untouched');
    const pnl = (await h.call('GET', '/v1/pnl')).body as { realized: number; perSymbol: { closed: number }[] };
    assert.equal(pnl.realized, 12.5);
    assert.equal(pnl.perSymbol[0]!.closed, 50);
    assert.equal((await h.lots()).reconcile.state, 'in-sync');
  } finally {
    await h.stop();
  }
});

test('partial fills build one lot; Full only sends fill-or-kill; the default comes from config/trading.json', async () => {
  const h = await start({ partialDefault: false });
  try {
    await h.call('POST', '/v1/orders', buy(100));
    assert.equal(h.mock.lastOrder()?.time_in_force, 'fok', 'default Full only');
    await h.until((v) => v.lots.length === 1 && v.lots[0]!.qty === 100, 'filled lot');
    h.mock.splitFills(true);
    await h.call('POST', '/v1/orders', buy(100, { allowPartialFill: true }));
    assert.equal(h.mock.lastOrder()?.time_in_force, 'day');
    const v = await h.until((x) => x.lots.length === 2 && x.lots[1]!.qty === 100, 'second lot, two fills');
    assert.equal(v.lots[1]!.entryPrice, 10.508, '60 @ 10.50 and 40 @ 10.52 make one lot');
    const ext = await h.call('POST', '/v1/orders', { symbol: 'RGTI', side: 'buy', qty: 1, type: 'limit', limitPrice: 10, extendedHours: true, allowPartialFill: false });
    assert.match(String(ext.body.detail), /Full only .* extended hours/);
  } finally {
    await h.stop();
  }
});

test('a fill the stream never reported is recovered from the fill history as the exact piece, with a notice', async () => {
  const h = await start();
  try {
    h.mock.splitFills(true);
    h.mock.dropStreamFills(1); // one of the two executions never arrives on the stream
    await h.call('POST', '/v1/orders', buy(100));
    const v = await h.until((x) => x.lots[0]?.qty === 100, 'all 100 shares in the lot');
    assert.equal(v.lots[0]!.entryPrice, 10.508);
    assert.deepEqual(v.lots[0]!.fills.map((f) => [f.qty, f.price, !!f.fromTotals]), [[60, 10.5, false], [40, 10.52, false]], 'both pieces at their own prices');
    assert.ok(h.events.some((e) => e.type === 'notice' && /recovered \d+ shares the update stream missed/.test(e.text)));
    assert.ok(journal(h.engine).some((x) => x.kind === 'lot_filled' && x.cause === 'reconcile'));
  } finally {
    await h.stop();
  }
});

test('without the fill history, a missed fill is recovered from the order totals and marked so', async () => {
  const h = await start();
  try {
    h.mock.refuseFillHistory(true);
    h.mock.splitFills(true);
    h.mock.dropStreamFills(1);
    await h.call('POST', '/v1/orders', buy(100));
    const v = await h.until((x) => x.lots[0]?.qty === 100, 'all 100 shares in the lot');
    assert.equal(v.lots[0]!.entryPrice, 10.508);
    assert.equal(v.lots[0]!.fills.filter((f) => f.fromTotals).length, 1);
    assert.ok(h.events.some((e) => e.type === 'notice' && /from the order total/.test(e.text)));
  } finally {
    await h.stop();
  }
});

test('another program on the account: its buy opens an external lot, its sell closes lots oldest first; both announced', async () => {
  const h = await start();
  try {
    await h.call('POST', '/v1/orders', buy(100));
    await h.until((v) => v.lots.length === 1, 'own lot');
    h.mock.externalFill('RGTI', 'buy', 30, 10.4); // on the stream
    let v = await h.until((x) => x.lots.length === 2, 'external lot');
    assert.deepEqual(v.lots.map((l) => [l.qty, l.source]), [[100, 'platform'], [30, 'external']]);
    h.mock.externalFill('RGTI', 'sell', 110, 10.6, { stream: false }); // only the reports show it
    v = await h.until((x) => x.pairs.length === 2, 'external exits');
    assert.deepEqual(v.pairs.map((p) => [p.qty, p.source]), [[100, 'external'], [10, 'external']]);
    assert.deepEqual(v.lots.map((l) => [l.qty, l.source]), [[20, 'external']]);
    assert.equal(v.reconcile.state, 'in-sync');
    assert.ok(h.events.filter((e) => e.type === 'notice' && /another program on this account/.test(e.text)).length >= 2);
  } finally {
    await h.stop();
  }
});

test('when the broker’s reports lag, the discrepancy is announced at once and clears by itself', async () => {
  const h = await start();
  try {
    h.mock.lagOrderReports(1200);
    h.mock.externalFill('RGTI', 'buy', 40, 10.3, { stream: false });
    const d = await h.until((v) => v.reconcile.state === 'discrepancy', 'discrepancy');
    assert.deepEqual(d.reconcile.symbols, [{ symbol: 'RGTI', broker: 40, platform: 0 }]);
    assert.ok(h.events.some((e) => e.type === 'notice' && e.level === 'error' && /Broker and lots disagree: RGTI broker 40 vs lots 0/.test(e.text)));
    const ok = await h.until((v) => v.reconcile.state === 'in-sync', 'resolved', 6000);
    assert.deepEqual(ok.lots.map((l) => [l.qty, l.source]), [[40, 'external']], 'counted once, from the report, not adopted in the meantime');
    assert.ok(h.events.some((e) => e.type === 'notice' && /agree again/.test(e.text)));
  } finally {
    await h.stop();
  }
});

test('flatten closes every lot of one symbol; flatten all closes every lot and cancels working orders', async () => {
  const h = await start();
  try {
    await h.call('POST', '/v1/orders', buy(100));
    await h.call('POST', '/v1/orders', buy(50));
    await h.call('POST', '/v1/orders', { symbol: 'IONQ', side: 'sell', qty: 10, type: 'market' });
    await h.until((v) => v.lots.length === 3, 'three lots');
    assert.equal((await h.call('POST', '/v1/lots/flatten', { symbol: 'RGTI' })).status, 201);
    let v = await h.until((x) => x.lots.length === 1, 'RGTI flat');
    assert.deepEqual(v.pairs.map((p) => [p.symbol, p.qty, p.source]), [['RGTI', 100, 'flatten'], ['RGTI', 50, 'flatten']]);
    assert.deepEqual(v.lots.map((l) => [l.symbol, l.side]), [['IONQ', 'short']], 'IONQ untouched');

    await h.call('POST', '/v1/orders', buy(20));
    await h.call('POST', '/v1/orders', buy(5, { type: 'limit', limitPrice: 9 }));
    await h.until((x) => x.lots.length === 2, 'RGTI lot again');
    assert.equal((await h.call('POST', '/v1/lots/flatten-all', {})).status, 201);
    v = await h.until((x) => x.lots.length === 0 && x.reconcile.state === 'in-sync', 'all flat');
    assert.equal(h.mock.position('RGTI') + h.mock.position('IONQ'), 0);
  } finally {
    await h.stop();
  }
});

test('first start: today’s earlier fills and open positions are imported as pairs and lots', async () => {
  const h = await start({
    before: async (m) => {
      m.externalFill('RGTI', 'sell', 100, 12.85);
      await new Promise((r) => setTimeout(r, 5));
      m.externalFill('RGTI', 'buy', 100, 12.83);
      await new Promise((r) => setTimeout(r, 5));
      m.externalFill('IONQ', 'buy', 20, 41);
    },
  });
  try {
    const v = await h.until((x) => x.pairs.length === 1 && x.lots.length === 1, 'import');
    assert.deepEqual(v.pairs.map((p) => [p.symbol, p.side, p.qty, p.pl, p.source]), [['RGTI', 'short', 100, 2, 'imported']]);
    assert.deepEqual(v.pairs[0]!.exitFills.map((f) => [f.qty, f.price, !!f.fromTotals]), [[100, 12.83, false]], 'pieces come from the fill history');
    assert.deepEqual(v.lots.map((l) => [l.symbol, l.qty, l.source]), [['IONQ', 20, 'imported']]);
    assert.equal(v.reconcile.state, 'in-sync');
  } finally {
    await h.stop();
  }
});

test('a restart keeps today’s finished orders: a cover that closed an imported short is not counted again', async () => {
  const h = await start({
    before: async (m) => {
      m.externalFill('RGTI', 'sell', 100, 12.85);
      await new Promise((r) => setTimeout(r, 5));
      m.externalFill('RGTI', 'buy', 100, 12.83);
    },
  });
  try {
    await h.until((x) => x.pairs.length === 1 && x.reconcile.state === 'in-sync', 'import');
    await h.restart();
    await new Promise((r) => setTimeout(r, 1200)); // several reconcile passes
    const v = await h.lots();
    assert.deepEqual(v.lots, [], 'no lot made from the cover a second time');
    assert.deepEqual(v.pairs.map((p) => [p.side, p.qty, p.pl]), [['short', 100, 2]]);
    assert.equal(v.reconcile.state, 'in-sync');
  } finally {
    await h.stop();
  }
});

test('a position held from before today is shown as a disagreement, not guessed into a lot; Flatten closes it', async () => {
  const h = await start({
    before: (m) => {
      m.externalFill('IONQ', 'buy', 30, 40);
      m.forgetOrders(); // as if it were bought yesterday: only the position is reported
    },
  });
  try {
    const v = await h.until((x) => x.reconcile.state === 'discrepancy', 'discrepancy');
    assert.equal(v.lots.length, 0, 'no lot is made up');
    assert.deepEqual(v.reconcile.symbols, [{ symbol: 'IONQ', broker: 30, platform: 0 }]);
    assert.match(v.reconcile.message ?? '', /no order today/);
    assert.ok(h.events.some((e) => e.type === 'notice' && e.level === 'error' && /IONQ broker 30 vs lots 0/.test(e.text)));
    assert.equal((await h.call('POST', '/v1/lots/flatten', { symbol: 'IONQ' })).status, 201);
    const done = await h.until((x) => x.reconcile.state === 'in-sync', 'flattened, in sync');
    assert.equal(h.mock.position('IONQ'), 0);
    assert.equal(done.pairs.length, 0, 'no entry price is known, so no trade is invented');
  } finally {
    await h.stop();
  }
});

test('first start imports a cover that filled in two pieces as two pieces', async () => {
  const h = await start({
    before: async (m) => {
      m.externalFill('RGTI', 'sell', 100, 12.85);
      await new Promise((r) => setTimeout(r, 5));
      m.splitFills(true);
      m.externalFill('RGTI', 'buy', 100, 12.83);
    },
  });
  try {
    const v = await h.until((x) => x.pairs.length === 1, 'import');
    assert.equal(v.pairs[0]!.exitFills.length, 2);
    assert.ok(v.pairs[0]!.exitFills.every((f) => !f.fromTotals));
    assert.equal(v.pairs[0]!.qty, 100);
  } finally {
    await h.stop();
  }
});

test('a flatten that fills in two pieces is one trade per lot listing both pieces', async () => {
  const h = await start();
  try {
    await h.call('POST', '/v1/orders', buy(100));
    await h.until((v) => v.lots.length === 1, 'lot');
    h.mock.splitFills(true);
    await h.call('POST', '/v1/lots/flatten', { symbol: 'RGTI' });
    const v = await h.until((x) => x.lots.length === 0 && x.pairs.length === 1 && x.pairs[0]!.exitFills.length === 2, 'flattened in two pieces');
    assert.deepEqual(v.pairs[0]!.exitFills.map((f) => f.qty), [60, 40]);
    assert.equal(v.pairs[0]!.qty, 100);
  } finally {
    await h.stop();
  }
});

test('flatten all while a fill is still unreported: the late report pairs with the flatten, no phantom lot', async () => {
  const h = await start();
  try {
    await h.call('POST', '/v1/orders', buy(100));
    await h.until((v) => v.lots.length === 1, 'lot');
    h.mock.lagOrderReports(1200);
    h.mock.externalFill('RGTI', 'buy', 20, 10.4, { stream: false });
    assert.equal((await h.call('POST', '/v1/lots/flatten-all', {})).status, 201);
    const v = await h.until((x) => x.reconcile.state === 'in-sync' && x.lots.length === 0 && x.pairs.length === 2, 'flat, both paired', 6000);
    assert.deepEqual(v.pairs.map((p) => [p.qty, p.entryPrice, p.source]).sort(), [[100, 10.5, 'flatten'], [20, 10.4, 'flatten']]);
    assert.equal(h.mock.position('RGTI'), 0);
  } finally {
    await h.stop();
  }
});
