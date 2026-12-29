/**
 * Platform data in tradeTutor's shapes (0.16.1, ADR-0021). Pure functions, tested on their own; the tutor's
 * screens are unchanged and these turn what the master and the order engine say into what they were written
 * against.
 */
import type { Lot, LotsView, MarketQuote, TradePair } from '@tp/contracts';
import type { ChartBar, FootprintBar, LedgerRow, Quote, ReplayStatePayload } from '../../packages/shared/src/index.ts';

const ms = (iso: string) => Date.parse(iso.replace(/(\.\d{3})\d+/, '$1'));

/** A recorded 1-minute bar as the tutor's chart bar (time in Unix seconds). */
export const chartBar = (symbol: string, b: { t: string; o: number; h: number; l: number; c: number; v: number }): ChartBar => ({
  symbol,
  time: Math.floor(ms(b.t) / 1000),
  open: b.o,
  high: b.h,
  low: b.l,
  close: b.c,
  volume: b.v,
});

/** New York wall time of an epoch, HH:MM:SS (what the master's replay takes as `from`). */
export function etHms(epochMs: number): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date(epochMs));
}

const ET_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
/** New York trading date of a timestamp, YYYY-MM-DD. */
export function etDay(epochMs: number): string {
  return ET_DAY.format(new Date(epochMs));
}

/** Epoch seconds of 09:30 ET on the day of a bar (the regular session's open). */
export function rthOpenSec(daySec: number): number {
  const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(daySec * 1000));
  const noon = new Date(`${ymd}T12:00:00Z`);
  const off = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'shortOffset' }).formatToParts(noon).find((p) => p.type === 'timeZoneName')?.value ?? 'GMT-5';
  const hours = Number(off.replace('GMT', '') || '0');
  return Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(5, 7)) - 1, Number(ymd.slice(8, 10)), 9 - hours, 30) / 1000;
}

/** The replayed quote, labelled with where it came from (recorded NBBO, never modelled). */
export const quote = (q: Pick<MarketQuote, 'symbol' | 'bid' | 'ask' | 'ts'>, feed: 'sip' | 'iex' | undefined, last?: number): Quote => ({
  symbol: q.symbol,
  bid: q.bid,
  ask: q.ask,
  ...(last != null ? { last } : {}),
  atMs: ms(q.ts),
  feedLabel: feed === 'iex' ? 'IEX (degraded)' : 'SIP',
  spread: Math.round((q.ask - q.bid) * 100) / 100,
  quoteSource: 'hist-nbbo',
});

/** One trade into the forming bar of its minute: a new bar when the minute changes. */
export function formBar(current: ChartBar | null, symbol: string, price: number, size: number, tsMs: number): ChartBar {
  const time = Math.floor(tsMs / 60_000) * 60;
  if (!current || current.time !== time) return { symbol, time, open: price, high: price, low: price, close: price, volume: size, partial: true };
  return { ...current, high: Math.max(current.high, price), low: Math.min(current.low, price), close: price, volume: current.volume + size, partial: true };
}

/** The tutor's replay panel: bars of the regular session completed before the clock, and the bar countdown. */
export function replayState(s: { state: string; speed?: number; clock?: string }, rth: ChartBar[], symbol: string, date: string): ReplayStatePayload {
  const clockSec = s.clock ? ms(s.clock) / 1000 : 0;
  const index = rth.filter((b) => b.time + 60 <= clockSec).length;
  return {
    playing: s.state === 'playing',
    speed: s.speed ?? 1,
    index,
    total: rth.length,
    symbol,
    date,
    timeframe: '1Min',
    intraBarTicks: 0,
    countdownSec: clockSec ? 60 - Math.floor(clockSec % 60) : 0,
  };
}

/** Context the order engine's lots do not carry: when each fill happened on the session clock, and the tags. */
export interface RowContext {
  /** Order id → session time (ms) when its fill was seen. */
  fillSession: Map<string, number>;
  sessionDate?: string;
  speed?: number;
  tags: Map<string, Partial<LedgerRow>>;
}

