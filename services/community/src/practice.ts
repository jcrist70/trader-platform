/**
 * Practice together (0.18.1, reworked in 0.18.2; ADR-0026): practice sessions and competitions run by the
 * community service, so family members practise from their own devices without the tutor or any account.
 *
 * - **On your own time** (the default): someone opens a session and each person plays it when they have time,
 *   at their own speed (1× to 60×, pause). Each person has their own clock on the server; it only moves
 *   forward, so nobody can go back, and nobody sees beyond where their own clock stands.
 * - **Everyone at once**: one clock for everyone, run by whoever opened the session (or the owner).
 * - The day is made up (from a seed the server keeps) or recorded (a window of a stored day the owner copied
 *   in; see days.ts). A competition on a recorded day can keep the day secret until each person finishes.
 * - Results: a person sees the others' numbers once they have finished themselves (or the session has
 *   ended); until then the board shows only who has started and finished.
 *
 * Orders fill 1,000 shares at the touch of the latest quote (long at the ask, short at the bid; flatten the
 * other side). Pressing Long while long (or Short while short) adds another 1,000 at the touch, as many
 * entries as the session allows; the position's entry is the average. A trade is one position from first entry to flat. Its result
 * is counted per 1,000-share lot (price change in percent × lots), so adding doubles both gain and loss; the
 * dollars are shown too. Rules (no limit on trades or entries unless the session sets one, 0.18.7): no new trade within 15 session minutes of a losing one, unless the
 * member chooses to break the rule, which is counted. Published score: 60% result (50 + 20 per percent,
 * from 0 to 100) + 40% share of trades within the rules.
 */
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { etToEpoch } from '../../master/src/market/replay.ts';
import { DayFiles, HHMM, STEP_S, dayLabel, madeUpDay, randomWindow, recordedSteps, type RandomAsk, storedBars, storedDays, validSteps, type DayMeta, type Step } from './days.ts';
import { ApiError, type ApiRoute, type Lan } from './lan.ts';
import type { PracticeEntry, PracticeTrade } from './milestones.ts';
import type { Message, Post, State, Store, TradeCard } from './store.ts';

export const COOL_OFF_MIN = 15;
export const SHARES = 1000;
/** Entries in one direction that build one position (0.18.3). */
/** Limits are off unless whoever opens a session sets them (0.18.7). */
const capOf = (v: unknown, max: number): number | undefined => (Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= max ? Number(v) : undefined);
export const SPEEDS = [1, 2, 5, 10, 30, 60] as const;
const r4 = (x: number) => Math.round(x * 10000) / 10000;
export const scoreOf = (resultPct: number, trades: number, kept: number) => Math.round(Math.max(0, Math.min(100, 50 + resultPct * 20)) * 0.6 + (trades ? kept / trades : 1) * 100 * 0.4);

type Source = { kind: 'made-up'; seed: number; symbol: string } | { kind: 'recorded'; dayId: string };

export interface Session {
  id: string;
  name: string;
  kind: 'practice' | 'competition';
  pace: 'own' | 'together';
  createdBy: string;
  createdAt: string;
  source: Source;
  seconds: number;
  /** Clock time (ET) at the start of the session, for the chart's time axis. */
  startClock: string;
  /** Own time: no new runs after this. */
  closesAt?: string;
  /** Recorded competitions: the day stays secret until each person finishes. */
  secret: boolean;
  /** Optional limits, set when the session is opened (0.18.7); none means no limit. */
  maxTrades?: number;
  maxEntries?: number;
  /** How the day was picked at random, if it was (0.18.8): to pick again the same way. */
  random?: RandomAsk | 'added';
  /** How many days an own-time session stays open (0.18.8). */
  openDays?: number;
  // Everyone at once:
  speed: number;
  state: 'open' | 'closed' | 'lobby' | 'live' | 'paused' | 'done';
  sec: number;
  startedAt?: string;
  endedAt?: string;
}

interface Position {
  side: 'long' | 'short';
  /** Average entry. */
  entry: number;
  qty: number;
  entries: number;
  openedSec: number;
  brokeRule: boolean;
}

interface Seat {
  memberId: string;
  sessionId: string;
  /** Own time: this person's clock (seconds revealed). Together: unused (the session's clock counts). */
  sec: number;
  state: 'ready' | 'playing' | 'done';
  pos: Position | null;
  trades: PracticeTrade[];
  broken: number;
  lastLossSec: number;
  joinedAt: string;
  /** Every fill, in order (0.18.4): entries, adds and exits, for the chart and for comparing. */
  fills?: Fill[];
  finishedAt?: string;
  /** The feed post this person shared their session in (once per session, 0.18.5). */
  sharedPostId?: string;
}

/** One fill of a practice trade: where it happened on the day (seconds from the start) and at what price. */
export interface Fill {
  sec: number;
  side: 'buy' | 'sell';
  price: number;
  qty: number;
  kind: 'entry' | 'add' | 'exit';
  /** Which trade (0-based) it belongs to. */
  n: number;
}

interface Book {
  sessions: Session[];
  seats: Seat[];
  entries: PracticeEntry[];
  trades: PracticeTrade[];
  days: DayMeta[];
}

const NAMES = ['Morning Open', 'Quiet Tuesday', 'Busy Bell', 'Slow Grind', 'Trend Day', 'Choppy Water', 'Friday Open'];

export class Practice {
  private timers = new Map<string, NodeJS.Timeout>();
  private madeUp = new Map<string, Step[]>();
  private readonly files: DayFiles;

  constructor(
    private readonly lan: Lan,
    private readonly store: Store,
    private readonly log: (event: string, fields?: Record<string, unknown>) => void,
    /** TEST only: 0 = an "everyone at once" clock that moves only when a test ticks it. */
    private readonly testManualClock = false,
  ) {
    this.files = new DayFiles(join(store.dir, 'days'));
    lan.cardFor = (memberId, ref) => this.cardFor(memberId, ref);
    void this.upgradeDays();
  }

