/** Examples into a strategy (0.40.0, ADR-0034): what the yeses share, against the noes, any other candle, and luck. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { StrategySpec } from '@tp/contracts';
import type { ChartBar } from '../apps/agent/packages/shared/src/index.ts';
import { condition, condText, parsePlaybook } from '../apps/agent/packages/strategies/src/playbook/lang.ts';
import { findDay } from '../apps/agent/packages/strategies/src/playbook/find.ts';
import { checkExamples, type Example, learn, timesOf } from '../apps/agent/packages/strategies/src/playbook/learn.ts';
import { indexAt } from '../apps/agent/packages/strategies/src/playbook/read.ts';
import { toRules } from '../apps/agent/packages/strategies/src/playbook/same.ts';
import { tradesOn } from '../apps/agent/packages/strategies/src/playbook/trade.ts';
import { editorScreen } from '../apps/agent/src/platform/coachScreen.ts';
import { etToEpoch } from '../services/master/src/market/replay.ts';

/** A made-up day, up and down without a plan; the same seed gives the same day. */
function day(d: string, seed: number): ChartBar[] {
  let s = seed;
  const rnd = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  let c = 10;
  const t0 = etToEpoch(d, '08:30') / 1000;
  return Array.from({ length: 300 }, (_, i) => {
    const o = c;
    c = Math.max(5, o + (rnd() - 0.5) * 0.08 + (10 - o) * 0.02);
    return { symbol: 'RGTI', time: t0 + i * 60, open: o, high: Math.max(o, c) + rnd() * 0.02, low: Math.min(o, c) - rnd() * 0.02, close: c, volume: Math.round(1000 + rnd() * 900) };
  });
}
const DAYS = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10'];
const days = new Map(DAYS.map((d, i) => [`RGTI ${d}`, day(d, 7 + i * 13)]));
const example = (d: string, i: number, is: 'yes' | 'no', hold = 9, side: 'long' | 'short' = 'long'): Example => {
  const bars = days.get(`RGTI ${d}`)!;
  return { id: `${d}-${i}-${side}`, symbol: 'RGTI', day: d, side, in: bars[i]!.time + 12, out: bars[Math.min(bars.length - 1, i + hold)]!.time + 3, is };
};
/** Times of a rule, far enough apart to be times of their own. */
const made = (rule: string, n: number): Example[] => {
  const { book } = parsePlaybook(`setup x, long\n  ${rule}\n  stop 1 atr\n`);
  const all = DAYS.flatMap((d) => timesOf(book, days.get(`RGTI ${d}`)!).filter((t, i, l) => t.j < 280 && (!i || t.j - l[i - 1]!.j > 12)).map((t) => ({ d, j: t.j })));
  assert.ok(all.length >= n, `${all.length} times of ${rule}`);
  const step = all.length / n;
  return Array.from({ length: n }, (_, k) => all[Math.floor(k * step)]!).map((t) => example(t.d, t.j + 1, 'yes'));
};

test('what the entries were made by comes back, with a way out after as long as they were held', () => {
  const yes = made('1 touch lower band', 8);
  const l = learn(days, yes)!;
  assert.ok(l.shares.slice(0, 5).some((s) => /lower band|new low of 20/.test(s.line) && s.yes === 8 && s.beyondLuck), JSON.stringify(l.shares.slice(0, 5)));
  assert.deepEqual(parsePlaybook(l.text).problems, []);
  assert.ok(l.checked.each.filter((x) => x.found).length >= 7);
  assert.match(l.text, /exit if held for (8|9|10) candles|exit if /);
  assert.deepEqual(checkExamples(l.text, days, yes)!.each, l.checked.each);
});

