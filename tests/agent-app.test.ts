/**
 * Trade Agent on the platform (0.25.0, R3 first slice): tradeAgent v01's screens and its StrategyRuntime, on the
 * master's replay and the order engine's simulator account. The page's api end to end: a strategy decides on
 * finished candles only, its orders fill on `sim`, every line is named `agent`, and an `agent` order on any
 * other account is refused by the order engine.
 */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { etToEpoch } from '../services/master/src/market/replay.ts';
import { spawnService, tempHome, tokenFor } from './helpers.ts';
import { iconLink } from '@tp/service-kit/icons';
import { listStrategyCatalog } from '../apps/agent/packages/strategies/src/index.ts';

const DAY = '2026-12-18';
const at = (hhmmss: string, extraMs = 0) => new Date(etToEpoch(DAY, hhmmss) + extraMs).toISOString();

/** 09:00–09:50 ET: a trade and a quote every second; the price swings ±20¢ on a 6-minute wave, so EMAs cross. */
function writeTape(home: string): void {
  const dir = join(home, 'store', 'tapes', 'sip', DAY, 'RGTI');
  mkdirSync(dir, { recursive: true });
  const q: string[] = [];
  const t: string[] = [];
  for (let s = 0; s < 3000; s++) {
    const px = +(12 + 0.2 * Math.sin((2 * Math.PI * s) / 360)).toFixed(2);
    const ts = at('09:00:00', s * 1000);
    q.push(JSON.stringify({ rx: ts, type: 'quote', symbol: 'RGTI', bid: +(px - 0.01).toFixed(2), bidSize: 5, ask: px, askSize: 5, ts }));
    t.push(JSON.stringify({ rx: ts, type: 'trade', symbol: 'RGTI', price: px, size: 100, ts, exchange: 'V' }));
  }
  writeFileSync(join(dir, 'quotes.jsonl'), q.join('\n') + '\n');
  writeFileSync(join(dir, 'trades.jsonl'), t.join('\n') + '\n');
}

test('the strategy catalog is tradeAgent v01’s, and each strategy has its help', () => {
  const cat = listStrategyCatalog();
  assert.ok(cat.length >= 10, `${cat.length} strategies`);
  assert.ok(cat.some((c) => c.id === 'ema-cross-9-21') && cat.some((c) => c.id === 'jc-bb-3') && cat.some((c) => c.id === 'price-ema-3'));
  assert.ok(cat.every((c) => c.help.length > 20 && c.mandate.maxOrderQty > 0));
});

