/** A trade into a strategy (0.39.0, ADR-0032): what was there, read into a script that gets in where the person did. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ChartBar } from '../apps/agent/packages/shared/src/index.ts';
import { captureTrade } from '../apps/agent/packages/strategies/src/playbook/capture.ts';
import { parsePlaybook } from '../apps/agent/packages/strategies/src/playbook/lang.ts';
import { tradesOn } from '../apps/agent/packages/strategies/src/playbook/trade.ts';
import { editorScreen } from '../apps/agent/src/platform/coachScreen.ts';
import { etToEpoch } from '../services/master/src/market/replay.ts';

/** From 09:00: quiet, then a fall to a low at 10:10 that turns, a dip on the way up, and on up to 10:45. */
function day(): ChartBar[] {
  const path = (from: number, to: number, n: number) => Array.from({ length: n }, (_, i) => from + ((to - from) * (i + 1)) / n);
  const closes = [...Array.from({ length: 50 }, (_, i) => 10 + 0.012 * Math.sin(i * 1.7)), ...path(10, 9.7, 20), ...path(9.7, 9.82, 6), ...path(9.82, 9.77, 3), ...path(9.77, 10.1, 26), ...path(10.1, 10.02, 20)];
  return closes.map((c, i) => {
    const o = i ? closes[i - 1]! : c;
    return { symbol: 'RGTI', time: etToEpoch('2026-12-09', '09:00') / 1000 + i * 60, open: o, high: Math.max(o, c) + 0.006, low: Math.min(o, c) - 0.006, close: c, volume: 1000 + 37 * (i % 11) };
  });
}
const at = (bars: ChartBar[], hm: string) => bars.findIndex((b) => b.time * 1000 === etToEpoch('2026-12-09', hm));

test('a trade becomes marks and a script that gets in where the person did', () => {
  const bars = day();
  const [i, o] = [at(bars, '10:12'), at(bars, '10:40')];
  const c = captureTrade(bars, { side: 'long', in: bars[i]!.time + 21, out: bars[o]!.time + 40 })!;
  assert.deepEqual(parsePlaybook(c.text).problems, []);
  assert.equal(c.finds, true);
  const made = tradesOn(c.text, 1, bars);
  assert.equal(made.length, c.trades);
  const own = made.find((t) => Math.abs(t.in - i) <= 1)!;
  assert.equal(own.side, 'long');
  assert.ok(!/^stop/.test(own.exitWhy) || own.out >= o - 1, 'they held through the dip: so does its stop');
  const [enter, out] = [c.marks.find((k) => k.kind === 'in')!, c.marks.find((k) => k.kind === 'out')!];
  assert.ok([i - 1, i].some((j) => bars[j]!.time === enter.t1), 'decided on the candle before the fill, or on that one');
  assert.ok([o - 1, o].some((j) => bars[j]!.time === out.t1));
  assert.ok(c.marks.every((k) => k.line && !k.auto), 'the marks are theirs, and each has its words');
  // Still open: there is no way out to draw.
  assert.ok(!captureTrade(bars, { side: 'long', in: bars[i]!.time })!.marks.some((k) => k.kind === 'out'));
});

test('nothing is read from what had not happened yet, nor from outside the session', () => {
  const bars = day();
  const i = at(bars, '10:12');
  const known = bars.slice(0, at(bars, '10:20'));
  const c = captureTrade(known, { side: 'long', in: bars[i]!.time, out: bars[i + 5]!.time })!;
  assert.ok(c.marks.every((k) => k.t2 <= known.at(-1)!.time));
  assert.equal(captureTrade(bars, { side: 'long', in: bars[10]!.time }), undefined, '09:10');
  assert.equal(captureTrade([], { side: 'long', in: 1 }), undefined);
});

test('the coach is told what it began with, and what not to speak of', () => {
  const s = editorScreen({ spec: { format: 1, name: 'x', description: '', qty: 1, body: { kind: 'playbook', text: '' } }, dirty: true, problems: [], result: null, current: false, about: 'It began with a trade in the Tutor.', until: 'RGTI on 2026-12-09 is shown up to 10:12' });
  assert.match(s, /^Strategy editor in Trade Agent: "x", not saved yet\.\n\nIt began with a trade in the Tutor\.\n\nRGTI on 2026-12-09 is shown up to 10:12\./);
});
