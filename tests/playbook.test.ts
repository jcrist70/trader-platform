/**
 * Playbooks (0.33.0, ADR-0030): the language, its stages on candles, a drawing read into it, and what Find says.
 * Made-up days only.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { StrategyMark as StrategyMarkSchema, StrategySketch as StrategySketchSchema, StrategySpec, type StrategyMark, type StrategySketch } from '@tp/contracts';
import type { ChartBar } from '../apps/agent/packages/shared/src/index.ts';
import { testDay, testSpec } from '../apps/agent/packages/strategies/src/daytest.ts';
import { getStrategyBundle } from '../apps/agent/packages/strategies/src/index.ts';
import { EXAMPLES, WALK_BACK } from '../apps/agent/packages/strategies/src/playbook/examples.ts';
import { findSpec } from '../apps/agent/packages/strategies/src/playbook/find.ts';
import { WORDS } from '../apps/agent/packages/strategies/src/playbook/guide.ts';
import { condition, condText, parsePlaybook } from '../apps/agent/packages/strategies/src/playbook/lang.ts';
import { Market, NOTHING } from '../apps/agent/packages/strategies/src/playbook/market.ts';
import { allReadings, checkSketch, nameOf, readMark, viewOf, withMatch, writeSketch } from '../apps/agent/packages/strategies/src/playbook/read.ts';
import { tradesOn } from '../apps/agent/packages/strategies/src/playbook/trade.ts';
import { strategyFrom } from '../apps/agent/packages/strategies/src/templates.ts';
import { drawFor, look, numbered } from '../apps/agent/src/platform/playbook/look.ts';
import { moved, reread } from '../apps/agent/src/platform/playbook/marks.ts';
import { etToEpoch } from '../services/master/src/market/replay.ts';

/** A made-up day: a seeded walk in cents, trending and turning. */
function day(seed: number, ymd = '2026-12-09'): ChartBar[] {
  let a = seed * 7919 + 1;
  const rnd = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const c = (x: number) => Math.round(x * 100) / 100;
  const t0 = etToEpoch(ymd, '09:30') / 1000;
  let px = 11 + seed / 10;
  let drift = 0;
  const out: ChartBar[] = [];
  for (let i = 0; i < 390; i++) {
    if (i % 30 === 0) drift = (rnd() - 0.5) * 0.03;
    if (rnd() < 0.02) continue;
    const open = c(px);
    px = Math.max(2, px + drift + (rnd() - 0.5) * 0.12);
    const close = c(px);
    out.push({ symbol: 'RGTI', time: t0 + i * 60, open, high: c(Math.max(open, close) + rnd() * 0.05), low: c(Math.min(open, close) - rnd() * 0.05), close, volume: Math.round(1000 + rnd() * 9000) });
  }
  return out;
}
/** Closes, a candle each, after enough flat ones for the lines to mean something. */
const shaped = (closes: number[], flat = 24, wick = 0.005): ChartBar[] => {
  const all = [...Array.from({ length: flat }, () => 10), ...closes];
  return all.map((c, i) => ({ symbol: 'RGTI', time: etToEpoch('2026-12-09', '09:30') / 1000 + i * 60, open: i ? all[i - 1]! : c, high: Math.max(c, i ? all[i - 1]! : c) + wick, low: Math.min(c, i ? all[i - 1]! : c) - wick, close: c, volume: 1000 }));
};
const spec = (text: string): StrategySpec => ({ format: 1, name: 'x', description: '', qty: 100, body: { kind: 'playbook', text } });
const run = (text: string, bars: ChartBar[]) => {
  const { strategy, params } = strategyFrom(spec(text), 't', '1');
  return testDay(strategy, params, 100, 0, 'd', bars);
};
const wrong = (text: string) => parsePlaybook(text).problems.map((p) => `${p.line}: ${p.message}`);

test('BB Fade + Walk written as a playbook trades exactly as the built-in does', () => {
  const { strategy: built, meta } = getStrategyBundle('bb-fade-walk-10')!;
  const key = (t: ReturnType<typeof testDay>[number]) => `${t.side} ${t.in} ${t.out}`;
  let trades = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const bars = day(seed);
    const want = testDay(built, { ...meta.defaultParams, qty: 100 }, 100, 0, 'd', bars).map(key);
    assert.deepEqual(run(WALK_BACK, bars).map(key), want, `day ${seed}`);
    trades += want.length;
  }
  assert.ok(trades > 1000);
});