  private get s(): State {
    return this.store.state;
  }
  private get book(): Book {
    const b = (this.s.practice ??= {}) as Book;
    b.sessions ??= [];
    b.seats ??= [];
    b.entries ??= [];
    b.trades ??= [];
    b.days ??= [];
    // Sessions from 0.18.1 (made-up, one clock, minutes) keep working as "everyone at once".
    for (const s of b.sessions as (Session & { seed?: number; symbol?: string; minutes?: number; index?: number })[])
      if (!s.source) {
        Object.assign(s, { source: { kind: 'made-up', seed: s.seed!, symbol: s.symbol! }, pace: 'together', seconds: s.minutes! * 60, startClock: '09:30', secret: false, sec: (s.index ?? 0) * 60 });
        if (s.state === 'done') s.sec = s.seconds;
      }
    return b;
  }
  private steps(s: Session): Step[] {
    if (s.source.kind === 'recorded') return this.files.load(s.source.dayId);
    let d = this.madeUp.get(s.id);
    if (!d) this.madeUp.set(s.id, (d = madeUpDay(s.source.seed, s.seconds / 60)));
    return d;
  }
  private dayOf(s: Session): DayMeta | undefined {
    return s.source.kind === 'recorded' ? this.book.days.find((d) => d.id === (s.source as { dayId: string }).dayId) : undefined;
  }
  private seat(s: Session, memberId: string): Seat | undefined {
    return this.book.seats.find((x) => x.sessionId === s.id && x.memberId === memberId);
  }
  private seatsOf(s: Session): Seat[] {
    return this.book.seats.filter((x) => x.sessionId === s.id);
  }
  /** Where this person's clock stands. */
  private clockOf(s: Session, seat: Seat | undefined): number {
    return s.pace === 'together' ? s.sec : (seat?.sec ?? 0);
  }
  private quoteAt(s: Session, sec: number): { bid: number | null; ask: number | null } {
    const st = sec > 0 ? this.steps(s)[sec / STEP_S - 1] : undefined;
    return { bid: st?.bid ?? null, ask: st?.ask ?? null };
  }
  /** Own time: closes when its time is up. */
  private settle(s: Session): void {
    if (s.pace === 'own' && s.state === 'open' && s.closesAt && Date.parse(s.closesAt) <= Date.now()) {
      s.state = 'closed';
      s.endedAt = new Date().toISOString();
      this.store.changed();
    }
  }

  /** Days copied before 0.18.3 have no buy and sell volume: copy the same window again from the store. */
  private async upgradeDays(): Promise<void> {
    for (const d of this.book.days) {
      try {
        if (this.files.load(d.id)[0]?.bv !== undefined) continue;
        const again = await recordedSteps(d.feed, d.day, d.symbol, d.from, d.to);
        this.files.save(d.id, again.steps);
        this.log('practice_day_upgraded', { symbol: d.symbol, day: d.day });
      } catch (e) {
        this.log('practice_day_upgrade_failed', { symbol: d.symbol, day: d.day, error: (e as Error).message });
      }
    }
  }

  /** After a restart, sessions that were live wait, paused, for whoever opened them to resume. */
  resume(): void {
    for (const s of this.book.sessions) if (s.state === 'live') s.state = 'paused';
    this.store.changed();
  }
  stop(): void {
    for (const t of this.timers.values()) clearInterval(t);
    this.timers.clear();
  }

  // ------------------------------------------------------------ everyone at once: one clock

  private run(s: Session): void {
    clearInterval(this.timers.get(s.id));
    if (this.testManualClock) return;
    let last = Date.now();
    let carry = 0;
    this.timers.set(
      s.id,
      setInterval(() => {
        const now = Date.now();
        carry += ((now - last) / 1000) * s.speed;
        last = now;
        const n = Math.floor(carry / STEP_S);
        if (n > 0) {
          carry -= n * STEP_S;
          this.tick(s.id, n);
        }
      }, 250),
    );
  }

  tick(id: string, n = 1): void {
    const s = this.book.sessions.find((x) => x.id === id);
    if (!s || s.state !== 'live') return;
    const from = s.sec;
    s.sec = Math.min(s.seconds, s.sec + n * STEP_S);
    const steps = this.steps(s).slice(from / STEP_S, s.sec / STEP_S);
    if (s.sec >= s.seconds) this.finishTogether(s);
    else {
      this.lan.push({ type: 'practice-tick', id: s.id, sec: s.sec, steps });
      this.store.changed();
    }
  }

  private finishTogether(s: Session): void {
    clearInterval(this.timers.get(s.id));
    this.timers.delete(s.id);
    for (const seat of this.seatsOf(s)) this.finishSeat(s, seat, s.seconds);
    Object.assign(s, { state: 'done', sec: s.seconds, endedAt: new Date().toISOString() });
    this.log('practice_done', { session: s.id, seats: this.seatsOf(s).length });
    this.lan.push({ type: 'practice', id: s.id });
    this.lan.milestonesMoved();
  }

  // ------------------------------------------------------------ runs and trades

  private close(s: Session, seat: Seat, sec: number): PracticeTrade {
    const pos = seat.pos!;
    const q = this.lastQuote(s, sec);
    const exit = pos.side === 'long' ? q.bid! : q.ask!;
    const qty = pos.qty ?? SHARES;
    const dir = pos.side === 'long' ? 1 : -1;
    const pct = ((exit - pos.entry) / pos.entry) * 100 * dir * (qty / SHARES);
    const pnl = Math.round((exit - pos.entry) * qty * dir * 100) / 100;
    const t: PracticeTrade = { memberId: seat.memberId, sessionId: s.id, side: pos.side, entry: pos.entry, exit, resultPct: r4(pct), openedMin: pos.openedSec / 60, closedMin: sec / 60, brokeRule: pos.brokeRule, qty, entries: pos.entries ?? 1, pnl };
    this.addFill(seat, { sec, side: pos.side === 'long' ? 'sell' : 'buy', price: exit, qty, kind: 'exit', n: seat.trades.length });
    seat.trades.push(t);
    this.book.trades.push(t);
    if (pct < 0) seat.lastLossSec = sec;
    seat.pos = null;
    return t;
  }
  private addFill(seat: Seat, f: Fill): void {
    (seat.fills ??= []).push(f);
  }
  /** A seat's fills; trades from before 0.18.4 give their (average) entry and exit. */
  private fillsOf(seat: Seat): Fill[] {
    if (seat.fills) return seat.fills;
    return seat.trades.flatMap((t, n) => [
      { sec: Math.round(t.openedMin * 60), side: t.side === 'long' ? ('buy' as const) : ('sell' as const), price: t.entry, qty: t.qty ?? SHARES, kind: 'entry' as const, n },
      { sec: Math.round(t.closedMin * 60), side: t.side === 'long' ? ('sell' as const) : ('buy' as const), price: t.exit, qty: t.qty ?? SHARES, kind: 'exit' as const, n },
    ]);
  }

