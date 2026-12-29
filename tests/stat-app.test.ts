/**
 * tradeStat v0 (0.17.0): the store's catalog, the record's trades with their timing and decision measures, and
 * the screens the master serves.
 */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { spawnService, tempHome, tokenFor } from './helpers.ts';

const DAY = '2026-12-18';
const at = (hms: string, plusMs = 0) => new Date(Date.parse(`${DAY}T${hms}-05:00`) + plusMs).toISOString();

/** A rising session 09:30–09:40 ET with quotes a cent wide, recorded live (segments), one symbol. */
function writeStore(home: string): void {
  const dayDir = join(home, 'store', 'tapes', 'sip', DAY);
  const dir = join(dayDir, 'RGTI');
  mkdirSync(dir, { recursive: true });
  const q: string[] = [];
  const t: string[] = [];
  for (let s = 0; s < 600; s++) {
    const px = +(12 + Math.floor(s / 10) / 100).toFixed(2);
    const ts = at('09:30:00', s * 1000);
    q.push(JSON.stringify({ rx: ts, type: 'quote', symbol: 'RGTI', bid: +(px - 0.01).toFixed(2), bidSize: 1, ask: px, askSize: 1, ts }));
    t.push(JSON.stringify({ rx: ts, type: 'trade', symbol: 'RGTI', price: px, size: 100, ts, exchange: 'V' }));
  }
  writeFileSync(join(dir, 'quotes.jsonl'), q.join('\n') + '\n');
  writeFileSync(join(dir, 'trades.jsonl'), t.join('\n') + '\n');
  writeFileSync(join(dayDir, 'segments.jsonl'), [JSON.stringify({ event: 'start', ts: at('09:29:00'), mode: 'test', note: '' }), JSON.stringify({ event: 'stop', ts: at('09:40:00'), mode: 'test', note: '' })].join('\n') + '\n');
}

