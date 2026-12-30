/**
 * What the Coach tabs tell the coach (0.26.0): the Tutor's and Trade Agent's screens as text. Nothing past the
 * replay's clock, every trade with its session times, oldest first, and for the agent its strategy and its log.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentScreen } from '../apps/agent/src/platform/coachScreen.ts';
import type { AgentDecisionEvent, LedgerRow } from '../apps/agent/packages/shared/src/index.ts';
import { candlesText, ledgerText, newsWindow } from '../apps/tutor/src/platform/coachScreen.ts';
import { etToEpoch } from '../services/master/src/market/replay.ts';

const DAY = '2026-12-09';
const at = (t: string) => etToEpoch(DAY, t);
const bar = (hm: string, close: number) => ({ time: at(`${hm}:00`) / 1000, open: 11, high: 99.99, low: 0.01, close, volume: 500 });

test('candles: only finished ones and the forming one as it stands, since the open, never the recorded end of the current minute', () => {
  // The whole recorded day is on the page from Load; the clock stands at 09:32:20.
  const day = [bar('09:29', 10.5), bar('09:30', 11.1), bar('09:31', 11.2), bar('09:32', 77.77), bar('09:33', 88.88)];
  const live = { ...bar('09:32', 11.25), high: 11.3, low: 11.15, partial: true };
  const text = candlesText(day, live, at('09:32:20'));
  assert.match(text, /09:30 11 [\s\S]*09:31 11 [\s\S]*09:32 11 11\.3 11\.15 11\.25 500 \(still forming\)$/);
  assert.doesNotMatch(text, /77\.77|88\.88/, 'nothing the person has not seen');
  assert.doesNotMatch(text, /09:29/, 'the regular session');
  assert.equal(candlesText(day, null, null), '', 'not started: no candles');
  // The whole session so far, not only the last hour.
  const long = Array.from({ length: 200 }, (_, i) => ({ ...bar('09:30', 11), time: at('09:30:00') / 1000 + i * 60 }));
  assert.equal(candlesText(long, null, at('12:50:00')).split('\n').length, 201);
});

test('ledger: every trade, oldest first, with the times of the replayed day', () => {
  const rows = Array.from({ length: 25 }, (_, i) => ({ side: 'long', qty: 100, entryAvg: 11 + i / 100, exitAvg: 11.5, realizedPl: 10, status: 'closed', entryBarTimeMs: at('09:42:03') + i * 60_000, exitBarTimeMs: at('09:54:01') + i * 60_000 })).reverse();
  const lines = ledgerText(rows, DAY).split('\n').slice(1);
  assert.equal(lines.length, 25, 'every trade');
  assert.equal(lines[0], 'long 100: in 09:42:03 @ 11, out 09:54:01 @ 11.5, P/L $10.00');
  assert.match(lines[24]!, /in 10:06:03 @ 11\.24/, 'the newest last');
  assert.match(ledgerText([{ ...rows[0]!, status: 'open' }], '2026-12-10'), /in 2026-12-09 10:06:03 @ 11\.24 \(open\)/, 'a trade on another day says which');
});

test('headlines: from the day’s midnight to the replay’s time', () => {
  assert.deepEqual(newsWindow('rgti', at('10:31:44')), { symbol: 'RGTI', start: new Date(at('00:00:00')).toISOString(), end: new Date(at('10:31:44')).toISOString() });
  assert.equal(newsWindow('RGTI', null), undefined);
});

test('Trade Agent’s screen: its strategy, rules and settings, every trade and refusal in its log', () => {
  const ev = (i: number, over: Partial<AgentDecisionEvent> = {}): AgentDecisionEvent => ({
    strategyId: 'bb-fade-10-1.5@0.2.0', symbol: 'RGTI', barTime: at('09:30:00') / 1000 + i * 60, bar: { open: 11, high: 11, low: 11, close: 11, volume: 1 },
    positionQty: 0, intents: [], decisions: [], feedback: { verdict: 'hold', summary: `HOLD ${i}`, detailLines: [], indicators: {} }, agentEnabled: true, atMs: 0, ...over,
  });
  const long = { symbol: 'RGTI', side: 'long', action: 'enter', qty: 1000, type: 'market', reason: 'x' } as const;
  const events = Array.from({ length: 60 }, (_, i) => ev(i));
  events[2] = ev(2, { intents: [long], decisions: [{ ok: true, intent: long, signed: false, reason: 'approved', atMs: 0 }], feedback: { verdict: 'enter_long', summary: 'ENTER LONG', detailLines: [], indicators: {} } });
  events[4] = ev(4, { intents: [long], decisions: [{ ok: false, intent: long, signed: false, reason: 'qty 1000 > maxPos 500', atMs: 0 }] });
  const text = agentScreen({
    symbol: 'RGTI', date: DAY, simNowMs: at('10:31:44'), bars: [bar('09:30', 11.1), bar('10:31', 77.77)], live: null, ledger: [] as LedgerRow[], events: events.reverse(),
    strategy: { id: 'bb-fade-10-1.5@0.2.0', label: 'BB Fade 10×1.5σ (L/S)', description: 'fade', help: 'SHORT when close ≥ BB upper', params: { period: 10, mult: 1.5 } },
    controls: { on: true, qty: 1000, maxPos: 1000, tol: 0.05, warmupBars: 12 },
  });
  assert.equal(text.split('\n')[0], 'Trade Agent: RGTI on 2026-12-09 (a recorded day replayed), replay time 10:31:44 ET, strategy BB Fade 10×1.5σ (L/S).');
  assert.match(text, /SHORT when close ≥ BB upper[\s\S]*period=10, mult=1\.5[\s\S]*1000 shares an order/);
  assert.match(text, /09:32 close 11: ENTER LONG \| orders: enter long 1000\n09:34 close 11: HOLD 4 \| orders: enter long 1000 \| REFUSED: qty 1000 > maxPos 500\n/, 'trades and refusals always, oldest first');
  assert.match(text, /28 earlier ones without a trade left out/);
  assert.match(text, /HOLD 59/);
  assert.doesNotMatch(text, /77\.77/);
});
