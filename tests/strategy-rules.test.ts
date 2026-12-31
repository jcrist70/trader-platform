/**
 * Strategies as data (0.28.0, ADR-0029): the copy of each built-in decides exactly as the built-in does, candle for
 * candle; the rules that built-ins do not have (stop, target, times, trades a day, the wait after a loss); what a
 * spec may not be; and testing on days: filled at recorded prices only, nothing looked at ahead of time.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { specProblems, StrategySpec, type StrategyRules } from '@tp/contracts';
import type { ChartBar } from '../apps/agent/packages/shared/src/index.ts';
import { testDay, testSpec } from '../apps/agent/packages/strategies/src/daytest.ts';
import { describeSpec } from '../apps/agent/packages/strategies/src/describe.ts';
import { getStrategyBundle, STRATEGY_CATALOG } from '../apps/agent/packages/strategies/src/index.ts';
import { bollingerAt } from '../apps/agent/packages/strategies/src/indicators.ts';
import { createRulesStrategy } from '../apps/agent/packages/strategies/src/rules.ts';
import { copyOf, strategyFrom } from '../apps/agent/packages/strategies/src/templates.ts';
import { editorScreen } from '../apps/agent/src/platform/coachScreen.ts';
import { withOpens } from '../services/master/src/strategy/opens.ts';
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
  // JC BB 3 a second time, with its walk.
  for (const { meta, more } of [...STRATEGY_CATALOG.map((x) => ({ meta: x.meta, more: {} })), { meta: getStrategyBundle('jc-bb-3')!.meta, more: { midWalk: true } }]) {
    const spec = copyOf(meta.id, more, 100)!;
    assert.ok(StrategySpec.safeParse(spec).success, `${meta.id}: ${JSON.stringify(StrategySpec.safeParse(spec).error?.issues)}`);
    kinds.set(meta.id, spec.body.kind);
    for (let seed = 1; seed <= 12; seed++) {
      const bars = day(seed);
      const built = getStrategyBundle(meta.id)!.strategy;
      const v01 = testDay(built, { ...meta.defaultParams, ...more, qty: 100 }, 100, 0, 'd', bars);
      const { strategy, params } = strategyFrom(spec, 'copy', '1');
      const mine = testDay(strategy, params, 100, 0, 'd', bars);
      const key = (t: (typeof mine)[number]) => `${t.side} ${t.in} ${t.entry} → ${t.out} ${t.exit}`;
      assert.deepEqual(mine.map(key), v01.map(key), `${meta.id}, day ${seed}`);
      trades += mine.length;
      // Warm from the pre-market candles (0.29.0): still the same, and never later than cold.
      const pre = day(seed + 50, '2026-12-09', '08:00', 90);
      const warm = testDay(strategy, params, 100, 0, 'd', bars, pre);
      assert.deepEqual(warm.map(key), testDay(built, { ...meta.defaultParams, ...more, qty: 100 }, 100, 0, 'd', bars, pre).map(key), `${meta.id}, day ${seed}, warm`);
    }
  }
  assert.ok(trades > 3000, `${trades} trades compared`);
  assert.deepEqual([...kinds].filter(([, k]) => k !== 'rules').map(([id]) => id), [], 'every one of them, as it comes, becomes rules');
});

test('a copy keeps the settings it was copied with; JC BB 2 and 3 with a tolerance stay the built-in', () => {
  const s = copyOf('bb-fade-10-1.5', { period: 14, mult: 2.5 }, 300)!;
  assert.ok(s.body.kind === 'rules');
  assert.deepEqual([s.body.rules.indicators, s.qty, s.basedOn], [[{ id: 'bb', type: 'bb', period: 14, mult: 2.5 }], 300, 'bb-fade-10-1.5']);
  assert.deepEqual(describeSpec(s), ['Go long when close at or below BB(14, 2.5) lower.', 'Go short when close at or above BB(14, 2.5) upper.', 'A signal the other way turns the position round.']);
  for (const id of ['jc-bb-2', 'jc-bb-3']) assert.equal(copyOf(id, { boundaryTolUsd: 0.02 })!.body.kind, 'builtin');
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

test('JC BB 3 with its walk, as remembered steps: the same on wild days too, and the walk really happens', () => {
  const built = getStrategyBundle('jc-bb-3')!;
  let walked = 0;
  let wide = 0;
  for (let seed = 1; seed <= 40; seed++) {
    // Short bands and now and then a candle that reaches both.
    const bars = day(seed).map((b, i) => (i % 17 === seed % 17 ? { ...b, high: b.high + 0.4, low: b.low - 0.4 } : b));
    wide += bars.length;
    const p = { ...built.meta.defaultParams, period: 6, mult: 1.2, midWalk: true, qty: 100 };
    const { strategy, params } = strategyFrom(copyOf('jc-bb-3', p, 100)!, 'copy', '1');
    const key = (t: ReturnType<typeof testDay>[number]) => `${t.side} ${t.in} → ${t.out}`;
    const mine = testDay(strategy, params, 100, 0, 'd', bars);
    assert.deepEqual(mine.map(key), testDay(built.strategy, p, 100, 0, 'd', bars).map(key), `day ${seed}`);
    walked += mine.filter((t) => /walk/.test(t.exitWhy) && !/^turn/.test(t.exitWhy)).length;
  }
  assert.ok(walked > 200, `${walked} exits at the middle while walking, on ${wide} candles`);
});

test('the built-in JC BB 3 begins every run without a walk', () => {
  const { strategy, meta } = getStrategyBundle('jc-bb-3')!;
  const p = { ...meta.defaultParams, period: 6, mult: 1.2, midWalk: true, qty: 100 };
  const go = (seed: number) => testDay(strategy, p, 100, 0, 'd', day(seed, `2026-12-${String(seed + 6).padStart(2, '0')}`)).map((t) => t.in + t.out);
  // By itself: after a flat day, on which nothing is ever armed.
  const nothing = () => testDay(strategy, { ...p, midWalk: false }, 100, 0, 'd', flat(20));
  for (let s = 1; s <= 8; s++) {
    nothing();
    const alone = go(s);
    for (let t = 1; t <= 8; t++) {
      go(t);
      assert.deepEqual(go(s), alone, `day ${s} after day ${t}`);
    }
  }
});

const px = (field: 'close' | 'high' | 'low', op: '>' | '>=' | '<' | '<=', value: number) => ({ a: { k: 'price' as const, field }, op, b: { k: 'num' as const, value } });
/** Closes, a candle each; the first two warm it up. */
const closes = (...x: number[]) => flat(x.length + 2).map((b, i) => (i < 2 ? b : { ...b, open: x[i - 2]!, high: x[i - 2]!, low: x[i - 2]!, close: x[i - 2]! }));

