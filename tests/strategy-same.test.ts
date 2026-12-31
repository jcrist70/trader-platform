/**
 * One strategy, however it is looked at (0.37.0, ADR-0031): rules said as a playbook make the very same trades, and said
 * as rules again too; the built-ins, the coach's own rules, and rules put together at random.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { StrategyRules as RulesSchema, StrategySpec, type StrategyCondition, type StrategyIndicator, type StrategyMark, type StrategyOperand, type StrategyRules, type StrategyWhen } from '@tp/contracts';
import type { ChartBar } from '../apps/agent/packages/shared/src/index.ts';
import { testDay } from '../apps/agent/packages/strategies/src/daytest.ts';
import { getStrategyBundle, STRATEGY_CATALOG } from '../apps/agent/packages/strategies/src/index.ts';
import { condition, condText, parsePlaybook, turned } from '../apps/agent/packages/strategies/src/playbook/lang.ts';
import { toPlaybook, toRules } from '../apps/agent/packages/strategies/src/playbook/same.ts';
import { checkMarks, drawBook, scriptAfter } from '../apps/agent/packages/strategies/src/playbook/draw.ts';
import { EXAMPLES } from '../apps/agent/packages/strategies/src/playbook/examples.ts';
import { writeSketch } from '../apps/agent/packages/strategies/src/playbook/read.ts';
import { tradesOn } from '../apps/agent/packages/strategies/src/playbook/trade.ts';
import { asMade, madeOf, rulesOf, saying, setAside, sketchOf, textOf, withDrawing, withLooseness, withPlaces, withRules, withText, type Body } from '../apps/agent/src/platform/playbook/one.ts';
import { copyOf, strategyFrom } from '../apps/agent/packages/strategies/src/templates.ts';
import { etToEpoch } from '../services/master/src/market/replay.ts';

const random = (seed: number) => {
  let a = seed * 7919 + 1;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};
function day(seed: number, from = '09:30', minutes = 390): ChartBar[] {
  const rnd = random(seed);
  const c = (x: number) => Math.round(x * 100) / 100;
  const t0 = etToEpoch('2026-12-09', from) / 1000;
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
const spec = (body: StrategySpec['body']): StrategySpec => ({ format: 1, name: 'x', description: '', qty: 100, body });
const key = (t: ReturnType<typeof testDay>[number]) => `${t.side} ${t.in} ${t.entry} → ${t.out} ${t.exit}`;
const trades = (body: StrategySpec['body'], bars: ChartBar[], before: ChartBar[] = []) => {
  const { strategy, params } = strategyFrom(spec(body), 't', '1');
  return testDay(strategy, params, 100, 0.01, 'd', bars, before).map(key);
};
/** Rules, their playbook, and the rules of that playbook: one strategy. */
function three(rules: StrategyRules, seeds: number[], what: string): number {
  const text = toPlaybook(rules);
  const { book, problems } = parsePlaybook(text);
  assert.deepEqual(problems, [], `${what}\n${text}`);
  const back = toRules(book);
  assert.ok('rules' in back, `${what}: ${JSON.stringify(back)}\n${text}`);
  RulesSchema.parse(back.rules);
  assert.equal(toPlaybook(back.rules), text, `${what}: said again, it says the same`);
  let n = 0;
  for (const s of seeds) {
    const bars = day(s);
    for (const before of [[], day(s + 50, '08:00', 90)]) {
      const want = trades({ kind: 'rules', rules }, bars, before);
      assert.deepEqual(trades({ kind: 'playbook', text }, bars, before), want, `${what}, day ${s}, ${before.length ? 'warm' : 'cold'}\n${text}`);
      assert.deepEqual(trades({ kind: 'rules', rules: back.rules }, bars, before), want, `${what}, and back, day ${s}\n${text}`);
      n += want.length;
    }
  }
  return n;
}