test('the language: every word in the guide is understood, and what the form writes reads the same again', () => {
  for (const e of EXAMPLES) assert.deepEqual(wrong(e.text), [], e.id);
  const said = (g: { group: string }) => /^Moves|by name$|^Comparing/.test(g.group);
  assert.equal(WORDS.filter(said).length, 6);
  for (const [w] of WORDS.filter(said).flatMap((g) => g.lines)) {
    const c = condition(w);
    assert.deepEqual(condition(condText(c)), c, w);
    // The other way round, twice, is the same again: for every word.
    const two = (l: string) => parsePlaybook(`setup a, long\n1 ${l}\nstop 1\nmirrored`).book.setups[1]!.stages[0]!.cond;
    assert.equal(condText(two(condText(two(w)))), condText(c), w);
  }
  for (const g of WORDS.filter((x) => !said(x))) for (const [w] of g.lines) {
    const setup = 'setup a, long\n1 touch middle\n2 touch middle\n3 touch middle\n4 touch middle\nstop 1';
    assert.deepEqual(wrong(/^Above/.test(g.group) ? `${w}\n${setup}` : `${setup}\n${w}`), [], w);
  }
  // The other way round twice is the same again.
  const once = parsePlaybook(WALK_BACK).book.setups;
  assert.deepEqual(once.map((s) => `${s.name} ${s.side}`), ['first touch long', 'first touch short', 'walk back long', 'walk back short']);
  assert.equal(condText(once[3]!.stages[2]!.cond), 'walk upper band for 3 candles');
  assert.equal(condText(once[3]!.back[0]!.cond), 'close below middle or holding short');
  assert.equal(condText(parsePlaybook('setup a, long\n1 rsi 14 below 30\nstop 1\nmirrored').book.setups[1]!.stages[0]!.cond), 'rsi 14 above 70');
});

test('what is wrong is said at its line, in words', () => {
  assert.match(wrong('setup a, short\n  1 touch uper band\n  stop 0.1').join(), /^2: "uper band" is not a level: upper band, middle/);
  assert.match(wrong('setup a, short\n  1 jiggles about\n  stop 0.1').join(), /^2: "jiggles" is not a word it knows/);
  assert.match(wrong('setup a, short\n  1 touch middle').join(), /1: "a" has no way out/);
  assert.match(wrong('1 touch middle').join(), /belongs to a setup/);
  assert.match(wrong('setup a\n1 touch middle\n2 touch lower band\nrepeat 1 to 2').join(), /a stage must come after the ones that repeat/);
  assert.match(wrong('setup a, long\n1 setup b is past 2\nstop 1').join(), /no setup called "b"/);
  assert.match(wrong('setup a, long\n1 rsi 14 below 30\ntarget 2 x risk').join(), /a target in risk needs a stop/);
  assert.match(wrong('').join(), /no setup yet/);
  assert.equal(StrategySpec.safeParse({ ...spec('setup a'), kept: { rules: { kind: 'rules', rules: { unfinished: true } } } }).success, true, 'another mode’s work may be unfinished');
});

test('stages: each on a later candle, in time, over again, back, and only before', () => {
  const outs = '\n  exit if close at or above 99\n';
  // One candle that does both is only the first of the two.
  const two = `setup a, long\n  1 close below 9.9\n  2 close below 9.8${outs}`;
  assert.deepEqual(run(two, shaped([9.7, 10, 10, 10])).length, 0);
  assert.deepEqual(run(two, shaped([9.7, 9.7, 10, 10])).map((t) => t.in), ['09:56']);
  // In time, counted from the last time the first stage held.
  const timed = `setup a, long\n  1 close below 9.9\n  2 close above 10.1, within 2 candles${outs}`;
  assert.equal(run(timed, shaped([9.8, 10, 10.2, 10.2])).length, 1);
  assert.equal(run(timed, shaped([9.8, 10, 10, 10.2, 10.2])).length, 0);
  assert.equal(run(timed, shaped([9.8, 9.8, 10, 10.2, 10.2])).length, 1);
  // Starting over; and only before a stage.
  const over = (l: string) => `setup a, long\n  1 close below 9.9\n  2 close above 10.1\n  start over if close below 9.5${l}${outs}`;
  assert.equal(run(over(''), shaped([9.8, 9.4, 10.2, 10.2])).length, 0);
  assert.equal(run(over(', before stage 2'), shaped([9.8, 9.4, 10.2, 10.2])).length, 1);
  // Repeating, until the next stage: not before it has repeated often enough.
  const rep = `setup a, long\n  1 close above 10.1\n  2 close below 9.9\n  repeat 1 to 2, at least 2 times\n  3 close above 10.3${outs}`;
  assert.equal(run(rep, shaped([10.2, 9.8, 10.4, 10, 10])).length, 0, 'once is not twice');
  assert.deepEqual(run(rep, shaped([10.2, 9.8, 10.2, 9.8, 10.2, 10.4, 10])).map((t) => t.in), ['10:00'], 'twice, and on its way a third time');
  // After a trade of its own it needs the whole pattern again.
  const again = 'setup a, long\n  1 close below 9.9\n  2 close above 10.1\n  exit if close above 10.3\n';
  assert.equal(run(again, shaped([9.8, 10.2, 10.4, 10.2, 10.2, 10.2])).length, 1);
});

