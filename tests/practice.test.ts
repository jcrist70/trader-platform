/**
 * Practice (0.18.1, reworked in 0.18.2; ADR-0026):
 * - made-up days and recorded days copied from the store (no price filled in);
 * - on your own time: each person's clock, forward only, at their own speed;
 * - everyone at once: one clock run by whoever opened it;
 * - Long/Short/Flatten at the touch, the 15-minute rule with "trade anyway" counted, the trade limit, the score;
 * - results hidden until you finish, secret recorded days, trade cards from your own trades, milestones.
 */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { STEP_S, candles, madeUpDay, randomWindow, recordedSteps } from '../services/community/src/days.ts';
import { COOL_OFF_MIN, SHARES, scoreOf } from '../services/community/src/practice.ts';
import { spawnService, tempHome, tokenFor } from './helpers.ts';

const DAY = '2026-12-09';
const at = (hms: string, plusMs = 0) => new Date(Date.parse(`${DAY}T${hms}-05:00`) + plusMs).toISOString();

/**
 * RGTI 09:29–09:45 ET: a trade every 3 s from 09:29:50 except 09:31:00–09:31:30, a price that rises a cent every
 * 30 s; quotes a cent wide every 2 s from 09:30:12 (none before).
 */
function writeStore(home: string): void {
  const dir = join(home, 'store', 'tapes', 'sip', DAY, 'RGTI');
  mkdirSync(dir, { recursive: true });
  const q: string[] = [];
  const t: string[] = [];
  for (let s = -10; s < 900; s += 3) {
    if (s >= 60 && s < 90) continue;
    const px = +(12 + Math.floor(Math.max(0, s) / 30) / 100).toFixed(2);
    const ts = at('09:30:00', s * 1000);
    t.push(JSON.stringify({ rx: ts, type: 'trade', symbol: 'RGTI', price: px, size: 100, ts, exchange: 'V' }));
  }
  for (let s = 12; s < 900; s += 2) {
    const px = +(12 + Math.floor(s / 30) / 100).toFixed(2);
    const ts = at('09:30:00', s * 1000);
    q.push(JSON.stringify({ rx: ts, type: 'quote', symbol: 'RGTI', bid: px, bidSize: 1, ask: +(px + 0.01).toFixed(2), askSize: 1, ts }));
  }
  writeFileSync(join(dir, 'trades.jsonl'), t.join('\n') + '\n');
  writeFileSync(join(dir, 'quotes.jsonl'), q.join('\n') + '\n');
}

