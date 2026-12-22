/**
 * The record (R1, ADR-0020): apps append decisions, order states and executions through the master with a
 * narrow token; appending is idempotent; credentials never enter it; the master's other routes stay closed to
 * that token.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { openSecretStore } from '@tp/instance';
import { spawnService, tempHome, tokenFor } from './helpers.ts';

const ev = (id: string, kind: string, payload: Record<string, unknown>, ts = '2026-12-22T15:31:02.120Z') => ({ id, app: 'trader-v01', appVersion: '0.1.0', account: '1', kind, ts, symbol: 'RGTI', payload });

test('apps append to the record with token.record; ids are kept once; credentials are refused', async () => {
  const home = tempHome();
  const master = await spawnService('master', 'test', home);
  try {
    const recordToken = openSecretStore('test', master.root, { TP_SECRET_STORE: 'file' }).get('token.record');
    assert.ok(recordToken && recordToken.length === 64, 'the master made a record token');
    const masterToken = tokenFor(master.root, 'test', 'master');
    const call = async (method: string, path: string, token: string, body?: unknown) => {
      const r = await fetch(`${master.base}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
      return { status: r.status, body: (await r.json()) as Record<string, unknown> };
    };
    const decision = ev('t1-decision', 'decision', { action: 'long', qty: 100, tol: 0.01, clickBid: 12.4, clickAsk: 12.41 });
    const fill = ev('t1-journal', 'journal', { kind: 'entry', outcome: 'filled', side: 'long', orderQty: 100, filledQty: 100, clickPrice: 12.41, fillPrice: 12.41, brokerOrderId: 'o-1' }, '2026-12-22T15:31:02.480Z');
    assert.deepEqual((await call('POST', '/v1/record', recordToken, { events: [decision, fill] })).body, { accepted: 2, duplicates: 0 });
    assert.deepEqual((await call('POST', '/v1/record', recordToken, { events: [fill, ev('t1-state', 'order-state', { orderId: 'o-1', state: 'filled' })] })).body, { accepted: 1, duplicates: 1 }, 'a resend is ignored');

    const day = await call('GET', '/v1/record?day=2026-12-22', masterToken);
    assert.deepEqual((day.body.events as { id: string }[]).map((e) => e.id), ['t1-decision', 't1-journal', 't1-state']);
    assert.ok((day.body.events as { rx?: string }[]).every((e) => typeof e.rx === 'string'));
    assert.deepEqual(((await call('GET', '/v1/record?day=2026-12-22&kind=journal', masterToken)).body.events as unknown[]).length, 1);
    const file = join(master.root, 'record', '2026-12-22', 'events.jsonl');
    assert.ok(existsSync(file));
    assert.equal(readFileSync(file, 'utf8').trim().split('\n').length, 3);

    const bad = await call('POST', '/v1/record', recordToken, { events: [ev('t2-note-1', 'note', { text: 'hi', apiKey: 'x' })] });
    assert.equal(bad.status, 400);
    assert.match(String(bad.body.detail), /never holds credentials/);
    assert.equal((await call('POST', '/v1/record', recordToken, { events: [ev('t3-note-1', 'note', {}, '2026-12-22 10:31:02')] })).status, 400, 'ts must be UTC text');

    // The record token opens nothing else; a wrong token opens nothing.
    assert.equal((await call('GET', '/v1/record?day=2026-12-22', recordToken)).status, 401);
    assert.equal((await call('GET', '/v1/market', recordToken)).status, 401);
    assert.equal((await call('POST', '/v1/record', 'f'.repeat(64), { events: [decision] })).status, 401);
  } finally {
    await master.stop();
  }
});

test('the order engine writes the desk’s order, its states and its fills to the record; nothing waits on it', async () => {
  const { startMockTrading } = await import('./mock-trading.ts');
  const { MOCK_KEYS } = await import('./mock-alpaca.ts');
  const { writeFileSync } = await import('node:fs');
  const until = async <T>(fn: () => Promise<T | undefined>, ms: number): Promise<T> => {
    const end = Date.now() + ms;
    for (;;) {
      const v = await fn();
      if (v !== undefined) return v;
      if (Date.now() > end) throw new Error('timed out');
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  const home = tempHome();
  const mock = await startMockTrading();
  // The order engine starts first: its record events wait in its spool until the master is up.
  const engine = await spawnService('order-engine', 'test', home, { TP_ALPACA_TRADING_URL: mock.url, TP_ALPACA_TRADING_STREAM_URL: mock.streamUrl, TP_ALPACA_DATA_URL: mock.url, TP_PROFILE_POLL_MS: '200', TP_RECORD_FLUSH_MS: '100' });
  openSecretStore('test', engine.root, { TP_SECRET_STORE: 'file' }).set('broker.paper-1', JSON.stringify(MOCK_KEYS));
  writeFileSync(join(engine.root, 'config', 'profiles.json'), JSON.stringify([{ id: 'paper-1', broker: 'alpaca', account: 'paper', credentialRef: 'broker.paper-1' }]));
  const et = tokenFor(engine.root, 'test', 'order-engine');
  const post = async (path: string, body: unknown) => (await fetch(`${engine.base}${path}`, { method: 'POST', headers: { authorization: `Bearer ${et}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })).status;
  let master: Awaited<ReturnType<typeof spawnService>> | undefined;
  try {
    await until(async () => ((await (await fetch(`${engine.base}/v1/broker`, { headers: { authorization: `Bearer ${et}` } })).json()) as { state?: string }).state === 'live' || undefined, 8000);
    assert.equal(await post('/v1/orders', { symbol: 'RGTI', side: 'buy', qty: 100, type: 'market', clientTs: new Date().toISOString() }), 201);
    master = await spawnService('master', 'test', home);
    const mt = tokenFor(master.root, 'test', 'master');
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const events = await until(async () => {
      const r = (await (await fetch(`${master!.base}/v1/record?day=${day}&app=desk`, { headers: { authorization: `Bearer ${mt}` } })).json()) as { events: { kind: string; symbol?: string; account: string; payload: { kind: string } }[] };
      const kinds = new Set(r.events.map((e) => e.payload.kind));
      return kinds.has('request') && kinds.has('accepted') && kinds.has('lot_filled') ? r.events : undefined;
    }, 10000);
    const req = events.find((e) => e.payload.kind === 'request')!;
    assert.deepEqual([req.kind, req.symbol, req.account], ['decision', 'RGTI', 'paper-1']);
    assert.equal(events.find((e) => e.payload.kind === 'accepted')!.kind, 'order-state');
    assert.equal(events.find((e) => e.payload.kind === 'lot_filled')!.kind, 'journal');
  } finally {
    await master?.stop();
    await engine.stop();
    await mock.stop();
  }
});