test('one way in is one example, however near two trades were; and what the script makes there is said', () => {
  // As on 2026-12-09: in at 9:30 and at 9:32, and a script that got in once, at 9:31. It was said to find both.
  const text = 'setup x, long\n  1 touch lower band\n  stop 1 atr\n  exit if held for 5 candles\n';
  const { book } = parsePlaybook(text);
  const [d, t] = DAYS.flatMap((x) => { const l = timesOf(book, days.get(`RGTI ${x}`)!); return l.filter((a) => a.j > 80 && a.j < 280 && l.filter((b) => Math.abs(b.j - a.j) <= 4).length === 1).map((a) => [x, a] as const); })[0]!;
  const two = [example(d, t.j, 'yes'), example(d, t.j + 2, 'yes')];
  const c = checkExamples(text, days, two, { qty: 100, cost: 0 })!;
  assert.deepEqual(c.each.map((x) => x.found), [true, false]);
  const bars = days.get(`RGTI ${d}`)!;
  assert.equal(c.each[0]!.trade?.entry, bars[t.j + 1]!.open);
  assert.equal(c.each[0]!.trade?.in, bars[t.j + 1]!.time);
  // Two fills in one candle are one time, and it finds both.
  const same = example(d, t.j + 1, 'yes');
  assert.deepEqual(checkExamples(text, days, [same, { ...same, id: 'again', in: same.in + 20 }])!.each.map((x) => x.found), [true, true]);
});

test('the script keeps to the hours the trades were made in; their own trades, a candle later, stand beside it', () => {
  const d = DAYS[0]!;
  const bars = days.get(`RGTI ${d}`)!.map((b) => ({ ...b, bid: b.open - 0.01, ask: b.open }));
  const some = new Map([[`RGTI ${d}`, bars]]);
  const two = [example(d, 65, 'yes', 4), example(d, 80, 'yes', 4)];
  const l = learn(some, two)!;
  const m = /^entries (\d\d:\d\d) to (\d\d:\d\d)$/m.exec(l.text)!;
  const hm = (i: number) => new Date(bars[i]!.time * 1000).toLocaleTimeString('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit' });
  assert.ok(m[1]! <= hm(65) && m[2]! > hm(80) && m[1]! >= '09:30', `${m[0]} for ${hm(65)} and ${hm(80)}`);
  // Nothing is found outside of them.
  const { book } = parsePlaybook(l.text);
  assert.ok(timesOf(book, bars).every((t) => hm(t.j + 1) >= m[1]! && hm(t.j + 1) <= m[2]!));
  // Find neither.
  const all = findDay(parsePlaybook('setup x, long\n  1 touch lower band\n  stop 1 atr\n').book, d, bars).seen[0]!;
  const some10 = findDay(parsePlaybook('entries 10:00 to 11:00\nsetup x, long\n  1 touch lower band\n  stop 1 atr\n').book, d, bars).seen[0]!;
  assert.ok(some10.length > 0 && some10.length < all.length);
  assert.deepEqual(some10.map((x) => x.j), all.map((x) => x.j).filter((j) => hm(j + 1) >= '10:00' && hm(j + 1) <= '11:00'));
  const c = checkExamples(l.text, some, two, { qty: 100 })!;
  const want = [65, 80].reduce((n, i) => n + (bars[i + 5]!.bid - bars[i + 1]!.ask) * 100, 0);
  assert.equal(c.later!.n, 2);
  assert.ok(Math.abs(c.later!.pl - want) < 0.02);
});

test('a fill is on the candle of its own minute, also late in it', () => {
  const bars = days.get(`RGTI ${DAYS[0]}`)!;
  for (const s of [0, 20, 40, 59]) assert.equal(indexAt(bars, bars[90]!.time + s), 90, `second ${s}`);
});

test('entries at random share nothing beyond luck, nearly always', () => {
  let s = 99;
  const rnd = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  let starred = 0;
  for (let k = 0; k < 12; k++) {
    const l = learn(days, Array.from({ length: 6 }, () => example(DAYS[Math.floor(rnd() * 4)]!, 70 + Math.floor(rnd() * 200), 'yes')), { seed: k + 3 });
    if (l?.shares.some((x) => x.beyondLuck)) starred++;
  }
  assert.ok(starred <= 3, `${starred} of 12`);
});

