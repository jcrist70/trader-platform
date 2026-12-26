/**
 * Trader v01's screens on the platform (0.15.0, ADR-0021): the master serves and builds them, the volume split
 * comes from the day's recorded trades and quotes, and the mapping from platform data to Trader's shapes holds.
 */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { openSecretStore } from '@tp/instance';
import * as map from '../apps/trader/src/platform/mapping.ts';
import { etDay } from '../services/master/src/market/recorder.ts';
import { spawnService, tempHome, tokenFor } from './helpers.ts';
import { MOCK_KEYS, startMockAlpaca } from './mock-alpaca.ts';

test('platform data in Trader’s shapes: ledger rows, totals, account, bars', () => {
  const lot = { id: 'L1', symbol: 'RGTI', side: 'long' as const, qty: 60, entryQty: 100, entryPrice: 12.4, openedAt: '2026-12-22T15:00:00Z', source: 'platform' as const, entryOrderId: 'o1', fills: [] };
  const pair = { id: 'P1', lotId: 'L1', symbol: 'RGTI', side: 'long' as const, qty: 40, entryPrice: 12.4, exitPrice: 12.5, pl: 4, openedAt: '2026-12-22T15:00:00Z', closedAt: '2026-12-22T15:05:00Z', source: 'platform' as const, entryFills: [], exitFills: [] };
  const loss = { ...pair, id: 'P2', exitPrice: 12.3, pl: -4, closedAt: '2026-12-22T15:06:00Z' };
  const rows = map.ledger({ lots: [lot], pairs: [pair, loss] });
  assert.deepEqual(rows.map((r) => [r.id, r.status, r.qty, r.exitPrice, r.pl]), [['P2', 'closed', 40, 12.3, -4], ['P1', 'closed', 40, 12.5, 4], ['L1', 'open', 60, null, null]]);
  const acct = map.account({ profileId: 'paper-1', account: 'paper', status: 'ACTIVE', equity: 100_100, lastEquity: 100_000, cash: 1, buyingPower: 2 });
  assert.deepEqual([acct.isPaper, acct.lastEquity, acct.accountNumber], [true, 100_000, 'paper-1']);
  const t = map.totals({ lots: [lot], pairs: [pair, loss] }, { symbol: 'RGTI', bid: 12.45, ask: 12.46, ts: 0 }, acct);
  assert.deepEqual(t, { dailyP: 4, dailyL: -4, plRatio: 1, dailyChange: 100, openDollarTotal: 744, openPl: 3, winCount: 1, lossCount: 1 });
  assert.equal(map.totals({ lots: [], pairs: [] }, null, map.account({ profileId: 'x', account: 'live', status: '', equity: 5, cash: 0, buyingPower: 0 })).dailyChange, 0, 'no previous equity: no change invented');
  assert.deepEqual(map.chartBar({ t: '2026-12-22T14:30:00Z', o: 1, h: 2, l: 0.5, c: 1.5, v: 10 }), { time: 1797949800, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 });
});

