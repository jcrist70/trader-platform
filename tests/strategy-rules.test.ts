/**
 * Strategies as data (0.28.0, ADR-0029): the copy of each built-in decides exactly as the built-in does, candle for
 * candle; the rules that built-ins do not have (stop, target, times, trades a day, the wait after a loss); what a
 * spec may not be; and testing on days: filled at recorded prices only, nothing looked at ahead of time.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { StrategySpec, type StrategyRules } from '@tp/contracts';
import type { ChartBar } from '../apps/agent/packages/shared/src/index.ts';
import { testDay, testSpec } from '../apps/agent/packages/strategies/src/daytest.ts';
import { describeSpec } from '../apps/agent/packages/strategies/src/describe.ts';
import { getStrategyBundle, STRATEGY_CATALOG } from '../apps/agent/packages/strategies/src/index.ts';
import { createRulesStrategy } from '../apps/agent/packages/strategies/src/rules.ts';
import { copyOf, strategyFrom } from '../apps/agent/packages/strategies/src/templates.ts';
import { etToEpoch } from '../services/master/src/market/replay.ts';

/** A made-up day for tests: a seeded walk in cents, trending and turning, with gaps in the minutes. */
function day(seed: number, ymd = '2026-12-09', from = '09:30', minutes = 390): ChartBar[] {
  let a = seed * 7919 + 1;
  const rnd = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const c = (x: number) => Math.round(x * 100) / 100;
  const t0 = etToEpoch(ymd, from) / 1000;
  let px = 11 + seed / 10;
  let drift = 0;
  const out: ChartBar[] = [];
  for (let i = 0; i < minutes; i++) {
    if (i % 30 === 0) drift = (rnd() - 0.5) * 0.03;
    if (rnd() < 0.02) continue;
    const open = c(px);
    px = Math.max(2, px + drift + (rnd() - 0.5) * 0.12);
    const close = c(px);
    out.push({ symbol: 'RGTI', time: t0 + i * 60, open, high: c(Math.max(open, close) + rnd() * 0.05), low: c(Math.min(open, close) - rnd() * 0.05), close, volume: Math.round(1000 + rnd() * 9000) });
  }
  return out;
}

test('each built-in copied as rules decides exactly as the built-in does, on every candle of 12 days', () => {
  let trades = 0;
  const kinds = new Map<string, string>();
  for (const { meta } of STRATEGY_CATALOG) {
    const spec = copyOf(meta.id, {}, 100)!;
    assert.ok(StrategySpec.safeParse(spec).success, `${meta.id}: ${JSON.stringify(StrategySpec.safeParse(spec).error?.issues)}`);
    kinds.set(meta.id, spec.body.kind);
    for (let seed = 1; seed <= 12; seed++) {
      const bars = day(seed);
      const built = getStrategyBundle(meta.id)!.strategy;
      const v01 = testDay(built, { ...meta.defaultParams, qty: 100 }, 100, 0, 'd', bars);
      const { strategy, params } = strategyFrom(spec, 'copy', '1');
      const mine = testDay(strategy, params, 100, 0, 'd', bars);
      const key = (t: (typeof mine)[number]) => `${t.side} ${t.in} ${t.entry} → ${t.out} ${t.exit}`;
      assert.deepEqual(mine.map(key), v01.map(key), `${meta.id}, day ${seed}`);
      trades += mine.length;
      // Warm from the pre-market candles (0.29.0): still the same, and never later than cold.
      const pre = day(seed + 50, '2026-12-09', '08:00', 90);
      const warm = testDay(strategy, params, 100, 0, 'd', bars, pre);
      assert.deepEqual(warm.map(key), testDay(built, { ...meta.defaultParams, qty: 100 }, 100, 0, 'd', bars, pre).map(key), `${meta.id}, day ${seed}, warm`);
    }
  }
  assert.ok(trades > 3000, `${trades} trades compared`);
  assert.deepEqual([...kinds].filter(([, k]) => k !== 'rules').map(([id]) => id), ['jc-bb-3'], 'all but JC BB 3 become rules');
});

