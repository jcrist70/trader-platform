/** Lot book rules (0.7.0): one direction per symbol, per-lot exits, recovery, external fills. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LotBook } from '../services/order-engine/src/lots.ts';

let t = 0;
const ts = () => new Date(Date.UTC(2026, 11, 21, 15, 0, t++)).toISOString();
const entry = (b: LotBook, coid: string, symbol: string, side: 'buy' | 'sell', qty: number, price: number) => {
  b.registerEntry(coid, symbol, side);
  b.applyFill({ clientOrderId: coid, symbol, side, qty, price, ts: ts() });
  return b.lots.find((l) => b.link(coid)!.lotIds[0] === l.id)!;
};
const exit = (b: LotBook, coid: string, lotId: string, price: number) => {
  const plan = b.planExit(lotId);
  if ('refuse' in plan) throw new Error(plan.refuse);
  b.registerExit(coid, plan.lot, 'market', undefined);
  return b.applyFill({ clientOrderId: coid, symbol: plan.lot.symbol, side: plan.side, qty: plan.qty, price, ts: ts() })!;
};

test('buy three times against the trend, then close any lot at its own price; the others stay open', () => {
  const b = new LotBook();
  const a = entry(b, 'e1', 'RGTI', 'buy', 100, 13.0);
  const c = entry(b, 'e2', 'RGTI', 'buy', 100, 12.8);
  const d = entry(b, 'e3', 'RGTI', 'buy', 100, 12.6);
  assert.equal(b.netQty('RGTI'), 300);
  const ch = exit(b, 'x2', c.id, 12.9); // the middle lot, not the oldest
  assert.deepEqual(ch.pairs.map((p) => [p.lotId, p.qty, p.entryPrice, p.exitPrice, p.pl]), [[c.id, 100, 12.8, 12.9, 10]]);
  assert.deepEqual(b.openLots('RGTI').map((l) => l.id), [a.id, d.id], 'only the chosen lot closed');
  exit(b, 'x3', d.id, 12.9);
  assert.equal(b.pairs.reduce((s, p) => s + p.pl, 0), 40, 'two winners while the 13.00 lot stays open');
});

test('lots on a symbol are all long or all short', () => {
  const b = new LotBook();
  entry(b, 'e1', 'RGTI', 'buy', 100, 13);
  assert.match(String(b.refuseEntry('RGTI', 'sell')), /open long lots: exit them/);
  assert.equal(b.refuseEntry('RGTI', 'buy'), undefined);
  assert.equal(b.refuseEntry('IONQ', 'sell'), undefined, 'other symbols are independent');
  b.registerEntry('w', 'IONQ', 'sell');
  assert.match(String(b.refuseEntry('IONQ', 'buy')), /working short entry/);
});

test('one working exit per lot; a cancel releases it; shorts pair the other way round', () => {
  const b = new LotBook();
  const s = entry(b, 'e1', 'RGTI', 'sell', 100, 12.85);
  const plan = b.planExit(s.id);
  assert.ok(!('refuse' in plan) && plan.side === 'buy' && plan.qty === 100);
  if ('refuse' in plan) return;
  b.registerExit('x1', plan.lot, 'limit', 12.7);
  assert.match(String((b.planExit(s.id) as { refuse: string }).refuse), /already has a working exit/);
  b.finish('x1');
  const ch = exit(b, 'x2', s.id, 12.83);
  assert.equal(ch.pairs[0]!.pl, 2, 'short 100 @ 12.85 covered @ 12.83 = +$2.00 on 100 shares');
});

test('partial fills build one lot; a fill the stream missed is recovered at the broker average, never twice', () => {
  const b = new LotBook();
  b.registerEntry('e1', 'RGTI', 'buy');
  b.applyFill({ clientOrderId: 'e1', orderId: 'o1', symbol: 'RGTI', side: 'buy', qty: 78, price: 12.83, ts: ts(), cumQty: 78 });
  // The stream never reported the last 22; the broker's order says 100 filled at an average of 12.832.
  const r = b.applyOrderTotals({ clientOrderId: 'e1', orderId: 'o1', symbol: 'RGTI', side: 'buy', filledQty: 100, filledAvgPrice: 12.832, ts: ts(), terminal: true });
  assert.equal(r?.recoveredQty, 22);
  assert.equal(r?.price, 12.8391, 'priced from the broker’s own totals');
  assert.equal(b.netQty('RGTI'), 100);
  assert.equal(b.applyOrderTotals({ clientOrderId: 'e1', orderId: 'o1', symbol: 'RGTI', side: 'buy', filledQty: 100, filledAvgPrice: 12.832, ts: ts(), terminal: true }), undefined, 'nothing applied twice');
  assert.equal(b.applyFill({ clientOrderId: 'e1', orderId: 'o1', symbol: 'RGTI', side: 'buy', qty: 22, price: 12.84, ts: ts(), cumQty: 100 }), undefined, 'a late stream report is a duplicate');
  assert.equal(b.lots.length, 1);
});

test('another program’s fills: adding opens an external lot; reducing closes lots oldest first; beyond them it flips', () => {
  const b = new LotBook();
  const a = entry(b, 'e1', 'RGTI', 'buy', 100, 13);
  b.applyFill({ clientOrderId: 'v01-1', symbol: 'RGTI', side: 'buy', qty: 50, price: 12.9, ts: ts() });
  const ext = b.openLots('RGTI').find((l) => l.source === 'external')!;
  assert.equal(ext.qty, 50);
  const ch = b.applyFill({ clientOrderId: 'v01-2', symbol: 'RGTI', side: 'sell', qty: 200, price: 13.1, ts: ts() })!;
  assert.deepEqual(ch.pairs.map((p) => [p.lotId, p.qty, p.source]), [[a.id, 100, 'external'], [ext.id, 50, 'external']]);
  assert.deepEqual(b.openLots('RGTI').map((l) => [l.side, l.qty, l.source]), [['short', 50, 'external']]);
});

test('flatten closes every lot of the symbol', () => {
  const b = new LotBook();
  entry(b, 'e1', 'RGTI', 'buy', 100, 13);
  entry(b, 'e2', 'RGTI', 'buy', 50, 12.5);
  entry(b, 'e3', 'IONQ', 'sell', 10, 40);
  b.registerFlatten('f1', 'RGTI', 'sell');
  const ch = b.applyFill({ clientOrderId: 'f1', symbol: 'RGTI', side: 'sell', qty: 150, price: 12.8, ts: ts() })!;
  assert.deepEqual(ch.pairs.map((p) => [p.qty, p.pl, p.source]), [[100, -20, 'flatten'], [50, 15, 'flatten']]);
  assert.equal(b.netQty('RGTI'), 0);
  assert.equal(b.netQty('IONQ'), -10, 'other symbols untouched');
});

test('flatten shares that find no lot wait for the late report, which then pairs instead of opening a lot', () => {
  const b = new LotBook();
  entry(b, 'e1', 'RGTI', 'buy', 100, 10.5);
  // The broker also holds 20 more bought by another program, not reported yet; flatten sells all 120.
  b.registerFlatten('f1', 'RGTI', 'sell');
  const ch = b.applyFill({ clientOrderId: 'f1', symbol: 'RGTI', side: 'sell', qty: 120, price: 10.6, ts: ts() })!;
  assert.equal(ch.unmatched, 20);
  assert.equal(b.netQty('RGTI'), 0);
  assert.deepEqual(b.unmatched.map((u) => [u.qty, u.price]), [[20, 10.6]], '20 sold shares wait for their report');
  const late = b.applyFill({ clientOrderId: 'v01-late', symbol: 'RGTI', side: 'buy', qty: 20, price: 10.4, ts: ts() })!;
  assert.equal(late.lateMatched, 20);
  assert.equal(late.opened.length, 0, 'no lot opened');
  assert.equal(b.netQty('RGTI'), 0);
  assert.deepEqual(b.pairs.at(-1) && [b.pairs.at(-1)!.qty, b.pairs.at(-1)!.entryPrice, b.pairs.at(-1)!.exitPrice, b.pairs.at(-1)!.pl, b.pairs.at(-1)!.source], [20, 10.4, 10.6, 4, 'flatten']);
});

test('an exit that fills in pieces is one trade built from its pieces; unfilled shares are recorded', () => {
  const b = new LotBook();
  b.registerEntry('e1', 'RGTI', 'buy', undefined, 100);
  b.applyFill({ clientOrderId: 'e1', symbol: 'RGTI', side: 'buy', qty: 78, price: 12.83, ts: ts(), cumQty: 78 });
  b.applyFill({ clientOrderId: 'e1', symbol: 'RGTI', side: 'buy', qty: 12, price: 12.84, ts: ts(), cumQty: 90 });
  b.finish('e1'); // canceled with 10 not filled
  const lot = b.openLots('RGTI')[0]!;
  assert.deepEqual(lot.fills.map((f) => [f.qty, f.price]), [[78, 12.83], [12, 12.84]]);
  assert.equal(lot.qty, 90);
  assert.equal(lot.unfilled, 10);
  const plan = b.planExit(lot.id);
  assert.ok(!('refuse' in plan));
  b.registerExit('x1', lot, 'market', undefined);
  b.applyFill({ clientOrderId: 'x1', symbol: 'RGTI', side: 'sell', qty: 60, price: 12.9, ts: ts(), cumQty: 60 });
  b.applyFill({ clientOrderId: 'x1', symbol: 'RGTI', side: 'sell', qty: 30, price: 12.88, ts: ts(), cumQty: 90 });
  assert.equal(b.pairs.length, 1, 'one trade, not one per piece');
  const p = b.pairs[0]!;
  assert.equal(p.qty, 90);
  assert.deepEqual(p.exitFills.map((f) => [f.qty, f.price]), [[60, 12.9], [30, 12.88]]);
  assert.deepEqual(p.entryFills.map((f) => [f.qty, f.price]), [[78, 12.83], [12, 12.84]]);
  assert.equal(p.exitPrice, 12.8933);
  assert.equal(p.pl, Math.round((12.8933 - lot.entryPrice) * 90 * 100) / 100);
});

test('an exit that ends short records the unfilled shares on its trade; the rest stays in the lot', () => {
  const b = new LotBook();
  entry(b, 'e1', 'RGTI', 'buy', 100, 10);
  const lot = b.openLots('RGTI')[0]!;
  b.registerExit('x1', lot, 'limit', 10.5);
  b.applyFill({ clientOrderId: 'x1', symbol: 'RGTI', side: 'sell', qty: 70, price: 10.5, ts: ts(), cumQty: 70 });
  b.finish('x1');
  assert.equal(b.pairs[0]!.unfilled, 30);
  assert.equal(b.openLots('RGTI')[0]!.qty, 30);
  assert.equal(b.openLots('RGTI')[0]!.exitWorking, undefined);
});

test('a new entry of the platform never pairs with waiting exit shares', () => {
  const b = new LotBook();
  b.registerFlatten('f1', 'IONQ', 'sell');
  b.applyFill({ clientOrderId: 'f1', symbol: 'IONQ', side: 'sell', qty: 30, price: 41, ts: ts() }); // held from before
  entry(b, 'e1', 'IONQ', 'buy', 10, 40);
  assert.equal(b.openLots('IONQ')[0]!.qty, 10, 'the new buy is its own lot');
  assert.equal(b.pairs.length, 0);
});
