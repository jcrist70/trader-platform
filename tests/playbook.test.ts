/**
 * Playbooks (0.33.0, ADR-0030): the language, its stages on candles, a drawing read into it, and what Find says.
 * Made-up days only.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { StrategyMark as StrategyMarkSchema, StrategySpec, type StrategyMark } from '@tp/contracts';
import type { ChartBar } from '../apps/agent/packages/shared/src/index.ts';
import { testDay } from '../apps/agent/packages/strategies/src/daytest.ts';
import { getStrategyBundle } from '../apps/agent/packages/strategies/src/index.ts';
import { EXAMPLES, WALK_BACK } from '../apps/agent/packages/strategies/src/playbook/examples.ts';
import { findSpec } from '../apps/agent/packages/strategies/src/playbook/find.ts';
import { WORDS } from '../apps/agent/packages/strategies/src/playbook/guide.ts';
import { condition, condText, parsePlaybook } from '../apps/agent/packages/strategies/src/playbook/lang.ts';
import { Market, NOTHING } from '../apps/agent/packages/strategies/src/playbook/market.ts';
import { checkSketch, readMark, viewOf, writeSketch } from '../apps/agent/packages/strategies/src/playbook/read.ts';
import { strategyFrom } from '../apps/agent/packages/strategies/src/templates.ts';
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
  for (const [w] of [...WORDS[0]!.lines, ...WORDS[1]!.lines]) {
    const c = condition(w);
    assert.deepEqual(condition(condText(c)), c, w);
  }
  for (const [w] of [...WORDS[2]!.lines, ...WORDS[3]!.lines]) assert.deepEqual(wrong(`setup a, long\n1 touch middle\n2 touch middle\n3 touch middle\n4 touch middle\nstop 1\n${w}`), [], w);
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
  assert.match(text, /setup as drawn, short\n {2}1 touch upper band\n {2}2 walk upper band for 5 candles\n {2}3 bounce at ema 9 .*\n {2}repeat 2 to 3, at least 2 times\n {2}4 plateau .*\n {2}5 close below ema 9, within 10 candles\n {2}start over if close below middle, before stage 5\n {2}stop pattern high \+ 0\.02\n {2}exit if touch lower band\n {2}expect touch lower band within \d+ candles\n$/);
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