test('out at the middle, and not in again until the other band: the last trade', () => {
  // Bands at 9 and 11, the middle at 10.
  const base = { short: [[px('close', '>=', 11)]], long: [[px('close', '<=', 9)]], exitLong: [[px('close', '>=', 10)]], exitShort: [[px('close', '<=', 10)]] };
  const bars = closes(9, 9.5, 10, 9, 9.5, 10, 11, 10.5, 10, 11, 10, 9, 10, 10);
  const sides = (r: StrategyRules) => run(r, bars).map((t) => `${t.side} ${t.in}`);
  assert.deepEqual(sides(rules(base)), ['long 09:33', 'long 09:36', 'short 09:39', 'short 09:42', 'long 09:44'], 'either band, after any trade');
  const other = rules({ ...base, long: [[px('close', '<=', 9), { k: 'last', side: 'long', is: false }]], short: [[px('close', '>=', 11), { k: 'last', side: 'short', is: false }]] });
  assert.deepEqual(sides(other), ['long 09:33', 'short 09:39', 'long 09:44'], 'long and short by turns');
  assert.ok(describeSpec({ format: 1, name: 'x', description: '', qty: 1, body: { kind: 'rules', rules: other } }).includes('Go long when close at or below 9 and the last trade was not a long.'));
});

