/**
 * One's own strategies on the platform (0.28.0, ADR-0029): saved in the person's own cell in versions that never
 * change; tested there on the stored days; traded by Trade Agent on the replay with the record naming the strategy
 * and its version; shared in the community with numbers the platform measures itself; and drafted by the coach, checked
 * before anyone sees them.
 */
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import type { PlaybookFindings, StoredStrategy, StrategyResult, StrategySpec } from '@tp/contracts';
import { copyOf } from '../apps/agent/packages/strategies/src/templates.ts';
import { checkDraft, noKeys } from '../services/community/src/coach.ts';
import { etToEpoch } from '../services/master/src/market/replay.ts';
import { spawnService, tempHome, tokenFor } from './helpers.ts';

const DAYS = ['2026-12-16', '2026-12-17', '2026-12-18'];
/** 09:30–09:58 ET on each day: a trade and a quote a second, swinging ±20¢ on a wave of its own. */
function writeTapes(home: string, price?: (s: number) => number): void {
  DAYS.forEach((day, n) => {
    const dir = join(home, 'store', 'tapes', 'sip', day, 'RGTI');
    mkdirSync(dir, { recursive: true });
    const q: string[] = [];
    const t: string[] = [];
    for (let s = 0; s < 1680; s++) {
      const px = +(price?.(s) ?? 12 + n / 10 + 0.2 * Math.sin((2 * Math.PI * s) / (330 + 40 * n))).toFixed(2);
      const ts = new Date(etToEpoch(day, '09:30') + s * 1000).toISOString();
      q.push(JSON.stringify({ rx: ts, type: 'quote', symbol: 'RGTI', bid: +(px - 0.01).toFixed(2), bidSize: 5, ask: px, askSize: 5, ts }));
      t.push(JSON.stringify({ rx: ts, type: 'trade', symbol: 'RGTI', price: px, size: 100, ts, exchange: 'V' }));
    }
    writeFileSync(join(dir, 'quotes.jsonl'), q.join('\n') + '\n');
    writeFileSync(join(dir, 'trades.jsonl'), t.join('\n') + '\n');
  });
}
const caller = (base: string, token: string) => async <T>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> => {
  const r = await fetch(base + path, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: (await r.json()) as T };
};
const until = async <T>(f: () => T | undefined | Promise<T | undefined>, what: string, ms = 45_000): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await f();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 40));
  }
};