test('the master serves Trader’s screens and the day’s volume split from its recording', async () => {
  const mock = await startMockAlpaca({ feeds: ['sip', 'iex'] });
  const home = tempHome();
  openSecretStore('test', join(home, 'test'), { TP_SECRET_STORE: 'file' }).set('data.alpaca', JSON.stringify(MOCK_KEYS));
  // Today's tape for RGTI: trades on both sides of the quote.
  const day = etDay(new Date().toISOString());
  const dir = join(home, 'store', 'tapes', 'sip', day, 'RGTI');
  mkdirSync(dir, { recursive: true });
  const minute = Math.floor(Date.now() / 60_000) * 60_000 - 120_000;
  const at = (s: number) => new Date(minute + s * 1000).toISOString();
  writeFileSync(join(dir, 'quotes.jsonl'), [0, 10, 20].map((s) => JSON.stringify({ type: 'quote', symbol: 'RGTI', bid: 12.4, bidSize: 1, ask: 12.42, askSize: 1, ts: at(s), rx: at(s) })).join('\n') + '\n');
  writeFileSync(join(dir, 'trades.jsonl'), [[1, 12.42, 100], [11, 12.4, 300], [21, 12.42, 50]].map(([s, p, z]) => JSON.stringify({ type: 'trade', symbol: 'RGTI', price: p, size: z, ts: at(s!), rx: at(s!) })).join('\n') + '\n');
  const master = await spawnService('master', 'test', home, { TP_ALPACA_STREAM_BASE: mock.streamBase, TP_ALPACA_DATA_URL: mock.dataUrl });
  try {
    const page = await fetch(`${master.base}/trader`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /<script type="module" src="\/trader\/app.js">/);
    const js = await fetch(`${master.base}/trader/app.js`);
    assert.equal(js.status, 200);
    const code = await js.text();
    assert.ok(code.length > 200_000, `bundle ${code.length} bytes`);
    assert.match(code, /Not signed in/);
    assert.match(code, /\/c\/order-engine/, 'behind the gateway: the order engine on the same address (0.20.0)');
    assert.ok((await (await fetch(`${master.base}/trader/app.css`)).text()).length > 1000);

    const token = tokenFor(master.root, 'test', 'master');
    const r = await fetch(`${master.base}/v1/market/dualvol?symbol=RGTI`, { headers: { authorization: `Bearer ${token}` } });
    const pack = (await r.json()) as { trades: number; quotes: number; lrClassified: number; leeReady: { buyVol: number; sellVol: number }[] };
    assert.equal(r.status, 200, JSON.stringify(pack));
    assert.deepEqual([pack.trades, pack.quotes, pack.lrClassified], [3, 3, 3]);
    const buy = pack.leeReady.reduce((a, b) => a + b.buyVol, 0);
    const sell = pack.leeReady.reduce((a, b) => a + b.sellVol, 0);
    assert.deepEqual([buy, sell], [150, 300], 'at the ask is a buy, at the bid a sell');
  } finally {
    await master.stop();
    await mock.stop();
  }
});

