/**
 * Practice together (0.18.1, ADR-0026): shared practice sessions and competitions on fabricated days, run by
 * the community service so family members practise from their own devices without the tutor or any account.
 *
 * A day is generated from a seed: one-minute candles with regimes of calm and busy trading, trends and the
 * odd jump, and a one- or two-cent spread. It is labelled synthetic everywhere and never mixed with recorded
 * data. The server reveals it one minute at a time on one clock for everyone, so nobody can look ahead.
 *
 * Orders fill at the touch of the latest quote (long at the ask, short at the bid; flatten the other side),
 * 100 shares, whole. Rules: at most five trades; no new trade within 15 minutes (session minutes) of a losing
 * one, unless the member chooses to break the rule, which is counted. The score is published before the start:
 * 60% result (50 + 20 per percent, capped 0–100) + 40% share of trades within the rules.
 */
import { randomUUID } from 'node:crypto';
import { ApiError, type ApiRoute, type Lan } from './lan.ts';
import type { PracticeEntry, PracticeTrade } from './milestones.ts';
import type { Message, Post, State, Store, TradeCard } from './store.ts';

export interface Bar {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
  bid: number;
  ask: number;
}

export interface Session {
  id: string;
  name: string;
  symbol: string;
  kind: 'practice' | 'competition';
  createdBy: string;
  createdAt: string;
  seed: number;
  minutes: number;
  /** Real seconds per session minute (30 = 2 s). */
  speed: 5 | 10 | 30;
  state: 'lobby' | 'live' | 'paused' | 'done';
  index: number;
  startedAt?: string;
  endedAt?: string;
}

interface Position {
  side: 'long' | 'short';
  entry: number;
  openedMin: number;
  brokeRule: boolean;
}

interface Seat {
  memberId: string;
  sessionId: string;
  pos: Position | null;
  trades: PracticeTrade[];
  broken: number;
  lastLossMin: number;
  joinedAt: string;
}

interface Book {
  sessions: Session[];
  seats: Seat[];
  entries: PracticeEntry[];
  trades: PracticeTrade[];
}

export const MAX_TRADES = 5;
export const COOL_OFF_MIN = 15;
export const SHARES = 100;
const r2 = (x: number) => Math.round(x * 100) / 100;
const r4 = (x: number) => Math.round(x * 10000) / 10000;
export const scoreOf = (resultPct: number, trades: number, kept: number) => Math.round(Math.max(0, Math.min(100, 50 + resultPct * 20)) * 0.6 + (trades ? kept / trades : 1) * 100 * 0.4);