  /** The last quote at or before this moment (a recorded day can have steps without a fresh one). */
  private lastQuote(s: Session, sec: number) {
    const st = this.steps(s);
    for (let k = sec / STEP_S - 1; k >= 0; k--) if (st[k]!.bid !== null && st[k]!.ask !== null) return { bid: st[k]!.bid, ask: st[k]!.ask };
    return { bid: null, ask: null };
  }

  private finishSeat(s: Session, seat: Seat, sec: number): void {
    if (seat.state === 'done') return;
    if (seat.pos) this.close(s, seat, sec);
    seat.state = 'done';
    seat.sec = sec;
    seat.finishedAt = new Date().toISOString();
    const res = seat.trades.reduce((a, t) => a + t.resultPct, 0);
    this.book.entries.push({ memberId: seat.memberId, sessionId: s.id, finishedAt: seat.finishedAt, resultPct: r4(res), trades: seat.trades.length, brokenRules: seat.broken, competition: s.kind === 'competition' });
  }

  // ------------------------------------------------------------ views

  /** May this person see the others' numbers and the secret day? */
  private revealed(s: Session, memberId: string): boolean {
    return s.state === 'done' || s.state === 'closed' || this.seat(s, memberId)?.state === 'done';
  }

  private board(s: Session, viewer: string) {
    const show = this.revealed(s, viewer);
    const steps = this.steps(s);
    const rows = this.seatsOf(s).map((seat) => {
      const sec = this.clockOf(s, seat);
      const q = seat.pos ? this.lastQuote(s, sec) : null;
      const realized = seat.trades.reduce((a, t) => a + t.resultPct, 0);
      const qty = seat.pos?.qty ?? SHARES;
      const mark = seat.pos && q?.bid != null && q.ask != null ? (seat.pos.side === 'long' ? q.bid : q.ask) : null;
      const dir = seat.pos?.side === 'short' ? -1 : 1;
      const open = seat.pos && mark !== null ? ((mark - seat.pos.entry) / seat.pos.entry) * 100 * dir * (qty / SHARES) : 0;
      const pnl = Math.round((seat.trades.reduce((a, t) => a + (t.pnl ?? 0), 0) + (seat.pos && mark !== null ? (mark - seat.pos.entry) * qty * dir : 0)) * 100) / 100;
      const trades = seat.trades.length + (seat.pos ? 1 : 0);
      const kept = trades - seat.broken;
      const resultPct = r4(realized + open);
      const status = seat.state === 'done' ? 'finished' : s.pace === 'together' ? (s.state === 'lobby' ? 'waiting' : 'playing') : seat.state === 'playing' ? 'playing' : 'not started';
      const base = { memberId: seat.memberId, name: this.s.members.find((m) => m.id === seat.memberId)?.name ?? 'a former member', status, progress: steps.length ? Math.round((sec / s.seconds) * 100) : 0 };
      const started = s.pace === 'together' ? s.state !== 'lobby' : seat.state !== 'ready';
      return started && (show || seat.memberId === viewer) ? { ...base, resultPct, pnl, trades, kept, score: scoreOf(resultPct, trades, kept), inPosition: seat.pos?.side ?? null, fills: this.fillsOf(seat), tradeList: seat.trades.map((t) => ({ side: t.side, entry: t.entry, exit: t.exit, qty: t.qty ?? SHARES, entries: t.entries ?? 1, openedSec: Math.round(t.openedMin * 60), closedSec: Math.round(t.closedMin * 60), resultPct: t.resultPct, pnl: t.pnl ?? null, brokeRule: t.brokeRule })) } : base;
    });
    const ranked = rows.filter((r) => 'score' in r && (r.status === 'finished' || s.pace === 'together')).sort((a, b) => (b as { score: number }).score - (a as { score: number }).score || (b as { resultPct: number }).resultPct - (a as { resultPct: number }).resultPct);
    const rest = rows.filter((r) => !ranked.includes(r));
    return { revealed: show, rows: [...ranked.map((r, i) => ({ ...r, rank: i + 1 })), ...rest.map((r) => ({ ...r, rank: null }))] };
  }

  private summary(s: Session, viewer: string) {
    const day = this.dayOf(s);
    const hide = s.secret && !this.revealed(s, viewer);
    const label = hide ? 'A recorded day, revealed when you finish' : day ? day.label : `Made-up day · ${(s.source as { symbol: string }).symbol}`;
    const symbol = hide ? '?' : day ? day.symbol : (s.source as { symbol: string }).symbol;
    const seat = this.seat(s, viewer);
    return {
      id: s.id,
      name: s.name,
      kind: s.kind,
      pace: s.pace,
      dayKind: s.source.kind,
      label,
      symbol,
      startClock: hide ? '09:30' : s.startClock,
      createdBy: s.createdBy,
      creator: this.s.members.find((m) => m.id === s.createdBy)?.name ?? 'a former member',
      createdAt: s.createdAt,
      minutes: s.seconds / 60,
      seconds: s.seconds,
      closesAt: s.closesAt,
      secret: s.secret,
      maxTrades: s.maxTrades ?? null,
      maxEntries: s.maxEntries ?? null,
      openDays: s.openDays ?? null,
      // How it was picked: in full for whoever opened it or once revealed, else only that it was random.
      random: s.random === undefined ? null : s.random === 'added' || s.createdBy === viewer || !hide ? s.random : { minutes: s.seconds / 60 },
      speed: s.speed,
      state: s.state,
      sec: s.pace === 'together' ? s.sec : undefined,
      seats: this.seatsOf(s).length,
      finished: this.seatsOf(s).filter((x) => x.state === 'done').length,
      joined: !!seat,
      myState: seat?.state ?? null,
    };
  }