test('a bounce, a near one, a break and a plateau are told apart', () => {
  const m = (closes: number[], wick?: number) => new Market({ period: 20, mult: 2 }).see(shaped(closes, 24, wick), 0);
  const last = (closes: number[], line: string, wick?: number) => {
    const k = m(closes, wick);
    return k.holds(condition(line), k.bars.length - 1, NOTHING);
  };
  assert.equal(last([10.3, 10.12, 10.2], 'bounce at 10.1 from above by 0.02'), true, 'came within a cent and a half and turned');
  assert.equal(last([10.3, 10.16, 10.2], 'bounce at 10.1 from above by 0.02'), false, 'not near enough');
  assert.equal(last([10.3, 10.16, 10.2], 'bounce at 10.1 from above by 0.06'), true, 'near enough, if that is what near means');
  assert.equal(last([10, 10, 10.2], 'bounce at 10.1 from above by 0.02'), false, 'coming through a line is not bouncing off it');
  assert.equal(last([10.5, 10.51, 10.5, 10.49, 10.5], 'plateau for 5 candles by 0.03'), true);
  assert.equal(last([10.5, 10.51, 10.5, 10.49, 10.45], 'plateau for 5 candles by 0.03'), false);
  // A level is what it was before the candle that reaches it.
  assert.equal(last([10.2, 10.1, 10.3], 'close above high of day'), true);
});

/** Up to the band, a walk, back to a line and a bounce, a long climb with small ones, flat, and down through the middle. */
const PICTURE = [10.37, 10.38, 10.41, 10.42, 10.43, 10.44, 10.45, 10.46, 10.5, 10.52, 10.515, 10.495, 10.49, 10.485, 10.48, 10.485, 10.482, 10.486, 10.495, 10.5, 10.505, 10.52, 10.545, 10.54, 10.545, 10.54, 10.535, 10.54, 10.545, 10.545, 10.55, 10.555, 10.61, 10.62, 10.62, 10.645, 10.63, 10.655, 10.665, 10.66, 10.665, 10.68, 10.72, 10.72, 10.715, 10.705, 10.71, 10.722, 10.712, 10.7, 10.68, 10.655, 10.61, 10.58, 10.57, 10.6, 10.64, 10.62, 10.6, 10.59];
function pictureDay(ymd: string, wiggle = 0): ChartBar[] {
  const all = [...Array.from({ length: 50 }, (_, i) => 10.36 + 0.012 * Math.sin(i / 1.7)), ...PICTURE].map((c, i) => c + wiggle * Math.sin(i * 2));
  return all.map((c, i) => {
    const o = i ? all[i - 1]! : c;
    const w = 0.006 + (0.004 * ((i * 7) % 5)) / 5;
    return { symbol: 'RGTI', time: etToEpoch(ymd, '09:30') / 1000 + i * 60, open: o, high: Math.max(o, c) + w, low: Math.min(o, c) - w, close: c, volume: 1000 + ((i * 37) % 500) };
  });
}

test('a drawing of five numbered moves becomes a playbook that finds the drawing, and the same on other days', async () => {
  const bars = pictureDay('2026-12-09');
  const m = new Market({ period: 20, mult: 2 }).see(bars, 0);
  const mark = (id: string, kind: StrategyMark['kind'], i1: number, p1: number, i2 = i1, p2 = p1, side?: 'short'): StrategyMark => ({ id, kind, t1: bars[i1]!.time, p1, t2: bars[i2]!.time, p2, ...(side ? { side } : {}) });
  const c = (i: number) => bars[i]!.close;
  const marks = [mark('a', 'point', 52, c(52)), mark('b', 'move', 53, c(53), 59, c(59)), mark('c', 'point', 65, c(65) - 0.01), mark('d', 'move', 68, c(68), 91, c(91)), mark('e', 'move', 92, 10.72, 98, 10.71), mark('f', 'in', 100, c(100), 100, c(100), 'short'), mark('g', 'out', 104, c(104), 104, c(104), 'short')];
  const before: string[] = [];
  for (const k of marks) {
    k.line = readMark(m, k, before)[0]!.line;
    if ((k.kind === 'move' || k.kind === 'point') && !k.line.startsWith('repeat')) before.push(k.line);
  }
  assert.deepEqual(marks.map((k) => k.line!.replace(/ by .*/, '')), ['touch upper band', 'walk upper band for 5 candles', 'bounce at ema 9 from above', 'repeat 2 to 3', 'plateau for 6 candles', 'close below ema 9', 'touch lower band']);
  const text = writeSketch(marks);
  assert.deepEqual(wrong(text), []);
  assert.match(text, /setup as drawn, short\n {2}1 touch upper band\n {2}2 walk upper band for 5 candles\n {2}3 bounce at ema 9 .*\n {2}repeat 2 to 3, at least 2 times\n {2}4 plateau .*\n {2}5 close below ema 9, within 10 candles\n {2}start over if close below middle, before stage 5\n {2}stop pullback high \+ 0\.02\n {2}exit if touch lower band\n {2}expect touch lower band within \d+ candles\n$/);
  // As it was written before 0.35.0, to know a script that only follows its drawing.
  assert.match(writeSketch(marks, { old: true }), /stop pattern high \+ 0\.02/);
  const check = checkSketch(text, bars, marks);
  assert.equal(check.ok, true, JSON.stringify(check));
  assert.equal(check.stages.every((s) => s.ok), true, JSON.stringify(check));
  // And it does not say so of a day without it.
  assert.equal(checkSketch(text, shaped(Array.from({ length: 80 }, (_, i) => 10 + 0.01 * Math.sin(i)), 24), marks).ok, false);
  const days = ['2026-12-01', '2026-12-02', '2026-12-03'];
  const f = await findSpec(parsePlaybook(text).book, { symbol: 'RGTI', days: days.map((d) => ({ day: d, feed: 'sip' })), load: async (d) => (d.day === days[1] ? day(3, d.day) : pictureDay(d.day, 0.001)) });
  assert.deepEqual([...new Set(f.setups[0]!.times.map((t) => t.day))].filter((d) => d !== days[1]), [days[0], days[2]]);
  // The trade it makes there: short, with the stop above the pattern.
  const [t] = run(text, bars);
  assert.equal(t!.side, 'short');
  assert.equal(t!.exitWhy, 'touch lower band');
});

