/**
 * The tutor's screens on the platform (0.16.1, ADR-0021, ADR-0023): tradeTutor v01's screens on the master's
 * replay and the order engine's sim account. Mapping, the master's day bars and paused start, and the page's
 * api end to end: Load, Play, FIRE, Flatten.
 */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import * as map from '../apps/tutor/src/platform/mapping.ts';
import { etToEpoch } from '../services/master/src/market/replay.ts';
import { spawnService, tempHome, tokenFor } from './helpers.ts';

const DAY = '2026-12-18';
const at = (hhmmss: string, extraMs = 0) => new Date(etToEpoch(DAY, hhmmss) + extraMs).toISOString();

test('tutor mapping: forming candle, replay panel, regular-session open, ledger rows', () => {
  const t0 = etToEpoch(DAY, '09:31:00');
  let b = map.formBar(null, 'RGTI', 12, 100, t0 + 1000);
  b = map.formBar(b, 'RGTI', 12.1, 50, t0 + 2000);
  b = map.formBar(b, 'RGTI', 11.9, 10, t0 + 3000);
  assert.deepEqual([b.time, b.open, b.high, b.low, b.close, b.volume, b.partial], [t0 / 1000, 12, 12.1, 11.9, 11.9, 160, true]);
  assert.equal(map.formBar(b, 'RGTI', 12, 1, t0 + 60_000).time, t0 / 1000 + 60, 'a new minute starts a new candle');
  assert.equal(map.rthOpenSec(t0 / 1000), etToEpoch(DAY, '09:30:00') / 1000);
  assert.equal(map.rthOpenSec(etToEpoch('2026-07-01', '12:00') / 1000), etToEpoch('2026-07-01', '09:30:00') / 1000, 'summer time too');
  assert.equal(map.etHms(etToEpoch(DAY, '10:15:30')), '10:15:30');
  const rth = [0, 1, 2].map((i) => map.chartBar('RGTI', { t: at('09:30:00', i * 60_000), o: 1, h: 1, l: 1, c: 1, v: 1 }));
  const p = map.replayState({ state: 'playing', speed: 5, clock: at('09:32:15') }, rth, 'RGTI', DAY);
  assert.deepEqual([p.playing, p.speed, p.index, p.total, p.countdownSec], [true, 5, 2, 3, 45]);
  const ctx: map.RowContext = { fillSession: new Map([['o1', 111], ['o2', 222]]), tags: new Map([['P1', { urgency: 'high' as never }]]), sessionDate: DAY, speed: 5 };
  const rows = map.ledger(
    {
      lots: [{ id: 'L1', symbol: 'RGTI', side: 'short', qty: 100, entryQty: 100, entryPrice: 12, openedAt: '2026-12-22T15:00:00Z', source: 'platform', entryOrderId: 'o1', fills: [] }],
      pairs: [{ id: 'P1', lotId: 'L0', symbol: 'RGTI', side: 'long', qty: 50, entryPrice: 11, exitPrice: 11.5, pl: 25, openedAt: '2026-12-22T14:00:00Z', closedAt: '2026-12-22T14:30:00Z', source: 'platform', entryFills: [{ qty: 50, price: 11, ts: '2026-12-22T14:00:00Z', orderId: 'o1' }], exitFills: [{ qty: 50, price: 11.5, ts: '2026-12-22T14:30:00Z', orderId: 'o2' }] }],
    },
    ctx,
  );
  assert.deepEqual(rows.map((r) => [r.id, r.status, r.side, r.entryAvg, r.exitAvg, r.realizedPl, r.entryBarTimeMs, r.exitBarTimeMs, r.mode, r.quoteSource]), [
    ['L1', 'open', 'short', 12, undefined, undefined, 111, undefined, 'historic', 'hist-nbbo'],
    ['P1', 'closed', 'long', 11, 11.5, 25, 111, 222, 'historic', 'hist-nbbo'],
  ]);
  assert.equal(rows[1]!.urgency, 'high', 'tags from the record are on the row');

  // Tick rule: up = buy, down = sell, same price = the last move's side; before the first move, no side.
  const t = new map.TickRule();
  const m0 = etToEpoch(DAY, '09:31:00');
  assert.equal(t.trade(10, 100, m0), true, 'a new minute');
  t.trade(10, 50, m0 + 1);
  t.trade(10.01, 200, m0 + 2);
  t.trade(10.01, 30, m0 + 3);
  t.trade(10, 40, m0 + 4);
  assert.deepEqual([t.buy, t.sell, t.count], [230, 40, 5]);
  assert.equal(t.trade(10, 10, m0 + 60_000), true);
  assert.deepEqual([t.buy, t.sell, t.count], [0, 10, 1], 'the side carries over the minute; the counts restart');
  const fp = map.footprint({ time: 1, open: 10, close: 10.2 }, 100, 300, 9);
  assert.deepEqual([fp.delta, fp.totVol, fp.deltaPct, fp.absorbLong, fp.absorbShort, fp.sideMethod], [-200, 400, 50, true, false, 'tick-rule']);
});