  view(s: Session, memberId: string) {
    this.settle(s);
    const seat = this.seat(s, memberId);
    const sec = this.clockOf(s, seat);
    // Once you have finished (or the session has ended) the whole day is yours to look over.
    const review = seat?.state === 'done' || s.state === 'done' || s.state === 'closed';
    const steps = review && (seat || s.pace === 'together') ? this.steps(s) : s.pace === 'together' || seat ? this.steps(s).slice(0, sec / STEP_S) : [];
    const q = this.lastQuote(s, sec);
    return {
      session: this.summary(s, memberId),
      sec,
      steps,
      quote: sec > 0 && q.bid !== null ? q : null,
      board: this.board(s, memberId),
      me: seat ? this.mine(s, seat) : null,
      rules: { maxTrades: s.maxTrades ?? null, maxEntries: s.maxEntries ?? null, coolOffMin: COOL_OFF_MIN, shares: SHARES, speeds: SPEEDS, score: '60% result (50 + 20 per percent per 1,000-share lot, from 0 to 100) + 40% share of trades within the rules' },
    };
  }
  private mine(s: Session, seat: Seat) {
    const sec = this.clockOf(s, seat);
    return {
      state: seat.state,
      pos: seat.pos,
      trades: seat.trades,
      fills: this.fillsOf(seat),
      shared: !!seat.sharedPostId,
      tradesLeft: s.maxTrades ? Math.max(0, s.maxTrades - seat.trades.length - (seat.pos ? 1 : 0)) : null,
      broken: seat.broken,
      coolOffLeft: seat.lastLossSec >= 0 ? Math.max(0, Math.ceil(COOL_OFF_MIN - (sec - seat.lastLossSec) / 60)) : 0,
    };
  }

  /** Sessions this person can talk to the coach about (0.19.0): ones they joined, newest first. */
  sessionsOf(memberId: string): { id: string; name: string; kind: string; label: string; state: string; myState: string; createdAt: string }[] {
    return [...this.book.sessions]
      .reverse()
      .filter((s) => this.seat(s, memberId))
      .map((s) => {
        const sum = this.summary(s, memberId);
        return { id: s.id, name: s.name, kind: s.kind, label: sum.label, state: s.state, myState: this.seat(s, memberId)!.state, createdAt: s.createdAt };
      });
  }

  /**
   * What the coach may read about practice (0.19.0), as plain text: one session in full (the person's trades and
   * fills, the candles up to where their clock stands, or the whole day once revealed; the others' trades only
   * once revealed and if allowed), and the person's recent results. Nothing that the person could not see.
   */
  /**
   * The headlines the coach may read for a session (0.20.4): the recorded day's symbol, from the start of that day to
   * where the person's clock stands (the whole session once it is revealed to them). None for a made-up day, and
   * none while a secret competition still hides its day.
   */
  newsWindow(memberId: string, sessionId: string | undefined): { symbol: string; start: string; end: string } | undefined {
    const s = sessionId ? this.book.sessions.find((x) => x.id === sessionId) : undefined;
    const seat = s && this.seat(s, memberId);
    if (!s || !seat || s.source.kind !== 'recorded') return undefined;
    const revealed = this.revealed(s, memberId);
    if (s.secret && !revealed) return undefined;
    const dayId = s.source.dayId;
    const meta = this.book.days.find((d) => d.id === dayId);
    if (!meta) return undefined;
    const sec = revealed ? s.seconds : this.clockOf(s, seat);
    return { symbol: meta.symbol, start: new Date(etToEpoch(meta.day, '00:00')).toISOString(), end: new Date(etToEpoch(meta.day, s.startClock) + sec * 1000).toISOString() };
  }

  coachContext(memberId: string, sessionId: string | undefined, allow: { own: boolean; community: boolean }): string {
    if (!allow.own) return '';
    const out: string[] = [];
    const clock = (s: Session, sec: number) => {
      const [h, m] = s.startClock.split(':').map(Number);
      const t = h! * 60 + m! + Math.floor(sec / 60);
      return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
    };
    const s = sessionId ? this.book.sessions.find((x) => x.id === sessionId) : undefined;
    const seat = s && this.seat(s, memberId);
    if (s && seat) {
      const sum = this.summary(s, memberId);
      const revealed = this.revealed(s, memberId);
      const sec = revealed ? s.seconds : this.clockOf(s, seat);
      out.push(`## Session "${s.name}" (${s.kind}, ${s.pace === 'own' ? 'on their own time' : 'everyone at once'})`);
      out.push(`Day: ${sum.label}${s.source.kind === 'made-up' ? ' (a made-up day the platform generated)' : ''}. Length ${s.seconds / 60} min from ${s.startClock} ET. Their state: ${seat.state}${seat.state !== 'done' ? `, their clock at ${clock(s, sec)}` : ''}.`);
      out.push(`Rules: ${SHARES} shares an entry; adding in one direction allowed${s.maxEntries ? ` up to ${s.maxEntries} entries` : ''}; ${s.maxTrades ? `${s.maxTrades} trades at most` : 'no trade limit'}; after a losing trade wait ${COOL_OFF_MIN} minutes (day time) before the next; "trade anyway" counts as a broken rule. Score: 60% result (50 + 20 per percent per lot, 0–100) + 40% share of trades within the rules.`);
      const trades = seat.trades;
      out.push(trades.length ? 'Their trades:' : 'They made no trades.');
      trades.forEach((t, i) => out.push(`${i + 1}. ${t.side} ${(t.qty ?? SHARES).toLocaleString('en-US')} sh${(t.entries ?? 1) > 1 ? ` in ${t.entries} entries` : ''}: in ${clock(s, t.openedMin * 60)} @ ${t.entry}, out ${clock(s, t.closedMin * 60)} @ ${t.exit}, ${t.resultPct >= 0 ? '+' : ''}${t.resultPct.toFixed(2)}% per lot${t.pnl !== undefined ? `, ${t.pnl >= 0 ? '+' : '-'}$${Math.abs(t.pnl).toFixed(0)}` : ''}, ${t.brokeRule ? 'broke the 15-minute rule' : 'rules kept'}`));
      if (seat.pos) out.push(`Open now: ${seat.pos.side} ${(seat.pos.qty ?? SHARES).toLocaleString('en-US')} at ${seat.pos.entry} since ${clock(s, seat.pos.openedSec)}.`);
      const fills = this.fillsOf(seat);
      if (fills.length) out.push(`Their fills: ${fills.map((f) => `${clock(s, f.sec)} ${f.kind} ${f.side} ${f.qty} @ ${f.price}`).join('; ')}`);
      // The candles they have seen, one line a minute: time open high low close volume buy sell.
      const steps = this.steps(s).slice(0, sec / STEP_S);
      const rows: string[] = [];
      let cur: { t: number; o: number; h: number; l: number; c: number; v: number; b: number; sv: number } | undefined;
      const flush = () => cur && rows.push(`${clock(s, cur.t * 60)} ${cur.o} ${cur.h} ${cur.l} ${cur.c} ${cur.v} ${cur.b} ${cur.sv}`);
      for (const st of steps) {
        const t = Math.floor((st.s - 1) / 60);
        if (!cur || cur.t !== t) {
          flush();
          cur = st.p === null ? undefined : { t, o: st.p, h: st.p, l: st.p, c: st.p, v: 0, b: 0, sv: 0 };
        }
        if (!cur) continue;
        if (st.p !== null) Object.assign(cur, { h: Math.max(cur.h, st.p), l: Math.min(cur.l, st.p), c: st.p });
        cur.v += st.v;
        cur.b += st.bv ?? 0;
        cur.sv += st.sv ?? 0;
      }
      flush();
      if (rows.length) out.push(`1-minute candles ${revealed ? 'for the whole session' : 'up to their clock (they have not seen past it: do not guess what comes next)'} (time open high low close volume buyVolume sellVolume; buy/sell by Lee–Ready):\n${rows.join('\n')}`);
      if (revealed && allow.community) {
        const others = this.seatsOf(s).filter((x) => x.memberId !== memberId && x.state === 'done');
        for (const o of others) {
          const name = this.s.members.find((m) => m.id === o.memberId)?.name ?? 'someone';
          const res = o.trades.reduce((a, t) => a + t.resultPct, 0);
          out.push(`${name} on the same day: ${o.trades.length} trades, ${res >= 0 ? '+' : ''}${res.toFixed(2)}% per lot: ${o.trades.map((t) => `${t.side} in ${clock(s, t.openedMin * 60)} @ ${t.entry} out ${clock(s, t.closedMin * 60)} @ ${t.exit}`).join('; ')}`);
        }
      }
    }
    const mine = this.book.entries.filter((e) => e.memberId === memberId);
    if (mine.length) {
      out.push('## Their recent finished sessions');
      for (const e of mine) {
        const x = this.book.sessions.find((y) => y.id === e.sessionId);
        out.push(`${(e.finishedAt ?? "").slice(0, 10)} "${x?.name ?? 'a session'}": ${e.resultPct >= 0 ? '+' : ''}${e.resultPct.toFixed(2)}% per lot, ${e.trades} trades, ${e.brokenRules} broken rules${e.competition ? ' (competition)' : ''}`);
      }
    }
    return out.join('\n');
  }