test('every built-in, as rules, as a playbook and as rules again: the same trades', () => {
  let n = 0;
  for (const { meta, more } of [...STRATEGY_CATALOG.map((x) => ({ meta: x.meta, more: {} })), { meta: getStrategyBundle('jc-bb-3')!.meta, more: { midWalk: true } }]) {
    const { body } = copyOf(meta.id, more, 100)!;
    assert.equal(body.kind, 'rules', meta.id);
    if (body.kind === 'rules') n += three(body.rules, [1, 2, 3, 4], meta.id);
  }
  assert.ok(n > 2000, `${n} trades compared`);
});

/** What the coach wrote when asked to buy at the upper band, turn short after a walk of four and cover at the middle. */
const upper: StrategyOperand = { k: 'ind', id: 'bb', out: 'upper' };
export const CHAIN: StrategyRules = {
  indicators: [{ id: 'bb', type: 'bb', period: 20, mult: 2 }],
  steps: [{ id: 'touching', name: 'touching the upper band', on: [[{ a: { k: 'price', field: 'high' }, op: '>=', b: upper }]], off: [[{ a: { k: 'price', field: 'high' }, op: '<', b: upper }]] }],
  long: [[{ a: { k: 'price', field: 'high' }, op: '>=', b: upper }, { k: 'holding', side: 'nothing', is: true }]],
  short: [[{ k: 'step', id: 'touching', is: true, for: 4 }]],
  exitLong: [[{ k: 'step', id: 'touching', is: true, for: 4 }]],
  exitShort: [[{ a: { k: 'price', field: 'low' }, op: '<=', b: { k: 'ind', id: 'bb', out: 'mid' } }]],
  onOpposite: 'flip',
  flatAt: '15:55',
};
test('buy at the band, turn short after a walk of four, cover at the middle: said in a few plain lines', () => {
  assert.equal(
    toPlaybook(CHAIN),
    `bands 20 2
turn round
flat at 15:55

setup buy, long
  1 touch upper band and holding nothing
  exit if touch upper band for 4 candles in a row

setup sell short, short
  1 touch upper band for 4 candles in a row
  exit if low at or below middle
`,
  );
  assert.ok(three(CHAIN, [1, 2, 3, 4, 5, 6], 'the chain') > 40);
});