/** 09:00–09:40 ET: a quote and a trade every second, the price rising a cent every 10 s; bars only before 09:30. */
function writeTape(home: string): void {
  const dir = join(home, 'store', 'tapes', 'sip', DAY, 'RGTI');
  mkdirSync(dir, { recursive: true });
  const q: string[] = [];
  const t: string[] = [];
  for (let s = 0; s < 2400; s++) {
    const px = +(12 + Math.floor(s / 10) / 100).toFixed(2);
    const ts = at('09:00:00', s * 1000);
    q.push(JSON.stringify({ rx: ts, type: 'quote', symbol: 'RGTI', bid: +(px - 0.01).toFixed(2), bidSize: 1, ask: px, askSize: 1, ts }));
    t.push(JSON.stringify({ rx: ts, type: 'trade', symbol: 'RGTI', price: px, size: 100, ts, exchange: 'V' }));
  }
  writeFileSync(join(dir, 'quotes.jsonl'), q.join('\n') + '\n');
  writeFileSync(join(dir, 'trades.jsonl'), t.join('\n') + '\n');
}

test('the tutor on the platform: Load, Play at 30×, FIRE Short fills on the sim account, Flatten closes it', async () => {
  const { platformTutor } = await import('../apps/tutor/src/platform/api.ts');
  const home = tempHome();
  writeTape(home);
  const master = await spawnService('master', 'test', home);
  const engine = await spawnService('order-engine', 'test', home, { TP_PROFILE_POLL_MS: '150', TP_RECONCILE_FAST_MS: '150', TP_RECONCILE_SLOW_MS: '300' });
  const mTok = tokenFor(master.root, 'test', 'master');
  const eTok = tokenFor(engine.root, 'test', 'order-engine');
  const until = async <T>(f: () => T | undefined | Promise<T | undefined>, what: string, ms = 10_000): Promise<T> => {
    const end = Date.now() + ms;
    for (;;) {
      const v = await f();
      if (v) return v;
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
      await new Promise((r) => setTimeout(r, 40));
    }
  };
  let close: (() => void) | undefined;
  try {
    const page = await fetch(`${master.base}/tutor`);
    assert.equal(page.status, 200);
    const js = await (await fetch(`${master.base}/tutor/app.js`)).text();
    assert.ok(js.length > 200_000 && /Not signed in/.test(js) && /\/c\/me/.test(js), 'the master builds the tutor bundle');
    assert.equal((await fetch(`${master.base}/agent/editor`)).status, 200, 'the strategy editor alone, to be framed (0.39.0)');
    assert.equal((await fetch(`${master.base}/favicon.ico`)).status, 204);

    // The day's bars, built from the recorded trades (no bars were recorded).
    const r = await fetch(`${master.base}/v1/replay/bars?day=${DAY}&symbol=RGTI`, { headers: { authorization: `Bearer ${mTok}` } });
    const day = (await r.json()) as { source: string; bars: { t: string; o: number; c: number; v: number }[] };
    assert.equal(day.source, 'built from recorded trades');
    assert.equal(day.bars.length, 40);
    assert.deepEqual([day.bars[0]!.t, day.bars[0]!.o, day.bars[0]!.c, day.bars[0]!.v], [at('09:00:00').replace('.000Z', 'Z'), 12, 12.05, 6000]);

    await until(async () => (((await (await fetch(`${engine.base}/v1/broker?profile=sim`, { headers: { authorization: `Bearer ${eTok}` } })).json()) as { state: string }).state === 'live' ? true : undefined), 'sim account live');
    // The fetch popup is declined here (it is tested on its own below).
    const decline = { ask: async () => false, progress: () => undefined, done: () => undefined, fail: async () => undefined };
    const tt = platformTutor({ master: { base: master.base, token: mTok }, engine: { base: engine.base, token: eTok }, version: 'test', fetchDialog: decline });
    close = tt.close;
    const bars: { time: number; partial: boolean; close: number }[] = [];
    const states: { state: string; side: string }[] = [];
    const replay: { playing: boolean; index: number; total: number }[] = [];
    let rows: { status: string; side: string; entryAvg: number; exitAvg?: number; realizedPl?: number }[] = [];
    const footprints: { sideMethod: string }[] = [];
    tt.onBar(({ bar, partial, footprint }) => {
      bars.push({ time: bar.time, partial, close: bar.close });
      if (!partial && footprint) footprints.push(footprint);
    });
    tt.onOrderState((e) => states.push(e));
    tt.onReplayState((s) => replay.push(s));
    tt.onLedger((l) => (rows = l));
    assert.equal(await tt.getMode(), 'historic');

    const none = await tt.replay.load({ symbol: 'RGTI', date: '2026-12-09' });
    assert.equal(none.ok, false);
    assert.match(none.error ?? '', /nothing recorded for RGTI on 2026-12-09\. Recorded days for RGTI: 2026-12-18 \(SIP\)\./, 'a day with no recording says which days can be loaded');
    const res = await tt.replay.load({ symbol: 'rgti', date: DAY });
    assert.ok(res.ok, res.error ?? '');
    assert.deepEqual([res.symbol, res.barCount, res.warmupCount, res.feedLabel, res.sessionBars?.length], ['RGTI', 10, 30, 'SIP', 40], 'warmup before 09:30, the regular session after');
    assert.equal((await tt.orders.placeLong({ symbol: 'RGTI', qty: 100, tol: 0.01, allowPartialFill: true })).ok, false, 'no replayed quote until it plays');

    // Live Trader on the same instance stays on the live market while the replay plays (0.24.6): none of the
    // replay's quotes or trades reach it, and its orders go to its broker account as always.
    const { platformApi } = await import('../apps/trader/src/platform/api.ts');
    const live = platformApi({ master: { base: master.base, token: mTok }, engine: { base: engine.base, token: eTok } });
    let liveHeard = 0;
    live.onQuote((q) => q && liveHeard++);
    live.onTapePrint(() => liveHeard++);
    try {
      await live.symbolSet('RGTI');
      const sent = await live.orderLong({ symbol: 'RGTI', qty: 1, tol: 0.01, allowPartialFill: true, clickBid: 12, clickAsk: 12.01, smartEntryPricing: false, entrySampleMs: 0 });
      assert.doesNotMatch(sent.error ?? '', /replay/, 'no refusal for a replay');

      await tt.replay.setSpeed(30);
      assert.ok((await tt.replay.play()).ok);
      await until(() => bars.find((b) => !b.partial), 'a finished candle', 8000);
      assert.equal(liveHeard, 0, 'the replay never reaches Live Trader');
    } finally {
      live.close();
    }
    await until(() => replay.find((s) => s.playing && s.total === 10), 'replay panel playing');
    // The tape only rises, so a short at the bid on screen can always trade (a long at the ask may be left behind).
    const fire = await tt.orders.placeShort({ symbol: 'RGTI', qty: 100, tol: 0.01, allowPartialFill: true });
    assert.ok(fire.ok, fire.error ?? '');
    await until(() => states.find((s) => s.state === 'filled' && s.side === 'short'), 'FIRE Short filled');
    await until(() => rows.find((x) => x.status === 'open' && x.side === 'short'), 'open row');
    const flat = await tt.orders.flatten();
    assert.ok(flat.ok, flat.error ?? '');
    const closed = await until(() => rows.find((x) => x.status === 'closed'), 'closed row');
    assert.ok(closed.exitAvg! >= closed.entryAvg, 'the price only rises in this tape');
    assert.equal(closed.realizedPl, Math.round((closed.entryAvg - closed.exitAvg!) * 100 * 100) / 100, 'a short loses as the price rises');

    // Every finished candle came with its tick-rule buy/sell split.
    assert.ok(footprints.length > 0 && footprints.every((f) => f.sideMethod === 'tick-rule'));

    // Recording off (0.16.6): practice trades no longer reach the record; the switch itself is noted.
    const recCount = async () => ((await (await fetch(`${master.base}/v1/record?day=${new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())}&account=sim`, { headers: { authorization: `Bearer ${mTok}` } })).json()) as { events: { app: string; payload: { kind: string; note?: string } }[] }).events;
    await until(async () => ((await recCount()).some((e) => e.payload.kind === 'pair_closed') ? true : undefined), 'the first round trip recorded');
    // Practice fills carry the replay's clock (0.17.0), so tradeStat can put them on their day's candles.
    const fillLine = (await recCount()).find((e) => e.payload.kind === 'update' && (e.payload as { event?: string }).event === 'fill') as { payload: { sessionTime?: string } } | undefined;
    assert.match(fillLine?.payload.sessionTime ?? '', new RegExp(`^${DAY}T`), 'the fill is stamped with the replayed day’s time');
    // Every line names the screen that sent it (0.16.7): here, the tutor.
    assert.deepEqual([...new Set((await recCount()).filter((e) => ['request', 'sent', 'update', 'pair_closed'].includes(e.payload.kind)).map((e) => e.app))], ['tutor']);
    assert.equal(await tt.recording!.get(), true);
    assert.deepEqual(await tt.recording!.set(false), { ok: true, recording: false });
    await until(async () => ((await recCount()).some((e) => e.payload.note === 'recording off') ? true : undefined), 'the switch noted');
    const before = (await recCount()).length;
    const again = await tt.orders.placeShort({ symbol: 'RGTI', qty: 100, tol: 0.01, allowPartialFill: true });
    assert.ok(again.ok, again.error ?? '');
    await until(() => rows.find((x) => x.status === 'open'), 'second open row');
    assert.ok((await tt.orders.flatten()).ok);
    await until(() => (rows.filter((x) => x.status === 'closed').length === 2 ? true : undefined), 'second closed row');
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal((await recCount()).length, before, 'nothing more in the record while recording is off');

    // Clear (0.16.6): the closed rows go; the record keeps what it had.
    const cleared = await tt.ledger.clear();
    assert.deepEqual([cleared.ok, cleared.cleared], [true, 2]);
    assert.equal(rows.filter((x) => x.status === 'closed').length, 0);
    assert.equal((await recCount()).length, before);
    assert.deepEqual(await tt.recording!.set(true), { ok: true, recording: true });
    // A broker account is always recorded and its ledger cannot be cleared.
    const eFetch = (method: string, path: string, body?: unknown) => fetch(`${engine.base}${path}`, { method, headers: { authorization: `Bearer ${eTok}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    assert.equal((await eFetch('POST', '/v1/record-mode', { recording: false })).status, 409);
    assert.equal((await eFetch('POST', '/v1/lots/clear')).status, 409);

    // Select Bar: the replay starts again, paused, at the chosen bar, with the bars before it revealed.
    const revealed: number[] = [];
    tt.onRevealReset(({ bars: b }) => revealed.push(b.length));
    assert.ok((await tt.replay.seek(5)).ok);
    assert.equal(revealed.at(-1), 5);
    await until(() => replay.find((s) => !s.playing && s.index === 5), 'paused at bar 5');

    // Select Bar rewinds the practice account (0.16.7): a trade made after bar 5 is undone when the replay goes
    // back to bar 5; the record keeps its lines and notes the rewind.
    assert.ok((await tt.replay.play()).ok);
    await until(() => replay.find((s) => s.playing && s.index >= 6), 'playing past bar 5', 15_000);
    assert.ok((await tt.orders.placeShort({ symbol: 'RGTI', qty: 100, tol: 0.01, allowPartialFill: true })).ok);
    await until(() => rows.find((x) => x.status === 'open'), 'open row after bar 5');
    const simView = async () => (await (await fetch(`${master.base}/v1/sim`, { headers: { authorization: `Bearer ${mTok}` } })).json()) as { positions: { symbol: string; qty: number }[] };
    await until(async () => ((await simView()).positions.length === 1 ? true : undefined), 'the sim holds the short');
    assert.ok((await tt.replay.seek(5)).ok);
    await until(() => (rows.some((x) => x.status === 'open') ? undefined : true), 'the open row is gone');
    assert.deepEqual((await simView()).positions, [], 'the sim account is back to flat');
    await until(async () => ((await recCount()).some((e) => /^rewound to /.test(e.payload.note ?? '')) ? true : undefined), 'the rewind noted in the record');
    assert.equal((await tt.orders.placeBracketLong({ symbol: 'RGTI', qty: 1, tol: 0, allowPartialFill: true, stopLoss: { enabled: true, mode: 'delta', value: 0.1 }, takeProfit: { enabled: false, mode: 'delta', value: 0 } })).ok, false);
  } finally {
    close?.();
    await engine.stop();
    await master.stop();
  }
});

test('tutor Load on a day not stored: the popup offers the fetch; yes fetches it from history, stores it for good, and loads it; no leaves the store alone', async () => {
  const { platformTutor } = await import('../apps/tutor/src/platform/api.ts');
  const { startMockAlpaca, MOCK_KEYS } = await import('./mock-alpaca.ts');
  const { openSecretStore } = await import('@tp/instance');
  const { existsSync } = await import('node:fs');
  const md = await startMockAlpaca({ feeds: ['sip', 'iex'] });
  const home = tempHome();
  openSecretStore('test', join(home, 'test'), { TP_SECRET_STORE: 'file' }).set('data.alpaca', JSON.stringify(MOCK_KEYS));
  const master = await spawnService('master', 'test', home, { TP_ALPACA_STREAM_BASE: md.streamBase, TP_ALPACA_DATA_URL: md.dataUrl, TP_HISTORY_RPM: '60000' });
  const mTok = tokenFor(master.root, 'test', 'master');
  const FETCH_DAY = '2026-12-17';
  const asked: { symbol: string; day: string; feed: string }[] = [];
  const progress: string[] = [];
  let answer = false;
  let failed: string | undefined;
  let closed = 0;
  const tt = platformTutor({
    master: { base: master.base, token: mTok },
    fetchDialog: {
      ask: async (o) => (asked.push(o), answer),
      progress: (t) => void progress.push(t),
      done: () => void closed++,
      fail: async (m) => void (failed = m),
    },
  });
  try {
    const dayDir = join(home, 'store', 'tapes', 'sip', FETCH_DAY);
    const no = await tt.replay.load({ symbol: 'RGTI', date: FETCH_DAY });
    assert.equal(no.ok, false);
    assert.deepEqual(asked.map((a) => [a.symbol, a.day, a.feed]), [['RGTI', FETCH_DAY, 'sip']], 'the popup offered it, on the master’s feed');
    assert.ok(!existsSync(dayDir), 'Cancel: nothing fetched, nothing stored');

    answer = true;
    const yes = await tt.replay.load({ symbol: 'RGTI', date: FETCH_DAY });
    assert.ok(yes.ok, yes.error ?? failed ?? '');
    assert.ok(yes.barCount! > 0 && yes.feedLabel === 'SIP');
    assert.ok(yes.warmupCount! > 0, 'the pre-market bars came too, for the indicators');
    assert.equal(closed, 1, 'the popup closed once loaded');
    assert.ok(progress.some((t) => /Stored [\d,]+ trades/.test(t)));
    assert.ok(existsSync(join(dayDir, 'RGTI', 'trades.fill.jsonl')) && existsSync(join(dayDir, 'fills.jsonl')), 'stored in the store, as a history fill');

    // Stored for good: the next Load finds it and asks nothing.
    const again = await tt.replay.load({ symbol: 'RGTI', date: FETCH_DAY });
    assert.ok(again.ok);
    assert.equal(asked.length, 2, 'no second offer');
  } finally {
    tt.close();
    await master.stop();
    await md.stop();
  }
});

test('the tutor takes only the replay: the live market never reaches its chart, and a restart of the master stops the session (0.24.1)', async () => {
  const { platformTutor } = await import('../apps/tutor/src/platform/api.ts');
  const { startMockAlpaca, MOCK_KEYS } = await import('./mock-alpaca.ts');
  const { openSecretStore } = await import('@tp/instance');
  const { createClient } = await import('@tp/client');
  const { createServer } = await import('node:net');
  const { waitFor } = await import('./helpers.ts');
  const md = await startMockAlpaca();
  const home = tempHome();
  writeTape(home);
  openSecretStore('test', join(home, 'test'), { TP_SECRET_STORE: 'file' }).set('data.alpaca', JSON.stringify(MOCK_KEYS));
  const port = await new Promise<number>((r) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => r(p));
    });
  });
  const env = { TP_ALPACA_STREAM_BASE: md.streamBase, TP_ALPACA_DATA_URL: md.dataUrl, TP_PORT_MASTER: String(port) };
  let master = await spawnService('master', 'test', home, env);
  const mTok = tokenFor(master.root, 'test', 'master');
  const watch = () => fetch(`${master.base}/v1/market/watch`, { method: 'POST', headers: { authorization: `Bearer ${mTok}`, 'content-type': 'application/json' }, body: JSON.stringify({ symbol: 'RGTI' }) });
  const decline = { ask: async () => false, progress: () => undefined, done: () => undefined, fail: async () => undefined };
  const tt = platformTutor({ master: { base: master.base, token: mTok }, version: 'test', fetchDialog: decline });
  const raw = createClient({ baseUrl: master.base, token: mTok });
  const seen: { type: string; price?: number; replay?: boolean }[] = [];
  const sub = raw.subscribe('market', { onEvent: (e) => seen.push(e.data as (typeof seen)[number]) });
  const bars: { time: number; close: number }[] = [];
  const quotes: number[] = [];
  const notes: string[] = [];
  const states: { playing: boolean }[] = [];
  tt.onBar(({ bar }) => bars.push({ time: bar.time, close: bar.close }));
  tt.onQuote((q) => quotes.push(q.bid));
  tt.onNotify((n) => notes.push(n.message));
  tt.onReplayState((s) => states.push(s));
  const live = (price: number) => {
    const ts = new Date().toISOString();
    md.send([{ T: 't', S: 'RGTI', p: price, s: 100, t: ts, x: 'V' }, { T: 'q', S: 'RGTI', bp: price, bs: 1, ap: price + 0.01, as: 1, t: ts }]);
  };
  try {
    await watch();
    await waitFor(() => (md.subscribed.has('RGTI') ? true : undefined));
    assert.ok((await tt.replay.load({ symbol: 'RGTI', date: DAY })).ok);
    assert.ok((await tt.replay.setSpeed(30)).ok);
    assert.ok((await tt.replay.play()).ok);
    live(99);
    await waitFor(() => (bars.length > 3 ? true : undefined), 10_000);
    assert.ok((await tt.replay.pause()).ok);
    await waitFor(() => (seen.some((e) => e.type === 'trade' && e.replay === true) ? true : undefined));
    await waitFor(() => (seen.some((e) => e.type === 'trade' && e.price === 99) ? true : undefined));
    assert.ok(seen.filter((e) => e.type === 'trade' && e.price === 99).every((e) => !e.replay), 'the live market goes on beside the replay, unmarked (0.24.6)');
    assert.ok(seen.filter((e) => e.type === 'trade' && e.price !== 99).every((e) => e.replay === true), 'every replayed trade is marked');
    assert.ok(bars.every((b) => b.close < 50 && map.etDay(b.time * 1000) === DAY), 'every candle is the recorded day');

    // The master starts again (as after a crash): its replay is gone and the live market is on the channel.
    await master.stop('crash');
    master = await spawnService('master', 'test', home, env);
    await watch();
    await waitFor(() => (notes.some((n) => /services restarted/.test(n)) ? true : undefined), 10_000);
    assert.equal(states.at(-1)!.playing, false);
    const before = bars.length;
    for (let i = 0; i < 5; i++) {
      live(99);
      await new Promise((r) => setTimeout(r, 100));
    }
    await waitFor(() => (seen.some((e) => e.type === 'trade' && e.price === 99 && !e.replay) ? true : undefined), 10_000);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(bars.length, before, 'no live trade reaches the chart');
    assert.ok(!quotes.includes(99), 'nor a live quote');
  } finally {
    sub.close();
    tt.close();
    await master.stop();
    await md.stop();
  }
});