  cardFor(memberId: string, ref: unknown): TradeCard | undefined {
    const r = (ref ?? {}) as { sessionId?: string; n?: number };
    const s = this.book.sessions.find((x) => x.id === r.sessionId);
    const seat = s && this.seat(s, memberId);
    const t = seat?.trades[Number(r.n)];
    if (!s || !t) throw new ApiError(400, 'That is not one of your practice trades.');
    if (s.secret && !this.revealed(s, memberId)) throw new ApiError(409, 'Share trades from a secret day once you have finished it.');
    const sum = this.summary(s, memberId);
    return { sessionId: s.id, sessionName: s.name, symbol: sum.symbol, side: t.side, entry: t.entry, exit: t.exit, resultPct: t.resultPct, heldMin: Math.round(t.closedMin - t.openedMin), keptRules: !t.brokeRule, qty: t.qty ?? SHARES, entries: t.entries ?? 1, ...(t.pnl !== undefined ? { pnl: t.pnl } : {}) };
  }

  // ------------------------------------------------------------ routes

  routes(): ApiRoute[] {
    const find = (id: string) => {
      const s = this.book.sessions.find((x) => x.id === id);
      if (!s) throw new ApiError(404, 'no such session');
      this.settle(s);
      return s;
    };
    const mayRun = (s: Session, me: { id: string; role: string }) => {
      if (s.createdBy !== me.id && me.role !== 'owner') throw new ApiError(403, 'Only the person who started it (or the owner) can do that.');
    };
    const changed = (s: Session) => {
      this.lan.push({ type: 'practice', id: s.id });
      this.store.changed();
    };
    const newSeat = (s: Session, memberId: string): Seat => ({ memberId, sessionId: s.id, sec: 0, state: s.pace === 'together' && s.state === 'live' ? 'playing' : 'ready', pos: null, trades: [], broken: 0, lastLossSec: -1, joinedAt: new Date().toISOString() });
    const speedOf = (v: unknown, dflt: number) => ((SPEEDS as readonly number[]).includes(Number(v)) ? Number(v) : dflt);

    return [
      // ---------------- recorded days
      {
        method: 'GET',
        path: /^\/api\/days$/,
        who: 'member',
        handler: () => ({ body: { days: [...this.book.days].filter((d) => !d.random).reverse() } }),
      },
      {
        method: 'GET',
        path: /^\/api\/days\/store$/,
        who: 'owner',
        handler: () => ({ body: { days: storedDays() } }),
      },
      {
        method: 'GET',
        path: /^\/api\/days\/store\/bars$/,
        who: 'owner',
        handler: async ({ url }) => {
          const query = url.searchParams;
          try {
            const r = await storedBars(String(query.get('feed')), String(query.get('day')), String(query.get('symbol')));
            if (!r) throw new Error('nothing stored for that day');
            return { body: r };
          } catch (e) {
            throw new ApiError(400, (e as Error).message);
          }
        },
      },
      {
        method: 'POST',
        path: /^\/api\/days$/,
        who: 'owner',
        handler: async ({ me, body }) => {
          const feed = String(body.feed ?? '');
          const day = String(body.day ?? '');
          const symbol = String(body.symbol ?? '').toUpperCase();
          const from = String(body.from ?? '');
          const to = String(body.to ?? '');
          let copied: Awaited<ReturnType<typeof recordedSteps>>;
          try {
            copied = await recordedSteps(feed, day, symbol, from, to);
          } catch (e) {
            throw new ApiError(400, (e as Error).message);
          }
          const meta: DayMeta = { id: randomUUID(), symbol, feed, day, from, to, label: '', dataset: 'shared', addedBy: me!.id, addedAt: new Date().toISOString(), trades: copied.trades, quotes: copied.quotes, steps: copied.steps.length };
          meta.label = dayLabel(meta);
          this.files.save(meta.id, copied.steps);
          this.book.days.push(meta);
          this.store.changed();
          this.log('practice_day_added', { symbol, day, from, to, feed, trades: copied.trades });
          return { status: 201, body: { day: meta } };
        },
      },
      {
        // A day from a member's own data (0.20.3, ADR-0027 §3c). Their own browser brings the steps their own cell
        // computed; the community never reaches a cell. The steps are checked, kept once, and labelled as theirs.
        method: 'POST',
        path: /^\/api\/days\/own$/,
        who: 'member',
        handler: async ({ me, body }) => {
          const feed = String(body.feed ?? '');
          const day = String(body.day ?? '');
          const symbol = String(body.symbol ?? '').toUpperCase();
          const from = String(body.from ?? '');
          const to = String(body.to ?? '');
          const steps = validSteps(body.steps);
          if (!['sip', 'iex'].includes(feed) || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^[A-Z.]{1,10}$/.test(symbol) || !HHMM.test(from) || !HHMM.test(to) || from >= to) throw new ApiError(400, 'feed, day, symbol, from and to are needed');
          if (!steps) throw new ApiError(400, 'Those steps do not look like a recorded day (12 to 2,880 five-second steps, in order, with real prices).');
          const meta: DayMeta = { id: randomUUID(), symbol, feed, day, from, to, label: '', dataset: 'shared', addedBy: me!.id, addedAt: new Date().toISOString(), trades: Number(body.trades) || 0, quotes: Number(body.quotes) || 0, steps: steps.length, source: { memberId: me!.id, name: me!.name } };
          meta.label = dayLabel({ ...meta, ...(me!.role === 'owner' ? {} : { owner: me!.name }) });
          this.files.save(meta.id, steps);
          this.book.days.push(meta);
          this.store.changed();
          this.log('practice_day_added', { symbol, day, from, to, feed, own: me!.id });
          return { status: 201, body: { day: meta } };
        },
      },
      {
        method: 'DELETE',
        path: /^\/api\/days\/([^/]+)$/,
        who: 'member',
        handler: ({ params, me }) => {
          const i = this.book.days.findIndex((d) => d.id === params[0]);
          if (i < 0) throw new ApiError(404, 'no such day');
          // The owner removes any day; a member only the days they brought.
          if (me!.role !== 'owner' && this.book.days[i]!.addedBy !== me!.id) throw new ApiError(403, 'Only the owner, or whoever added it, can remove a day.');
          if (this.book.sessions.some((s) => s.source.kind === 'recorded' && s.source.dayId === params[0] && ['open', 'lobby', 'live', 'paused'].includes(s.state))) throw new ApiError(409, 'A session that is still open uses this day.');
          this.book.days.splice(i, 1);
          this.store.changed();
          return { body: { ok: true } };
        },
      },

      // ---------------- sessions
      {
        method: 'GET',
        path: /^\/api\/practice$/,
        who: 'member',
        handler: ({ me }) => {
          for (const s of this.book.sessions) this.settle(s);
          return {
            body: {
              sessions: [...this.book.sessions].reverse().slice(0, 50).map((s) => this.summary(s, me!.id)),
              rules: { coolOffMin: COOL_OFF_MIN, shares: SHARES, speeds: SPEEDS },
            },
          };
        },
      },
      {
        method: 'POST',
        path: /^\/api\/practice$/,
        who: 'member',
        handler: async ({ me, body }) => {
          const kind = body.kind === 'competition' ? 'competition' : 'practice';
          const pace = body.pace === 'together' ? 'together' : 'own';
          const seed = Math.floor(Math.random() * 2 ** 31);
          let source!: Source;
          let seconds!: number;
          let startClock = '09:30';
          let secret = false;
          let random: RandomAsk | 'added' | undefined;
          const recorded = (day: DayMeta) => {
            source = { kind: 'recorded', dayId: day.id };
            seconds = day.steps * STEP_S;
            startClock = day.from;
          };
          const like = typeof body.sameDayAs === 'string' ? this.book.sessions.find((x) => x.id === body.sameDayAs) : undefined;
          if (typeof body.sameDayAs === 'string' && !like) throw new ApiError(400, 'That session is not in the list.');
          if (like) {
            // Again, on the very same day (made-up from the same seed, or the same recorded window).
            source = like.source;
            seconds = like.seconds;
            startClock = like.startClock;
            secret = like.secret || (kind === 'competition' && like.source.kind === 'recorded' && body.secret !== false);
          } else if (body.random === 'added') {
            // Any of the recorded days already added (anyone may ask for this).
            const pool = this.book.days.filter((d) => !d.random);
            if (!pool.length) throw new ApiError(409, 'No recorded days have been added yet.');
            recorded(pool[Math.floor(Math.random() * pool.length)]!);
            random = 'added';
            secret = body.secret !== false;
          } else if (body.random && typeof body.random === 'object') {
            // A random window from the store, within what was fixed (the owner only: it reads the store).
            if (me!.role !== 'owner') throw new ApiError(403, 'Only the owner can pick from the stored days.');
            const r = body.random as Record<string, unknown>;
            const ask: RandomAsk = {
              minutes: [15, 30, 60, 90, 120].includes(Number(r.minutes)) ? Number(r.minutes) : 60,
              ...(typeof r.symbol === 'string' && r.symbol ? { symbol: r.symbol.toUpperCase() } : {}),
              ...(typeof r.day === 'string' && r.day ? { day: r.day } : {}),
              ...(typeof r.from === 'string' && r.from ? { from: r.from } : {}),
            };
            let got: Awaited<ReturnType<typeof randomWindow>>;
            try {
              got = await randomWindow(ask);
            } catch (e) {
              throw new ApiError(400, (e as Error).message);
            }
            const meta: DayMeta = { id: randomUUID(), symbol: got.symbol, feed: got.feed, day: got.day, from: got.from, to: got.to, label: '', dataset: 'shared', addedBy: me!.id, addedAt: new Date().toISOString(), trades: got.trades, quotes: got.quotes, steps: got.steps.length, random: true };
            meta.label = dayLabel(meta);
            this.files.save(meta.id, got.steps);
            this.book.days.push(meta);
            recorded(meta);
            random = ask;
            secret = body.secret !== false;
          } else if (typeof body.dayId === 'string' && body.dayId) {
            const day = this.book.days.find((d) => d.id === body.dayId);
            if (!day) throw new ApiError(400, 'That recorded day is not in the list.');
            recorded(day);
            secret = kind === 'competition' ? body.secret !== false : body.secret === true;
          } else {
            const minutes = [30, 60, 120].includes(Number(body.minutes)) ? Number(body.minutes) : 60;
            source = { kind: 'made-up', seed, symbol: `SYN${(seed % 90) + 10}` };
            seconds = minutes * 60;
          }
          const days = [1, 3, 7].includes(Number(body.openDays)) ? Number(body.openDays) : kind === 'competition' ? 3 : 0;
          const n = this.book.sessions.length + 1;
          const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 60) : `${NAMES[seed % NAMES.length]} · ${n}`;
          const s: Session = {
            id: randomUUID(),
            name,
            kind,
            pace,
            createdBy: me!.id,
            createdAt: new Date().toISOString(),
            source,
            seconds,
            startClock,
            secret,
            speed: speedOf(body.speed, 10),
            state: pace === 'own' ? 'open' : 'lobby',
            sec: 0,
            ...(random ? { random } : {}),
            ...(days ? { openDays: days } : {}),
            ...(capOf(body.maxTrades, 100) ? { maxTrades: capOf(body.maxTrades, 100) } : {}),
            ...(capOf(body.maxEntries, 100) ? { maxEntries: capOf(body.maxEntries, 100) } : {}),
            ...(pace === 'own' && days ? { closesAt: new Date(Date.now() + days * 86_400_000).toISOString() } : {}),
          };
          this.book.sessions.push(s);
          this.book.seats.push(newSeat(s, me!.id));
          const when = pace === 'own' ? `play it when you have time${s.closesAt ? `, by ${new Date(s.closesAt).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}` : ''}` : 'everyone plays at once';
          const what = source.kind === 'recorded' ? (secret ? 'a secret recorded day' : this.dayOf(s)!.label) : 'a made-up day';
          const note: Message = { id: randomUUID(), roomId: 'practice', memberId: me!.id, ts: new Date().toISOString(), text: '', celebrate: { milestoneId: '', title: `${me!.name} opened a ${kind === 'competition' ? 'competition' : 'practice session'}: ${name}, ${what}, ${s.seconds / 60} minutes; ${when}. Open it under Practice.` }, reactions: [] };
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
          if (s.state === 'done' || s.state === 'closed') throw new ApiError(409, 'That session has finished.');
          if (s.pace === 'together' && s.kind === 'competition' && s.state !== 'lobby') throw new ApiError(409, 'A competition everyone plays at once takes new people only before it starts.');
          if (!this.seat(s, me!.id)) this.book.seats.push(newSeat(s, me!.id));
          changed(s);
          return { body: this.view(s, me!.id) };
        },
      },
      {
        // Own time: move my clock forward (never back), and get the steps up to there.
        method: 'POST',
        path: /^\/api\/practice\/([^/]+)\/play$/,
        who: 'member',
        handler: ({ params, me, body }) => {
          const s = find(params[0]!);
          if (s.pace !== 'own') throw new ApiError(409, 'Everyone plays this session at once: its clock is shared.');
          if (s.state === 'closed') throw new ApiError(409, 'This session has closed.');
          let seat = this.seat(s, me!.id);
          if (!seat) this.book.seats.push((seat = newSeat(s, me!.id)));
          if (seat.state === 'done') throw new ApiError(409, 'You have finished this one.');
          const from = seat.sec;
          const to = Math.min(s.seconds, Math.max(from, Math.floor(Number(body.to) / STEP_S) * STEP_S || 0));
          const starting = seat.state === 'ready';
          seat.state = 'playing';
          seat.sec = Math.max(to, STEP_S);
          const steps = this.steps(s).slice(from / STEP_S, seat.sec / STEP_S);
          if (seat.sec >= s.seconds) {
            this.finishSeat(s, seat, s.seconds);
            changed(s);
            this.lan.milestonesMoved();
            return { body: this.view(s, me!.id) };
          }
          if (starting) changed(s);
          else this.store.changed();
          const q = this.lastQuote(s, seat.sec);
          return { body: { sec: seat.sec, steps, quote: q.bid !== null ? q : null, me: this.mine(s, seat) } };
        },
      },
      {
        // Own time: end my run now (anything open closes at the current quote).
        method: 'POST',
        path: /^\/api\/practice\/([^/]+)\/finish$/,
        who: 'member',
        handler: ({ params, me }) => {
          const s = find(params[0]!);
          const seat = this.seat(s, me!.id);
          if (s.pace !== 'own' || !seat || seat.state !== 'playing') throw new ApiError(409, 'Nothing to finish.');
          this.finishSeat(s, seat, seat.sec);
          changed(s);
          this.lan.milestonesMoved();
          return { body: this.view(s, me!.id) };
        },
      },
      {
        method: 'POST',
        path: /^\/api\/practice\/([^/]+)\/(start|pause|resume|speed)$/,
        who: 'member',
        handler: ({ params, me, body }) => {
          const s = find(params[0]!);
          if (s.pace !== 'together') throw new ApiError(409, 'Each person runs their own clock in this session.');
          mayRun(s, me!);
          const act = params[1];
          if (act === 'start' && s.state === 'lobby') {
            Object.assign(s, { state: 'live', sec: STEP_S, startedAt: new Date().toISOString() });
            for (const seat of this.seatsOf(s)) seat.state = 'playing';
            this.run(s);
          } else if (act === 'pause' && s.state === 'live') {
            s.state = 'paused';
            clearInterval(this.timers.get(s.id));
          } else if (act === 'resume' && s.state === 'paused') {
            s.state = 'live';
            this.run(s);
          } else if (act === 'speed' && s.state !== 'done') {
            s.speed = speedOf(body.speed, s.speed);
            if (s.state === 'live') this.run(s);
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
          const seat = this.seat(s, me!.id);
          if (!seat) throw new ApiError(409, 'Join the session first.');
          if (s.pace === 'together' && s.state !== 'live' && s.state !== 'paused') throw new ApiError(409, s.state === 'lobby' ? 'The session has not started yet.' : 'The session has finished.');
          if (s.pace === 'own' && seat.state !== 'playing') throw new ApiError(409, seat.state === 'ready' ? 'Press Play first.' : 'You have finished this one.');
          if (s.state === 'closed') throw new ApiError(409, 'This session has closed.');
          const sec = this.clockOf(s, seat);
          const q = this.lastQuote(s, sec);
          if (q.bid === null || q.ask === null) throw new ApiError(409, 'There is no quote yet to trade at.');
          const action = body.action;
          const fill = (side: 'buy' | 'sell', price: number) => {
            this.store.changed();
            this.lan.push({ type: 'practice', id: s.id });
            return { body: { ...this.view(s, me!.id), filled: { side, price } } };
          };
          if (action === 'flatten') {
            if (!seat.pos) throw new ApiError(409, 'Nothing to flatten.');
            const t = this.close(s, seat, sec);
            return fill(t.side === 'long' ? 'sell' : 'buy', t.exit);
          }
          if (action !== 'long' && action !== 'short') throw new ApiError(400, 'action is long, short or flatten');
          if (seat.pos && seat.pos.side !== action) throw new ApiError(409, `You are ${seat.pos.side}: flatten first to go ${action}.`);
          if (seat.pos) {
            // Adding in the same direction: another lot at the touch, the entry becomes the average.
            const n = seat.pos.entries ?? 1;
            if (s.maxEntries && n >= s.maxEntries) throw new ApiError(409, `This session allows ${s.maxEntries} entr${s.maxEntries === 1 ? 'y' : 'ies'} per position.`);
            const px = action === 'long' ? q.ask : q.bid;
            const qty = seat.pos.qty ?? SHARES;
            seat.pos.entry = Math.round(((seat.pos.entry * qty + px * SHARES) / (qty + SHARES)) * 10000) / 10000;
            seat.pos.qty = qty + SHARES;
            seat.pos.entries = n + 1;
            this.addFill(seat, { sec, side: action === 'long' ? 'buy' : 'sell', price: px, qty: SHARES, kind: 'add', n: seat.trades.length });
            return fill(action === 'long' ? 'buy' : 'sell', px);
          }
          if (s.maxTrades && seat.trades.length >= s.maxTrades) throw new ApiError(409, `This session allows ${s.maxTrades} trade${s.maxTrades === 1 ? '' : 's'}.`);
          const sinceMin = seat.lastLossSec >= 0 ? (sec - seat.lastLossSec) / 60 : Infinity;
          const breaking = sinceMin < COOL_OFF_MIN;
          if (breaking && body.override !== true) {
            const ago = Math.floor(sinceMin);
            return { status: 409, body: { error: `Your last trade was a loss ${ago < 1 ? 'less than a minute' : `${ago} minute${ago === 1 ? '' : 's'}`} ago. The rule is ${COOL_OFF_MIN} minutes before the next one.`, rule: 'cool-off', minutesLeft: Math.ceil(COOL_OFF_MIN - sinceMin) } };
          }
          if (breaking) seat.broken++;
          seat.pos = { side: action, entry: action === 'long' ? q.ask : q.bid, qty: SHARES, entries: 1, openedSec: sec, brokeRule: breaking };
          if (seat.fills || !seat.trades.length) this.addFill(seat, { sec, side: action === 'long' ? 'buy' : 'sell', price: seat.pos.entry, qty: SHARES, kind: 'entry', n: seat.trades.length });
          return fill(action === 'long' ? 'buy' : 'sell', seat.pos.entry);
        },
      },
      {
        method: 'POST',
        path: /^\/api\/practice\/([^/]+)\/post-result$/,
        who: 'member',
        handler: ({ params, me, body }) => {
          const s = find(params[0]!);
          const seat = this.seat(s, me!.id);
          if (!seat || seat.state !== 'done') throw new ApiError(409, 'Share your session once you have finished.');
          if (seat.sharedPostId) throw new ApiError(409, 'You have shared this session already.');
          const { rows } = this.board(s, me!.id);
          const row = rows.find((r) => r.memberId === me!.id) as unknown as { rank: number | null; resultPct: number; pnl: number; trades: number; kept: number };
          const finished = rows.filter((r) => r.status === 'finished').length;
          const sign = (x: number) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x).toFixed(2)}%`;
          const usd = (x: number) => `${x > 0 ? '+' : x < 0 ? '−' : ''}$${Math.abs(Math.round(x)).toLocaleString('en-US')}`;
          const nth = (n: number) => (n === 1 ? '1st' : n === 2 ? '2nd' : n === 3 ? '3rd' : `${n}th`);
          const extra = typeof body.text === 'string' ? body.text.trim().slice(0, 2000) : '';
          const sum = this.summary(s, me!.id);
          // Every trade in one place: the person shares the whole session once, not trade by trade.
          const at = (sec: number) => {
            const [h, m] = s.startClock.split(':').map(Number);
            const t = h! * 60 + m! + Math.floor(sec / 60);
            return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
          };
          const tradeLines = seat.trades
            .map((t, i) => `${i + 1}. ${t.side === 'long' ? 'Long' : 'Short'} ${(t.qty ?? SHARES).toLocaleString('en-US')}${(t.entries ?? 1) > 1 ? ` in ${t.entries} entries` : ''}: ${at(t.openedMin * 60)} @ ${t.entry} → ${at(t.closedMin * 60)} @ ${t.exit.toFixed(2)}, ${sign(t.resultPct)}${t.pnl !== undefined ? ` (${usd(t.pnl)})` : ''}, ${t.brokeRule ? 'broke the 15-minute rule' : 'rules kept'}`)
            .join('\n');
          const p: Post = {
            id: randomUUID(),
            memberId: me!.id,
            ts: new Date().toISOString(),
            kind: 'result',
            text: `${s.kind === 'competition' ? 'Competition' : 'Practice'} "${s.name}" (${sum.label}): ${row.rank ? `${nth(row.rank)} of ${finished} so far, ` : ''}${sign(row.resultPct)} (${usd(row.pnl)}), ${row.trades} trade${row.trades === 1 ? '' : 's'}, ${row.kept} within the rules.${tradeLines ? `\n\n${tradeLines}` : ''}${extra ? `\n\n${extra}` : ''}`,
            reactions: [],
            comments: [],
          };
          this.s.posts.push(p);
          seat.sharedPostId = p.id;
          this.lan.push({ type: 'post', post: p });
          // A line in #practice points everyone to it.
          const note: Message = { id: randomUUID(), roomId: 'practice', memberId: me!.id, ts: new Date().toISOString(), text: `Shared my session "${s.name}": ${sign(row.resultPct)} (${usd(row.pnl)}), ${row.trades} trade${row.trades === 1 ? '' : 's'}. The trades and my notes are in the Feed.`, reactions: [] };
          this.s.messages.push(note);
          this.lan.push({ type: 'message', message: note });
          this.lan.milestonesMoved();
          this.store.changed();
          return { status: 201, body: { post: p } };
        },
      },
    ];
  }
}

