/**
 * Market hub (0.4.0) against a simulated Alpaca: watch list, stream fan-out, quote coalescing, bars and
 * snapshot, restart resubscribe, missing keys, the one-connection-per-key refusal, and the desk page.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { createClient } from '@tp/client';
import type { MarketEvent, StreamEvent } from '@tp/contracts';
import { openSecretStore } from '@tp/instance';
import { REPO, spawnService, tempHome, tokenFor, waitFor, type Spawned } from './helpers.ts';
import { MOCK_KEYS, startMockAlpaca, type MockAlpaca } from './mock-alpaca.ts';

const putKeys = (home: string) => openSecretStore('test', join(home, 'test'), { TP_SECRET_STORE: 'file' }).set('data.alpaca', JSON.stringify(MOCK_KEYS));
const envFor = (mock: MockAlpaca) => ({ TP_ALPACA_STREAM_BASE: mock.streamBase, TP_ALPACA_DATA_URL: mock.dataUrl, TP_MARKET_KEY_POLL_MS: '200' });
const api = (m: Spawned) => {
  const token = tokenFor(m.root, 'test', 'master');
  return {
    token,
    get: async (path: string) => {
      const r = await fetch(`${m.base}${path}`, { headers: { authorization: `Bearer ${token}` } });
      return { status: r.status, body: (await r.json()) as Record<string, unknown> };
    },
    watch: async (symbol: string, watch = true) => {
      const r = await fetch(`${m.base}/v1/market/watch`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ symbol, watch }),
      });
      return { status: r.status, body: (await r.json()) as Record<string, unknown> };
    },
  };
};

describe('market hub with keys', () => {
  const home = tempHome();
  let mock: MockAlpaca;
  let master: Spawned;
  before(async () => {
    mock = await startMockAlpaca();
    putKeys(home);
    master = await spawnService('master', 'test', home, envFor(mock));
  });
  after(async () => {
    await master?.stop();
    await mock?.stop();
  });

  test('watching a symbol connects to Alpaca, authenticates, and subscribes', async () => {
    const a = api(master);
    const r = await a.watch('rgti');
    assert.equal(r.status, 200);
    await waitFor(() => (mock.subscribed.has('RGTI') ? true : undefined));
    const st = await a.get('/v1/market');
    assert.equal((st.body.status as { state: string }).state, 'live');
    assert.deepEqual((st.body.status as { symbols: string[] }).symbols, ['RGTI']);
    assert.equal(mock.connections(), 1);
  });

  test('trades, coalesced quotes, and bars reach subscribers in the platform format', async () => {
    const c = createClient({ baseUrl: master.base, token: tokenFor(master.root, 'test', 'master') });
    const got: MarketEvent[] = [];
    const sub = c.subscribe('market', { onEvent: (e: StreamEvent) => got.push(e.data as MarketEvent) });
    await new Promise((r) => setTimeout(r, 200));
    mock.send([{ T: 't', S: 'RGTI', i: 7, x: 'V', p: 10.61, s: 300, c: ['@'], t: '2026-12-21T14:32:00.000123456Z', z: 'C' }]);
    const quotes = Array.from({ length: 40 }, (_, i) => ({ T: 'q', S: 'RGTI', bx: 'V', bp: 10.5 + i / 100, bs: 1, ax: 'V', ap: 10.6 + i / 100, as: 2, t: '2026-12-21T14:32:00Z', c: ['R'], z: 'C' }));
    mock.send(quotes);
    mock.send([{ T: 'b', S: 'RGTI', o: 10.55, h: 10.7, l: 10.5, c: 10.61, v: 5000, t: '2026-12-21T14:32:00Z', n: 40, vw: 10.6 }]);
    await waitFor(() => (got.some((e) => e.type === 'bar') && got.filter((e) => e.type === 'quote').at(-1)?.bid === 10.89 ? true : undefined));
    sub.close();
    const trade = got.find((e) => e.type === 'trade');
    assert.deepEqual(trade, { type: 'trade', symbol: 'RGTI', price: 10.61, size: 300, ts: '2026-12-21T14:32:00.000123456Z', exchange: 'V', conditions: ['@'], id: '7' });
    const nQuotes = got.filter((e) => e.type === 'quote').length;
    assert.ok(nQuotes < 10, `40 quotes in one burst arrive coalesced (${nQuotes})`);
    const bar = got.find((e) => e.type === 'bar');
    assert.equal(bar?.type === 'bar' && bar.c, 10.61);
  });

  test('today’s bars and the snapshot come through the master', async () => {
    const a = api(master);
    const bars = await a.get('/v1/market/bars?symbol=RGTI');
    assert.equal(bars.status, 200);
    assert.equal((bars.body.bars as unknown[]).length, 2);
    assert.equal(bars.body.feed, 'sip');
    const snap = await a.get('/v1/market/snapshot?symbol=RGTI');
    assert.equal(snap.body.prevClose, 10);
    assert.deepEqual(snap.body.quote, { bid: 10.54, bidSize: 5, ask: 10.56, askSize: 3, ts: '2026-12-21T14:31:59.2Z' });
  });

  test('bad input is refused plainly; /v1/market needs the token', async () => {
    const a = api(master);
    assert.equal((await a.watch('not a symbol!')).status, 400);
    assert.equal((await a.get('/v1/market/bars')).status, 400);
    assert.equal((await fetch(`${master.base}/v1/market`)).status, 401);
  });

  test('after a restart the master resubscribes to its watch list by itself', async () => {
    const port = master.port;
    await master.stop();
    await waitFor(() => (mock.connections() === 0 ? true : undefined));
    mock.subscribed.clear();
    master = await spawnService('master', 'test', home, { ...envFor(mock), TP_PORT_MASTER: String(port) });
    await waitFor(() => (mock.subscribed.has('RGTI') ? true : undefined));
  });

  test('the desk page is served without any data or token; pnpm desk opens it signed in', async () => {
    const html = await (await fetch(`${master.base}/desk`)).text();
    assert.match(html, /pnpm desk/);
    assert.ok(!html.includes(tokenFor(master.root, 'test', 'master')));
    const r = spawnSync(process.execPath, ['--import', 'tsx', 'tools/desk.ts', '--mode', 'test', '--print'], {
      cwd: REPO,
      encoding: 'utf8',
      env: { ...process.env, TP_HOME: home, TP_SECRET_STORE: 'file' },
    });
    assert.equal(r.status, 0, r.stderr);
    // 0.18.5: through /signin, which keeps this browser signed in for the community's Tools links.
    assert.equal(r.stdout.trim(), `http://127.0.0.1:${master.port}/signin#t=${tokenFor(master.root, 'test', 'master')}&to=desk`, 'no order engine running: master token only');
  });
});

async function pollState(a: ReturnType<typeof api>, want: string, timeoutMs = 5000): Promise<{ state: string; message?: string; feed?: string; fallback?: { from: string; to: string; reason: string } }> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const st = (await a.get('/v1/market')).body.status as { state: string; message?: string; feed?: string; fallback?: { from: string; to: string; reason: string } };
    if (st.state === want) return st;
    if (Date.now() > end) throw new Error(`state stayed ${st.state} (${st.message ?? ''})`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

describe('market hub problems are reported in plain words', () => {
  test('no key: the hub says so and connects once a key is imported', async () => {
    const mock = await startMockAlpaca();
    const home = tempHome();
    const master = await spawnService('master', 'test', home, envFor(mock));
    try {
      const a = api(master);
      const r = await a.watch('RGTI');
      assert.equal((r.body as { state: string }).state, 'no-keys');
      assert.match(String((r.body as { message: string }).message), /pnpm secrets import .* --data alpaca/);
      assert.equal((await a.get('/v1/market/bars?symbol=RGTI')).status, 409);
      putKeys(home);
      await waitFor(() => (mock.subscribed.has('RGTI') ? true : undefined), 5000);
    } finally {
      await master.stop();
      await mock.stop();
    }
  });

  test('another program holding the key’s one connection: refused, with what to do', async () => {
    const mock = await startMockAlpaca({ limit: 1 });
    // Someone else (Trader v01, say) is connected with the same key.
    const other = new WebSocket(mock.streamUrl);
    await new Promise<void>((r) => {
      other.onmessage = (e) => {
        const m = JSON.parse(String(e.data)) as { msg?: string }[];
        if (m[0]?.msg === 'connected') other.send(JSON.stringify({ action: 'auth', key: MOCK_KEYS.keyId, secret: MOCK_KEYS.secret }));
        if (m[0]?.msg === 'authenticated') r();
      };
    });
    const home = tempHome();
    putKeys(home);
    const master = await spawnService('master', 'test', home, envFor(mock));
    try {
      const a = api(master);
      await a.watch('RGTI');
      const status = await pollState(a, 'refused');
      assert.match(String(status.message), /one market-data stream per key/);
    } finally {
      other.close();
      await master.stop();
      await mock.stop();
    }
  });

  test('a key without SIP: the hub falls back to IEX for everything, says so, and remembers it across a restart', async () => {
    const mock = await startMockAlpaca({ feeds: ['iex'] });
    const home = tempHome();
    putKeys(home);
    let master = await spawnService('master', 'test', home, envFor(mock));
    try {
      const a = api(master);
      await a.watch('RGTI');
      const st = await pollState(a, 'live');
      assert.equal(st.feed, 'iex');
      assert.deepEqual([st.fallback?.from, st.fallback?.to], ['sip', 'iex']);
      assert.match(String(st.fallback?.reason), /SIP/);
      await waitFor(() => (mock.subscribed.has('RGTI') ? true : undefined));
      const bars = await a.get('/v1/market/bars?symbol=RGTI');
      assert.equal(bars.status, 200);
      assert.equal(bars.body.feed, 'iex', 'bars come from the same feed as the stream');
      assert.equal((await a.get('/v1/market/snapshot?symbol=RGTI')).status, 200);

      const port = master.port;
      await master.stop();
      mock.feedsSeen.length = 0;
      master = await spawnService('master', 'test', home, { ...envFor(mock), TP_PORT_MASTER: String(port) });
      await pollState(api(master), 'live');
      assert.deepEqual([...new Set(mock.feedsSeen)], ['iex'], 'after a restart it goes straight to IEX');

      // The plan is upgraded overnight: the next start checks SIP first and never connects to IEX.
      await master.stop();
      mock.allowFeeds(['sip', 'iex']);
      mock.feedsSeen.length = 0;
      master = await spawnService('master', 'test', home, { ...envFor(mock), TP_PORT_MASTER: String(port) });
      const up = await pollState(api(master), 'live');
      assert.equal(up.feed, 'sip');
      assert.equal(up.fallback, undefined);
      assert.deepEqual([...new Set(mock.feedsSeen)], ['sip'], 'straight to SIP, no IEX connection first');

      // The person's own choice (0.22.1): IEX always, for a free plan; then back to SIP.
      const feedPut = (feed: string) => fetch(`${master.base}/v1/market/feed`, { method: 'PUT', headers: { authorization: `Bearer ${api(master).token}`, 'content-type': 'application/json' }, body: JSON.stringify({ feed }) });
      assert.equal((await feedPut('nasdaq')).status, 400);
      assert.equal((await feedPut('iex')).status, 200);
      const chose = await pollState(api(master), 'live');
      assert.deepEqual([chose.feed, chose.fallback], ['iex', undefined], 'IEX by choice, not a fall back');
      assert.equal(JSON.parse(readFileSync(join(master.root, 'config', 'market.json'), 'utf8')).feed, 'iex', 'kept across restarts');
      assert.equal((await feedPut('sip')).status, 200);
      assert.equal((await pollState(api(master), 'live')).feed, 'sip');
    } finally {
      await master.stop();
      await mock.stop();
    }
  });

  test('a REST refusal of SIP data also falls back, before the stream does', async () => {
    const mock = await startMockAlpaca({ feeds: ['iex'] });
    const home = tempHome();
    putKeys(home);
    const master = await spawnService('master', 'test', home, envFor(mock));
    try {
      const a = api(master);
      const snap = await a.get('/v1/market/snapshot?symbol=RGTI');
      assert.equal(snap.status, 200, JSON.stringify(snap.body));
      const st = (await a.get('/v1/market')).body.status as { feed: string; fallback?: unknown };
      assert.equal(st.feed, 'iex');
      assert.ok(st.fallback);
    } finally {
      await master.stop();
      await mock.stop();
    }
  });

  test('once the plan includes SIP, the hub switches back by itself', async () => {
    const mock = await startMockAlpaca({ feeds: ['iex'] });
    const home = tempHome();
    putKeys(home);
    const master = await spawnService('master', 'test', home, { ...envFor(mock), TP_SIP_PROBE_MS: '300' });
    try {
      const a = api(master);
      await a.watch('RGTI');
      await pollState(a, 'live');
      mock.allowFeeds(['sip', 'iex']);
      const end = Date.now() + 5000;
      let st: { feed: string; state: string; fallback?: unknown } = { feed: '', state: '' };
      while (Date.now() < end) {
        st = (await a.get('/v1/market')).body.status as typeof st;
        if (st.feed === 'sip' && st.state === 'live') break;
        await new Promise((r) => setTimeout(r, 100));
      }
      assert.equal(st.feed, 'sip');
      assert.equal(st.fallback, undefined);
    } finally {
      await master.stop();
      await mock.stop();
    }
  });
});
