/**
 * Session replay (0.8.0, ADR-0013): plays a recorded day from the market-data store back through the
 * market hub, in the order it arrived (each event's receive time `rx`), at 1× to 30×, with pause and
 * stop. DEV and TEST, and PROD where practice is on (TP_PRACTICE=1, the hosted platform, 0.21.1); the Mac's PROD
 * trades the live market and never replays. Replayed events are published
 * on the `market` channel exactly as live ones are, and never recorded again.
 *
 * The replay clock is the recorded session's time: it starts at the chosen ET time (or the first
 * recorded event) and advances at `speed` × wall time.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { MarketBar, MarketQuote, MarketTrade, Mode, ReplayStatus } from '@tp/contracts';
import { practiceAllowed } from '@tp/instance';
import type { Feed } from './alpaca.ts';
import { hasTape, readTape, type TapeKind } from './tape.ts';

export const REPLAY_SPEEDS = [1, 2, 5, 10, 30] as const;
export type ReplaySpeed = (typeof REPLAY_SPEEDS)[number];

export const replayAllowed = (mode: Mode, env: NodeJS.ProcessEnv = process.env) => practiceAllowed(mode, env);

type Ev = { rx: number; ev: MarketTrade | MarketQuote | MarketBar };

export interface ReplaySink {
  trade: (t: MarketTrade) => void;
  quote: (q: MarketQuote) => void;
  bar: (b: MarketBar) => void;
  status: (s: ReplayStatus) => void;
}

export interface ReplayRequest {
  day: string;
  feed: Feed;
  /** A golden tape to play instead of the day's live tape (0.9.2): its folder and id. */
  golden?: { dir: string; id: string };
  symbols?: string[];
  speed?: number;
  /** ET wall time to start from, HH:MM or HH:MM:SS; default the first recorded event. */
  from?: string;
}

const ms = (iso: string) => Date.parse(iso.replace(/(\.\d{3})\d+/, '$1'));

/** Epoch ms of an ET wall time on a New York date. */
export function etToEpoch(day: string, hhmm: string): number {
  const [h = 0, m = 0, s = 0] = hhmm.split(':').map(Number);
  const [Y, M, D] = day.split('-').map(Number);
  const guess = Date.UTC(Y!, M! - 1, D!, h, m, s);
  const offsetAt = (t: number) => {
    const name = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'shortOffset' }).formatToParts(new Date(t)).find((p) => p.type === 'timeZoneName')!.value;
    return Number(name.replace('GMT', '') || 0) * 3_600_000;
  };
  return guess - offsetAt(guess - offsetAt(guess));
}

/** The days the store can replay, per feed, with their symbols. */
export function replayDays(store: string): { feed: Feed; day: string; symbols: string[] }[] {
  const out: { feed: Feed; day: string; symbols: string[] }[] = [];
  const tapes = join(store, 'tapes');
  if (!existsSync(tapes)) return out;
  for (const feed of readdirSync(tapes).sort()) {
    if (feed !== 'iex' && feed !== 'sip') continue;
    for (const day of readdirSync(join(tapes, feed)).sort().reverse()) {
      const dir = join(tapes, feed, day);
      if (!statSync(dir).isDirectory()) continue;
      const symbols = readdirSync(dir).filter((s) => statSync(join(dir, s)).isDirectory() && hasTape(join(dir, s), 'trades')).sort();
      if (symbols.length) out.push({ feed, day, symbols });
    }
  }
  return out;
}

export class Replay {
  private events: Ev[] = [];
  private idx = 0;
  private clock = 0;
  private anchorWall = 0;
  private anchorClock = 0;
  private speed: ReplaySpeed = 1;
  private state: ReplayStatus['state'] = 'off';
  private timer: NodeJS.Timeout | undefined;
  private statusTimer: NodeJS.Timeout | undefined;
  private start = 0;
  private end = 0;
  readonly day: string;
  readonly feed: Feed;
  readonly symbols: string[];
  readonly golden: string | undefined;
  /** Everything replayed so far, per symbol: the bars (for the chart seed) and the latest trade and quote. */
  readonly bars = new Map<string, MarketBar[]>();
  readonly lastTrade = new Map<string, MarketTrade>();
  readonly lastQuote = new Map<string, MarketQuote>();

  /** Reads the day (or golden tape) and prepares the replay. */
  static async open(store: string, req: ReplayRequest, sink: ReplaySink): Promise<Replay> {
    const dir = req.golden?.dir ?? join(store, 'tapes', req.feed, req.day);
    const loaded = new Map<string, Record<TapeKind, Record<string, unknown>[]>>();
    if (existsSync(dir))
      for (const s of readdirSync(dir)) {
        if (!statSync(join(dir, s)).isDirectory() || (req.symbols?.length && !req.symbols.includes(s))) continue;
        loaded.set(s, { trades: await readTape(join(dir, s), 'trades'), quotes: await readTape(join(dir, s), 'quotes'), bars: await readTape(join(dir, s), 'bars') });
      }
    return new Replay(store, req, sink, loaded);
  }

