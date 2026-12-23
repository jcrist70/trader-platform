/** Day P/L (0.6.2): first in, first out per symbol, long and short. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Order, Position } from '@tp/contracts';
import { computeDayPnl } from '../services/order-engine/src/pnl.ts';

let n = 0;
const fill = (symbol: string, side: 'buy' | 'sell', qty: number, price: number): Order => {
  const t = new Date(Date.UTC(2026, 11, 21, 18, 0, n++)).toISOString();
  return { id: `o${n}`, clientOrderId: `c${n}`, profileId: 'paper-1', symbol, side, qty, filledQty: qty, filledAvgPrice: price, type: 'market', timeInForce: 'day', extendedHours: false, status: 'filled', createdAt: t, filledAt: t };
};
const pos = (symbol: string, qty: number, avg: number, last: number, lastday?: number): Position => ({
  symbol, qty, avgEntryPrice: avg, currentPrice: last, unrealizedPl: Math.round((last - avg) * qty * 100) / 100, ...(lastday != null ? { lastdayPrice: lastday } : {}),
});

test('today on the desk: short 100 at 12.85, covered 100 at 12.83 = +$2.00', () => {
  const r = computeDayPnl('2026-12-21', [fill('RGTI', 'sell', 100, 12.85), fill('RGTI', 'buy', 100, 12.83)], []);
  assert.equal(r.realized, 2);
  assert.equal(r.total, 2);
  assert.deepEqual(r.perSymbol, [{ symbol: 'RGTI', realized: 2, unrealized: 0, closed: 100, traded: 200, openQty: 0 }]);
});

test('long round trips, partial closes, and a flip through zero', () => {
  const r = computeDayPnl(
    '2026-12-21',
    [fill('IONQ', 'buy', 100, 40), fill('IONQ', 'buy', 100, 41), fill('IONQ', 'sell', 150, 42), fill('IONQ', 'sell', 100, 39)],
    [pos('IONQ', -50, 39, 38.5)],
  );
  // 100 @40 and 50 @41 closed at 42: +200 + 50; 50 @41 closed at 39: −100; then short 50 @39 open.
  assert.equal(r.realized, 150);
  assert.equal(r.unrealized, 25);
  assert.equal(r.total, 175);
  assert.deepEqual([r.perSymbol[0]!.closed, r.perSymbol[0]!.traded], [200, 450], '150 then 50 closed; the flip opens 50 short');
});

test('several symbols add up; open positions count at their unrealized P/L', () => {
  const r = computeDayPnl('2026-12-21', [fill('A', 'buy', 10, 5), fill('A', 'sell', 10, 6), fill('B', 'buy', 20, 10)], [pos('B', 20, 10, 10.25)]);
  assert.equal(r.realized, 10);
  assert.equal(r.unrealized, 5);
  assert.deepEqual(r.perSymbol.map((s) => s.symbol), ['A', 'B']);
});

test('a position carried from yesterday enters at the previous close, or is left out with a note', () => {
  const withClose = computeDayPnl('2026-12-21', [fill('C', 'sell', 100, 21)], [pos('C', 100, 19, 20.5, 20)]);
  // 200 carried, previous close 20; sold 100 at 21 today: +100 realized on the day.
  assert.equal(withClose.realized, 100);
  const without = computeDayPnl('2026-12-21', [fill('C', 'sell', 100, 21)], [pos('C', 100, 19, 20.5)]);
  assert.equal(without.realized, 0);
  assert.match(String(without.notes), /C: 200 shares carried from a previous day are left out/);
});