function mulberry32(a: number): () => number {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A fabricated session: deterministic from the seed, so it never needs storing. */
export function fabricateDay(seed: number, minutes: number): Bar[] {
  const rnd = mulberry32(seed);
  const gauss = () => {
    let u = 0;
    let v = 0;
    while (!u) u = rnd();
    while (!v) v = rnd();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };
  let p = r2(8 + rnd() * 22);
  let sigma = 0.0012;
  let drift = 0;
  let regimeLeft = 0;
  const bars: Bar[] = [];
  for (let i = 0; i < minutes; i++) {
    if (regimeLeft <= 0) {
      // A new regime every 10–40 minutes: calm or busy, flat or trending. The open is busier.
      sigma = (i < 15 ? 0.0022 : 0.0008) + rnd() * 0.0022;
      drift = rnd() < 0.45 ? 0 : (rnd() < 0.5 ? -1 : 1) * (0.0002 + rnd() * 0.0006);
      regimeLeft = 10 + Math.floor(rnd() * 30);
    }
    regimeLeft--;
    const o = p;
    let h = o;
    let l = o;
    let x = o;
    for (let k = 0; k < 6; k++) {
      x = Math.max(1, x * (1 + drift / 6 + (sigma / Math.sqrt(6)) * gauss()));
      if (rnd() < 0.004) x = x * (1 + (rnd() < 0.5 ? -1 : 1) * (0.006 + rnd() * 0.01));
      h = Math.max(h, x);
      l = Math.min(l, x);
    }
    const c = r2(x);
    const spread = c < 15 ? 0.01 : rnd() < 0.6 ? 0.01 : 0.02;
    const bid = r2(c - (spread === 0.02 ? 0.01 : rnd() < 0.5 ? 0 : 0.01));
    bars.push({ t: i, o: r2(o), h: r2(Math.max(h, o, c)), l: r2(Math.min(l, o, c)), c, v: Math.round(2000 + 60000 * sigma * 100 * (0.5 + rnd()) * (i < 15 ? 2 : 1)), bid, ask: r2(bid + spread) });
    p = c;
  }
  return bars;
}

const NAMES = ['Morning Open', 'Quiet Tuesday', 'Busy Bell', 'Slow Grind', 'Trend Day', 'Choppy Water', 'Friday Open'];

export class Practice {
  private timers = new Map<string, NodeJS.Timeout>();
  private days = new Map<string, Bar[]>();

  constructor(
    private readonly lan: Lan,
    private readonly store: Store,
    private readonly log: (event: string, fields?: Record<string, unknown>) => void,
    /** TEST only: real milliseconds per session minute, or 0 for a clock that moves only when a test ticks it. */
    private readonly testMsPerMinute?: number,
  ) {
    lan.cardFor = (memberId, ref) => this.cardFor(memberId, ref);
  }

  private get s(): State {
    return this.store.state;
  }
  private get book(): Book {
    const b = (this.s.practice ??= { sessions: [], seats: [], entries: [], trades: [] }) as Book;
    b.sessions ??= [];
    b.seats ??= [];
    b.entries ??= [];
    b.trades ??= [];
    return b;
  }
  private day(s: Session): Bar[] {
    let d = this.days.get(s.id);
    if (!d) this.days.set(s.id, (d = fabricateDay(s.seed, s.minutes)));
    return d;
  }

  /** After a restart, sessions that were live wait, paused, for their creator to resume them. */
  resume(): void {
    for (const s of this.book.sessions) if (s.state === 'live') s.state = 'paused';
    this.store.changed();
  }
  stop(): void {
    for (const t of this.timers.values()) clearInterval(t);
    this.timers.clear();
  }

  // ------------------------------------------------------------ the clock

  private run(s: Session): void {
    clearInterval(this.timers.get(s.id));
    if (this.testMsPerMinute === 0) return;
    this.timers.set(
      s.id,
      setInterval(() => this.tick(s.id), this.testMsPerMinute ?? (60 / s.speed) * 1000),
    );
  }

  tick(id: string): void {
    const s = this.book.sessions.find((x) => x.id === id);
    if (!s || s.state !== 'live') return;
    s.index = Math.min(s.minutes, s.index + 1);
    const bar = this.day(s)[s.index - 1]!;
    if (s.index >= s.minutes) this.finish(s);
    else {
      this.lan.push({ type: 'practice-tick', id: s.id, index: s.index, bar });
      this.store.changed();
    }
  }

  private finish(s: Session): void {
    clearInterval(this.timers.get(s.id));
    this.timers.delete(s.id);
    const last = this.day(s)[s.minutes - 1]!;
    for (const seat of this.book.seats.filter((x) => x.sessionId === s.id)) {
      if (seat.pos) this.close(s, seat, last);
      const res = seat.trades.reduce((a, t) => a + t.resultPct, 0);
      this.book.entries.push({ memberId: seat.memberId, sessionId: s.id, finishedAt: new Date().toISOString(), resultPct: r4(res), trades: seat.trades.length, brokenRules: seat.broken, competition: s.kind === 'competition' });
    }
    Object.assign(s, { state: 'done', index: s.minutes, endedAt: new Date().toISOString() });
    this.log('practice_done', { session: s.id, seats: this.book.seats.filter((x) => x.sessionId === s.id).length });
    this.lan.push({ type: 'practice', id: s.id });
    this.lan.milestonesMoved();
  }

  private close(s: Session, seat: Seat, bar: Bar): PracticeTrade {
    const pos = seat.pos!;
    const exit = pos.side === 'long' ? bar.bid : bar.ask;
    const pct = ((exit - pos.entry) / pos.entry) * 100 * (pos.side === 'long' ? 1 : -1);
    const t: PracticeTrade = { memberId: seat.memberId, sessionId: s.id, side: pos.side, entry: pos.entry, exit, resultPct: r4(pct), openedMin: pos.openedMin, closedMin: s.index, brokeRule: pos.brokeRule };
    seat.trades.push(t);
    this.book.trades.push(t);
    if (pct < 0) seat.lastLossMin = s.index;
    seat.pos = null;
    return t;
  }

  // ------------------------------------------------------------ views

  private board(s: Session) {
    const day = this.day(s);
    const bar = s.index ? day[s.index - 1]! : undefined;
    return this.book.seats
      .filter((x) => x.sessionId === s.id)
      .map((seat) => {
        const realized = seat.trades.reduce((a, t) => a + t.resultPct, 0);
        const open = seat.pos && bar ? (((seat.pos.side === 'long' ? bar.bid : bar.ask) - seat.pos.entry) / seat.pos.entry) * 100 * (seat.pos.side === 'long' ? 1 : -1) : 0;
        const trades = seat.trades.length + (seat.pos ? 1 : 0);
        const kept = trades - seat.broken;
        const resultPct = r4(realized + open);
        return { memberId: seat.memberId, name: this.s.members.find((m) => m.id === seat.memberId)?.name ?? 'a former member', resultPct, trades, kept, score: scoreOf(resultPct, trades, kept), inPosition: seat.pos?.side ?? null };
      })
      .sort((a, b) => b.score - a.score || b.resultPct - a.resultPct)
      .map((r, i) => ({ ...r, rank: i + 1 }));
  }

  private summary(s: Session) {
    return { ...s, creator: this.s.members.find((m) => m.id === s.createdBy)?.name ?? 'a former member', seats: this.book.seats.filter((x) => x.sessionId === s.id).length, seed: undefined };
  }

  view(s: Session, memberId: string) {
    const seat = this.book.seats.find((x) => x.sessionId === s.id && x.memberId === memberId);
    const day = this.day(s);
    const bars = day.slice(0, s.index);
    const bar = bars.at(-1);
    return {
      session: this.summary(s),
      bars,
      quote: bar ? { bid: bar.bid, ask: bar.ask } : null,
      board: this.board(s),
      me: seat
        ? {
            pos: seat.pos,
            trades: seat.trades,
            broken: seat.broken,
            coolOffLeft: seat.lastLossMin >= 0 ? Math.max(0, COOL_OFF_MIN - (s.index - seat.lastLossMin)) : 0,
            tradesLeft: MAX_TRADES - seat.trades.length - (seat.pos ? 1 : 0),
          }
        : null,
      rules: { maxTrades: MAX_TRADES, coolOffMin: COOL_OFF_MIN, shares: SHARES, score: '60% result (50 + 20 per percent, from 0 to 100) + 40% share of trades within the rules' },
    };
  }

  cardFor(memberId: string, ref: unknown): TradeCard | undefined {
    const r = (ref ?? {}) as { sessionId?: string; n?: number };
    const s = this.book.sessions.find((x) => x.id === r.sessionId);
    const seat = this.book.seats.find((x) => x.sessionId === r.sessionId && x.memberId === memberId);
    const t = seat?.trades[Number(r.n)];
    if (!s || !t) throw new ApiError(400, 'That is not one of your practice trades.');
    return { sessionId: s.id, sessionName: s.name, symbol: s.symbol, side: t.side, entry: t.entry, exit: t.exit, resultPct: t.resultPct, heldMin: t.closedMin - t.openedMin, keptRules: !t.brokeRule };
  }

  // ------------------------------------------------------------ routes

  routes(): ApiRoute[] {
    const find = (id: string) => {
      const s = this.book.sessions.find((x) => x.id === id);
      if (!s) throw new ApiError(404, 'no such session');
      return s;
    };
    const mayRun = (s: Session, me: { id: string; role: string }) => {
      if (s.createdBy !== me.id && me.role !== 'owner') throw new ApiError(403, 'Only the person who started it (or the owner) can do that.');
    };
    const changed = (s: Session) => {
      this.lan.push({ type: 'practice', id: s.id });
      this.store.changed();
    };
    return [
      {
        method: 'GET',
        path: /^\/api\/practice$/,
        who: 'member',
        handler: ({ me }) => ({
          body: {
            sessions: [...this.book.sessions].reverse().slice(0, 50).map((s) => ({ ...this.summary(s), joined: this.book.seats.some((x) => x.sessionId === s.id && x.memberId === me!.id) })),
            rules: { maxTrades: MAX_TRADES, coolOffMin: COOL_OFF_MIN, shares: SHARES },
          },
        }),
      },
      {
        method: 'POST',
        path: /^\/api\/practice$/,
        who: 'member',
        handler: ({ me, body }) => {
          const kind = body.kind === 'competition' ? 'competition' : 'practice';
          const minutes = [30, 60, 120].includes(Number(body.minutes)) ? Number(body.minutes) : 60;
          const speed = ([5, 10, 30].includes(Number(body.speed)) ? Number(body.speed) : 10) as Session['speed'];
          const seed = Math.floor(Math.random() * 2 ** 31);
          const n = this.book.sessions.length + 1;
          const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 60) : `${NAMES[seed % NAMES.length]} · ${n}`;
          const s: Session = { id: randomUUID(), name, symbol: `SYN${(seed % 90) + 10}`, kind, createdBy: me!.id, createdAt: new Date().toISOString(), seed, minutes, speed, state: 'lobby', index: 0 };
          this.book.sessions.push(s);
          this.book.seats.push({ memberId: me!.id, sessionId: s.id, pos: null, trades: [], broken: 0, lastLossMin: -1, joinedAt: new Date().toISOString() });
          const note: Message = { id: randomUUID(), roomId: 'practice', memberId: me!.id, ts: new Date().toISOString(), text: '', celebrate: { milestoneId: '', title: `${me!.name} opened a ${kind === 'competition' ? 'competition' : 'practice session'}: ${name} (${minutes} minutes at ${speed}×). Join under Practice.` }, reactions: [] };
          this.s.messages.push(note);
          this.lan.push({ type: 'message', message: note });
          changed(s);
          return { status: 201, body: this.view(s, me!.id) };
        },
      },
      {
        method: 'GET',
        path: /^\/api\/practice\/([^/]+)$/,
        who: 'member',
        handler: ({ params, me }) => ({ body: this.view(find(params[0]!), me!.id) }),
      },
      {
        method: 'POST',
        path: /^\/api\/practice\/([^/]+)\/join$/,
        who: 'member',
        handler: ({ params, me }) => {
          const s = find(params[0]!);
          if (s.state === 'done') throw new ApiError(409, 'That session has finished.');
          if (s.kind === 'competition' && s.state !== 'lobby') throw new ApiError(409, 'A competition takes new people only before it starts.');
          if (!this.book.seats.some((x) => x.sessionId === s.id && x.memberId === me!.id)) this.book.seats.push({ memberId: me!.id, sessionId: s.id, pos: null, trades: [], broken: 0, lastLossMin: -1, joinedAt: new Date().toISOString() });
          changed(s);
          this.lan.milestonesMoved();
          return { body: this.view(s, me!.id) };
        },
      },
      {
        method: 'POST',
        path: /^\/api\/practice\/([^/]+)\/(start|pause|resume)$/,
        who: 'member',
        handler: ({ params, me }) => {
          const s = find(params[0]!);
          mayRun(s, me!);
          const act = params[1];
          if (act === 'start' && s.state === 'lobby') {
            Object.assign(s, { state: 'live', index: 1, startedAt: new Date().toISOString() });
            this.run(s);
          } else if (act === 'pause' && s.state === 'live') {
            s.state = 'paused';
            clearInterval(this.timers.get(s.id));
          } else if (act === 'resume' && s.state === 'paused') {
            s.state = 'live';
            this.run(s);
          } else throw new ApiError(409, `The session is ${s.state}.`);
          changed(s);
          return { body: this.view(s, me!.id) };
        },
      },
      {
        method: 'POST',
        path: /^\/api\/practice\/([^/]+)\/order$/,
        who: 'member',
        handler: ({ params, me, body }) => {
          const s = find(params[0]!);
          const seat = this.book.seats.find((x) => x.sessionId === s.id && x.memberId === me!.id);
          if (!seat) throw new ApiError(409, 'Join the session first.');
          if (s.state !== 'live' && s.state !== 'paused') throw new ApiError(409, s.state === 'lobby' ? 'The session has not started yet.' : 'The session has finished.');
          const bar = this.day(s)[s.index - 1]!;
          const action = body.action;
          if (action === 'flatten') {
            if (!seat.pos) throw new ApiError(409, 'Nothing to flatten.');
            const t = this.close(s, seat, bar);
            changed(s);
            return { body: { ...this.view(s, me!.id), filled: { side: t.side === 'long' ? 'sell' : 'buy', price: t.exit } } };
          }
          if (action !== 'long' && action !== 'short') throw new ApiError(400, 'action is long, short or flatten');
          if (seat.pos) throw new ApiError(409, 'You already have a position: flatten it first.');
          if (seat.trades.length >= MAX_TRADES) throw new ApiError(409, `All ${MAX_TRADES} trades used: that is the session's limit.`);
          const since = seat.lastLossMin >= 0 ? s.index - seat.lastLossMin : Infinity;
          const breaking = since < COOL_OFF_MIN;
          if (breaking && body.override !== true) return { status: 409, body: { error: `Your last trade was a loss ${since} minute${since === 1 ? '' : 's'} ago. The rule is ${COOL_OFF_MIN} minutes before the next one.`, rule: 'cool-off', minutesLeft: COOL_OFF_MIN - since } };
          if (breaking) seat.broken++;
          seat.pos = { side: action, entry: action === 'long' ? bar.ask : bar.bid, openedMin: s.index, brokeRule: breaking };
          changed(s);
          return { body: { ...this.view(s, me!.id), filled: { side: action === 'long' ? 'buy' : 'sell', price: seat.pos.entry } } };
        },
      },
      {
        method: 'POST',
        path: /^\/api\/practice\/([^/]+)\/post-result$/,
        who: 'member',
        handler: ({ params, me, body }) => {
          const s = find(params[0]!);
          if (s.state !== 'done') throw new ApiError(409, 'Post the result once the session has finished.');
          const row = this.board(s).find((r) => r.memberId === me!.id);
          if (!row) throw new ApiError(409, 'You did not take part.');
          const sign = (x: number) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x).toFixed(2)}%`;
          const extra = typeof body.text === 'string' ? body.text.trim().slice(0, 2000) : '';
          const p: Post = {
            id: randomUUID(),
            memberId: me!.id,
            ts: new Date().toISOString(),
            kind: 'result',
            text: `${s.kind === 'competition' ? 'Competition' : 'Practice'} "${s.name}": ${row.rank === 1 ? '1st' : row.rank === 2 ? '2nd' : row.rank === 3 ? '3rd' : `${row.rank}th`} of ${this.board(s).length}, ${sign(row.resultPct)}, ${row.trades} trade${row.trades === 1 ? '' : 's'}, ${row.kept} within the rules.${extra ? `\n\n${extra}` : ''}`,
            reactions: [],
            comments: [],
          };
          this.s.posts.push(p);
          this.lan.push({ type: 'post', post: p });
          this.lan.milestonesMoved();
          return { status: 201, body: { post: p } };
        },
      },
    ];
  }
}