test('Trade Agent: a strategy trades a replayed day on the simulator account, on finished candles only; never another account', async () => {
  const { platformAgent } = await import('../apps/agent/src/platform/agentDesk.ts');
  const home = tempHome();
  writeTape(home);
  const master = await spawnService('master', 'test', home);
  const engine = await spawnService('order-engine', 'test', home, { TP_PROFILE_POLL_MS: '150', TP_RECONCILE_FAST_MS: '150', TP_RECONCILE_SLOW_MS: '300' });
  const mTok = tokenFor(master.root, 'test', 'master');
  const eTok = tokenFor(engine.root, 'test', 'order-engine');
  const until = async <T>(f: () => T | undefined | Promise<T | undefined>, what: string, ms = 20_000): Promise<T> => {
    const end = Date.now() + ms;
    for (;;) {
      const v = await f();
      if (v) return v;
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
      await new Promise((r) => setTimeout(r, 40));
    }
  };
  let ta: ReturnType<typeof platformAgent> | undefined;
  try {
    // The page: the master builds it, with its own tab icon.
    const html = await (await fetch(`${master.base}/agent`)).text();
    assert.ok(html.includes('Trade Agent') && html.includes(iconLink('agent')));
    const js = await (await fetch(`${master.base}/agent/app.js`)).text();
    assert.ok(js.length > 200_000 && /StrategyRuntime/.test(js) && /\/c\/me/.test(js), 'the master builds the agent bundle');

    await until(async () => (((await (await fetch(`${engine.base}/v1/broker?profile=sim`, { headers: { authorization: `Bearer ${eTok}` } })).json()) as { state: string }).state === 'live' ? true : undefined), 'sim account live');

    const decline = { ask: async () => false, progress: () => undefined, done: () => undefined, fail: async () => undefined };
    ta = platformAgent({ master: { base: master.base, token: mTok }, engine: { base: engine.base, token: eTok }, version: 'test', fetchDialog: decline });
    const decisions: { barTime: number; verdict: string; intents: number; ok: boolean[] }[] = [];
    const finished: number[] = [];
    let rows: { status: string; side: string; realizedPl?: number }[] = [];
    ta.onAgentDecision((e) => decisions.push({ barTime: e.barTime, verdict: e.feedback.verdict, intents: e.intents.length, ok: e.decisions.map((d) => d.ok) }));
    ta.onBar(({ bar, partial }) => !partial && finished.push(bar.time));
    ta.onLedger((r) => (rows = r));

    // Always-in on EMA3, no warm-up: it trades within a few candles of this tape.
    const s = await ta.agent.setStrategy('price-ema-3');
    assert.ok(s.ok, s.error ?? '');
    const tc = await ta.agent.setTradeControls({ qty: 100, tolUsd: 0.05, warmupBars: 0, maxPositionShares: 500 });
    assert.deepEqual([tc.state.catalogId, tc.state.tradeControls.qty, tc.state.enabled], ['price-ema-3', 100, true]);

    const loaded = await ta.replay.load({ symbol: 'RGTI', date: DAY });
    assert.ok(loaded.ok, loaded.error ?? '');
    assert.ok((await ta.replay.setSpeed(30)).ok);
    assert.ok((await ta.replay.play()).ok);

    await until(() => (rows.some((r) => r.status === 'closed') ? true : undefined), 'a round trip by the agent', 40_000);
    await ta.replay.pause();

    // Decisions: one per finished candle, in order, never the forming one.
    assert.ok(decisions.length >= 3);
    const times = decisions.map((d) => d.barTime);
    assert.deepEqual(times, [...times].sort((a, b) => a - b), 'in candle order');
    assert.equal(new Set(times).size, times.length, 'one decision per candle');
    assert.ok(times.every((t) => finished.includes(t)), 'only finished candles reach the strategy');
    // Warm from the pre-market candles (0.29.0): the 09:30 candle, the first of the session, is decided on.
    assert.deepEqual([times[0], decisions[0]!.verdict !== 'warmup'], [etToEpoch(DAY, '09:30') / 1000, true]);
    assert.ok(decisions.some((d) => d.intents > 0 && d.ok.every(Boolean)), 'an entry passed the risk check and was sent');

    // Every order line in the record names the agent, on the simulator account.
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const events = ((await (await fetch(`${master.base}/v1/record?day=${today}&account=sim`, { headers: { authorization: `Bearer ${mTok}` } })).json()) as { events: { app: string; payload: { kind: string } }[] }).events;
    const apps = new Set(events.filter((e) => ['request', 'sent', 'update', 'pair_closed'].includes(e.payload.kind)).map((e) => e.app));
    assert.deepEqual([...apps], ['agent']);

    // The order engine refuses an `agent` order on any account but the simulator's, whatever the page sends.
    const statuses: number[] = [];
    for (const q of ['', '?profile=paper-1']) {
      const r = await fetch(`${engine.base}/v1/orders${q}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${eTok}`, 'x-tp-screen': 'agent', 'content-type': 'application/json' },
        body: JSON.stringify({ symbol: 'RGTI', side: 'buy', qty: 1, type: 'market', intent: 'entry', clientTs: new Date().toISOString() }),
      });
      statuses.push(r.status);
      assert.ok(r.status === 403 || r.status === 404, `${q || 'default account'}: ${r.status}`);
      if (r.status === 403) assert.match(JSON.stringify(await r.json()), /simulator account/);
    }
    assert.equal(statuses[0], 403, 'the default account (not sim) is refused, not tried');
  } finally {
    ta?.close();
    await engine.stop();
    await master.stop();
  }
});