test('own strategies: versions, a test on stored days, traded on the replay by name and version', async () => {
  const { platformAgent } = await import('../apps/agent/src/platform/agentDesk.ts');
  const home = tempHome();
  writeTapes(home);
  const master = await spawnService('master', 'test', home);
  const engine = await spawnService('order-engine', 'test', home, { TP_PROFILE_POLL_MS: '150', TP_RECONCILE_FAST_MS: '150', TP_RECONCILE_SLOW_MS: '300' });
  let ta: ReturnType<typeof platformAgent> | undefined;
  try {
    const mTok = tokenFor(master.root, 'test', 'master');
    const eTok = tokenFor(engine.root, 'test', 'order-engine');
    const m = caller(master.base, mTok);
    const copy = (await m<{ spec: StrategySpec }>('GET', '/v1/strategies?copy=price-ema-3')).body.spec;
    assert.deepEqual([copy.body.kind, copy.basedOn], ['rules', 'price-ema-3']);
    assert.equal((await m('GET', '/v1/strategies?copy=nope')).status, 404);

    // Saved: version 1; the same again changes nothing; a change is version 2, and version 1 stays as it was.
    const spec: StrategySpec = { ...copy, name: 'My EMA 3', qty: 200 };
    const one = await m<StoredStrategy>('POST', '/v1/strategies', { spec });
    assert.deepEqual([one.status, one.body.version, one.body.spec.name], [201, 1, 'My EMA 3']);
    const id = one.body.id;
    assert.equal((await m<StoredStrategy>('POST', '/v1/strategies', { id, spec })).body.version, 1);
    const two = await m<StoredStrategy>('POST', '/v1/strategies', { id, spec: { ...spec, qty: 300 } });
    assert.deepEqual([two.status, two.body.version, two.body.versions.map((v) => v.version)], [200, 2, [1, 2]]);
    assert.equal((await m<StoredStrategy>('GET', `/v1/strategies?id=${id}&version=1`)).body.spec.qty, 200);
    const wrong = await m<{ detail?: string; error?: string }>('POST', '/v1/strategies', { spec: { ...spec, body: { kind: 'code', source: 'fetch("/")' } } });
    assert.equal(wrong.status, 400, 'code is not accepted');
    assert.equal((await m('GET', '/v1/strategies?id=../../config/risk')).status, 400);
    assert.ok(readFileSync(join(master.root, 'strategies', `${id}.json`), 'utf8').includes('My EMA 3'), 'in the person’s own cell');

    // Tested on the three stored days, at prices that were recorded; kept with the version.
    const tested = await m<StrategyResult>('POST', '/v1/strategies/test', { id, symbol: 'RGTI', cost: 0 });
    assert.equal(tested.status, 200, JSON.stringify(tested.body));
    assert.deepEqual([tested.body.all.days, tested.body.daily.map((d) => d.day), tested.body.after], [3, DAYS, null]);
    assert.ok(tested.body.all.trades >= 6);
    // At the recorded bid and ask (0.42.0): a cent apart on this tape, so a cent a share for a trade there and back.
    for (const t of tested.body.trades!) {
      const n = DAYS.indexOf(t.day);
      const ask = (hm: string) => +(12 + n / 10 + 0.2 * Math.sin((2 * Math.PI * ((etToEpoch(t.day, hm) - etToEpoch(t.day, '09:30')) / 1000)) / (330 + 40 * n))).toFixed(2);
      assert.equal(t.entry, t.side === 'long' ? ask(t.in) : +(ask(t.in) - 0.01).toFixed(2), `${t.day} ${t.in} ${t.side}`);
    }
    const { fills, noSpread, all } = tested.body;
    assert.ok(fills!.of === all.trades * 2 && fills!.quoted >= fills!.of - 3, 'all but what the day’s end closed');
    assert.ok(Math.abs(noSpread! - all.net - (fills!.quoted / 2) * 0.01 * 300) < 0.5, `${noSpread} ${all.net}`);
    // The quotes are read once: what was kept is used, until the day's files change.
    const kept0 = join(master.root, 'cache', 'opening-quotes', 'sip', DAYS[0]!, 'RGTI.json');
    const was = readFileSync(kept0, 'utf8');
    writeFileSync(kept0, was.replace(/"at":\[.*\]/, '"at":[]'));
    const fewer = await m<StrategyResult>('POST', '/v1/strategies/test', { id, symbol: 'RGTI' });
    assert.ok(fewer.body.fills!.quoted < fills!.quoted, 'from what was kept');
    writeFileSync(kept0, was.replace('quotes.jsonl ', 'quotes.jsonl 1'));
    assert.deepEqual((await m<StrategyResult>('POST', '/v1/strategies/test', { id, symbol: 'RGTI', cost: 0 })).body.fills, fills, 'made again when the files are others');
    const kept = (await m<StoredStrategy>('GET', `/v1/strategies?id=${id}`)).body.last!;
    assert.deepEqual([kept.all, kept.trades], [tested.body.all, undefined]);
    assert.equal((await m('POST', '/v1/strategies/test', { spec: { ...spec, qty: 0 } })).status, 400);
    assert.equal((await m('POST', '/v1/strategies/test', { spec, symbol: 'NVDA' })).status, 409, 'nothing stored for it');

    // A playbook (0.33.0): checked by line, kept with its drawing and with the rules it was made beside; found and tested.
    const text = 'setup turn, long\n  1 close below ema 9\n  2 close above ema 9, within 30 candles\n  exit if close below ema 9\n  expect close below ema 9 within 30 candles';
    const drawing = { symbol: 'RGTI', day: DAYS[0]!, from: 0, to: 60, marks: [{ id: 'a', kind: 'point', t1: 0, p1: 11, t2: 0, p2: 11, line: 'close below ema 9' }] };
    const play = { format: 1, name: 'Turn', description: '', qty: 100, body: { kind: 'playbook', text, sketch: drawing }, kept: { rules: spec.body } };
    const badLine = await m<{ detail?: string }>('POST', '/v1/strategies', { spec: { ...play, body: { kind: 'playbook', text: text.replace('ema 9,', 'emma 9,') } } });
    assert.equal(badLine.status, 400);
    assert.match(JSON.stringify(badLine.body), /line 3: .*is not a level/);
    const pb = (await m<StoredStrategy>('POST', '/v1/strategies', { spec: play })).body;
    assert.deepEqual([pb.spec.body, pb.spec.kept], [play.body, play.kept], 'nothing is lost');
    const seenDay = await m<{ days: string[]; day: string; bars: number[][] }>('GET', '/v1/strategies/day?symbol=RGTI');
    assert.deepEqual([seenDay.status, seenDay.body.days, seenDay.body.day, seenDay.body.bars[0]!.length], [200, DAYS, DAYS[2], 9]);
    const [, , , , , , bid, ask, hole] = seenDay.body.bars[5]!;
    const at5 = +(12.2 + 0.2 * Math.sin((2 * Math.PI * 300) / 410)).toFixed(2);
    assert.deepEqual([bid, ask, hole], [+(at5 - 0.01).toFixed(2), at5, 0], 'the quote that stood when 09:35 began');
    assert.equal((await m('GET', '/v1/strategies/day?symbol=RGTI&day=2026-01-05')).status, 404);
    assert.equal((await m('GET', '/v1/strategies/day?symbol=../x')).status, 400);
    const found = await m<PlaybookFindings>('POST', '/v1/strategies/find', { text, symbol: 'RGTI' });
    assert.equal(found.status, 200, JSON.stringify(found.body));
    assert.ok(found.body.days === 3 && found.body.setups[0]!.found > 0);
    assert.equal((await m('POST', '/v1/strategies/find', { text: 'setup a' })).status, 400);
    const ran = await m<StrategyResult>('POST', '/v1/strategies/test', { id: pb.id, symbol: 'RGTI', cost: 0 });
    assert.ok(ran.body.all.trades > 0, JSON.stringify(ran.body.all));
    assert.equal((await m('POST', '/v1/strategies/archive', { id: pb.id })).status, 200);

    // Trade Agent lists it first and trades it: the same decisions, at the same candles, as the test of that day.
    ta = platformAgent({ master: { base: master.base, token: mTok }, engine: { base: engine.base, token: eTok }, version: 'test', fetchDialog: { ask: async () => false, progress: () => undefined, done: () => undefined, fail: async () => undefined } });
    const list = await ta.agent.listStrategies();
    assert.deepEqual([list[0]!.id, list[0]!.own, list[0]!.version, list.length > 20], [id, true, '2', true]);
    const chosen = await ta.agent.setStrategy(id);
    assert.ok(chosen.ok, chosen.error ?? '');
    assert.deepEqual([chosen.state!.strategyId, chosen.state!.tradeControls.qty, chosen.state!.spec?.name, chosen.state!.last?.all.days], [`${id}@2`, 300, 'My EMA 3', 3], 'the quantity it was saved with');
    assert.match(chosen.state!.help, /Go long when close above EMA\(3\)/);
    await ta.agent.setTradeControls({ qty: 300, tolUsd: 0.05, warmupBars: 0, maxPositionShares: 500 });
    await until(async () => ((await caller(engine.base, eTok)<{ state: string }>('GET', '/v1/broker?profile=sim')).body.state === 'live' ? true : undefined), 'sim account live');
    const positions: number[] = [];
    ta.onAgentDecision((e) => positions.push(e.positionQty));
    const acted: { at: number; what: string; ok: boolean }[] = [];
    ta.onAgentDecision((e) => e.intents.forEach((i, k) => acted.push({ at: e.barTime + 60, what: `${i.action} ${i.side}`, ok: e.decisions[k]!.ok })));
    let rows: { status: string }[] = [];
    ta.onLedger((r) => (rows = r));
    assert.ok((await ta.replay.load({ symbol: 'RGTI', date: DAYS[2]! })).ok);
    await ta.replay.setSpeed(30);
    await ta.replay.play();
    await until(() => (rows.some((r) => r.status === 'closed') ? true : undefined), 'a round trip');
    await ta.replay.pause();
    const hm = (s: number) => new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(s * 1000));
    const day = tested.body.trades!.filter((t) => t.day === DAYS[2]).slice(0, 1).flatMap((t) => [`${t.in} enter ${t.side}`, `${t.out} flatten ${t.side}`]);
    assert.deepEqual(acted.slice(0, 2).map((a) => `${hm(a.at)} ${a.what}`), day);
    assert.ok(acted.slice(0, 2).every((a) => a.ok));
    // One entry at a time, and never more than was asked for: it used to pile up when the price moved away.
    assert.ok(positions.every((q) => Math.abs(q) <= 300), `positions ${[...new Set(positions)].join(', ')}`);
    // A trade by hand afterwards is the person's: no strategy on it.
    await ta.agent.setEnabled(false);
    await until(async () => ((await ta!.orders.placeLong({ symbol: 'RGTI', qty: 1, tol: 0.05, allowPartialFill: true })).ok ? true : undefined), 'an order by hand', 10_000);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    type Ev = { app: string; payload: { kind: string; qty?: number; clientOrderId?: string; strategy?: string } };
    const events = await until(async () => {
      const e = (await m<{ events: Ev[] }>('GET', `/v1/record?day=${today}&account=sim`)).body.events;
      return e.some((x) => x.payload.kind === 'sent' && x.payload.qty === 1) ? e : undefined;
    }, 'the record');
    const sent = events.filter((e) => e.payload.kind === 'sent');
    const byHand = new Set(sent.filter((e) => e.payload.qty === 1).map((e) => e.payload.clientOrderId));
    const agents = events.filter((e) => e.payload.clientOrderId && !byHand.has(e.payload.clientOrderId));
    assert.ok(agents.length >= 6 && agents.every((e) => e.payload.strategy === `${id}@2`), 'the order and its fills name the strategy and the version');
    assert.ok(events.filter((e) => byHand.has(e.payload.clientOrderId)).every((e) => e.payload.strategy === undefined));

    // Archived: off the list, but the version the record names can still be read.
    await m('POST', '/v1/strategies/archive', { id });
    assert.deepEqual((await m<{ strategies: unknown[] }>('GET', '/v1/strategies')).body.strategies, []);
    assert.equal((await m<StoredStrategy>('GET', `/v1/strategies?id=${id}&version=2`)).body.spec.qty, 300);
  } finally {
    ta?.close();
    await engine.stop();
    await master.stop();
  }
});