test('rules put together at random: always a playbook that trades the same, and the same again as rules', () => {
  let n = 0;
  let traded = 0;
  for (let seed = 1; seed <= 150; seed++) {
    const rnd = random(seed + 1000);
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
    const p = (a: number, b: number) => a + Math.floor(rnd() * (b - a));
    const make: (() => Omit<StrategyIndicator, 'id'>)[] = [() => ({ type: 'ema', period: p(1, 30) }), () => ({ type: 'sma', period: p(2, 30) }), () => ({ type: 'bb', period: p(5, 25), mult: pick([1, 1.5, 2]) }), () => ({ type: 'rsi', period: p(2, 15) }), () => (rnd() < 0.5 ? { type: 'macd', fast: 12, slow: 26, signal: 9 } : { type: 'macd', fast: p(3, 8), slow: p(9, 20), signal: p(3, 9) }), () => ({ type: 'vwap' }), () => ({ type: 'atr', period: p(3, 15) }), () => ({ type: 'range', period: p(3, 15) }), () => ({ type: 'volavg', period: p(3, 15) })];
    const indicators = Array.from({ length: p(1, 5) }, (_, i) => ({ id: `i${i}`, ...pick(make)() }) as StrategyIndicator);
    const outs: Record<string, string[]> = { bb: ['upper', 'mid', 'lower'], macd: ['macd', 'signal', 'hist'], range: ['high', 'low'] };
    const ago = () => (rnd() < 0.25 ? { ago: p(1, 4) } : {});
    const ofInd = (i: StrategyIndicator): StrategyOperand => ({ k: 'ind', id: i.id, ...(outs[i.type] ? { out: pick(outs[i.type]!) as 'upper' } : {}), ...ago() });
    const compare = (): StrategyCondition => {
      const i = pick(indicators);
      const op = pick(['>', '>=', '<', '<=', 'crossesAbove', 'crossesBelow', 'within'] as const);
      const b: StrategyOperand = i.type === 'rsi' ? { k: 'num', value: p(20, 80) } : i.type === 'macd' ? { k: 'num', value: pick([0, 0.01, -0.02]) } : i.type === 'atr' ? { k: 'num', value: pick([0.05, 0.08]) } : i.type === 'volavg' ? { k: 'price', field: 'volume', ...ago() } : { k: 'price', field: pick(['close', 'open', 'high', 'low'] as const), ...ago() };
      const [x, y] = rnd() < 0.5 || b.k === 'num' ? [ofInd(i), b] : [b, ofInd(i)];
      return { a: x, op, b: y, ...(op === 'within' ? { tol: pick([0, 0.03, 0.1]) } : {}) };
    };
    const names = Array.from({ length: p(0, 4) }, (_, i) => `s${i}`);
    const state = (): StrategyCondition => (names.length && rnd() < 0.6 ? { k: 'step', id: pick(names), is: rnd() < 0.7, ...(rnd() < 0.3 ? { before: true as const } : {}) } : rnd() < 0.5 ? { k: 'last', side: pick(['long', 'short'] as const), is: rnd() < 0.5 } : { k: 'holding', side: pick(['long', 'short', 'nothing'] as const), is: rnd() < 0.5 });
    const cond = (): StrategyCondition => {
      const c = rnd() < 0.7 ? compare() : state();
      return 'k' in c && c.k === 'step' && c.is && !c.before && rnd() < 0.5 ? { ...c, for: p(2, 5) } : c;
    };
    const when = (min: number): StrategyWhen => Array.from({ length: p(min, 3) }, () => Array.from({ length: p(1, 3) }, cond));
    const rules: StrategyRules = {
      indicators,
      ...(names.length
        ? {
            steps: names.map((id, i) => {
              const on = compare() as Extract<StrategyCondition, { op: string }>;
              // Half of them are on just while one thing is so, as people write them.
              const not = { '>': '<=', '>=': '<', '<': '>=', '<=': '>' }[on.op as '>'];
              return not && rnd() < 0.6 ? { id, name: `Step ${i}, "and" or #${i}`, on: [[on]], off: [[{ ...on, op: not as '<=' }]] } : { id, on: [[on]], off: when(0), ...(rnd() < 0.4 ? { lasts: p(1, 9) } : {}) };
            }),
          }
        : {}),
      long: when(1),
      short: when(0),
      exitLong: when(0),
      exitShort: when(0),
      onOpposite: rnd() < 0.5 ? 'flip' : 'ignore',
      ...(rnd() < 0.4 ? { stop: { unit: pick(['usd', 'pct'] as const), value: pick([0.1, 0.5, 1]) } } : {}),
      ...(rnd() < 0.4 ? { target: { unit: pick(['usd', 'pct'] as const), value: pick([0.1, 0.5, 1]) } } : {}),
      ...(rnd() < 0.3 ? { from: '09:45' } : {}),
      ...(rnd() < 0.3 ? { to: '15:00' } : {}),
      flatAt: '15:50',
      ...(rnd() < 0.3 ? { maxTrades: p(1, 9) } : {}),
      ...(rnd() < 0.3 ? { waitAfterLossMin: p(1, 20) } : {}),
      ...(rnd() < 0.3 ? { warmup: p(5, 60) } : {}),
    };
    if (!rules.short.length) rules.onOpposite = 'ignore';
    RulesSchema.parse(rules);
    const k = three(rules, [seed % 7, (seed % 5) + 9], `random ${seed}`);
    n += k;
    if (k) traded++;
  }
  assert.ok(traded > 100 && n > 5000, `${traded} of 150 traded, ${n} trades compared`);
});