test('a copy keeps the settings it was copied with; JC BB 2 with a tolerance stays the built-in', () => {
  const s = copyOf('bb-fade-10-1.5', { period: 14, mult: 2.5 }, 300)!;
  assert.ok(s.body.kind === 'rules');
  assert.deepEqual([s.body.rules.indicators, s.qty, s.basedOn], [[{ id: 'bb', type: 'bb', period: 14, mult: 2.5 }], 300, 'bb-fade-10-1.5']);
  assert.deepEqual(describeSpec(s), ['Go long when close at or below BB(14, 2.5) lower.', 'Go short when close at or above BB(14, 2.5) upper.', 'A signal the other way turns the position round.']);
  assert.equal(copyOf('jc-bb-2', { boundaryTolUsd: 0.02 })!.body.kind, 'builtin');
  assert.equal(copyOf('nope'), undefined);
});

const flat = (n: number, px = 10): ChartBar[] => Array.from({ length: n }, (_, i) => ({ symbol: 'X', time: etToEpoch('2026-12-09', '09:30') / 1000 + i * 60, open: px, high: px, low: px, close: px, volume: 100 }));
const rules = (over: Partial<StrategyRules>): StrategyRules => ({ indicators: [], long: [[{ a: { k: 'price', field: 'close' }, op: '>', b: { k: 'num', value: 10.5 } }]], short: [], exitLong: [[{ a: { k: 'price', field: 'close' }, op: '<', b: { k: 'num', value: 9 } }]], exitShort: [], onOpposite: 'ignore', warmup: 2, ...over });
const run = (r: StrategyRules, bars: ChartBar[]) => testDay(createRulesStrategy({ id: 't', version: '1', qty: 100, rules: r }), { qty: 100 }, 100, 0, 'd', bars);
const at = (bars: ChartBar[], i: number, over: Partial<ChartBar>) => Object.assign(bars[i]!, over);

test('stop, target, times, trades a day and the wait after a loss', () => {
  // In at the open of candle 4 (11), after candle 3 closed at 11.
  const up = () => {
    const b = flat(40);
    for (let i = 3; i < 40; i++) at(b, i, { open: 11, high: 11, low: 11, close: 11 });
    return b;
  };
  const stopped = up();
  at(stopped, 10, { low: 10.74 });
  const s = run(rules({ stop: { unit: 'usd', value: 0.25 } }), stopped);
  assert.deepEqual([s[0]!.in, s[0]!.out, s[0]!.exit], ['09:34', '09:41', 11], 'the candle reached it: out at the next one’s open, the price that was there');
  assert.match(s[0]!.exitWhy, /^stop: the candle reached 10\.75, \$0\.25 from the entry at 11/);
  const hit = up();
  at(hit, 12, { high: 11.23 });
  assert.match(run(rules({ target: { unit: 'pct', value: 2 } }), hit)[0]!.exitWhy, /^target: the candle reached 11\.22, 2%/);
  const both = up();
  at(both, 10, { low: 10, high: 12 });
  assert.match(run(rules({ stop: { unit: 'usd', value: 0.25 }, target: { unit: 'usd', value: 0.25 } }), both)[0]!.exitWhy, /^stop/, 'a candle that reached both counts as stopped');
  assert.equal(run(rules({ from: '09:45' }), up())[0]!.in, '09:45');
  assert.equal(run(rules({ to: '09:33' }), up()).length, 0, 'no entry after it');
  const f = run(rules({ flatAt: '10:00' }), up());
  assert.deepEqual(f.map((t) => [t.out, t.exitWhy]), [['10:00', 'time: flat at 10:00']], 'out, and not back in');
  // Out below 9 again and again.
  const saw = up();
  for (const i of [8, 12, 16, 20, 24]) at(saw, i, { close: 8.9, low: 8.9 });
  for (const i of [9, 13, 17, 21, 25]) at(saw, i, { open: 8.9 });
  const all = run(rules({}), saw);
  assert.ok(all.length === 6 && all.slice(0, 5).every((t) => t.pl < 0));
  assert.equal(run(rules({ maxTrades: 2 }), saw).length, 2);
  const waited = run(rules({ waitAfterLossMin: 15 }), saw);
  assert.deepEqual(waited.map((t) => t.in), ['09:34', '09:54'], 'fifteen minutes from the losing exit at 09:39');
});