test('an entry left behind by the price is canceled at the next candle, never piled up; getting out is never refused', async () => {
  const { platformAgent } = await import('../apps/agent/src/platform/agentDesk.ts');
  const { RiskEngine } = await import('../apps/agent/packages/risk-engine/src/index.ts');
  const mandate = { instruments: [], maxPositionShares: 300, maxOrderQty: 300, maxDailyLossUsd: 0 };
  const gate = (action: 'enter' | 'flatten') => new RiskEngine(mandate).evaluate({ intent: { symbol: 'X', side: 'long', action, qty: 900, type: 'market', reason: '' }, mandate, positionQty: 900, maxPositionShares: 300, quoteAgeMs: 1e9, stalenessMs: 1, ordersThisMinute: 99, maxOrdersPerMin: 30 }).ok;
  assert.deepEqual([gate('enter'), gate('flatten')], [false, true]);

  const home = tempHome();
  // Up five cents a second for nine minutes, still for two, then down again: the touch is gone before an order reaches it.
  writeTapes(home, (x) => (x < 540 ? 10 + x * 0.05 : x < 660 ? 37 : Math.max(5, 37 - (x - 660) * 0.02)));
  const master = await spawnService('master', 'test', home);
  const engine = await spawnService('order-engine', 'test', home, { TP_PROFILE_POLL_MS: '150', TP_RECONCILE_FAST_MS: '150', TP_RECONCILE_SLOW_MS: '300' });
  const mTok = tokenFor(master.root, 'test', 'master');
  const eTok = tokenFor(engine.root, 'test', 'order-engine');
  const ta = platformAgent({ master: { base: master.base, token: mTok }, engine: { base: engine.base, token: eTok }, version: 'test', fetchDialog: { ask: async () => false, progress: () => undefined, done: () => undefined, fail: async () => undefined } });
  try {
    await until(async () => ((await caller(engine.base, eTok)<{ state: string }>('GET', '/v1/broker?profile=sim')).body.state === 'live' ? true : undefined), 'sim account live');
    await ta.agent.setStrategy('price-ema-3');
    // No Tol: the limit is the touch itself, and on a rising price it is left behind.
    await ta.agent.setTradeControls({ qty: 300, tolUsd: 0, warmupBars: 0, maxPositionShares: 500 });
    const positions: number[] = [];
    let entries = 0;
    let canceled = 0;
    ta.onAgentDecision((e) => {
      positions.push(e.positionQty);
      entries += e.intents.filter((i, k) => i.action === 'enter' && e.decisions[k]!.ok).length;
    });
    ta.onNotify((n) => /^Entry not filled/.test(n.message) && canceled++);
    let rows: { status: string }[] = [];
    ta.onLedger((r) => (rows = r));
    assert.ok((await ta.replay.load({ symbol: 'RGTI', date: DAYS[2]! })).ok);
    await ta.replay.setSpeed(30);
    await ta.replay.play();
    await until(() => (rows.some((r) => r.status === 'closed') ? true : undefined), 'in and out again');
    assert.ok(canceled >= 1 && entries > canceled, `${entries} entries, ${canceled} canceled`);
    assert.ok(positions.every((q) => q === 0 || q === 300), `positions ${[...new Set(positions)].join(', ')}`);
  } finally {
    ta.close();
    await engine.stop();
    await master.stop();
  }
});