test('a playbook that rules cannot say, says which part; and the new words read the same again', () => {
  const why = (t: string) => (toRules(parsePlaybook(t).book) as { why: string }).why;
  assert.match(why('setup a, long\n1 touch middle\n2 touch upper band\nstop 1'), /"a" has 2 stages that follow one another/);
  assert.match(why('setup a, long\n1 walk upper band for 4 candles\nstop 1'), /no words for "walk upper band for 4 candles"/);
  assert.match(why('setup a, long\n1 touch upper band\nstop pattern low'), /its stop is at the pattern/);
  assert.match(why('match loosely\nsetup a, long\n1 touch upper band\nstop 1'), /rules are exact/);
  assert.match(why('setup a\n1 touch upper band'), /does not trade/);
  // Mirrored and "only if" have their place among rules.
  const m = toRules(parsePlaybook('setup a, long\n1 touch lower band\nonly if rsi 14 below 40\nexit if touch upper band\nstop 1%\nmirrored').book) as { rules: StrategyRules };
  assert.deepEqual([m.rules.long[0]!.length, m.rules.short[0]!.length, m.rules.stop], [2, 2, { unit: 'pct', value: 1 }]);
  for (const w of ['touch upper band for 4 candles in a row', 'close 1 ago below bb 10 1.5 lower 1 ago', 'close within 0.05 of upper band', 'macd 5 20 7 signal above 0', 'atr 14 above 0.08', 'high above high of last 20 candles', 'volume above average volume 20', '"Saw it, and or # not" is on'.toLowerCase().replace('#', 'x'), '"a" was off', '"a" on for 3 candles']) {
    assert.deepEqual(condition(condText(condition(w))), condition(w), w);
    assert.equal(turned(turned(w)), condText(condition(w)), w);
  }
  const wrong = (t: string) => parsePlaybook(t).problems.map((x) => `${x.line}: ${x.message}`).join();
  assert.match(wrong('setup a, long\n1 "seen" is on\nstop 1'), /nothing called "seen" is remembered/);
  assert.match(wrong('remember seen when touch middle\nsetup a, long\n1 touch middle\nstop 1'), /^1: say what to call it and when/);
  assert.match(wrong('setup a, long\n1 walk upper band for 3 candles for 4 candles in a row\nstop 1'), /only something that is so on one candle/);
});

/** Flat, then up along the band with a miss, on along it for longer, and back through the middle. */
function chainDay(): ChartBar[] {
  const closes = [...Array.from({ length: 40 }, (_, i) => 10 + 0.01 * Math.sin(i / 2)), 10.03, 10.06, 10.06, 10.05, 10.1, 10.16, 10.22, 10.28, 10.34, 10.36, 10.35, 10.34, 10.3, 10.24, 10.18, 10.12, 10.06, 10.02, 10, 10, 10.01];
  return closes.map((c, i) => {
    const o = i ? closes[i - 1]! : c;
    return { symbol: 'RGTI', time: etToEpoch('2026-12-09', '09:30') / 1000 + i * 60, open: o, high: Math.max(o, c) + 0.002, low: Math.min(o, c) - 0.002, close: c, volume: 1000 };
  });
}
const at = (bars: ChartBar[], t: number) => bars.findIndex((b) => b.time === t);