test('long and short at once: it waits; the log says what held and what did not', () => {
  const r = rules({ short: [[{ a: { k: 'price', field: 'close' }, op: '>', b: { k: 'num', value: 10.5 } }]], onOpposite: 'flip' });
  const b = flat(6, 11);
  assert.equal(run(r, b).length, 0);
  const out = createRulesStrategy({ id: 't', version: '1', qty: 100, rules: rules({}) }).onBar({ nowMs: 0, bars: flat(5), positionQty: 0, cash: 0, params: {}, log: () => undefined })!;
  assert.deepEqual([out.feedback.summary, out.feedback.detailLines], ['HOLD FLAT — no signal', ['Long: ✗ close above 10.5 (10 vs 10.5)']]);
});

test('what a spec may not be is said in words', () => {
  const bad = (body: unknown, more = {}) => {
    const r = StrategySpec.safeParse({ format: 1, name: 'x', description: '', qty: 1, body, ...more });
    return r.success ? 'ok' : r.error.issues.map((i) => i.message).join('; ');
  };
  const ok = { kind: 'rules', rules: rules({}) };
  assert.equal(bad(ok), 'ok');
  assert.match(bad({ kind: 'rules', rules: rules({ long: [[{ a: { k: 'ind', id: 'ema9' }, op: '>', b: { k: 'num', value: 1 } }]] }) }), /there is no indicator called "ema9"/);
  assert.match(bad({ kind: 'rules', rules: rules({ indicators: [{ id: 'e', type: 'ema', period: 9 }], long: [[{ a: { k: 'ind', id: 'e', out: 'upper' }, op: '>', b: { k: 'num', value: 1 } }]] }) }), /has no "upper"/);
  assert.match(bad({ kind: 'rules', rules: rules({ exitLong: [] }) }), /a long has no way out/);
  assert.match(bad({ kind: 'rules', rules: rules({ long: [] }) }), /say when to go long or short/);
  assert.match(bad({ kind: 'rules', rules: { ...rules({}), code: 'fetch("/")' } }), /code/i, 'nothing but the rules');
  assert.notEqual(bad({ kind: 'code', source: 'x' }), 'ok', 'code is planned, not accepted');
});

test('tested on days: the next recorded price, less the cost; later days on their own; the same again every time', async () => {
  const days = Array.from({ length: 8 }, (_, i) => ({ day: `2026-12-${String(i + 7).padStart(2, '0')}`, feed: 'sip' }));
  const spec = copyOf('ema-cross-9-21', {}, 100)!;
  const load = async (d: { day: string }) => (d.day === '2026-12-10' ? undefined : day(Number(d.day.slice(-2)), d.day));
  const go = () => testSpec(spec, { symbol: 'RGTI', days, load, cost: 0.01, savedOn: '2026-12-11', trades: true });
  const r = await go();
  assert.deepEqual([r.all.days, r.skipped, r.after!.days], [7, [{ day: '2026-12-10', why: 'no candles stored' }], 3], 'the 12th to the 14th came after it was saved');
  assert.equal(r.all.trades, r.trades!.length);
  assert.ok(Math.abs(r.all.net - r.trades!.reduce((s, t) => s + t.pl, 0)) < 0.02 && Math.abs(r.all.net - r.daily.reduce((s, d) => s + d.pl, 0)) < 0.02);
  for (const t of r.trades!) {
    const bars = day(Number(t.day.slice(-2)), t.day);
    const px = (hm: string) => bars.find((b) => b.time * 1000 === etToEpoch(t.day, hm))?.open ?? bars.at(-1)!.close;
    assert.deepEqual([t.entry, t.exit], [px(t.in), px(t.out)], 'only prices that were recorded, at that time');
    assert.ok(Math.abs(t.pl - ((t.side === 'long' ? t.exit - t.entry : t.entry - t.exit) * 100 - 2)) < 0.011, 'a cent a share, each way');
  }
  assert.deepEqual(r.examples.map((e) => e.label), ['Worst trade', 'Middle trade', 'Best trade']);
  assert.ok(r.all.dayRange && r.all.dayRange[0] <= r.all.dayRange[1] && r.after!.dayRange === null);
  const again = await go();
  assert.deepEqual({ ...again, at: '' }, { ...r, at: '' });
  // No look-ahead: a day cut short decides the same up to there.
  const whole = day(3);
  const { strategy, params } = strategyFrom(spec, 'x', '1');
  const cut = whole.slice(0, 200);
  const early = testDay(strategy, params, 100, 0, 'd', cut).slice(0, -1);
  assert.deepEqual(testDay(strategy, params, 100, 0, 'd', whole).slice(0, early.length).map((t) => [t.in, t.out, t.pl]), early.map((t) => [t.in, t.out, t.pl]));
});