class Browser {
  cookie = '';
  constructor(readonly base: string) {}
  async call<T = Record<string, unknown>>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
    const r = await fetch(this.base + path, { method, headers: { ...(method !== 'GET' ? { 'x-tpc': '1' } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(this.cookie ? { cookie: this.cookie } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const set = r.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0]!;
    return { status: r.status, body: (await r.json().catch(() => ({}))) as T };
  }
}

test('sharing: the rules with the platform’s own numbers; next versions; copies; and the coach’s drafts, checked', async () => {
  const good = JSON.stringify({ name: 'EMA turn', qty: 100, body: { kind: 'rules', rules: { indicators: [{ id: 'e', type: 'ema', period: 9 }], long: [[{ a: { k: 'price', field: 'close' }, op: 'crossesAbove', b: { k: 'ind', id: 'e' } }]], short: [], exitLong: [[{ a: { k: 'price', field: 'close' }, op: 'crossesBelow', b: { k: 'ind', id: 'e' } }]], exitShort: [], onOpposite: 'ignore' } } });
  const bad = good.replace('"id":"e","type"', '"id":"ema","type"');
  const block = (j: string) => `Here it is.\n\n\`\`\`strategy\n${j}\n\`\`\`\n\nIt is untested.`;
  let say: string[] = [];
  /** The provider refuses, quoting part of the key, as one of them does. */
  let refuse = 0;
  const seen: { messages: { role: string; content: string }[]; system: { text: string }[] }[] = [];
  const ai = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      if (req.method === 'GET') return res.end(JSON.stringify({ data: [{ id: 'claude-sonnet-5-5' }] }));
      seen.push(JSON.parse(raw));
      if (refuse) {
        res.statusCode = refuse;
        return res.end(JSON.stringify({ error: { message: 'Something broke. Incorrect API key provided: sk-ant-abcd1234****wxyz.' } }));
      }
      res.setHeader('content-type', 'text/event-stream');
      res.end(`data: ${JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: say.shift() ?? 'ok' } })}\n\ndata: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } })}\n\n`);
    });
  });
  await new Promise<void>((r) => ai.listen(0, '127.0.0.1', r));
  const home = tempHome();
  writeTapes(home);
  const svc = await spawnService('community', 'test', home, { TP_AI_BASE_URL: `http://127.0.0.1:${(ai.address() as AddressInfo).port}` });
  try {
    const admin = caller(svc.base, tokenFor(svc.root, 'test', 'community'));
    const base = (await admin<{ lan: { local: string } }>('GET', '/v1/community')).body.lan.local;
    const owner = new Browser(base);
    await owner.call('POST', '/api/setup', { code: (await admin<{ code: string }>('POST', '/v1/community/setup', {})).body.code, name: 'jcrist', passcode: 'secret-123' });
    const join1 = async (name: string) => {
      const b = new Browser(base);
      await b.call('POST', '/api/join', { code: (await owner.call<{ invite: { code: string } }>('POST', '/api/invites', {})).body.invite.code, name, passcode: `${name}-pass-1` });
      return b;
    };
    const [anna, ben] = [await join1('Anna'), await join1('Ben')];

    type S = { id: string; memberId: string; copies: number; versions: { version: number }[]; latest: { version: number; spec: StrategySpec; result?: StrategyResult } };
    const spec: StrategySpec = { ...copyOf('price-ema-3', {}, 100)!, name: 'Anna’s EMA' };
    const mine = 'my-0123456789';
    assert.equal((await anna.call('POST', '/api/strategies', { sourceId: mine, version: 1, spec: { ...spec, qty: -5 } })).status, 400);
    // Numbers sent along are ignored: the platform measures.
    const shared = await anna.call<{ strategy: S }>('POST', '/api/strategies', { sourceId: mine, version: 1, spec, note: 'quick', result: { all: { net: 1e9 } } });
    assert.equal(shared.status, 201);
    const r = shared.body.strategy.latest.result!;
    assert.deepEqual([r.symbol, r.all.days, r.cost, r.after], ['RGTI', 3, 0.005, null]);
    assert.ok(Math.abs(r.all.net) < 1e4 && r.all.trades > 5 && r.examples.length === 3);
    assert.equal((await anna.call('POST', '/api/strategies', { sourceId: mine, version: 1, spec })).status, 409, 'that version is shared already');
    const v2 = await anna.call<{ strategy: S }>('POST', '/api/strategies', { sourceId: mine, version: 2, spec: { ...spec, qty: 200 } });
    assert.deepEqual([v2.status, v2.body.strategy.id, v2.body.strategy.versions.map((v) => v.version)], [200, shared.body.strategy.id, [1, 2]]);
    const id = v2.body.strategy.id;
    // Ben sees it, copies it (once is once), and cannot take it back; Anna and the owner can.
    assert.deepEqual((await ben.call<{ strategies: S[] }>('GET', '/api/strategies')).body.strategies.map((s) => [s.id, s.latest.version, s.latest.spec.qty]), [[id, 2, 200]]);
    await ben.call('POST', `/api/strategies/${id}/copied`, {});
    assert.equal((await ben.call<{ strategy: S }>('POST', `/api/strategies/${id}/copied`, {})).body.strategy.copies, 1);
    assert.equal((await anna.call<{ strategy: S }>('POST', `/api/strategies/${id}/copied`, {})).body.strategy.copies, 1, 'her own does not count');
    assert.equal((await ben.call('DELETE', `/api/strategies/${id}`)).status, 403);
    assert.equal((await ben.call<{ strategy: S }>('POST', `/api/strategies/${id}/measure`, {})).body.strategy.latest.result!.all.trades, v2.body.strategy.latest.result!.all.trades, 'measured again: the same days, the same numbers');
    assert.equal((await anna.call('DELETE', `/api/strategies/${id}`)).status, 200);
    assert.deepEqual((await ben.call<{ strategies: S[] }>('GET', '/api/strategies')).body.strategies, []);

    // The coach drafts one: wrong at first; the platform sends it back with what is wrong; the person sees the good one.
    await owner.call('PUT', '/api/coach/keys/anthropic', { key: 'sk-test-key-1' });
    const chat = (await owner.call<{ thread: { id: string } }>('POST', '/api/coach/threads', {})).body.thread.id;
    const ask = async (text: string, screen = 'Trade Agent: RGTI') => (await owner.call<{ reply: { text: string } }>('POST', `/api/coach/threads/${chat}/messages`, { text, from: 'agent', screen })).body.reply.text;
    say = [block(bad), block(good)];
    const answer = await ask('Build me an EMA strategy');
    assert.equal(seen.length, 2);
    assert.match(seen[1]!.messages.at(-1)!.content, /does not check out: [^]*there is no indicator called "e"/);
    assert.match(seen[0]!.system[0]!.text, /In the strategy editor[^]*goes straight into the editor[^]*Never promise a better result/);
    assert.match(seen[0]!.system[0]!.text, /Playbooks: the same strategies as text[^]*bounce at middle from above by 0\.3 atr[^]*touch upper band for 4 candles in a row[^]*suggest a line as an "only if" only when it scores above what luck alone reaches/);
    assert.match(seen[0]!.system[0]!.text, /Drafting strategies for Trade Agent[^]*never trades a real account/);
    const draft = checkDraft(answer);
    assert.ok('draft' in draft && draft.draft!.spec.name === 'EMA turn' && draft.draft!.spec.format === 1);
    assert.match(answer, /^Here it is\.[^]*It is untested\.$/);
    // Steps to remember are drafted as any rule is; a wrong one is named.
    const steps = (id: string) => checkDraft(block(JSON.stringify({ name: 'Dip', body: { kind: 'rules', rules: { indicators: [], steps: [{ id: 'dip', on: [[{ a: { k: 'price', field: 'close' }, op: '<', b: { k: 'num', value: 9 } }]], off: [], lasts: 5 }], long: [[{ k: 'step', id, is: true, before: true }, { k: 'last', side: 'long', is: false }]], short: [], exitLong: [], exitShort: [], onOpposite: 'ignore', flatAt: '15:55' } } })));
    assert.ok('draft' in steps('dip'));
    assert.match((steps('dips') as { error: string }).error, /there is no step called "dips"/);
    // A playbook is written as text with its name above it, and goes on as any draft does; a wrong line is named.
    const book = (l: string) => checkDraft(`Here.\n\n\`\`\`playbook\nname: Dip\ndescription: Buys a dip\nqty: 1,000\n---\nsetup dip, long\n  1 ${l}\n  stop 0.10\n\`\`\`\nTry it.`);
    const drafted = book('touch lower band') as { text: string; draft: { spec: StrategySpec } };
    assert.deepEqual([drafted.draft.spec.name, drafted.draft.spec.qty, drafted.draft.spec.body], ['Dip', 1000, { kind: 'playbook', text: 'setup dip, long\n  1 touch lower band\n  stop 0.10' }]);
    assert.match(drafted.text, /^Here\.\n\n```strategy\n\{.*\}\n```\nTry it\.$/s);
    assert.match((book('touch the moon') as { error: string }).error, /line 2: "the moon" is not a level/);
    // Never right: said, and no block is shown.
    say = [block(bad), block(bad), block(bad)];
    const none = await ask('Another');
    assert.ok(!none.includes('```') && /does not check out/.test(none));
    say = [block(`{"for":"${mine}",${good.slice(1)}`)];
    const change = checkDraft(await ask('Change mine'));
    assert.equal('draft' in change ? change.draft!.for : '', mine, 'a change says which one it is for');

    // Working in the editor (0.36.0): it asks to see something, the person's page answers, and it goes on.
    type T = { status: number; body: { thread: { messages: { role: string; text: string; auto?: boolean; seen?: string[] }[] }; error?: string } };
    const fence = (kind: string, x: unknown) => `\`\`\`${kind}\n${typeof x === 'string' ? x : JSON.stringify(x)}\n\`\`\``;
    const page = (text: string) => owner.call('POST', `/api/coach/threads/${chat}/messages`, { text, auto: true, seen: ['days'], from: 'agent', screen: 'Strategy editor in Trade Agent' }) as unknown as Promise<T>;
    assert.equal((await page('nobody asked')).status, 409, 'only as an answer to it');
    const month = async () => (await owner.call<{ owner: { month: { questions: number } } }>('GET', '/api/members/ai')).body.owner.month.questions;
    const asked = await month();
    say = [`Let me see.\n\n${fence('look', [{ see: 'days' }])}`];
    assert.ok(!/You can look for yourself/.test(seen.at(-1)!.system[0]!.text), 'told only where it can');
    assert.match(await ask('How do my days look?', 'Strategy editor in Trade Agent: "x"'), /```look/);
    assert.match(seen.at(-1)!.system[0]!.text, /You can look for yourself[^]*"see":"compare"[^]*look first[^]*finds one that looks good by luck[^]*```wall/);
    say = [`Two days.\n\n${fence('wall', { wanted: 'the order book', missing: 'depth of book', build: 'record level 2' })}`];
    const long = `The stored days: ${'x'.repeat(4000)} END`;
    const went = await page(long);
    assert.deepEqual([went.status, went.body.thread.messages.at(-2)!.auto, went.body.thread.messages.at(-2)!.seen], [200, true, ['days']]);
    assert.match(seen.at(-1)!.messages.at(-1)!.content, /^\[From the platform, not the person: what you asked to see\]\nThe stored days: x+ END$/);
    assert.equal(await month(), asked + 1, 'what it looks up for an answer is not another question');
    await ask('And now?');
    assert.ok(seen.at(-1)!.messages.some((m) => /cut short: ask again/.test(m.content)) && !JSON.stringify(seen.at(-1)!.messages).includes('x END'), 'what was looked up for an earlier question is not sent whole again');
    // A block that cannot be read goes back like a wrong rule does.
    const n = seen.length;
    say = [fence('look', '[{"see":"days"'), `Better.\n${fence('look', [{ see: 'days' }])}`];
    assert.match(await ask('Look again'), /^Better/);
    assert.match(seen[n + 1]!.messages.at(-1)!.content, /the look block is not JSON/);
    // What failed is kept with the chat, to be downloaded: the drafts as they came, the refusal, and what is missing. Never a key.
    refuse = 500;
    const failed = (await owner.call('POST', `/api/coach/threads/${chat}/messages`, { text: 'Will this fail?', from: 'agent' })) as unknown as { status: number; body: unknown };
    refuse = 0;
    assert.equal(failed.status, 502);
    assert.ok(/Something broke/.test(JSON.stringify(failed.body)) && !/sk-ant/.test(JSON.stringify(failed.body)));
    const { report } = (await owner.call<{ report: string }>('GET', `/api/coach/threads/${chat}/report`)).body;
    assert.match(report, /^# Coach report: Build me an EMA strategy\n+Platform \d+\.\d+\.\d+ · anthropic, claude-sonnet-5-5/);
    assert.match(report, /## Walls\n[^]*record level 2[^]*## What failed\n[^]*did not check out three times: [^]*Another[^]*try 1, wrong because[^]*"id":"ema"[^]*Something broke[^]*Will this fail\?[^]*## The chat/);
    assert.ok(!/sk-ant|abcd1234|sk-test/.test(report), 'no key in it');
    assert.match(noKeys('Bearer abcdef123456 and sk-proj-a1b2c3d4 and a task-list'), /^Bearer \[key\] and \[key\] and a task-list$/);
    assert.equal((await anna.call('GET', `/api/coach/threads/${chat}/report`)).status, 404, 'nobody else can have it');
  } finally {
    await svc.stop();
    ai.close();
  }
});