test('the drawing follows the script: buy, turn short after a walk of four, cover, each where the script does it', () => {
  const bars = chainDay();
  const text = toPlaybook(CHAIN);
  const d = drawBook(text, bars, [])!;
  const [buy, short, cover] = ['long', 'short', 'short'].map((side, i) => d.marks.find((k) => k.side === side && k.kind === (i === 2 ? 'out' : 'in'))!);
  const [a, b] = tradesOn(text, 100, bars);
  assert.deepEqual([a!.side, b!.side, a!.out], ['long', 'short', b!.in]);
  assert.equal(at(bars, buy!.t2), a!.decided);
  assert.deepEqual([at(bars, short!.t1), at(bars, short!.t2)], [b!.decided - 3, b!.decided], 'an arrow over the four candles, ending where it turns');
  assert.equal(at(bars, cover!.t1), b!.out - 1);
  assert.ok(d.marks.every((k) => k.auto && k.of), JSON.stringify(d.marks));
  assert.deepEqual([d.missing, d.turns], [[], [short!.id]], 'sold and shorted at one moment: one mark that says both');
  assert.deepEqual(drawBook(text, bars, d.marks), d, 'drawn again, nothing moves');
  assert.equal(checkMarks(text, bars, d.marks).ok, true);
  assert.equal(scriptAfter(text, d.marks, d.marks), text);
  // Another script in its place: what it no longer says is gone from the chart; what a person drew and it still says, stays as drawn.
  const drawn: StrategyMark[] = [{ id: 'mine', kind: 'area', t1: bars[45]!.time, p1: 10.4, t2: bars[52]!.time, p2: 10.2, line: 'plateau for 6 candles by 3.2 atr' }, { id: 'buy', kind: 'in', side: 'long', t1: bars[41]!.time, p1: 10.07, t2: bars[41]!.time, p2: 10.07, line: 'touch upper band and holding nothing', note: 'here', color: '#ff0000' }, { id: 'spot', kind: 'area', t1: bars[5]!.time, p1: 10.1, t2: bars[9]!.time, p2: 9.9, line: '', note: 'news' }];
  const after = drawBook(text, bars, drawn)!.marks;
  assert.deepEqual(after.map((k) => k.id).filter((x) => ['mine', 'buy', 'spot'].includes(x)), ['buy', 'spot']);
  assert.deepEqual(after.find((k) => k.id === 'buy'), { ...drawn[1], of: { setup: 'buy', side: 'long', part: 'stage', n: 1 } });
  // On a day without any of it, it says so.
  const flat = bars.map((x) => ({ ...x, open: 10, high: 10, low: 9.999, close: 10 }));
  const none = drawBook('setup a, long\n1 rise 5 atr in 3 candles\nstop 1', flat, [])!;
  assert.deepEqual([none.found, none.marks.length, none.missing.length], [false, 0, 1]);
});