test('warm from the pre-market candles: decides on the first candle of the session, with the bands the whole series gives', async () => {
  const all = [...day(4, '2026-12-09', '08:00', 90), ...day(5)];
  const [pre, bars] = [all.filter((b) => b.time < etToEpoch('2026-12-09', '09:30') / 1000), all.filter((b) => b.time >= etToEpoch('2026-12-09', '09:30') / 1000)];
  const ask = (r: StrategyRules, seen: ChartBar[]) => createRulesStrategy({ id: 't', version: '1', qty: 100, rules: r }).onBar({ nowMs: 0, bars: seen, positionQty: 0, cash: 0, params: {}, log: () => undefined })!.feedback;
  const bb: StrategyRules = { ...rules({}), indicators: [{ id: 'bb', type: 'bb', period: 20, mult: 2 }] };
  delete bb.warmup;
  assert.equal(ask(bb, bars.slice(0, 1)).verdict, 'warmup', 'cold: not yet');
  const first = ask(bb, [...pre, bars[0]!]);
  assert.notEqual(first.verdict, 'warmup');
  const last20 = [...pre, bars[0]!].slice(-20).map((b) => b.close);
  assert.ok(Math.abs(Number(first.indicators['bb.mid']) - last20.reduce((a, b) => a + b, 0) / 20) < 1e-4);
  // VWAP and average volume are the session's own.
  const v: StrategyRules = { ...rules({}), indicators: [{ id: 'vwap', type: 'vwap' }, { id: 'vol', type: 'volavg', period: 3 }] };
  const b0 = bars[0]!;
  const f = ask(v, [...pre, b0]).indicators;
  assert.ok(Math.abs(Number(f.vwap) - (b0.high + b0.low + b0.close) / 3) < 1e-4 && f.vol === null, 'the first candle alone');
  assert.ok(Math.abs(Number(ask(v, [...pre, ...bars.slice(0, 4)]).indicators.vol) - bars.slice(0, 3).reduce((a, b) => a + b.volume, 0) / 3) < 1e-4);
  // A test starts the same way, and says which days had nothing to start from.
  const spec = copyOf('bb-fade-20-2', {}, 100)!;
  const r = await testSpec(spec, { symbol: 'RGTI', days: [{ day: '2026-12-09', feed: 'sip' }, { day: '2026-12-10', feed: 'sip' }], load: async (d) => (d.day === '2026-12-09' ? all : day(6, d.day)), trades: true });
  assert.equal(r.cold, 1);
  assert.ok(r.trades!.every((t) => t.in >= '09:31'), 'nothing is traded before the session');
  const { strategy, params } = strategyFrom(spec, 'x', '1');
  assert.deepEqual(r.trades!.filter((t) => t.day === '2026-12-09').map((t) => t.in), testDay(strategy, params, 100, 0, 'd', bars, pre).map((t) => t.in));
});