test('BB Fade + Walk: at the same band again only after a turn at the middle and three candles along it', () => {
  const { meta, strategy } = getStrategyBundle('bb-fade-walk-10')!;
  const kinds = { first: 0, walk: 0 };
  for (let seed = 1; seed <= 60; seed++) {
    const bars = day(seed);
    // The candle that decided: the one before the candle it was filled on.
    const at = (t: string) => bars.findIndex((b) => new Date(b.time * 1000).toLocaleTimeString('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit' }) === t) - 1;
    const closes = bars.map((b) => b.close);
    const bb = bars.map((_, i) => bollingerAt(closes, i, 10, 1.5));
    const trades = testDay(strategy, { ...meta.defaultParams, qty: 100 }, 100, 0, 'd', bars);
    trades.forEach((t, n) => {
      const long = t.side === 'long';
      const i = at(t.in);
      const near = (j: number) => (long ? bars[j]!.low <= bb[j]!.lower : bars[j]!.high >= bb[j]!.upper);
      const far = (j: number) => (long ? bars[j]!.high >= bb[j]!.upper : bars[j]!.low <= bb[j]!.lower);
      const mid = (j: number) => (long ? bars[j]!.high >= bb[j]!.mid : bars[j]!.low <= bb[j]!.mid);
      assert.ok(near(i), `${seed} ${t.in}: at its band`);
      if (!/has been on for 3 candles/.test(t.why)) {
        kinds.first += 1;
        assert.notEqual(trades[n - 1]?.side, t.side, `${seed} ${t.in}: by turns, unless it walked`);
        return;
      }
      kinds.walk += 1;
      // Checked from the candles alone: back to the last candle that saw the middle, three or more along the band since,
      // never two away from it running, and before that the same band, with the other one not reached in between.
      let j = i;
      while (!mid(j)) j--;
      let from = i;
      while (from > j && (near(from) || near(from - 1))) from--;
      const since = Array.from({ length: i - from + 1 }, (_, k) => from + k).filter((k) => k >= j);
      assert.ok(since.length >= 3 && !mid(i) && since.filter(near).length >= 2, `${seed} ${t.in}: walked`);
      let b = j - 1;
      while (b >= 11 && !near(b) && !far(b)) b--;
      assert.ok(b < 11 || near(b), `${seed} ${t.in}: from this band, not the other`);
    });
  }
  assert.ok(kinds.first > 100 && kinds.walk > 100, JSON.stringify(kinds));
});