test('the script follows the drawing, line by line: changed, added, taken away; the rest stays as written', () => {
  const bars = chainDay();
  const text = `# mine\n${toPlaybook(CHAIN)}`;
  const marks = drawBook(text, bars, [])!.marks;
  const short = marks.find((k) => k.kind === 'in' && k.side === 'short')!;
  const cover = marks.find((k) => k.kind === 'out')!;
  const edit = (now: StrategyMark[]) => scriptAfter(text, marks, now);
  const without = (id: string) => marks.filter((k) => k.id !== id);
  const diff = (x: string) => [text.split('\n').filter((l) => !x.split('\n').includes(l)), x.split('\n').filter((l) => !text.split('\n').includes(l))];
  assert.deepEqual(diff(edit([...without(short.id), { ...short, line: 'walk upper band for 4 candles' }])), [['  exit if touch upper band for 4 candles in a row', '  1 touch upper band for 4 candles in a row'], ['  exit if walk upper band for 4 candles', '  1 walk upper band for 4 candles']], 'the long is sold where the short begins, wherever that is moved to');
  assert.deepEqual(diff(edit([...without(short.id), { ...short, match: 'loosely' }])), [['  1 touch upper band for 4 candles in a row'], ['  1 loosely touch upper band for 4 candles in a row']]);
  assert.deepEqual(diff(edit(without(cover.id))), [['  exit if low at or below middle'], []]);
  assert.deepEqual(diff(edit(without(short.id))), [['setup sell short, short', '  1 touch upper band for 4 candles in a row', '  exit if low at or below middle'], []], 'a setup without its only stage is gone');
  // A move that is over after the buy and before the short: one more stage of the short, and what counts stages goes on counting right.
  const move: StrategyMark = { id: 'n', kind: 'move', t1: short.t1 - 120, p1: 10, t2: short.t1 + 60, p2: 10.1, line: 'rise 2 atr in 5 candles' };
  const longer = edit([...marks, move]);
  assert.match(longer, /setup sell short, short\n {2}1 rise 2 atr in 5 candles\n {2}2 touch upper band for 4 candles in a row\n/);
  assert.deepEqual(parsePlaybook(longer).problems, []);
  const staged = 'setup a, long\n  1 touch upper band\n  2 walk upper band for 3 candles\n  repeat 1 to 2\n  3 close below ema 9\n  start over if close below middle, before stage 3\n  stop pattern low since 2\n';
  const on: StrategyMark[] = [1, 2, 3].map((n) => ({ id: `m${n}`, kind: n === 3 ? 'in' : 'point', ...(n === 3 ? { side: 'long' as const } : {}), t1: bars[40 + n]!.time, p1: 10, t2: bars[40 + n]!.time, p2: 10, line: staged.split('\n')[n < 3 ? n : 4]!.trim().slice(2), of: { setup: 'a', side: 'long', part: 'stage', n } }));
  assert.match(scriptAfter(staged, on, [{ id: 'z', kind: 'point', t1: bars[30]!.time, p1: 10, t2: bars[30]!.time, p2: 10, line: 'touch middle' }, ...on]), /1 touch middle\n.*2 touch upper band\n.*3 walk .*\n {2}repeat 2 to 3\n {2}4 close below ema 9\n {2}start over if close below middle, before stage 4\n {2}stop pattern low since 3/);
  assert.match(scriptAfter(staged, on, on.slice(1)), /1 walk .*\n {2}repeat 1 to 1\n {2}2 close below ema 9\n {2}start over if close below middle, before stage 2\n {2}stop pattern low since 1/);
  // For the side that is only mirrored, the line is written the other way round.
  const both = 'setup a, long\n  1 touch lower band\n  exit if touch middle\n  mirrored\n';
  const m: StrategyMark = { id: 'm', kind: 'in', side: 'short', t1: bars[45]!.time, p1: 10, t2: bars[45]!.time, p2: 10, line: 'touch upper band', of: { setup: 'a', side: 'short', part: 'stage', n: 1 } };
  assert.match(scriptAfter(both, [m], [{ ...m, line: 'close above upper band' }]), /1 close below lower band\n/);
});

test('a chain drawn by hand is that chain: buy, turn short after the walk, cover', () => {
  const bars = chainDay();
  const [a, b] = tradesOn(toPlaybook(CHAIN), 100, bars);
  const mark = (id: string, kind: StrategyMark['kind'], i1: number, i2: number, line: string, side?: 'long' | 'short'): StrategyMark => ({ id, kind, ...(side ? { side } : {}), t1: bars[i1]!.time, p1: bars[i1]!.close, t2: bars[i2]!.time, p2: bars[i2]!.close, line });
  const drawn = [mark('a', 'in', a!.decided, a!.decided, 'touch upper band', 'long'), mark('b', 'in', b!.decided - 3, b!.decided, 'touch upper band for 4 candles in a row', 'short'), mark('c', 'out', b!.out - 1, b!.out - 1, 'low at or below middle', 'short')];
  const text = writeSketch(drawn);
  assert.equal(text.replace(/within \d+/, 'within N'), 'bands 20 2\nturn round\nflat at 15:55\n\nsetup buy, long\n  1 touch upper band\n\nsetup sell short, short\n  1 touch upper band for 4 candles in a row\n  exit if low at or below middle\n  expect low at or below middle within N candles\n');
  assert.deepEqual(parsePlaybook(text).problems, []);
  const now = drawBook(text, bars, drawn)!.marks;
  assert.deepEqual(now.map((k) => [k.id, k.t1, k.t2, k.of!.setup]), drawn.map((k) => [k.id, k.t1, k.t2, k.id === 'a' ? 'buy' : 'sell short']), 'each stays where it was drawn, and stands for its line');
  assert.equal(checkMarks(text, bars, now).ok, true);
});