/** The order engine's lines for one live round trip on Live Trader and one practice trade that was later rewound. */
function writeRecord(root: string): void {
  const dir = join(root, 'record', DAY);
  mkdirSync(dir, { recursive: true });
  let n = 0;
  const line = (app: string, account: string, kind: string, ts: string, payload: Record<string, unknown>) => JSON.stringify({ id: `e${n++}`, app, appVersion: '0.17.0', account, kind, ts, symbol: 'RGTI', payload, rx: ts });
  const L: string[] = [];
  // Live: buy 100 clicked at 09:32:05.000 (ask 12.12), filled 12.13 at 09:32:05.400; sold at market 09:34:00, 12.22.
  L.push(line('trader', 'paper-1', 'decision', at('09:32:05'), { kind: 'request', clientOrderId: 'c1', clientTs: at('09:32:05'), request: { symbol: 'RGTI', side: 'buy', qty: 100, type: 'limit', limitPrice: 12.13, intent: 'entry' } }));
  L.push(line('trader', 'paper-1', 'order-state', at('09:32:05', 20), { kind: 'sent', what: 'entry', clientOrderId: 'c1', clientTs: at('09:32:05'), sentTs: at('09:32:05', 20), symbol: 'RGTI', side: 'buy', qty: 100, type: 'limit', limitPrice: 12.13 }));
  L.push(line('trader', 'paper-1', 'order-state', at('09:32:05', 60), { kind: 'accepted', clientOrderId: 'c1', orderId: 'o1', ackMs: 40 }));
  L.push(line('trader', 'paper-1', 'order-state', at('09:32:05', 400), { kind: 'update', event: 'fill', orderId: 'o1', clientOrderId: 'c1', symbol: 'RGTI', side: 'buy', status: 'filled', qty: 100, price: 12.13, brokerTs: at('09:32:05', 400) }));
  L.push(line('trader', 'paper-1', 'order-state', at('09:34:00', 30), { kind: 'sent', what: 'exit', clientOrderId: 'c2', clientTs: at('09:34:00'), sentTs: at('09:34:00', 30), symbol: 'RGTI', side: 'sell', qty: 100, type: 'market' }));
  L.push(line('trader', 'paper-1', 'order-state', at('09:34:00', 70), { kind: 'accepted', clientOrderId: 'c2', orderId: 'o2', ackMs: 40 }));
  L.push(line('trader', 'paper-1', 'order-state', at('09:34:00', 300), { kind: 'update', event: 'fill', orderId: 'o2', clientOrderId: 'c2', symbol: 'RGTI', side: 'sell', status: 'filled', qty: 100, price: 12.22, brokerTs: at('09:34:00', 300) }));
  const pair = (qty: number) => ({ kind: 'pair_closed', id: 'pair-1', lotId: 'lot-1', symbol: 'RGTI', side: 'long', qty, entryPrice: 12.13, exitPrice: 12.22, pl: Math.round((12.22 - 12.13) * qty * 100) / 100, openedAt: at('09:32:05', 400), closedAt: at('09:34:00', 300), entryFills: [{ qty: 100, price: 12.13, ts: at('09:32:05', 400), orderId: 'o1' }], exitFills: [{ qty, price: 12.22, ts: at('09:34:00', 300), orderId: 'o2' }] });
  L.push(line('trader', 'paper-1', 'journal', at('09:34:00', 290), pair(40)));
  L.push(line('trader', 'paper-1', 'journal', at('09:34:00', 300), pair(100)));
  // Practice (the replayed day is the same stored day): short 50 placed at replay 09:36:00, filled at the bid 12.35; covered 09:37:30 at 12.45; then rewound.
  const wall = '2026-12-23T15:00:00.000Z';
  const w = (ms: number) => new Date(Date.parse(wall) + ms).toISOString();
  L.push(line('tutor', 'sim', 'order-state', w(5), { kind: 'sent', what: 'entry', clientOrderId: 'p1', clientTs: w(0), sentTs: w(5), symbol: 'RGTI', side: 'sell', qty: 50, type: 'limit', limitPrice: 12.35 }));
  L.push(line('tutor', 'sim', 'order-state', w(8), { kind: 'accepted', clientOrderId: 'p1', orderId: 'q1', ackMs: 3 }));
  L.push(line('tutor', 'sim', 'order-state', w(9), { kind: 'update', event: 'new', orderId: 'q1', clientOrderId: 'p1', symbol: 'RGTI', side: 'sell', status: 'new', sessionTime: at('09:36:00') }));
  L.push(line('tutor', 'sim', 'order-state', w(12), { kind: 'update', event: 'fill', orderId: 'q1', clientOrderId: 'p1', symbol: 'RGTI', side: 'sell', status: 'filled', qty: 50, price: 12.35, brokerTs: w(12), sessionTime: at('09:36:00', 200) }));
  L.push(line('tutor', 'sim', 'order-state', w(3005), { kind: 'sent', what: 'flatten', clientOrderId: 'p2', clientTs: w(3000), sentTs: w(3005), symbol: 'RGTI', side: 'buy', qty: 50, type: 'market' }));
  L.push(line('tutor', 'sim', 'order-state', w(3008), { kind: 'accepted', clientOrderId: 'p2', orderId: 'q2', ackMs: 3 }));
  L.push(line('tutor', 'sim', 'order-state', w(3010), { kind: 'update', event: 'fill', orderId: 'q2', clientOrderId: 'p2', symbol: 'RGTI', side: 'buy', status: 'filled', qty: 50, price: 12.45, brokerTs: w(3010), sessionTime: at('09:37:30') }));
  L.push(line('tutor', 'sim', 'journal', w(3011), { kind: 'pair_closed', id: 'pair-2', lotId: 'lot-2', symbol: 'RGTI', side: 'short', qty: 50, entryPrice: 12.35, exitPrice: 12.45, pl: -5, openedAt: w(12), closedAt: w(3010), entryFills: [{ qty: 50, price: 12.35, ts: w(12), orderId: 'q1' }], exitFills: [{ qty: 50, price: 12.45, ts: w(3010), orderId: 'q2' }] }));
  L.push(line('tutor', 'sim', 'note', w(9000), { kind: 'note', note: 'rewound to …', rewind: { to: at('09:35:00'), undone: ['q1', 'q2'], canceled: [] } }));
  writeFileSync(join(dir, 'events.jsonl'), L.join('\n') + '\n');
}