test('a step: on, off, how long it lasts, before this candle, and off again at every start', () => {
  const asked = (r: StrategyRules, bars: ChartBar[], held = 0) => {
    const s = createRulesStrategy({ id: 't', version: '1', qty: 1, rules: r });
    return bars.slice(2).map((_, i) => s.onBar({ nowMs: 0, bars: bars.slice(0, i + 3), positionQty: held, cash: 0, params: {}, log: () => undefined })!.feedback.indicators['step.dip'] ? 1 : 0).join('');
  };
  const never = [[px('close', '>', 99)]];
  const dip = { id: 'dip', on: [[px('close', '<', 9)]], off: [[px('close', '>', 11)]] };
  const b = closes(10, 8, 10, 10, 12, 10, 8, 8, 10, 10, 10);
  assert.equal(asked(rules({ long: never, steps: [dip] }), b), '01110011111');
  assert.equal(asked(rules({ long: never, steps: [{ ...dip, off: [], lasts: 2 }] }), b), '01110011110', 'two candles after it last held');
  assert.equal(asked(rules({ long: never, steps: [{ ...dip, on: [[px('close', '<', 9), { k: 'holding', side: 'nothing', is: true }]] }] }), b, 100), '00000000000', 'not while holding');
  // Since when: three candles, counted from the one it went on with, and from the start again once it was off.
  const long3 = rules({ steps: [dip], long: [[{ k: 'step', id: 'dip', is: true, for: 3 }]], exitLong: [[px('close', '>', 11)]] });
  assert.deepEqual(run(long3, closes(10, 8, 10, 12, 8, 8, 10, 10, 12, 12)).map((t) => t.in), ['09:39'], 'two candles were not enough the first time');
  assert.ok(describeSpec({ format: 1, name: 'x', description: '', qty: 1, body: { kind: 'rules', rules: long3 } }).includes('Go long when “dip” has been on for 3 candles or more.'));
  // In two moves: a dip, then a candle above 10.5 that was not the dip itself.
  const two = rules({ steps: [dip], long: [[{ k: 'step', id: 'dip', is: true, before: true }, px('close', '>', 10.5)]], exitLong: [[px('close', '<', 9)]] });
  assert.deepEqual(run(two, closes(10.6, 10, 8, 10, 10.6, 10.7, 10.7)).map((t) => t.in), ['09:37'], 'the first 10.6 had no dip before it');
  // The same strategy again, from the start and on another day: nothing is remembered. Switched on later: caught up.
  const s = createRulesStrategy({ id: 't', version: '1', qty: 1, rules: rules({ long: never, steps: [dip] }) });
  const on = (bars: ChartBar[]) => s.onBar({ nowMs: 0, bars, positionQty: 0, cash: 0, params: {}, log: () => undefined })!.feedback.indicators['step.dip'];
  assert.equal(on(b.slice(0, 5)), true, 'it went by before it was first asked');
  assert.equal(on(b.slice(0, 3)), false, 'replayed from the start');
  assert.equal(on(b.slice(0, 5)), true);
  assert.equal(on(closes(10, 10, 10, 10, 10, 10).map((x) => ({ ...x, time: x.time + 86_400 }))), false, 'the next day');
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
  const step = { id: 'dip', on: [[px('close', '<', 9)]], off: [] };
  assert.equal(bad({ kind: 'rules', rules: rules({ steps: [step] }) }), 'ok');
  assert.match(bad({ kind: 'rules', rules: rules({ steps: [step, step] }) }), /two steps are called "dip"/);
  assert.match(bad({ kind: 'rules', rules: rules({ steps: [{ ...step, on: [], name: 'the dip' }] }) }), /say when the step "the dip" goes on/);
  assert.match(bad({ kind: 'rules', rules: rules({ long: [[{ k: 'step', id: 'nope', is: true }]] }) }), /there is no step called "nope"/);
  assert.match(bad({ kind: 'rules', rules: rules({ steps: [{ ...step, on: [[{ a: { k: 'ind', id: 'ema9' }, op: '>', b: { k: 'num', value: 1 } }]] }] }) }), /there is no indicator called "ema9"/);
  assert.match(bad({ kind: 'rules', rules: rules({ steps: [step], long: [[{ k: 'step', id: 'dip', is: false, for: 3 }]] }) }), /can only be asked of a step that is on now/);
  // A condition is one of two shapes; what is said is about the one that was meant.
  const says = (cond: unknown) => {
    const r = StrategySpec.safeParse({ format: 1, name: 'x', description: '', qty: 1, body: { kind: 'rules', rules: { ...rules({}), long: [[cond]] } } });
    return r.success ? 'ok' : specProblems(r.error).map((i) => `${i.path.slice(3).join('.')}: ${i.message}`).join('; ');
  };
  assert.match(says({ ...px('close', '>', 1), op: '=>' }), /^0\.0\.op: Invalid option/);
  assert.match(says({ k: 'last', side: 'long' }), /^0\.0\.is: /);
  assert.match(says({ k: 'memory' }), /^0\.0\.k: /);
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

test('filled at the recorded bid and ask; no fee; a trade over a hole in the recording is left out', () => {
  const { strategy, params } = strategyFrom(copyOf('ema-cross-9-21', {}, 100)!, 'x', '1');
  const plain = day(3);
  const quoted = plain.map((b) => ({ ...b, bid: +(b.open - 0.01).toFixed(4), ask: +(b.open + 0.02).toFixed(4) }));
  const [a, b] = [testDay(strategy, params, 100, 0, 'd', plain), testDay(strategy, params, 100, 0.5, 'd', quoted)];
  assert.ok(a.length > 3 && a.length === b.length);
  // The assumed spread, fifty cents here, is asked of nothing that was quoted: only of the day's last close.
  for (const [i, t] of b.entries()) {
    assert.ok(Math.abs(t.entry - (a[i]!.entry + (t.side === 'long' ? 0.02 : -0.01))) < 1e-6);
    if (t.exitWhy !== 'end of the day') assert.ok(Math.abs(a[i]!.pl - t.pl - 3) < 0.011, 'three cents a share there and back');
  }
  // The second trade is on when the recording stops, and ends long after: nobody knows what it would have made.
  const at = plain.findIndex((x) => x.time * 1000 === etToEpoch('2026-12-09', a[1]!.in));
  const holed = plain.map((x, i) => (i === at + 1 ? { ...x, hole: true } : x));
  const left = { n: 0 };
  const c = testDay(strategy, params, 100, 0, 'd', holed, [], left);
  assert.equal(left.n, 1);
  assert.ok(!c.some((t) => t.in === a[1]!.in), 'left out, not counted as a loss or a win');
  // A quiet stretch with quotes is not a hole; one without is.
  const few = [plain[0]!, plain[1]!, { ...plain[30]! }];
  const opens = (age: number) => new Map([[plain[0]!.time, [1, 1.01, 0]], [plain[30]!.time, [1, 1.01, age]]] as [number, [number, number, number]][]);
  assert.deepEqual(withOpens(few, opens(3)).map((x) => [x.ask, x.hole]), [[1.01, undefined], [undefined, undefined], [1.01, undefined]]);
  assert.deepEqual(withOpens(few, opens(1700)).map((x) => [x.ask, x.hole]), [[1.01, undefined], [undefined, undefined], [undefined, true]]);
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

test('what the coach is told in the editor: the rules as they stand there, and what their test did', async () => {
  const spec = { ...copyOf('bb-fade-10-1.5', {}, 1000)!, name: 'Fade' };
  const bare = editorScreen({ spec, dirty: true, problems: [], result: null, current: false });
  assert.match(bare, /^Strategy editor in Trade Agent: "Fade", not saved yet\.\n/);
  assert.deepEqual(StrategySpec.parse(JSON.parse(/as data:\n(.+)/.exec(bare)![1]!)), StrategySpec.parse(spec), 'whole: it can be changed and sent back');
  assert.match(bare, /Go long when close at or below BB\(10, 1\.5\) lower\.[^]*1000 shares an entry\.[^]*not been tested here yet/);
  const r = await testSpec(spec, { symbol: 'RGTI', days: [{ day: '2026-12-09', feed: 'sip' }, { day: '2026-12-10', feed: 'sip' }], load: async (d) => day(Number(d.day.slice(-2)), d.day), trades: true });
  const full = editorScreen({ spec, version: 2, dirty: true, problems: ['give it a name'], result: r, current: true });
  assert.match(full, /version 2, changed since and not saved[^]*cannot be saved or tested yet: give it a name\.[^]*The test of exactly these rules, on 2 stored days of RGTI/);
  // Cut over all the trades: each way of cutting adds up to every trade.
  for (const what of ['side', 'half hour of the entry (New York)', 'way out']) {
    const line = full.split('\n').find((l) => l.startsWith(`By ${what}: `))!;
    assert.equal([...line.matchAll(/: (\d+) trades, /g)].reduce((a, m) => a + Number(m[1]), 0), r.all.trades, what);
  }
  assert.match(full, /By half hour of the entry \(New York\): 09:30: \d+ trades/);
  assert.ok(full.split('Its worst:\n')[1]!.startsWith(`${r.examples[0]!.trade.day} ${r.examples[0]!.trade.side} ${r.examples[0]!.trade.in} at`));
  assert.match(editorScreen({ spec, dirty: true, problems: [], result: r, current: false }), /The latest test, made before the last changes to the rules/);
});