class Browser {
  cookie = '';
  constructor(readonly base: string) {}
  async call<T = Record<string, unknown>>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
    const r = await fetch(this.base + path, {
      method,
      headers: { ...(method !== 'GET' ? { 'x-tpc': '1' } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(this.cookie ? { cookie: this.cookie } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const set = r.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0]!;
    const text = await r.text();
    return { status: r.status, body: (text ? JSON.parse(text) : {}) as T };
  }
}

type Step = { s: number; p: number | null; bid: number | null; ask: number | null };
type Fill = { sec: number; side: string; price: number; qty: number; kind: string; n: number };
type Row = { name: string; status: string; score?: number; resultPct?: number; trades?: number; kept?: number; rank: number | null; fills?: Fill[]; tradeList?: { openedSec: number; closedSec: number }[] };
type View = {
  session: { id: string; state: string; label: string; symbol: string; seconds: number; secret: boolean; pace: string };
  sec: number;
  steps: Step[];
  quote: { bid: number; ask: number } | null;
  board: { revealed: boolean; rows: Row[] };
  me: { state: string; fills: Fill[]; pos: { side: string; entry: number } | null; trades: { resultPct: number; brokeRule: boolean; exit: number }[]; broken: number; coolOffLeft: number } | null;
};

const MAX_ENTRIES = 5;

test('practice: made-up and recorded days', async () => {
  const a = madeUpDay(12345, 60);
  assert.deepEqual(a, madeUpDay(12345, 60), 'the same seed gives the same day');
  assert.equal(a.length, (60 * 60) / STEP_S);
  for (const st of a) assert.ok(st.ask! > st.bid! && st.ask! - st.bid! <= 0.02 + 1e-9);
  const c = candles(a);
  assert.equal(c.length, 60);
  for (const b of c) assert.ok(b.h >= Math.max(b.o, b.c) && b.l <= Math.min(b.o, b.c));
  assert.equal(scoreOf(0, 0, 0), 70);
  assert.equal(scoreOf(1, 2, 1), 62);

  const home = tempHome();
  writeStore(home);
  const r = await recordedSteps('sip', DAY, 'RGTI', '09:30', '09:40', join(home, 'store'));
  assert.equal(r.steps.length, 120);
  assert.equal(r.trades, 190, 'only trades inside the window (the 09:29:50 ones stay out)');
  assert.deepEqual([r.steps[0]!.bid, r.steps[1]!.bid, r.steps[2]!.bid], [null, null, 12], 'nothing to trade at before the first quote');
  const gap = r.steps.filter((st) => st.s > 60 && st.s <= 90);
  assert.ok(gap.length === 6 && gap.every((st) => st.p === null), 'no trade, no price: nothing is filled in');
  assert.ok(gap.every((st) => st.bid !== null), 'the quote carries through');
  assert.equal(r.steps.at(-1)!.p, 12.19);
  // Lee–Ready: every trade here prints at the bid, below the mid, so it is a sell; none before the first quote.
  const late = r.steps.filter((st) => st.s > 15);
  assert.ok(late.every((st) => st.bv === 0 && st.sv === st.v));
  assert.equal(r.steps[0]!.bv! + r.steps[0]!.sv!, 0, 'no quote yet: not classified');
  const m = madeUpDay(7, 30);
  assert.ok(m.every((st) => st.bv! + st.sv! === st.v), 'a made-up day splits its own volume');
  await assert.rejects(recordedSteps('sip', DAY, 'RGTI', '09:30', '09:32', join(home, 'store')), /5 minutes/);
  await assert.rejects(recordedSteps('sip', DAY, 'RGTI', '11:00', '11:30', join(home, 'store')), /no trades stored/);
  await assert.rejects(recordedSteps('sip', DAY, 'NOPE', '09:30', '09:40', join(home, 'store')), /nothing stored/);
  await assert.rejects(recordedSteps('sip', '../x', 'RGTI', '09:30', '09:40', join(home, 'store')), /not valid/);

  // A random window: within what was fixed, with real trading in it.
  const w = await randomWindow({ minutes: 10 }, join(home, 'store'), () => 0);
  assert.deepEqual([w.symbol, w.day, w.from, w.to, w.steps.length], ['RGTI', DAY, '09:30', '09:40', 120]);
  assert.deepEqual(w.steps, r.steps, 'the same copy as picking it by hand');
  await assert.rejects(randomWindow({ minutes: 10, from: '11:00' }, join(home, 'store')), /no window with enough trading/);
  await assert.rejects(randomWindow({ minutes: 10, symbol: 'NOPE' }, join(home, 'store')), /nothing stored for NOPE/);
});

test('practice: on your own time, everyone at once, recorded days', async () => {
  const home = tempHome();
  writeStore(home);
  const svc = await spawnService('community', 'test', home, { TP_PRACTICE_CLOCK: 'manual' });
  try {
    const token = tokenFor(svc.root, 'test', 'community');
    const admin = (path: string, body?: unknown) =>
      fetch(svc.base + path, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }).then(async (r) => (await r.json()) as Record<string, unknown>);
    const base = ((await admin('/v1/community')) as { lan: { local: string } }).lan.local;
    const tick = (id: string, n = 1) => admin('/v1/community/practice/tick', { id, n });

    const owner = new Browser(base);
    const { code } = (await admin('/v1/community/setup', {})) as { code: string };
    assert.equal((await owner.call('POST', '/api/setup', { code, name: 'jcrist', passcode: 'secret-123' })).status, 200);
    const inv = (await owner.call<{ invite: { code: string } }>('POST', '/api/invites', {})).body.invite.code;
    const anna = new Browser(base);
    assert.equal((await anna.call('POST', '/api/join', { code: inv, name: 'Anna', passcode: 'anna-pass' })).status, 200);

    // ---- on your own time, a made-up day
    const made = await owner.call<View>('POST', '/api/practice', { kind: 'practice', minutes: 30 });
    assert.equal(made.status, 201);
    assert.equal(made.body.session.pace, 'own', 'own time is the default');
    const id = made.body.session.id;
    const note = (await anna.call<{ messages: { celebrate?: { title: string } }[] }>('GET', '/api/rooms/practice/messages')).body.messages.at(-1);
    assert.match(note?.celebrate?.title ?? '', /play it when you have time/);
    assert.equal((await anna.call<View>('GET', `/api/practice/${id}`)).body.steps.length, 0, 'nothing shown before you join and play');
    assert.equal((await anna.call('POST', `/api/practice/${id}/join`)).status, 200);
    assert.equal((await anna.call('POST', `/api/practice/${id}/order`, { action: 'long' })).status, 409, 'press Play first');
    const p1 = await anna.call<{ sec: number; steps: Step[]; quote: { ask: number } }>('POST', `/api/practice/${id}/play`, { to: 300 });
    assert.deepEqual([p1.body.sec, p1.body.steps.length], [300, 60]);
    const back = await anna.call<{ sec: number; steps: Step[] }>('POST', `/api/practice/${id}/play`, { to: 100 });
    assert.deepEqual([back.body.sec, back.body.steps.length], [300, 0], 'a clock never goes back');
    assert.equal((await owner.call<View>('GET', `/api/practice/${id}`)).body.sec, 0, 'each person has their own clock');
    const o1 = await anna.call<View>('POST', `/api/practice/${id}/order`, { action: 'long' });
    assert.equal(o1.body.me!.pos!.entry, p1.body.steps.at(-1)!.ask, 'long at the ask where her clock stands');
    const loss = await anna.call<View>('POST', `/api/practice/${id}/order`, { action: 'flatten' });
    assert.ok(loss.body.me!.trades[0]!.resultPct < 0, 'in and out at once pays the spread');
    const refused = await anna.call<{ rule: string; minutesLeft: number }>('POST', `/api/practice/${id}/order`, { action: 'short' });
    assert.deepEqual([refused.status, refused.body.rule, refused.body.minutesLeft], [409, 'cool-off', COOL_OFF_MIN]);
    await anna.call('POST', `/api/practice/${id}/play`, { to: 300 + COOL_OFF_MIN * 60 });
    assert.equal((await anna.call('POST', `/api/practice/${id}/order`, { action: 'short' })).status, 200, 'after 15 minutes of day time');

    // Results stay hidden from anyone who has not finished.
    let ob = (await owner.call<View>('GET', `/api/practice/${id}`)).body.board;
    assert.equal(ob.revealed, false);
    const annaRow = ob.rows.find((r) => r.name === 'Anna')!;
    assert.deepEqual([annaRow.status, annaRow.score, annaRow.fills], ['playing', undefined, undefined], 'no numbers and no entries before you finish');

    const end = await anna.call<View>('POST', `/api/practice/${id}/play`, { to: 99_999 });
    assert.equal(end.body.me!.state, 'done', 'the end of the day finishes the run');
    assert.equal(end.body.me!.pos, null, 'and closes what is open');
    assert.equal(end.body.board.revealed, true);
    assert.equal(end.body.steps.length, (30 * 60) / STEP_S, 'once finished, the whole day to look over');
    assert.deepEqual(end.body.me!.fills.map((f) => [f.kind, f.side, f.n]), [['entry', 'buy', 0], ['exit', 'sell', 0], ['entry', 'sell', 1], ['exit', 'buy', 1]], 'every entry and exit, in order');
    assert.equal(end.body.me!.fills[0]!.sec, 300);
    assert.equal(end.body.me!.fills[0]!.price, o1.body.me!.pos!.entry);
    assert.equal(end.body.me!.fills.at(-1)!.sec, 1800, 'the close at the end of the day');
    assert.equal((await anna.call('POST', `/api/practice/${id}/play`, { to: 99_999 })).status, 409);
    await owner.call('POST', `/api/practice/${id}/play`, { to: 600 });
    const fin = await owner.call<View>('POST', `/api/practice/${id}/finish`);
    assert.equal(fin.body.me!.state, 'done', 'End my run');
    ob = fin.body.board;
    assert.equal(ob.revealed, true);
    const row = ob.rows.find((r) => r.name === 'Anna')!;
    assert.equal(row.fills!.length, 4, 'after finishing, the others\u2019 entries and exits to compare');
    assert.deepEqual(row.tradeList!.map((t) => [t.openedSec, t.closedSec]), [[300, 300], [300 + COOL_OFF_MIN * 60, 1800]]);
    assert.equal(row.score, scoreOf(row.resultPct!, 2, 2));
    const shared = await anna.call<{ post: { kind: string; text: string } }>('POST', `/api/practice/${id}/post-result`, { text: 'Waited after the loss.' });
    assert.equal(shared.body.post.kind, 'result');
    assert.match(shared.body.post.text, /1\. Long 1,000: 9:35 @ [\d.]+ → 9:35 @ [\d.]+, −[\d.]+% \(−\$\d+\), rules kept\n2\. Short 1,000: 9:50/, 'every trade in the one post');
    assert.match(shared.body.post.text, /Waited after the loss\.$/);
    assert.equal((await anna.call('POST', `/api/practice/${id}/post-result`)).status, 409, 'once per session');
    assert.equal((await anna.call<View & { me: { shared: boolean } }>('GET', `/api/practice/${id}`)).body.me.shared, true);
    const line = (await owner.call<{ messages: { text: string }[] }>('GET', '/api/rooms/practice/messages')).body.messages.at(-1);
    assert.match(line?.text ?? '', /^Shared my session/, 'a line in #practice points to it');
    const steps = (await anna.call<{ startHere: { id: string; done: boolean }[] }>('GET', '/api/me')).body.startHere;
    assert.equal(steps.find((s) => s.id === 'practice')!.done, true, 'a finished run counts');

    // ---- tools: everyone's own (0.20.0), by the gateway's paths on this address; no tokens, no ports
    const tools = (await anna.call<{ running: boolean; tools: { id: string; label: string; available: boolean; soon?: boolean; url: string | null }[] }>('GET', '/api/tools')).body;
    assert.deepEqual(tools.tools.map((t) => [t.id, t.url]), [['trader', '/trader'], ['tutor', '/tutor'], ['stat', '/stat#page=data'], ['trendstat', '/stat#page=studies'], ['agent', '/agent']], 'a member: no desk (0.24.8); Trade Agent open (0.25.0)');
    const agent = tools.tools.find((t) => t.id === 'agent')!;
    assert.deepEqual([agent.label, agent.available, agent.soon], ['Trade Agent', true, false], 'Trade Agent is a link since its first slice (0.25.0)');
    const ownerTools = (await owner.call<{ tools: { id: string; label: string; url: string | null }[] }>('GET', '/api/tools')).body.tools;
    assert.deepEqual(ownerTools.map((t) => t.label), ['Live Trader', 'Tutor', 'Trade Stats', 'Trend Stats', 'Trade Agent', 'Desk'], 'the owner has the desk too');

    // ---- recorded days: the owner copies one in; members only choose it
    assert.equal((await anna.call('GET', '/api/days/store')).status, 403, 'only the owner browses the store');
    const stored = (await owner.call<{ days: { feed: string; day: string; symbols: string[] }[] }>('GET', '/api/days/store')).body.days;
    assert.deepEqual(stored, [{ feed: 'sip', day: DAY, symbols: ['RGTI'] }]);
    const prev = await owner.call<{ bars: unknown[] }>('GET', `/api/days/store/bars?feed=sip&day=${DAY}&symbol=RGTI`);
    assert.ok(prev.body.bars.length >= 15);
    assert.equal((await anna.call('POST', '/api/days', { feed: 'sip', day: DAY, symbol: 'RGTI', from: '09:30', to: '09:40' })).status, 403);
    assert.equal((await owner.call('POST', '/api/days', { feed: 'sip', day: DAY, symbol: 'RGTI', from: '09:30', to: '09:31' })).status, 400);
    const added = await owner.call<{ day: { id: string; label: string; steps: number } }>('POST', '/api/days', { feed: 'sip', day: DAY, symbol: 'RGTI', from: '09:30', to: '09:40' });
    assert.equal(added.status, 201);
    assert.equal(added.body.day.label, 'RGTI · Dec 9, 2026 · 09:30–09:40 ET · recorded (SIP)');
    const listed = (await anna.call<{ days: { id: string }[] }>('GET', '/api/days')).body.days;
    assert.deepEqual(listed.map((d) => d.id), [added.body.day.id]);

    const comp = await anna.call<View>('POST', '/api/practice', { kind: 'competition', dayId: added.body.day.id, openDays: 1 });
    const cid = comp.body.session.id;
    assert.equal(comp.body.session.secret, true, 'a recorded competition is secret by default');
    assert.deepEqual([comp.body.session.symbol, comp.body.session.seconds], ['?', 600]);
    const cp = await anna.call<{ steps: Step[] }>('POST', `/api/practice/${cid}/play`, { to: 10 });
    assert.equal(cp.body.steps.length, 2);
    assert.equal((await anna.call('POST', `/api/practice/${cid}/order`, { action: 'long' })).status, 409, 'no quote yet at 09:30:10');
    const cp2 = await anna.call<{ steps: Step[]; quote: { bid: number; ask: number } }>('POST', `/api/practice/${cid}/play`, { to: 30 });
    assert.deepEqual(cp2.body.quote, { bid: 12, ask: 12.01 }, 'the recorded quote, exactly');
    await anna.call('POST', `/api/practice/${cid}/order`, { action: 'long' });
    await anna.call('POST', `/api/practice/${cid}/play`, { to: 300 });
    const sold = await anna.call<View>('POST', `/api/practice/${cid}/order`, { action: 'flatten' });
    assert.deepEqual([sold.body.me!.trades[0]!.exit, sold.body.me!.trades[0]!.resultPct], [12.09, 0.6661], 'bought at 12.01, sold at the 09:34:58 bid');
    assert.equal((await anna.call('POST', '/api/rooms/practice/messages', { card: { sessionId: cid, n: 0 } })).status, 409, 'no cards from a secret day before you finish');
    const cdone = await anna.call<View>('POST', `/api/practice/${cid}/finish`);
    assert.equal(cdone.body.session.symbol, 'RGTI', 'revealed once you finish');
    assert.match(cdone.body.session.label, /Dec 9, 2026/);
    assert.equal((await owner.call<View>('GET', `/api/practice/${cid}`)).body.session.symbol, '?', 'still secret for the owner, who has not played');
    assert.equal((await anna.call('POST', '/api/rooms/practice/messages', { card: { sessionId: cid, n: 0 } })).status, 201);
    assert.equal((await owner.call('DELETE', `/api/days/${added.body.day.id}`)).status, 409, 'an open session uses the day');

    // Random picks: the owner from the store (kept secret, even from the owner), anyone from the added days.
    const rnd = await owner.call<View & { session: { random: unknown; seconds: number } }>('POST', '/api/practice', { kind: 'competition', random: { symbol: 'RGTI', from: '09:35', minutes: 15 } });
    assert.equal(rnd.status, 201);
    assert.deepEqual([rnd.body.session.secret, rnd.body.session.symbol, rnd.body.session.seconds], [true, '?', 900], 'secret for whoever opened it too');
    assert.deepEqual(rnd.body.session.random, { symbol: 'RGTI', from: '09:35', minutes: 15 }, 'kept, to pick the same way again');
    assert.deepEqual((await anna.call<{ days: { id: string }[] }>('GET', '/api/days')).body.days.map((d) => d.id), [added.body.day.id], 'a random pick is not listed among the added days');
    assert.equal((await anna.call('POST', '/api/practice', { kind: 'competition', random: { minutes: 15 } })).status, 403, 'only the owner picks from the store');
    const fromAdded = await anna.call<View & { session: { random: unknown } }>('POST', '/api/practice', { kind: 'practice', random: 'added' });
    assert.deepEqual([fromAdded.status, fromAdded.body.session.random, fromAdded.body.session.seconds], [201, 'added', 600]);

    // ---- everyone at once
    const tog = (await owner.call<View>('POST', '/api/practice', { kind: 'competition', pace: 'together', minutes: 30, speed: 30, maxEntries: MAX_ENTRIES })).body.session.id;
    assert.equal((await anna.call('POST', `/api/practice/${tog}/join`)).status, 200);
    assert.equal((await anna.call('POST', `/api/practice/${tog}/play`, { to: 60 })).status, 409, 'the clock is shared');
    assert.equal((await anna.call('POST', `/api/practice/${tog}/start`)).status, 403);
    assert.equal((await owner.call<View>('POST', `/api/practice/${tog}/start`)).body.sec, STEP_S);
    const late = new Browser(base);
    const inv2 = (await owner.call<{ invite: { code: string } }>('POST', '/api/invites', {})).body.invite.code;
    await late.call('POST', '/api/join', { code: inv2, name: 'Ben', passcode: 'ben-pass1' });
    assert.equal((await late.call('POST', `/api/practice/${tog}/join`)).status, 409, 'no joining a running competition');
    await tick(tog, 11);
    const tv = (await anna.call<View>('GET', `/api/practice/${tog}`)).body;
    assert.deepEqual([tv.sec, tv.steps.length], [60, 12]);
    assert.equal((await owner.call<View>('POST', `/api/practice/${tog}/speed`, { speed: 60 })).body.session.state, 'live');
    await anna.call('POST', `/api/practice/${tog}/order`, { action: 'short' });
    for (let k = 0; k < 8; k++) {
      await owner.call('POST', `/api/practice/${tog}/order`, { action: 'long', override: true });
      await owner.call('POST', `/api/practice/${tog}/order`, { action: 'flatten' });
    }
    const limited = (await owner.call<View>('GET', `/api/practice/${tog}`)).body.me!;
    assert.equal(limited.trades.length, 8, 'no limit on the number of trades');

    // Limits only when the session is opened with them.
    const capped = (await owner.call<View & { session: { maxTrades: number } }>('POST', '/api/practice', { kind: 'competition', minutes: 30, maxTrades: 2 })).body;
    assert.equal(capped.session.maxTrades, 2);
    await owner.call('POST', `/api/practice/${capped.session.id}/play`, { to: 60 });
    for (let k = 0; k < 2; k++) {
      await owner.call('POST', `/api/practice/${capped.session.id}/order`, { action: 'long', override: true });
      await owner.call('POST', `/api/practice/${capped.session.id}/order`, { action: 'flatten' });
    }
    assert.equal((await owner.call('POST', `/api/practice/${capped.session.id}/order`, { action: 'long', override: true })).status, 409, 'this one allows 2 trades');
    assert.ok(limited.broken >= 1);

    // Adding in one direction: another 1,000 at the touch, the average entry, results per lot and in dollars.
    const add = (await anna.call<View & { me: { pos: { qty: number; entries: number; entry: number } } }>('GET', `/api/practice/${tog}`)).body;
    assert.equal(add.me.pos!.qty, SHARES, 'one lot');
    const a2 = await anna.call<{ me: { pos: { qty: number; entries: number; entry: number } }; quote: { bid: number } }>('POST', `/api/practice/${tog}/order`, { action: 'short' });
    assert.deepEqual([a2.body.me.pos.qty, a2.body.me.pos.entries], [2 * SHARES, 2]);
    assert.equal(a2.body.me.pos.entry, Math.round(((add.me.pos!.entry + a2.body.quote.bid) / 2) * 10000) / 10000, 'the average of the two entries');
    assert.equal((await anna.call('POST', `/api/practice/${tog}/order`, { action: 'long' })).status, 409, 'flatten first to turn around');
    for (let k = 2; k < MAX_ENTRIES; k++) assert.equal((await anna.call('POST', `/api/practice/${tog}/order`, { action: 'short' })).status, 200);
    assert.equal((await anna.call('POST', `/api/practice/${tog}/order`, { action: 'short' })).status, 409, 'the session was opened with 5 entries a position');
    await tick(tog, 3);
    const out = await anna.call<{ me: { trades: { qty: number; entries: number; entry: number; exit: number; resultPct: number; pnl: number }[] } }>('POST', `/api/practice/${tog}/order`, { action: 'flatten' });
    const t5 = out.body.me.trades.at(-1)!;
    assert.deepEqual([t5.qty, t5.entries], [MAX_ENTRIES * SHARES, MAX_ENTRIES]);
    const af = (await anna.call<View>('GET', `/api/practice/${tog}`)).body.me!.fills.filter((f) => f.n === 0);
    assert.deepEqual(af.map((f) => f.kind), ['entry', 'add', 'add', 'add', 'add', 'exit'], 'adds are fills of their own');
    assert.equal(t5.pnl, Math.round((t5.entry - t5.exit) * t5.qty * 100) / 100, 'short: dollars are (entry − exit) × shares');
    assert.equal(t5.resultPct, Math.round(((t5.entry - t5.exit) / t5.entry) * 100 * MAX_ENTRIES * 10000) / 10000, 'counted per 1,000-share lot');
    const card = await anna.call<{ message: { card: { qty: number; entries: number; pnl: number } } }>('POST', '/api/rooms/practice/messages', { card: { sessionId: tog, n: out.body.me.trades.length - 1 } });
    assert.deepEqual([card.body.message.card.qty, card.body.message.card.entries, card.body.message.card.pnl], [t5.qty, t5.entries, t5.pnl]);
    await tick(tog, 400);
    const tend = (await anna.call<View>('GET', `/api/practice/${tog}`)).body;
    assert.deepEqual([tend.session.state, tend.me!.state, tend.me!.pos], ['done', 'done', null]);
    assert.equal(tend.board.rows[0]!.rank, 1);

    // Use again: the very same day, with the settings picked anew.
    const again = await anna.call<View & { session: { id: string; seconds: number } }>('POST', '/api/practice', { kind: 'practice', sameDayAs: tog });
    assert.equal(again.body.session.seconds, 1800);
    const replay = await anna.call<{ steps: Step[] }>('POST', `/api/practice/${again.body.session.id}/play`, { to: 60 });
    assert.deepEqual(replay.body.steps, tv.steps, 'the same made-up day, step for step');
    assert.equal((await anna.call('POST', '/api/practice', { sameDayAs: 'nope' })).status, 400);
    const list = (await owner.call<{ sessions: { id: string }[] }>('GET', '/api/practice')).body.sessions;
    assert.deepEqual(list.map((s) => s.id), [again.body.session.id, capped.session.id, tog, fromAdded.body.session.id, rnd.body.session.id, cid, id]);
  } finally {
    await svc.stop();
  }
});