test('any script on any day: drawn where it happens, drawn again the same, and read back as it was', () => {
  const texts = [...EXAMPLES.map((e) => e.text), ...STRATEGY_CATALOG.map((x) => copyOf(x.meta.id, {}, 100)!.body).map((b) => (b.kind === 'rules' ? toPlaybook(b.rules) : '')).filter(Boolean)];
  let marks = 0;
  for (const [n, text] of texts.entries())
    for (const seed of [1, 2, 3]) {
      const bars = [...day(seed + 50, '08:00', 90), ...day(seed)];
      const d = drawBook(text, bars, [])!;
      const what = `script ${n}, day ${seed}\n${text}`;
      assert.deepEqual(drawBook(text, bars, d.marks), d, what);
      assert.equal(new Set(d.marks.map((k) => k.id)).size, d.marks.length, what);
      assert.equal(scriptAfter(text, d.marks, d.marks), text, what);
      const c = checkMarks(text, bars, d.marks);
      assert.deepEqual(c.stages.filter((x) => !x.ok).map((x) => d.marks.find((k) => k.id === x.id)!.line), [], what);
      for (const k of d.marks) {
        // Taking any one away leaves a script that can still be read, unless it was all there was.
        const left = scriptAfter(text, d.marks, d.marks.filter((x) => x.id !== k.id));
        if (left.trim()) assert.deepEqual(parsePlaybook(left).problems.filter((x) => !/no way out/.test(x.message) && !/must come after|there are \d+ stages|no setup called|no such stage/.test(x.message)), [], `${what}\nwithout ${k.line}:\n${left}`);
      }
      marks += d.marks.length;
    }
  assert.ok(marks > 150, `${marks} marks`);
});