test('a no takes away what it has too; two sides are learned apart; none, one or an unknown day do not fall over', () => {
  const yes = made('1 touch lower band', 6);
  const tell = (list: Example[], line: string) => learn(days, list)!.shares.find((s) => s.line === line)?.tells ?? 0;
  const line = 'touch lower band';
  const others = made('1 touch lower band', 12).filter((e) => !yes.some((y) => y.id === e.id)).slice(0, 3).map((e): Example => ({ ...e, is: 'no' }));
  assert.ok(tell([...yes, ...others], line) < tell(yes, line));
  const both = learn(days, [...yes, example(DAYS[0]!, 120, 'yes', 6, 'short'), example(DAYS[1]!, 150, 'yes', 6, 'short')])!;
  assert.match(both.text, /setup buy, long[^]*setup sell short, short/);
  assert.equal(learn(days, []), undefined);
  assert.equal(learn(days, [{ ...yes[0]!, is: 'no' }]), undefined);
  assert.deepEqual(parsePlaybook(learn(days, [yes[0]!])!.text).problems, []);
  assert.equal(learn(days, [{ ...yes[0]!, day: '2020-01-02' }]), undefined);
  assert.equal(checkExamples('setup x, long\n  1 nonsense', days, yes), undefined);
});

test('the stop would have let every yes stay', () => {
  const yes = made('1 touch upper band', 6);
  const l = learn(days, yes)!;
  const stop = Number(/stop ([\d.]+) atr/.exec(l.text)![1]);
  assert.ok(stop >= 1);
  for (const e of yes) {
    const bars = days.get(`RGTI ${e.day}`)!;
    const i = bars.findIndex((b) => b.time > e.in) - 1;
    const low = Math.min(...bars.slice(i, i + 10).map((b) => b.low));
    // An ATR is at most the widest candle about there: a stop that is no nearer than that many of them.
    const wide = Math.max(...bars.slice(i - 20, i).map((b) => b.high - b.low)) + 0.08;
    assert.ok(bars[i]!.open - low <= stop * wide);
  }
});

test('held for so many candles is a way out, and only that', () => {
  const bars = days.get('RGTI 2026-12-07')!;
  const text = 'setup x, long\n  1 touch lower band\n  exit if held for 7 candles\n';
  const t = tradesOn(text, 1, bars);
  assert.ok(t.length > 2 && t.slice(0, -1).every((x) => x.out - x.in === 7), t.map((x) => x.out - x.in).join());
  assert.equal(t[0]!.exitWhy, 'held for 7 candles');
  assert.equal(condText(condition('held for 20')), 'held for 20 candles');
  assert.match(parsePlaybook('setup x, long\n  1 held for 5 candles\n  stop 1').problems[0]!.message, /is a way out/);
  assert.match((toRules(parsePlaybook(text).book) as { why: string }).why, /held for 7 candles/);
});

test('examples are part of a strategy, are told to the coach, and are not in what is shown as data', () => {
  const e = { id: 't-1', symbol: 'RGTI', day: DAYS[0]!, side: 'long' as const, in: 1796826709, out: 1796826812, inPrice: 11.07, outPrice: 11.27, pl: 200, from: 'tutor' as const, is: 'yes' as const };
  const spec = { format: 1 as const, name: 'x', description: '', qty: 100, body: { kind: 'playbook' as const, text: 'setup x, long\n1 touch middle\nstop 1' }, examples: [e] };
  assert.ok(StrategySpec.safeParse(spec).success);
  assert.ok(!StrategySpec.safeParse({ ...spec, examples: [{ ...e, is: 'maybe' }] }).success);
  const s = editorScreen({ spec, dirty: true, problems: [], result: null, current: false, examples: [e], checked: { each: [{ id: 't-1', found: false }], others: 2, days: 1 }, learned: undefined });
  assert.match(s, /1 yes and 0 no[^]*YES: RGTI 2026-12-07 \d\d:\d\d long at 11\.07, out \d\d:\d\d at 11\.27, \$200 \(tutor\): the script does not get in there[^]*2 other times/);
  assert.ok(!s.includes('"examples"'));
});