  private constructor(
    store: string,
    req: ReplayRequest,
    private readonly sink: ReplaySink,
    loaded: Map<string, Record<TapeKind, Record<string, unknown>[]>>,
  ) {
    this.day = req.day;
    this.feed = req.feed;
    this.golden = req.golden?.id;
    const dir = req.golden?.dir ?? join(store, 'tapes', req.feed, req.day);
    if (!existsSync(dir)) throw new Error(`nothing recorded on ${req.day} (${req.feed.toUpperCase()})`);
    const available = readdirSync(dir).filter((s) => statSync(join(dir, s)).isDirectory());
    this.symbols = (req.symbols?.length ? req.symbols.filter((s) => available.includes(s)) : available).sort();
    if (!this.symbols.length) throw new Error(`none of ${req.symbols?.join(', ')} was recorded on ${req.day}`);
    // Every record comes through readTape (0.13.0): compacted Parquet and JSON lines alike, a fill record the
    // live tape also holds counted once. Live records play at their arrival time; filled and imported ones
    // never arrived live, so they play at exchange time (a bar at the end of its minute).
    for (const symbol of this.symbols) {
      const tape = loaded.get(symbol);
      for (const kind of ['trades', 'quotes', 'bars'] as const) {
        for (const rec of tape?.[kind] ?? []) {
          const { rx, src: _s, ...ev } = rec as { rx?: string; src?: string } & (MarketTrade | MarketQuote | MarketBar);
          const e = ev as MarketTrade | MarketQuote | MarketBar;
          const t = rx !== undefined ? ms(rx) : e.type === 'bar' ? ms(e.t) + 60_000 : ms(e.ts);
          if (Number.isFinite(t)) this.events.push({ rx: t, ev: e });
        }
      }
    }
    if (!this.events.length) throw new Error(`the tape for ${req.day} is empty`);
    this.events.sort((a, b) => a.rx - b.rx);
    this.start = this.events[0]!.rx;
    this.end = this.events[this.events.length - 1]!.rx;
    this.setSpeed(req.speed ?? 1);
    // Starting later: everything before the start time is applied silently, so bars, the latest trade, and
    // the latest quote are as they were at that moment.
    const from = req.from ? etToEpoch(req.day, req.from) : this.start;
    if (from > this.end) throw new Error(`the tape for ${req.day} ends at ${new Date(this.end).toISOString()}; nothing after ${req.from} ET`);
    this.clock = Math.max(from, this.start);
    while (this.idx < this.events.length && this.events[this.idx]!.rx <= this.clock) this.apply(this.events[this.idx++]!, false);
  }

  play(): void {
    if (this.state === 'playing' || this.state === 'ended') return;
    this.state = 'playing';
    this.anchorWall = Date.now();
    this.anchorClock = this.clock;
    clearInterval(this.timer);
    this.timer = setInterval(() => this.tick(), 25);
    clearInterval(this.statusTimer);
    this.statusTimer = setInterval(() => this.sink.status(this.status()), 500);
    this.sink.status(this.status());
  }

  /** Loaded but not started (0.16.1, the tutor's Load): paused at the start time, ready to play. */
  hold(): void {
    if (this.state !== 'off') return;
    this.state = 'paused';
    this.sink.status(this.status());
  }

  pause(): void {
    if (this.state !== 'playing') return;
    this.tick();
    this.state = 'paused';
    clearInterval(this.timer);
    clearInterval(this.statusTimer);
    this.sink.status(this.status());
  }

  stop(): void {
    clearInterval(this.timer);
    clearInterval(this.statusTimer);
    this.state = 'off';
  }

  setSpeed(speed: number): void {
    if (!REPLAY_SPEEDS.includes(speed as ReplaySpeed)) throw new Error(`speed must be one of ${REPLAY_SPEEDS.join(', ')}`);
    if (this.state === 'playing') {
      this.tick();
      this.anchorWall = Date.now();
      this.anchorClock = this.clock;
    }
    this.speed = speed as ReplaySpeed;
    if (this.state !== 'off') this.sink.status(this.status());
  }

  get playing(): boolean {
    return this.state === 'playing' || this.state === 'paused' || this.state === 'ended';
  }

  status(): ReplayStatus {
    return {
      type: 'replay',
      state: this.state,
      day: this.day,
      feed: this.feed,
      ...(this.golden ? { golden: this.golden } : {}),
      symbols: this.symbols,
      speed: this.speed,
      clock: new Date(this.clock).toISOString(),
      start: new Date(this.start).toISOString(),
      end: new Date(this.end).toISOString(),
    };
  }

  private tick(): void {
    if (this.state !== 'playing') return;
    this.clock = Math.min(this.anchorClock + (Date.now() - this.anchorWall) * this.speed, this.end);
    // At most a few thousand events per tick, so a burst never stalls the service.
    let n = 0;
    while (this.idx < this.events.length && this.events[this.idx]!.rx <= this.clock && n++ < 5000) this.apply(this.events[this.idx++]!, true);
    if (this.idx >= this.events.length) {
      clearInterval(this.timer);
      clearInterval(this.statusTimer);
      this.state = 'ended';
      this.sink.status(this.status());
    }
  }

  private apply(e: Ev, publish: boolean): void {
    const ev = e.ev;
    if (ev.type === 'trade') {
      this.lastTrade.set(ev.symbol, ev);
      if (publish) this.sink.trade(ev);
    } else if (ev.type === 'quote') {
      this.lastQuote.set(ev.symbol, ev);
      if (publish) this.sink.quote(ev);
    } else if (ev.type === 'bar') {
      const list = this.bars.get(ev.symbol) ?? [];
      const at = list.findIndex((b) => b.t === ev.t);
      if (at >= 0) list[at] = ev;
      else list.push(ev);
      this.bars.set(ev.symbol, list);
      if (publish) this.sink.bar(ev);
    }
  }
}