test('tradeStat (0.17.0): the catalog over the store, the trades with their measures, and the screens', async () => {
  const home = tempHome();
  writeStore(home);
  const master = await spawnService('master', 'test', home);
  writeRecord(master.root);
  const token = tokenFor(master.root, 'test', 'master');
  const get = async <T>(path: string) => {
    const r = await fetch(`${master.base}${path}`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(r.status, 200, `${path}: ${r.status}`);
    return (await r.json()) as T;
  };
  try {
    // The screens.
    assert.equal((await fetch(`${master.base}/stat`)).status, 200);
    const js = await (await fetch(`${master.base}/stat/app.js`)).text();
    assert.ok(js.length > 100_000 && /Not signed in/.test(js) && /\/c\/me/.test(js), 'the master builds the tradeStat bundle');

    // The catalog: one row, its counts, its coverage of the session (10 of 390 minutes) and its gaps.
    const cat = await get<{ engine: string; rows: { feed: string; day: string; symbol: string; trades: { records: number; rthMinutes: number }; quotes: { records: number }; tradeCoverage: number; complete: boolean; gapSeconds: { trades: number } }[] }>('/v1/catalog');
    assert.equal(cat.engine, 'built-in');
    assert.equal(cat.rows.length, 1);
    const r = cat.rows[0]!;
    assert.deepEqual([r.feed, r.day, r.symbol, r.trades.records, r.quotes.records, r.trades.rthMinutes, r.complete], ['sip', DAY, 'RGTI', 600, 600, 10, false]);
    assert.equal(r.tradeCoverage, Math.round((10 / 390) * 1000) / 1000);
    assert.equal(r.gapSeconds.trades, 23_400 - 600, 'the session less the ten recorded minutes');
    assert.equal((await get<{ rows: unknown[] }>('/v1/catalog?feed=iex')).rows.length, 0);

    // The record's trades.
    assert.deepEqual((await get<{ days: { day: string }[] }>('/v1/stat/days')).days.map((d) => d.day), [DAY]);
    const s = await get<{ trades: { id: string; screen: string; practice: boolean; rewound: boolean; qty: number; pl: number; holdSec: number; clock: string; marketDay?: string; entryTime?: string; entry: { clickToFillMs?: number; clickToSentMs?: number; quote?: { bid: number; ask: number; source: string }; slippageCents?: number; vsLimitCents?: number }; exit: { slippageCents?: number; quote?: { bid: number } }; bestPerShare?: number; worstPerShare?: number }[]; summary: { trades: number; pl: number; byScreen: Record<string, unknown> } }>(`/v1/stat/trades?day=${DAY}`);
    assert.equal(s.trades.length, 2, 'a pair recorded twice as it grew is one trade');
    const live = s.trades.find((t) => t.id === 'pair-1')!;
    assert.deepEqual([live.screen, live.practice, live.qty, live.pl, live.clock, live.marketDay, live.holdSec], ['trader', false, 100, 9, 'market', DAY, 114.9]);
    assert.equal(live.entry.clickToFillMs, 400);
    assert.equal(live.entry.clickToSentMs, 20);
    // At 09:32:05 the tape's quote is 12.11 × 12.12 (the price steps a cent every ten seconds from 12.00 at 09:30).
    assert.deepEqual([live.entry.quote?.bid, live.entry.quote?.ask, live.entry.quote?.source], [12.11, 12.12, 'tape']);
    assert.equal(live.entry.slippageCents, 1, 'bought a cent over the ask at the click');
    assert.equal(live.entry.vsLimitCents, 0);
    assert.equal(live.exit.quote?.bid, 12.23);
    assert.equal(live.exit.slippageCents, 1, 'sold a cent under the bid at the click');
    // Held 09:32–09:34: the candles' highs and lows from 12.12 to 12.29.
    assert.deepEqual([live.bestPerShare, live.worstPerShare], [0.16, -0.01]);

    const practice = s.trades.find((t) => t.id === 'pair-2')!;
    assert.deepEqual([practice.screen, practice.practice, practice.rewound, practice.clock, practice.marketDay, practice.entryTime, practice.holdSec], ['tutor', true, true, 'replay', DAY, at('09:36:00', 200), 89.8]);
    assert.equal(practice.entry.quote?.source, 'replay', 'the replayed quote at the replay time the order was placed');
    assert.equal(practice.entry.slippageCents, 0, 'sold at the bid');
    assert.deepEqual([s.summary.trades, s.summary.pl, Object.keys(s.summary.byScreen)], [1, 9, ['trader']], 'a rewound trade is shown but not counted');
    assert.equal((await get<{ trades: unknown[] }>(`/v1/stat/trades?day=${DAY}&screen=tutor`)).trades.length, 1);
  } finally {
    await master.stop();
  }
});