test('the editor: what is changed in one mode is so in all of them, and what the platform draws is no change', () => {
  const bars = chainDay();
  const day = { symbol: 'RGTI', day: '2026-12-09', from: 0, to: 0 };
  // His case: an older drawing is on the chart, and the coach writes other rules.
  const older: StrategyMark[] = [{ id: 'flat', kind: 'area', t1: bars[45]!.time, p1: 10.4, t2: bars[52]!.time, p2: 10.2, line: 'plateau for 6 candles by 3.2 atr' }];
  const rules: Body = { kind: 'rules', rules: CHAIN, sketch: { ...day, marks: older } };
  const placed = withPlaces(rules, bars);
  assert.equal(placed.kind, 'rules', 'still the rules it was');
  assert.deepEqual(sketchOf(placed)!.marks.map((k) => [k.kind, k.side, k.auto]), [['in', 'long', true], ['in', 'short', true], ['out', 'short', true]]);
  assert.equal(withPlaces(placed, bars), placed, 'once is enough');
  assert.deepEqual(setAside(older, sketchOf(placed)!.marks), older, 'and what he drew before is his to put back');
  const spec = (body: Body) => ({ format: 1 as const, name: 'x', description: '', qty: 100, body });
  assert.deepEqual(asMade(spec(placed)), asMade(spec({ kind: 'rules', rules: CHAIN })), 'nothing to save');
  assert.equal(madeOf(placed), madeOf({ kind: 'rules', rules: CHAIN, sketch: { ...day, marks: [] } }), 'and nothing to undo');
  // The script, changed by hand: rules, and drawing.
  const three = withPlaces(withText(placed, textOf(placed)!.replace(/for 4 candles/g, 'for 3 candles')), bars);
  assert.equal(three.kind, 'playbook');
  const r = rulesOf(three)!;
  assert.ok('rules' in r && JSON.stringify(r.rules.short).includes('"for":3') && JSON.stringify(r.rules.exitLong).includes('"for":3'));
  const span = (b: Body) => { const k = sketchOf(b)!.marks.find((x) => x.kind === 'in' && x.side === 'short')!; return at(bars, k.t2) - at(bars, k.t1) + 1; };
  assert.deepEqual([span(placed), span(three)], [4, 3]);
  // A rule, changed in its list: script, and drawing.
  const later = withPlaces(withRules(three, { ...('rules' in r ? r.rules : CHAIN), flatAt: '15:30', exitShort: [[{ a: { k: 'price', field: 'low' }, op: '<=', b: { k: 'ind', id: 'bb', out: 'lower' } }]] }), bars);
  assert.match(textOf(later)!, /flat at 15:30[^]*exit if touch lower band\n/);
  assert.equal(sketchOf(later)!.marks.find((k) => k.kind === 'out')?.line ?? 'touch lower band', 'touch lower band');
  // A mark, changed on the chart: script, and rules.
  const marks = sketchOf(three)!.marks.map((k) => (k.kind === 'out' ? { ...k, line: 'close below ema 9' } : k));
  const drawn = withDrawing(three, { ...day, marks }, bars);
  assert.match(textOf(drawn)!, /setup sell short, short\n  1 touch upper band for 3 candles in a row\n  exit if close below ema 9\n/);
  assert.ok('rules' in rulesOf(drawn)! && JSON.stringify((rulesOf(drawn) as { rules: StrategyRules }).rules.exitShort).includes('ema'));
  assert.equal(withText(placed, textOf(placed)!), placed, 'the same script, said again, changes nothing');
  assert.equal(withLooseness(placed, 'exactly'), placed);
  assert.match(textOf(withLooseness(placed, 'loosely'))!, /match loosely/);
  // Rules somebody is still putting together have no script yet, and nothing falls over.
  assert.deepEqual(saying({ kind: 'rules', rules: { ...CHAIN, indicators: [] } }), { not: 'unfinished' });
  assert.deepEqual(saying({ kind: 'rules', rules: { indicators: [], long: [], short: [], exitLong: [], exitShort: [], onOpposite: 'ignore' } }), { text: '' });
  assert.deepEqual(saying({ kind: 'builtin', base: 'jc-bb-2', params: { boundaryTolUsd: 0.05 } }), { not: 'builtin' });
});

test('the drawing tells the strategy from its beginning, whatever was drawn there for an earlier idea', () => {
  // The owner's day (0.37.0): the buy stood hours after the short it should have turned into.
  const one = chainDay();
  const bars = [...one, ...one.slice(1)].map((b, i) => ({ ...b, time: one[0]!.time + i * 60 }));
  const text = toPlaybook(CHAIN);
  const day = tradesOn(text, 100, bars);
  assert.deepEqual(day.slice(0, 4).map((t) => t.by!.side), ['long', 'short', 'long', 'short']);
  const older = (i: number): StrategyMark => ({ id: 'old', kind: 'area', t1: bars[i]!.time, p1: 10.4, t2: bars[i + 5]!.time, p2: 10.2, line: 'plateau for 6 candles by 3.2 atr' });
  for (const old of [[], [older(day[1]!.in)], [older(day[1]!.out - 5)]]) {
    const d = drawBook(text, bars, old)!;
    const [buy, short, out] = [d.marks.find((k) => k.kind === 'in' && k.side === 'long')!, d.marks.find((k) => k.kind === 'in' && k.side === 'short')!, d.marks.find((k) => k.kind === 'out')!];
    assert.ok(buy.t1 <= short.t2 && short.t2 < out.t1, 'buy, then the short it turns into, then the cover');
    assert.equal(at(bars, buy.t1), day[0]!.in - 1);
    assert.equal(d.flows, true);
  }
  // A day that ends before the walk: the buy leads into nothing, and it says so.
  assert.equal(drawBook(text, bars.slice(0, day[0]!.in + 2), [])!.flows, false);
});