test('looser never loses what exactly finds, and what ends a pattern or a trade is not loosened', () => {
  const words = WORDS.filter((g) => /^Moves|by name$|^Comparing/.test(g.group)).flatMap((g) => g.lines.flatMap(([w]) => [w, condText(parsePlaybook(`setup a, long\n1 ${w}\nstop 1\nmirrored`).book.setups[1]!.stages[0]!.cond)]));
  let more = 0;
  for (let seed = 1; seed <= 12; seed++) {
    const bars = day(seed);
    const m = new Market({ period: 20, mult: 2 }).see(bars, 0);
    for (const w of words) {
      const c = condition(w);
      const hits = [0, 0.15, 0.35, 0.6].map((give) => bars.map((_b, j) => j > 60 && m.holds(c, j, { ...NOTHING, after: j - 30, from: j - 40, give })));
      for (let k = 1; k < hits.length; k++) hits[k - 1]!.forEach((h, j) => assert.ok(!h || hits[k]![j], `${w} at ${j}, day ${seed}: found at step ${k - 1}, not at ${k}`));
      more += hits[3]!.filter(Boolean).length - hits[0]!.filter(Boolean).length;
    }
  }
  assert.ok(more > 1000);
  // The way out stays exact: at 10.5 and not a cent before, however loosely the pattern is looked for.
  const t = (how: string) => run(`match ${how}\nsetup a, long\n  1 close below 9.9\n  2 close above 10.1\n  stop 0.5\n  exit if touch 10.5\n`, shaped([9.8, 10.2, 10.3, 10.48, 10.49, 10.52, 10.52], 24, 0));
  assert.deepEqual(['exactly', 'very loosely'].map((h) => t(h).map((x) => x.out)), [['10:00'], ['10:00']]);
  // Near enough does not end a pattern either.
  const over = (how: string) => run(`match ${how}\nsetup a, long\n  1 close below 9.9\n  2 close above 10.3\n  start over if close below 9.7\n  exit if touch 12\n`, shaped([9.8, 9.69, 10, 10.35, 10.35], 24, 0.05)).length;
  assert.deepEqual([over('exactly'), over('loosely')], [0, 1]);
  // One stage on its own; what it is said to be wins over the line above.
  const { book } = parsePlaybook('match loosely\nsetup a, long\n1 touch middle\n2 exactly touch middle\nstop 1');
  assert.deepEqual(book.setups[0]!.stages.map((s) => s.give), [0.35, 0]);
  assert.match(wrong('match roughly\nsetup a, long\n1 touch middle\nstop 1').join(), /^1: say how/);
  assert.equal(withMatch('bands 20 2\nsetup a', 'loosely'), 'bands 20 2\nmatch loosely\nsetup a');
  assert.equal(withMatch('match closely\nsetup a', 'exactly'), 'match exactly\nsetup a');
});

test('the new words: slow, given back, held, retested, reclaimed, failed, and the swings', () => {
  const m = (closes: number[], wick?: number) => new Market({ period: 20, mult: 2 }).see(shaped(closes, 24, wick), 0);
  const last = (closes: number[], line: string, x = {}, wick?: number) => {
    const k = m(closes, wick);
    return k.holds(condition(line), k.bars.length - 1, { ...NOTHING, ...x });
  };
  const slow = Array.from({ length: 10 }, (_, i) => 10.5 - 0.004 * i);
  assert.equal(last([10.5, ...slow], 'drift down for 10 candles'), true);
  assert.equal(last([10.5, ...slow.slice(0, 5), ...slow.slice(5).map((x) => x - 0.25)], 'drift down for 10 candles'), false, 'a jump is not a drift');
  assert.equal(last([10.1, 10.2, 10.4, 10.3, 10.2], 'pull back 40%', { from: 22 }), true);
  assert.equal(last([10.1, 10.2, 10.4, 10.38], 'pull back 40%', { from: 22 }), false);
  assert.equal(last([10.1, 10.12, 10.09, 10.11, 10.1], 'hold at 10.1 for 5 candles by 0.03'), true);
  assert.equal(last([10.1, 10.12, 10.02, 10.11, 10.1], 'hold at 10.1 for 5 candles by 0.03'), false);
  assert.equal(last([9.9, 9.9, 9.9, 10.1], 'reclaim 10'), true);
  assert.equal(last([10.2, 10.2, 9.9, 10.1], 'reclaim 10'), false, 'one close on the other side is not enough');
  assert.equal(last([10.3, 10.31, 10.3, 10.45, 10.35], 'failed break above 10.4'), true);
  assert.equal(last([10.3, 10.31, 10.3, 10.45, 10.5], 'failed break above 10.4'), false, 'it held');
  assert.equal(last([10.2, 10.4, 10.5, 10.3, 10.11], 'retest 10.1 from above'), true);
  const zig = [10.4, 10.35, 10.3, 10.2, 10.1, 10.05, 10.1, 10.2, 10.3, 10.2, 10.15, 10.12, 10.2, 10.3, 10.4];
  assert.equal(last(zig, 'higher low'), true);
  assert.equal(last(zig, 'lower low'), false);
  assert.equal(last(zig.slice(0, -1), 'higher low'), false, 'a swing is known three candles later, not before');
});

