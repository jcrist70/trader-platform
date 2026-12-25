/**
 * Practice together (0.18.1, ADR-0026): fabricated days, one clock for everyone, Long/Short/Flatten at the
 * touch, the 15-minute rule with "trade anyway" counted as broken, the trade limit, the leaderboard score,
 * trade cards built by the server from the member's own trades, results and milestones, and competitions.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COOL_OFF_MIN, MAX_TRADES, fabricateDay, scoreOf } from '../services/community/src/practice.ts';
import { spawnService, tempHome, tokenFor } from './helpers.ts';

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

test('practice (0.18.1): a fabricated day is deterministic and well formed', () => {
  const a = fabricateDay(12345, 120);
  assert.deepEqual(a, fabricateDay(12345, 120), 'the same seed gives the same day');
  assert.notDeepEqual(a, fabricateDay(54321, 120));
  assert.equal(a.length, 120);
  for (const b of a) {
    assert.ok(b.h >= Math.max(b.o, b.c) && b.l <= Math.min(b.o, b.c), 'high and low hold open and close');
    assert.ok(b.ask > b.bid && b.ask - b.bid <= 0.02 + 1e-9, 'a one- or two-cent spread');
    assert.ok(b.bid >= 0.99 && b.v > 0);
  }
  assert.equal(scoreOf(0, 0, 0), 70, 'no trades: half marks for result, full for rules');
  assert.equal(scoreOf(1, 2, 1), 62);
  assert.equal(scoreOf(-5, 1, 1), 40, 'the result part bottoms out at zero');
});

test('practice (0.18.1): sessions together on one clock', async () => {
  const svc = await spawnService('community', 'test', tempHome(), { TP_PRACTICE_MS: '0' });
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

    type View = {
      session: { id: string; state: string; index: number; seed?: number };
      bars: { bid: number; ask: number }[];
      board: { name: string; trades: number; kept: number; score: number; resultPct: number }[];
      me: { pos: { side: string; entry: number } | null; trades: { resultPct: number; brokeRule: boolean; exit: number }[]; broken: number; tradesLeft: number; coolOffLeft: number };
    };
    const made = await owner.call<View>('POST', '/api/practice', { kind: 'practice', minutes: 60, speed: 10 });
    assert.equal(made.status, 201);
    const id = made.body.session.id;
    assert.equal(made.body.session.seed, undefined, 'the seed stays on the server: nobody can rebuild the day ahead');
    const note = (await anna.call<{ messages: { celebrate?: { title: string } }[] }>('GET', '/api/rooms/practice/messages')).body.messages.at(-1);
    assert.match(note?.celebrate?.title ?? '', /opened a practice session/, 'everyone gets a note in the practice room');
    assert.equal((await anna.call('POST', `/api/practice/${id}/order`, { action: 'long' })).status, 409, 'join first');
    assert.equal((await anna.call('POST', `/api/practice/${id}/join`)).status, 200);
    assert.equal((await anna.call('POST', `/api/practice/${id}/order`, { action: 'long' })).status, 409, 'not before the start');
    assert.equal((await anna.call('POST', `/api/practice/${id}/start`)).status, 403, 'only whoever opened it (or the owner) starts it');
    const started = await owner.call<View>('POST', `/api/practice/${id}/start`);
    assert.deepEqual([started.body.session.state, started.body.bars.length], ['live', 1]);

    // Long at the ask, short at the bid; the same candles for both.
    const o1 = await owner.call<View>('POST', `/api/practice/${id}/order`, { action: 'long' });
    assert.equal(o1.body.me.pos!.entry, o1.body.bars[0]!.ask);
    const a1 = await anna.call<View>('POST', `/api/practice/${id}/order`, { action: 'short' });
    assert.equal(a1.body.me.pos!.entry, a1.body.bars[0]!.bid);
    assert.equal((await owner.call('POST', `/api/practice/${id}/order`, { action: 'short' })).status, 409, 'one position at a time');
    await tick(id, 5);
    const f1 = await owner.call<View>('POST', `/api/practice/${id}/order`, { action: 'flatten' });
    assert.equal(f1.body.session.index, 6);
    assert.equal(f1.body.me.trades[0]!.exit, f1.body.bars[5]!.bid, 'a long closes at the bid');
    const annaView = (await anna.call<View>('GET', `/api/practice/${id}`)).body;
    assert.deepEqual(annaView.bars, f1.body.bars, 'one clock, one day');
    await anna.call('POST', `/api/practice/${id}/order`, { action: 'flatten' });

    // In and out in the same minute pays the spread: a loss. The next trade inside 15 minutes asks first.
    await owner.call('POST', `/api/practice/${id}/order`, { action: 'long' });
    const loss = await owner.call<View>('POST', `/api/practice/${id}/order`, { action: 'flatten' });
    assert.ok(loss.body.me.trades[1]!.resultPct < 0);
    assert.equal(loss.body.me.coolOffLeft, COOL_OFF_MIN);
    const refused = await owner.call<{ rule: string; minutesLeft: number }>('POST', `/api/practice/${id}/order`, { action: 'long' });
    assert.deepEqual([refused.status, refused.body.rule, refused.body.minutesLeft], [409, 'cool-off', COOL_OFF_MIN]);
    const anyway = await owner.call<View>('POST', `/api/practice/${id}/order`, { action: 'long', override: true });
    assert.equal(anyway.status, 200);
    assert.equal(anyway.body.me.broken, 1, 'trading anyway is counted');
    await tick(id, 1);
    await owner.call('POST', `/api/practice/${id}/order`, { action: 'flatten' });
    await tick(id, COOL_OFF_MIN);
    const fourth = await owner.call<View>('POST', `/api/practice/${id}/order`, { action: 'short' });
    assert.equal(fourth.status, 200, 'after 15 minutes the rule is kept');
    const row = fourth.body.board.find((r) => r.name === 'jcrist')!;
    assert.deepEqual([row.trades, row.kept], [4, 3]);
    assert.equal(row.score, scoreOf(row.resultPct, 4, 3), 'the published score');

    // The trade limit.
    await owner.call('POST', `/api/practice/${id}/order`, { action: 'flatten' });
    await tick(id, COOL_OFF_MIN);
    await owner.call('POST', `/api/practice/${id}/order`, { action: 'long', override: true });
    const fifth = await owner.call<View>('POST', `/api/practice/${id}/order`, { action: 'flatten' });
    assert.equal(fifth.body.me.trades.length, MAX_TRADES);
    assert.equal(fifth.body.me.tradesLeft, 0);
    assert.equal((await owner.call('POST', `/api/practice/${id}/order`, { action: 'long', override: true })).status, 409, 'the trade limit holds, rule or no rule');

    // Trade cards are built from the member's own trades; anything else is refused.
    const shared = await owner.call<{ message: { card: { keptRules: boolean; resultPct: number; entry: number } } }>('POST', '/api/rooms/practice/messages', { card: { sessionId: id, n: 2 }, text: '' });
    assert.equal(shared.status, 201);
    assert.equal(shared.body.message.card.keptRules, false, 'the card says the rule was broken');
    assert.equal(shared.body.message.card.resultPct, fifth.body.me.trades[2]!.resultPct);
    assert.equal((await anna.call('POST', '/api/posts', { card: { sessionId: id, n: 3 } })).status, 400, 'not someone else’s trade');
    assert.equal((await anna.call('POST', '/api/posts', { card: { sessionId: id, symbol: 'SYN', resultPct: 50, side: 'long', entry: 1, exit: 2 } })).status, 400, 'no made-up cards');
    const writeUp = await anna.call<{ post: { kind: string } }>('POST', '/api/posts', { card: { sessionId: id, n: 0 }, text: 'What I learned: ' });
    assert.equal(writeUp.body.post.kind, 'trade');

    // A practice milestone, then the end of the day: open positions close, results count.
    const sug = (await anna.call<{ suggestions: { id: string; metric: string }[] }>('GET', '/api/milestones')).body.suggestions.find((s) => s.metric === 'sessions-finished')!;
    assert.equal((await anna.call('POST', '/api/milestones', { suggestion: sug.id })).status, 201);
    await anna.call('POST', `/api/practice/${id}/order`, { action: 'long', override: true });
    assert.equal((await owner.call('POST', `/api/practice/${id}/post-result`)).status, 409, 'results once it has finished');
    await tick(id, 60);
    const end = (await anna.call<View>('GET', `/api/practice/${id}`)).body;
    assert.equal(end.session.state, 'done');
    assert.equal(end.me.pos, null, 'anything open closes at the last quote');
    assert.equal(end.me.trades.at(-1)!.exit, end.bars.at(-1)!.bid);
    assert.equal((await anna.call('POST', `/api/practice/${id}/order`, { action: 'long' })).status, 409);
    const result = await anna.call<{ post: { kind: string; text: string } }>('POST', `/api/practice/${id}/post-result`);
    assert.equal(result.body.post.kind, 'result');
    assert.match(result.body.post.text, /of 2, /);
    const ms = (await anna.call<{ mine: { metric: string; progress: number }[] }>('GET', '/api/milestones')).body.mine.find((m) => m.metric === 'sessions-finished')!;
    assert.ok(ms.progress >= 1, 'the platform measured the finished session');
    const steps = (await anna.call<{ startHere: { id: string; done: boolean }[] }>('GET', '/api/me')).body.startHere;
    assert.equal(steps.find((s) => s.id === 'practice')!.done, true);

    // A competition takes people only before it starts; pause and resume belong to whoever opened it.
    const comp = (await anna.call<View>('POST', '/api/practice', { kind: 'competition', minutes: 30 })).body.session.id;
    assert.equal((await owner.call('POST', `/api/practice/${comp}/start`)).status, 200, 'the owner may start it too');
    assert.equal((await owner.call('POST', `/api/practice/${comp}/join`)).status, 409, 'no joining a running competition');
    assert.equal((await anna.call<View>('POST', `/api/practice/${comp}/pause`)).body.session.state, 'paused');
    assert.equal((await anna.call<View>('POST', `/api/practice/${comp}/resume`)).body.session.state, 'live');
    const list = (await owner.call<{ sessions: { id: string; joined: boolean }[] }>('GET', '/api/practice')).body.sessions;
    assert.deepEqual(list.map((s) => [s.id, s.joined]), [[comp, false], [id, true]]);
  } finally {
    await svc.stop();
  }
});