test('Trader’s order buttons go through the order engine’s own path (0.15.1): entry at the button price, exit at market', async () => {
  const { startMockTrading } = await import('./mock-trading.ts');
  const { platformApi } = await import('../apps/trader/src/platform/api.ts');
  const md = await startMockAlpaca({ feeds: ['sip', 'iex'] });
  const mock = await startMockTrading();
  const home = tempHome();
  const store = openSecretStore('test', join(home, 'test'), { TP_SECRET_STORE: 'file' });
  store.set('data.alpaca', JSON.stringify(MOCK_KEYS));
  store.set('broker.paper-1', JSON.stringify(MOCK_KEYS));
  writeFileSync(join(home, 'test', 'config', 'profiles.json'), JSON.stringify([{ id: 'paper-1', broker: 'alpaca', account: 'paper', credentialRef: 'broker.paper-1' }]));
  const master = await spawnService('master', 'test', home, { TP_ALPACA_STREAM_BASE: md.streamBase, TP_ALPACA_DATA_URL: md.dataUrl });
  const engine = await spawnService('order-engine', 'test', home, { TP_ALPACA_TRADING_URL: mock.url, TP_ALPACA_TRADING_STREAM_URL: mock.streamUrl, TP_ALPACA_DATA_URL: mock.url, TP_RECONCILE_FAST_MS: '150', TP_RECONCILE_SLOW_MS: '300', TP_RECORD_FLUSH_MS: '100' });
  const eTok = tokenFor(engine.root, 'test', 'order-engine');
  const until = async <T>(f: () => T | undefined | Promise<T | undefined>, what: string, ms = 5000): Promise<T> => {
    const end = Date.now() + ms;
    for (;;) {
      const v = await f();
      if (v) return v;
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  let closeApi: (() => void) | undefined;
  try {
    await until(async () => ((await (await fetch(`${engine.base}/v1/broker`, { headers: { authorization: `Bearer ${eTok}` } })).json()) as { state: string }).state === 'live', 'broker live');
    const api = platformApi({ master: { base: master.base, token: tokenFor(master.root, 'test', 'master') }, engine: { base: engine.base, token: eTok } });
    closeApi = api.close;
    const states: { orderId: string; state: string; side: string; message?: string }[] = [];
    api.onOrderState((e) => states.push(e));
    const req = { symbol: 'RGTI', qty: 100, tol: 0.01, allowPartialFill: true, clickBid: 12.4, clickAsk: 12.42, smartEntryPricing: false, entrySampleMs: 0 };

    const long = await api.orderLong(req);
    assert.ok(long.ok && long.orderId, long.error ?? "no order id");
    const sent = mock.lastOrder()!;
    assert.deepEqual([sent.side, sent.type, Number(sent.limit_price), Number(sent.qty), sent.time_in_force], ['buy', 'limit', 12.42, 100, 'day'], 'limit at the price on the Long button, a day order');
    await until(() => states.find((s) => s.orderId === long.orderId && s.state === 'submitted'), 'submitted');
    mock.fillLimits('RGTI');
    const filled = await until(() => states.find((s) => s.orderId === long.orderId && s.state === 'filled'), 'filled');
    assert.equal(filled.side, 'long');
    assert.match(filled.message!, /LONG 100 RGTI @ 12\.42/);

    const row = await until(async () => (await api.ledgerList()).find((r) => r.status === 'open'), 'open lot');
    const sell = await api.orderSell(row.id);
    assert.ok(sell.ok && sell.orderId, sell.error ?? "no order id");
    assert.deepEqual([mock.lastOrder()!.side, mock.lastOrder()!.type, Number(mock.lastOrder()!.qty)], ['sell', 'market', 100], 'the lot is closed whole, at market');
    const out = await until(() => states.find((s) => s.orderId === sell.orderId && s.state === 'filled'), 'exit filled');
    assert.equal(out.side, 'long', 'a sell that closes a long is reported on the long side');
    await until(async () => (await api.ledgerList()).some((r) => r.status === 'closed') && !(await api.ledgerList()).some((r) => r.status === 'open'), 'lot closed into a pair');

    // Export Fills (0.15.3): today's executions from the record, in v01's fill-journal shape.
    const mTok = tokenFor(master.root, 'test', 'master');
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const fills = await until(async () => {
      const rec = (await (await fetch(`${master.base}/v1/record?day=${day}`, { headers: { authorization: `Bearer ${mTok}` } })).json()) as { events: map.RecordLine[] };
      const lv = (await (await fetch(`${engine.base}/v1/lots`, { headers: { authorization: `Bearer ${eTok}` } })).json()) as { pairs: { pl: number; closedBy?: string }[] };
      const f = map.fillJournal(rec.events, lv.pairs);
      return f.length >= 2 ? f : undefined;
    }, 'both executions in the record', 8000);
    assert.deepEqual(fills.map((f) => [f.kind, f.side, f.filledQty, f.clickPrice, f.fillPrice, f.edgeCents]), [['entry', 'long', 100, 12.42, 12.42, 0], ['exit', 'long', 100, null, 10.5, null]]);
    assert.equal(fills[1]!.pl, Math.round((10.5 - 12.42) * 100 * 100) / 100, 'the exit carries the P/L of the pair it closed');

    // Each line names its screen (0.16.7): Live Trader's orders are `trader`; an order with no x-tp-screen is `desk`.
    const appsOf = async () => ((await (await fetch(`${master.base}/v1/record?day=${day}`, { headers: { authorization: `Bearer ${mTok}` } })).json()) as { events: { app: string; payload: { kind: string; clientOrderId?: string } }[] }).events;
    assert.deepEqual([...new Set((await appsOf()).filter((e) => ['request', 'sent', 'update'].includes(e.payload.kind)).map((e) => e.app))], ['trader']);
    const desk = await fetch(`${engine.base}/v1/orders`, { method: 'POST', headers: { authorization: `Bearer ${eTok}`, 'content-type': 'application/json' }, body: JSON.stringify({ symbol: 'RGTI', side: 'buy', qty: 1, type: 'limit', limitPrice: 12.42 }) });
    assert.equal(desk.status, 201, await desk.clone().text());
    const deskOrder = ((await desk.json()) as { order: { id: string; clientOrderId: string } }).order;
    const deskCid = deskOrder.clientOrderId;
    await until(async () => ((await appsOf()).some((e) => e.payload.clientOrderId === deskCid && e.payload.kind === 'sent' && e.app === 'desk') ? true : undefined), 'the desk order recorded as desk');
    assert.equal((await fetch(`${engine.base}/v1/orders/cancel`, { method: 'POST', headers: { authorization: `Bearer ${eTok}`, 'content-type': 'application/json' }, body: JSON.stringify({ id: deskOrder.id }) })).status, 202);
    await until(async () => ((await appsOf()).some((e) => e.payload.kind === 'update' && (e.payload as { orderId?: string; event?: string }).orderId === deskOrder.id && (e.payload as { event?: string }).event === 'canceled') ? true : undefined), 'desk order canceled');

    const before = mock.ordersReceived();
    assert.match((await api.orderBracketLong({ ...req, stopLoss: { enabled: true, mode: 'delta', value: 0.1 }, takeProfit: { enabled: false, mode: 'delta', value: 0 } })).error!, /Stop loss and take profit are not in/);
    assert.equal((await api.orderSell('not-a-lot')).ok, false);
    assert.equal(mock.ordersReceived(), before, 'refused here: nothing reached the broker');

    const short = await api.orderShort({ ...req, allowPartialFill: false });
    assert.ok(short.ok, short.error ?? "no order id");
    assert.deepEqual([mock.lastOrder()!.side, Number(mock.lastOrder()!.limit_price), mock.lastOrder()!.time_in_force], ['sell', 12.4, 'fok'], 'Full only: fill-or-kill at the bid on the Short button');
    if (!states.some((s) => s.orderId === short.orderId && s.state === 'canceled')) {
      assert.ok((await api.orderCancel(short.orderId!)).ok);
      await until(() => states.find((s) => s.orderId === short.orderId && s.state === 'canceled'), 'canceled');
    }
  } finally {
    closeApi?.();
    await engine.stop();
    await master.stop();
    await mock.stop();
    await md.stop();
  }
});

test('fill journal from the record: partial pieces, click and edge on entries, P/L on the closing exit', () => {
  const ev = (payload: Record<string, unknown>, ts = '2026-12-22T15:00:00Z') => ({ ts, payload });
  const events = [
    ev({ kind: 'sent', clientOrderId: 'a', what: 'entry', symbol: 'RGTI', side: 'sell', qty: 1000, type: 'limit', limitPrice: 11.61, timeInForce: 'day' }),
    ev({ kind: 'update', event: 'partial_fill', clientOrderId: 'a', orderId: 'A', symbol: 'RGTI', qty: 400, price: 11.62, brokerTs: '2026-12-22T15:00:01Z' }),
    ev({ kind: 'update', event: 'fill', clientOrderId: 'a', orderId: 'A', symbol: 'RGTI', qty: 600, price: 11.61, brokerTs: '2026-12-22T15:00:02Z' }),
    ev({ kind: 'sent', clientOrderId: 'b', what: 'exit', symbol: 'RGTI', side: 'buy', qty: 1000, type: 'market', timeInForce: 'day' }),
    ev({ kind: 'update', event: 'fill', clientOrderId: 'b', orderId: 'B', symbol: 'RGTI', qty: 1000, price: 11.55, brokerTs: '2026-12-22T15:03:00Z' }),
    ev({ kind: 'update', event: 'fill', clientOrderId: 'elsewhere', orderId: 'X', symbol: 'RGTI', qty: 5, price: 11, brokerTs: '2026-12-22T15:04:00Z' }),
  ];
  const f = map.fillJournal(events, [{ pl: 24, closedBy: 'b' }, { pl: 36, closedBy: 'b' }]);
  assert.deepEqual(f.map((x) => [x.kind, x.side, x.filledQty, x.partial, x.clickPrice, x.edgeCents, x.pl]), [
    ['entry', 'short', 400, true, 11.61, 1, null],
    ['entry', 'short', 600, false, 11.61, 0, null],
    ['exit', 'short', 1000, false, null, null, 60],
  ]);
});

test('two accounts in one order engine (0.15.4): each request names its account, every event says whose it is, the page switches', async () => {
  const { startMockTrading } = await import('./mock-trading.ts');
  const { platformApi } = await import('../apps/trader/src/platform/api.ts');
  const { readFileSync, readdirSync } = await import('node:fs');
  const md = await startMockAlpaca({ feeds: ['sip', 'iex'] });
  const mock = await startMockTrading();
  const home = tempHome();
  const store = openSecretStore('test', join(home, 'test'), { TP_SECRET_STORE: 'file' });
  store.set('data.alpaca', JSON.stringify(MOCK_KEYS));
  store.set('broker.paper-1', JSON.stringify(MOCK_KEYS));
  store.set('broker.paper-2', JSON.stringify(MOCK_KEYS));
  writeFileSync(join(home, 'test', 'config', 'profiles.json'), JSON.stringify([
    { id: 'paper-1', broker: 'alpaca', account: 'paper', credentialRef: 'broker.paper-1' },
    { id: 'paper-2', broker: 'alpaca', account: 'paper', credentialRef: 'broker.paper-2' },
  ]));
  const master = await spawnService('master', 'test', home, { TP_ALPACA_STREAM_BASE: md.streamBase, TP_ALPACA_DATA_URL: md.dataUrl });
  const engine = await spawnService('order-engine', 'test', home, { TP_ALPACA_TRADING_URL: mock.url, TP_ALPACA_TRADING_STREAM_URL: mock.streamUrl, TP_ALPACA_DATA_URL: mock.url, TP_RECONCILE_FAST_MS: '150', TP_RECONCILE_SLOW_MS: '300' });
  const eTok = tokenFor(engine.root, 'test', 'order-engine');
  const call = async (path: string) => {
    const r = await fetch(`${engine.base}${path}`, { headers: { authorization: `Bearer ${eTok}` } });
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  };
  const until = async <T>(f: () => T | undefined | Promise<T | undefined>, what: string, ms = 6000): Promise<T> => {
    const end = Date.now() + ms;
    for (;;) {
      const v = await f();
      if (v) return v;
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  let closeApi: (() => void) | undefined;
  try {
    const live = async (q: string) => ((await call(`/v1/broker${q}`)).body as { state: string; profile?: { id: string } });
    await until(async () => (await live('')).state === 'live' && (await live('?profile=paper-2')).state === 'live', 'both accounts live');
    assert.equal((await live('')).profile?.id, 'paper-1', 'no profile named: the first account, as before');
    assert.equal((await live('?profile=paper-2')).profile?.id, 'paper-2');
    assert.equal((await call('/v1/lots?profile=paper-9')).status, 404, 'an unknown account is refused');

    const api = platformApi({ master: { base: master.base, token: tokenFor(master.root, 'test', 'master') }, engine: { base: engine.base, token: eTok } });
    closeApi = api.close;
    const d = await api.defaultsGet();
    assert.deepEqual(d.availableProfiles.map((p) => [p.id, p.label]), [[1, 'paper-1'], [2, 'paper-2']]);
    assert.equal(d.controlProfile, 1);
    const sw = await api.controlProfileSet(2);
    assert.deepEqual([sw.profileId, sw.label, sw.headerBgColor], [2, 'paper-2', '#3b1860'], 'v01’s account-2 colours');
    const r = await api.orderLong({ symbol: 'RGTI', qty: 100, tol: 0.01, allowPartialFill: true, clickBid: 12.4, clickAsk: 12.42, smartEntryPricing: false, entrySampleMs: 0 });
    assert.ok(r.ok, r.error ?? 'no order id');
    // The order is account 2's: its journal line says so, and account 2's lots hold the working entry.
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const jdir = join(engine.root, 'journal');
    await until(() => readdirSync(jdir).length > 0, 'journal');
    const lines = readFileSync(join(jdir, `${day}.jsonl`), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { kind: string; account?: string });
    assert.equal(lines.find((l) => l.kind === 'request')?.account, 'paper-2');
    mock.fillLimits('RGTI');
    const lots2 = await until(async () => {
      const v = (await call('/v1/lots?profile=paper-2')).body as { lots: { source: string }[] };
      return v.lots.some((l) => l.source === 'platform') ? v : undefined;
    }, 'account 2 lot');
    assert.equal(lots2.lots.filter((l) => l.source === 'platform').length, 1);
    const own1 = ((await call('/v1/lots')).body as { lots: { source: string }[] }).lots.filter((l) => l.source === 'platform');
    assert.equal(own1.length, 0, 'account 1 did not send it');
  } finally {
    closeApi?.();
    await engine.stop();
    await master.stop();
    await mock.stop();
    await md.stop();
  }
});