test('stops from the pullback or from any stage; what is at risk and what there is to gain; a name of its own', () => {
  const bars = shaped([9.7, 9.9, 10.2, 10.6, 10.5, 10.4, 10.35, 10.45, 10.5, 10.7, 10.7], 24, 0);
  const text = (stop: string) => `setup a, long\n  1 close below 9.8\n  2 close above 10.55\n  3 close below 10.45\n  4 close above 10.4\n  stop ${stop}\n  target 1\n  exit if touch 10.7\n`;
  const stops = ['pattern low - 0.02', 'pullback low - 0.02', 'pattern low since 3 - 0.02', 'pattern low since 2'].map((s) => tradesOn(text(s), 100, bars)[0]!.stop!.toFixed(2));
  assert.deepEqual(stops, ['9.68', '10.33', '10.33', '10.20']);
  assert.match(wrong(text('pattern low since 9')).join(), /no stage 9/);
  const [t] = tradesOn(text('pullback low - 0.02'), 100, bars);
  assert.deepEqual([t!.entry, t!.aim, t!.aimAt, t!.risk!.toFixed(2), t!.reward!.toFixed(2)], [10.45, 10.7, 'touch 10.7', '0.12', '0.25']);
  assert.equal(t!.in - t!.decided, 1, 'filled at the open of the candle after the one it was decided on');
  // The very trades of the test, seen on a chart.
  for (const e of EXAMPLES) for (const seed of [1, 2, 3]) assert.deepEqual(tradesOn(e.text, 100, day(seed), 0).map((x) => [x.side, x.entry, x.exit, x.pl]), run(e.text, day(seed)).map((x) => [x.side, x.entry, x.exit, x.pl]), e.id);
  const n = nameOf(parsePlaybook('setup x, long\n1 close crosses above upper band\n2 drift down for 10 candles and near vwap\n3 close above ema 9\nstop pullback low - 0.02\nexit if touch upper band').book, { symbol: 'RGTI', day: '2026-12-09' })!;
  assert.equal(n.name, 'Upper cross, slow pullback (long)');
  assert.match(n.description, /^Buy when close above ema 9, after close crosses above upper band, then drift down .* Out: touch upper band; stop at the pullback's low\. Drawn on RGTI, 2026-12-09\.$/);
});

test('an oval is read by what is in it, moved by any side, and can be only a place', () => {
  const bars = pictureDay('2026-12-09');
  const m = new Market({ period: 20, mult: 2 }).see(bars, 0);
  const area: StrategyMark = { id: 'o', kind: 'area', t1: bars[90]!.time, p1: 10.75, t2: bars[98]!.time, p2: 10.68, labels: ['exhaustion'], match: 'loosely' };
  assert.deepEqual(StrategyMarkSchema.parse(area), area);
  assert.match(readMark(m, area)[0]!.line, /^plateau for \d+ candles/);
  assert.match(writeSketch([{ ...area, line: 'plateau for 6 candles by 1 atr' }]), /1 loosely plateau for 6 candles by 1 atr/);
  const at = (x: StrategyMark) => [bars.findIndex((b) => b.time === x.t1), x.p1, bars.findIndex((b) => b.time === x.t2), x.p2];
  assert.deepEqual(at(moved(area, 'left', -4, 9, bars)), [86, 10.75, 98, 10.68]);
  assert.deepEqual(at(moved(area, 'right', -99, 0, bars)), [90, 10.75, 92, 10.68]);
  assert.deepEqual(at(moved(area, 'top', 9, 0.05, bars)), [90, 10.8, 98, 10.68]);
  assert.deepEqual(at(moved(area, 'bottom', 0, 5, bars)), [90, 10.75, 98, 10.74]);
  assert.equal(reread(m, { ...area, line: '' }, []).line, '', 'only a place, wherever it is put');
  assert.match(writeSketch([{ ...area, line: '' }, { ...area, id: 'p', kind: 'in', side: 'long', match: undefined, line: 'green candle' }]), /as drawn, long\n {2}1 green candle\n/);
  for (const g of allReadings(m, area)) for (const i of g.items) assert.doesNotThrow(() => condition(i.line), i.line);
});

test('a day opens on a part one can draw on: the session, or where it was drawn', () => {
  const t0 = etToEpoch('2026-12-09', '04:00') / 1000;
  const bars = Array.from({ length: 720 }, (_, i) => ({ symbol: 'RGTI', time: t0 + i * 60, open: 10, high: 10, low: 10, close: 10, volume: 1 }));
  const sketch = { symbol: 'RGTI', day: '2026-12-09', from: 0, to: 0, marks: [] as StrategyMark[] };
  // Just chosen, nothing drawn yet: it used to show the one candle of 04:00.
  assert.deepEqual(viewOf(bars, 330, sketch), [330, 720]);
  assert.deepEqual(viewOf([...bars, ...bars.map((b) => ({ ...b, time: b.time + 720 * 60 }))], 330, undefined), [330, 720], 'after hours are left out');
  const mark: StrategyMark = { id: 'a', kind: 'point', t1: bars[400]!.time, p1: 10, t2: bars[400]!.time, p2: 10 };
  assert.deepEqual(viewOf(bars, 330, { ...sketch, from: bars[380]!.time, to: bars[499]!.time, marks: [mark] }), [380, 500]);
  assert.deepEqual(viewOf(bars, 330, { ...sketch, marks: [mark] }), [330, 720], 'marks without a part to show');
  // A day that began late, or was cut short, is shown as far as it goes.
  assert.deepEqual(viewOf(bars.slice(0, 340), 330, undefined), [280, 340]);
  assert.deepEqual(viewOf(bars.slice(330, 350), 0, undefined), [0, 20]);
});

test('what is drawn can be moved, stretched and restyled, and is read again where it then is', () => {
  const bars = day(3, '2026-12-09');
  const last = bars.length - 1;
  const m = new Market({ period: 20, mult: 2 }).see(bars, 0);
  const arrow: StrategyMark = { id: 'a', kind: 'move', t1: bars[40]!.time, p1: 10, t2: bars[50]!.time, p2: 10.5, color: '#ff00aa', width: 4, style: 'dotted', note: 'the walk' };
  const at = (x: StrategyMark) => [bars.findIndex((b) => b.time === x.t1), x.p1, bars.findIndex((b) => b.time === x.t2), x.p2];
  assert.deepEqual(at(moved(arrow, 'body', 5, 0.1, bars)), [45, 10.1, 55, 10.6]);
  assert.deepEqual(at(moved(arrow, 'to', 5, 0.1, bars)), [40, 10, 55, 10.6]);
  assert.deepEqual(at(moved(arrow, 'from', -5, -0.1, bars)), [35, 9.9, 50, 10.5]);
  // It keeps its length at the ends of the day, and an end brought onto the other stays two candles off.
  assert.deepEqual(at(moved(arrow, 'body', -999, 0, bars)), [0, 10, 10, 10.5]);
  assert.deepEqual(at(moved(arrow, 'body', 9999, 0, bars)), [last - 10, 10, last, 10.5]);
  assert.deepEqual(at(moved(arrow, 'to', -10, 0, bars)), [40, 10, 42, 10.5]);
  assert.deepEqual(at(moved(arrow, 'to', -11, 0, bars)), [40, 10, 38, 10.5]);
  const point: StrategyMark = { id: 'b', kind: 'point', t1: bars[60]!.time, p1: 10, t2: bars[60]!.time, p2: 10 };
  assert.deepEqual(at(moved(point, 'body', 3, 0.02, bars)), [63, 10.02, 63, 10.02]);
  // The words chosen for it stay where they are still true, and are replaced where they are not.
  const second = readMark(m, arrow)[1]!.line;
  assert.equal(reread(m, { ...arrow, line: second }, []).line, second);
  const there = moved(arrow, 'body', 100, 0, bars);
  assert.equal(reread(m, { ...there, line: 'touch premarket low' }, []).line, readMark(m, there)[0]?.line);
  // How it looks is kept with it, and changes nothing in what it says.
  const { color, width, style, note, ...plain } = { ...arrow, line: second };
  assert.equal(writeSketch([{ ...arrow, line: second }]), writeSketch([plain]));
  assert.deepEqual(StrategyMarkSchema.parse(arrow), arrow);
  assert.throws(() => StrategyMarkSchema.parse({ ...arrow, color: 'url(x)' }));
  assert.throws(() => StrategyMarkSchema.parse({ ...arrow, width: 9 }));
});

test('Find: every stage counted once, the expectation beside what happens anyway, and nothing claimed of random days', async () => {
  const text = EXAMPLES.find((e) => e.id === 'walk-then-fade')!.text.replace('at least 2 times', 'at least 1 time');
  const { book } = parsePlaybook(text);
  const days = Array.from({ length: 60 }, (_, i) => ({ day: `2026-${String(9 + Math.floor(i / 28)).padStart(2, '0')}-${String((i % 28) + 1).padStart(2, '0')}`, feed: String(i + 1) }));
  const load = async (d: { day: string; feed: string }) => day(Number(d.feed), d.day);
  const f = (await findSpec(book, { symbol: 'RGTI', days, load })).setups[0]!;
  assert.ok(f.found > 40, `${f.found} times`);
  f.funnel.forEach((x, i) => assert.ok(i === 0 || x.reached <= f.funnel[i - 1]!.reached, 'no stage more often than the one before it'));
  for (const t of f.times) t.steps.forEach((s, i) => assert.ok(i === 0 || s.t > t.steps[i - 1]!.t, 'each on a later candle'));
  const e = f.expect!;
  assert.equal(e.hits, f.times.filter((t) => t.hit).length);
  // Random days hold no pattern: what follows is within its range of what follows anyway, and no indicator beats luck.
  assert.ok(e.range[0] <= e.base.hits / e.base.of && e.base.hits / e.base.of <= e.range[1], JSON.stringify(e));
  assert.ok(f.goesWith.items.length > 0 && f.goesWith.items.every((i) => i.score <= f.goesWith.luck!), JSON.stringify(f.goesWith));
  // What it suggests is a line the language takes, and it splits all the times there were.
  for (const i of f.goesWith.items) {
    assert.deepEqual(wrong(text.replace('  stop ', `  only if ${i.line}\n  stop `)), [], i.line);
    assert.equal(i.early.with.of + i.early.without.of + i.later.with.of + i.later.without.of, e.of);
  }
  const again = (await findSpec(book, { symbol: 'RGTI', days, load })).setups[0]!;
  assert.deepEqual(again.goesWith, f.goesWith, 'the same days, the same answer');
  // With a real difference put there, it is found, and holds on the later days: only those after 11:00 go on down.
  const plain = 'setup a\n  1 close crosses above 11\n  expect close below 10.5 within 10 candles';
  const rigged = (await findSpec(parsePlaybook(plain).book, {
    symbol: 'RGTI',
    days,
    load: async (d) => shaped(Array.from({ length: 240 }, (_, i) => (i % 30 === 15 ? 11.2 : i % 30 > 15 && i % 30 < 20 && i > 90 ? 10.2 : 10.8 + 0.01 * Math.sin(i + Number(d.feed))))),
  })).setups[0]!;
  const top = rigged.goesWith.items.find((i) => i.label === 'Time of day')!;
  assert.ok(top.score > rigged.goesWith.luck!, JSON.stringify(rigged.goesWith.items.slice(0, 2)));
  assert.match(top.line, /^time after 1\d:\d\d$/);
  assert.ok(top.later.with.hits / top.later.with.of > 0.9 && top.later.without.hits / top.later.without.of < 0.2, JSON.stringify(top));
});

test('the coach draws: by number, by time, read from the candles; and is told what does not fit', () => {
  const bars = pictureDay('2026-12-09');
  const got = { symbol: 'RGTI', day: '2026-12-09', bars };
  const bands = { period: 20, mult: 2 };
  const hm = (i: number) => `${String(9 + Math.floor((30 + i) / 60)).padStart(2, '0')}:${String((30 + i) % 60).padStart(2, '0')}`;
  const draw = (e: Record<string, unknown>, was?: StrategySketch) => {
    const r = drawFor(e, was, got, bands);
    assert.ok('sketch' in r, JSON.stringify(r));
    return r.sketch;
  };
  const one = draw({ marks: [{ kind: 'point', from: hm(52) }, { kind: 'move', from: hm(53), to: hm(59), note: 'the walk' }, { kind: 'area', from: hm(90), to: hm(98), labels: ['exhaustion'], line: null }, { kind: 'in', side: 'short', from: hm(100), line: 'close below ema 9' }] });
  const marks = numbered(one.marks);
  assert.deepEqual(marks.map((k) => [k.kind, k.line?.replace(/ (for|by) .*/, '')]), [['point', 'touch upper band'], ['move', 'walk upper band'], ['area', ''], ['in', 'close below ema 9']]);
  assert.equal(marks[0]!.p1, bars[52]!.close, 'without a price, the candle\'s own');
  assert.ok(marks[2]!.p1 >= bars[95]!.high && marks[2]!.p2 <= bars[95]!.low, 'an oval goes round what traded there');
  assert.equal(one.match, 'closely');
  assert.ok(one.from < marks[0]!.t1 && one.to > marks[3]!.t1, 'in view');
  // Changed by number: the rest of it stays, and it is read again only where it was moved.
  const two = numbered(draw({ marks: [{ no: 2, color: '#FF0000', width: 4 }], remove: [3], match: 'loosely' }, one).marks);
  assert.deepEqual([two.length, two[1]!.color, two[1]!.width, two[1]!.note, two[1]!.line, two[1]!.id], [3, '#ff0000', 4, 'the walk', marks[1]!.line, marks[1]!.id]);
  assert.equal(numbered(draw({ marks: [{ no: 1, from: hm(65) }] }, one).marks).find((k) => k.id === marks[0]!.id)!.t1, bars[65]!.time);
  assert.equal(draw({ marks: [{ kind: 'in', side: 'short', from: hm(70) }] }, one).marks.filter((k) => k.kind === 'in').length, 1, 'one way in a side');
  assert.deepEqual(numbered(draw({ marks: [{ kind: 'in', side: 'long', from: hm(70), to: hm(74) }] }, one).marks).filter((k) => k.kind === 'in').map((k) => [k.side, k.t1 !== k.t2]), [['long', true], ['short', false]], 'buying and shorting stand side by side, and one may take some candles');
  assert.equal(draw({ clear: true, marks: [{ kind: 'point', from: hm(60) }] }, one).marks.length, 1);
  const no = (e: Record<string, unknown>) => (drawFor(e, one, got, bands) as { error: string }).error;
  assert.match(no({ marks: [{ no: 9, note: 'x' }] }), /there is no mark 9/);
  assert.match(no({ remove: [7] }), /no mark 7 to remove/);
  assert.match(no({ marks: [{ kind: 'move', from: 'half past', to: hm(9) }] }), /is a time/);
  assert.match(no({ marks: [{ kind: 'blob', from: hm(5) }] }), /"kind" is one of/);
  assert.match(no({ marks: [{ no: 1, line: 'wiggle upper band' }] }), /mark 1: "wiggle upper band": "wiggle" is not a word/);
  StrategySketchSchema.parse(one);
});

test('the coach looks: days, candles, trades, Find and Test, as the person\'s own page does; what fails is said', async () => {
  const days = ['2026-12-08', '2026-12-09'];
  const load = (d: string) => (d === days[1] ? pictureDay(d) : day(3, d));
  const text = EXAMPLES.find((e) => e.id === 'walk-back')!.text;
  const asked: unknown[] = [];
  const desk = {
    api: {
      day: async (symbol: string, d = days[1]!) => ({ symbol, day: d, days, bars: load(d) }),
      find: async (t: string, symbol: string) => findSpec(parsePlaybook(t).book, { symbol, days: days.map((d) => ({ day: d, feed: 'sip' })), load: async (d) => load(d.day) }),
      test: async (what: { spec: StrategySpec }, o: { symbol: string; cost: number; from?: string; to?: string }) => {
        asked.push(o);
        return testSpec(what.spec, { symbol: o.symbol, days: days.filter((d) => !o.to || d <= o.to).map((d) => ({ day: d, feed: 'sip' })), load: async (d) => load(d.day), cost: o.cost });
      },
    },
    symbol: 'RGTI', cost: 0.01, spec: { ...spec(text), name: '' }, found: (f: { days: number }) => `found on ${f.days} days`,
  };
  const r = await look(desk, [{ see: 'days' }, { see: 'day', day: days[1], from: '10:20', to: '10:30' }, { see: 'trades', day: days[1] }, { see: 'find' }, { see: 'test', to: days[0] }, { see: 'compare', text: 'setup a, long\n1 touch upper band\nstop 1\nexpect touch middle within 10 candles' }]);
  assert.equal(r.failed, 0, r.text);
  assert.match(r.text, /The stored days of RGTI:\n2026-12-08: open .*\n2026-12-09: open/);
  assert.equal(r.text.split('\n').filter((l) => /^10:[23]\d /.test(l)).length, 11);
  assert.match(r.text, /Its trades on RGTI, 2026-12-09: \n(long|short): decided when \d\d:\d\d closed, in at/);
  assert.match(r.text, /found on 2 days/);
  assert.match(r.text, /Test on 1 stored days of RGTI to 2026-12-08/);
  assert.deepEqual(asked, [{ symbol: 'RGTI', cost: 0.01, to: days[0] }]);
  assert.match(r.text, /exactly: "a" \(long\) found \d+ times on 2 days, \d+ of \d+ did[\s\S]*very loosely: "a"/);
  const bad = await look(desk, [{ see: 'the future' }, { see: 'readings', mark: 1 }, { see: 'find', text: 'setup a\n1 jiggle' }, { see: 'days' }]);
  assert.equal(bad.failed, 3);
  assert.match(bad.text, /"see" is one of days, day[\s\S]*no mark 1[\s\S]*line 2 of the playbook[\s\S]*The stored days/);
});

test('a mark anywhere on a day can be read, listed and written: before the open too, and at both ends', () => {
  const t0 = etToEpoch('2026-12-09', '07:00') / 1000;
  // Pre-market candles with minutes missing, then a session; and a day that has no pre-market at all.
  const early = pictureDay('2026-12-09').slice(0, 70).map((b, i) => ({ ...b, time: t0 + i * 120 }));
  for (const bars of [[...early, ...day(5, '2026-12-09')], day(6, '2026-12-09').slice(0, 60), early]) {
    const m = new Market({ period: 20, mult: 2 }).see(bars, Math.max(0, bars.findIndex((b) => b.time >= t0 + 150 * 60)));
    for (let a = 0; a < bars.length; a += a < 75 || a > bars.length - 6 ? 1 : 23)
      for (const [kind, len] of [['point', 0], ['in', 0], ['out', 0], ['expect', 0], ['area', 3], ['area', 30], ['move', 2], ['move', 14], ['move', 60]] as const) {
        const b = Math.min(bars.length - 1, a + len);
        const k: StrategyMark = { id: 'x', kind, side: 'long', t1: bars[a]!.time, p1: bars[a]!.close, t2: bars[b]!.time, p2: bars[b]!.close };
        const where = `${kind} at ${a}, ${len} long`;
        assert.doesNotThrow(() => allReadings(m, k), where);
        for (const r of readMark(m, k)) {
          assert.ok(Number.isFinite(r.fit) && !/NaN|Infinity/.test(r.line + r.why), `${where}: ${r.line}, ${r.why}`);
          assert.doesNotThrow(() => condition(r.line), `${where}: ${r.line}`);
          if (b < m.open) assert.ok(!r.line.includes('vwap'), `${where}: there is no VWAP before the open, and it says ${r.line}`);
        }
        const text = writeSketch([{ ...k, line: readMark(m, k)[0]?.line ?? '' }]);
        assert.doesNotThrow(() => checkSketch(text, bars, [{ ...k, line: readMark(m, k)[0]?.line ?? '' }]), where);
      }
  }
});