/** An open lot of the sim account as a tutor ledger row. */
export function lotRow(l: Lot, ctx: RowContext): LedgerRow {
  const entryBar = l.entryOrderId ? ctx.fillSession.get(l.entryOrderId) : undefined;
  return {
    id: l.id,
    symbol: l.symbol,
    side: l.side,
    qty: l.qty,
    entryAvg: l.entryPrice,
    status: 'open',
    openedAtMs: ms(l.openedAt),
    quoteSource: 'hist-nbbo',
    mode: 'historic',
    ...(entryBar != null ? { entryBarTimeMs: entryBar } : {}),
    ...(ctx.sessionDate ? { sessionDate: ctx.sessionDate } : {}),
    ...(ctx.speed ? { speed: ctx.speed } : {}),
    ...(ctx.tags.get(l.id) ?? {}),
  };
}

/** A closed pair of the sim account as a tutor ledger row. */
export function pairRow(p: TradePair, ctx: RowContext): LedgerRow {
  const entryId = p.entryFills.find((f) => f.orderId)?.orderId;
  const exitId = p.exitFills.find((f) => f.orderId)?.orderId;
  const entryBar = entryId ? ctx.fillSession.get(entryId) : undefined;
  const exitBar = exitId ? ctx.fillSession.get(exitId) : undefined;
  return {
    id: p.id,
    symbol: p.symbol,
    side: p.side,
    qty: p.qty,
    entryAvg: p.entryPrice,
    status: 'closed',
    openedAtMs: ms(p.openedAt),
    closedAtMs: ms(p.closedAt),
    exitAvg: p.exitPrice,
    realizedPl: p.pl,
    quoteSource: 'hist-nbbo',
    mode: 'historic',
    ...(entryBar != null ? { entryBarTimeMs: entryBar } : {}),
    ...(exitBar != null ? { exitBarTimeMs: exitBar } : {}),
    ...(ctx.sessionDate ? { sessionDate: ctx.sessionDate } : {}),
    ...(ctx.tags.get(p.id) ?? {}),
  };
}

/** The tutor's ledger: open lots, then today's closed pairs, newest first. */
export function ledger(view: Pick<LotsView, 'lots' | 'pairs'>, ctx: RowContext): LedgerRow[] {
  return [...view.lots.map((l) => lotRow(l, ctx)), ...view.pairs.map((p) => pairRow(p, ctx))].sort((a, b) => (b.closedAtMs ?? b.openedAtMs) - (a.closedAtMs ?? a.openedAtMs));
}

/**
 * A bar's buy/sell split by the tick rule (0.16.6), in tradeTutor's footprint shape: a trade above the last
 * price is a buy, below a sell, at the same price the side of the last move; trades before the first move are
 * left out, never guessed.
 */
export function footprint(bar: Pick<ChartBar, 'time' | 'open' | 'close'>, buyVol: number, sellVol: number, tradeCount: number): FootprintBar {
  const delta = buyVol - sellVol;
  const totVol = buyVol + sellVol;
  return {
    time: bar.time,
    buyVol,
    sellVol,
    delta,
    totVol,
    deltaPct: totVol ? Math.round((Math.abs(delta) / totVol) * 1000) / 10 : 0,
    absorbLong: bar.close > bar.open && delta < 0,
    absorbShort: bar.close < bar.open && delta > 0,
    sideMethod: 'tick-rule',
    tradeCount,
  };
}

/** Running tick-rule state over the replayed trades. */
export class TickRule {
  private last: number | undefined;
  private dir = 0;
  private minute = -1;
  buy = 0;
  sell = 0;
  count = 0;

  reset(): void {
    this.last = undefined;
    this.dir = 0;
    this.minute = -1;
    this.buy = this.sell = this.count = 0;
  }

  /** One trade; returns true when it starts a new minute (the counts then hold only this trade). */
  trade(price: number, size: number, tsMs: number): boolean {
    const minute = Math.floor(tsMs / 60_000);
    const fresh = minute !== this.minute;
    if (fresh) {
      this.minute = minute;
      this.buy = this.sell = this.count = 0;
    }
    if (this.last !== undefined) this.dir = price > this.last ? 1 : price < this.last ? -1 : this.dir;
    this.last = price;
    this.count++;
    if (this.dir > 0) this.buy += size;
    else if (this.dir < 0) this.sell += size;
    return fresh;
  }
}
