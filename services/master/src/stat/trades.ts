/**
 * tradeStat's timing and decision measures (0.17.0), worked out from the record alone, with the tapes for the
 * quote at the click and the candles around a trade. Nothing here is made up: a measure whose inputs are not
 * in the record or the store is left out, with the reason.
 *
 * Per closed trade (the order engine's pair_closed line, its last version when a pair grew piece by piece):
 *  - click to fill: the first fill's time minus the click (the screen's clock at the click, clientTs). Both
 *    are wall-clock times, so this is right for practice trades too.
 *  - slippage against the quote at the click, in cents a share, positive when it cost: a buy against the ask,
 *    a sell against the bid. Live trades: the recorded quote in force at the click. Practice trades: the
 *    replayed quote in force at the replay time the order was placed (recorded from 0.17.0); before that,
 *    the price on the button (the order's limit), which is the quote the screen showed.
 *  - against the limit: the fill against the order's own limit, same sign.
 *  - hold time: from the first entry fill to the last exit fill, on the market's clock (for practice trades
 *    the replay's, from 0.17.0), else on the wall clock, saying which.
 *  - P/L for the lot, and per share.
 *  - best and worst excursion while held, per share, from the 1-minute candles (high and low of each minute
 *    the trade was open), when the trade's market times are known.
 *
 * Trades undone by the tutor's rewind (a `rewind` note) are kept and marked, so a study can leave them out.
 */
import type { Stored } from '../record/record.ts';

export interface Quote {
  bid: number;
  ask: number;
  ts: string;
}
export interface Bar {
  t: string;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}
export interface MarketData {
  quoteAt(day: string, symbol: string, iso: string): Promise<(Quote & { feed: string }) | undefined>;
  bars(day: string, symbol: string): Promise<Bar[]>;
}

export interface OrderView {
  clientOrderId: string;
  orderId?: string;
  symbol?: string;
  side?: 'buy' | 'sell';
  qty?: number;
  type?: string;
  limitPrice?: number;
  what?: string;
  clientTs?: string;
  sentTs?: string;
  ackMs?: number;
  placedSessionTime?: string;
  status?: string;
  refused?: string;
  fills: { ts: string; price: number; qty: number; sessionTime?: string }[];
  screen: string;
  account: string;
}

export interface TradeView {
  id: string;
  symbol: string;
  side: 'long' | 'short';
  qty: number;
  entryPrice: number;
  exitPrice: number;
  pl: number;
  plPerShare: number;
  screen: string;
  account: string;
  practice: boolean;
  rewound: boolean;
  /** The day of the candles the trade happened on (the replayed day for practice trades), when known. */
  marketDay?: string;
  entryTime?: string;
  exitTime?: string;
  clock: 'market' | 'replay' | 'wall';
  openedAt: string;
  closedAt: string;
  holdSec: number;
  entry: Leg;
  exit: Leg;
  /** Per share, while held, from the 1-minute candles: the most it was ahead and behind. */
  bestPerShare?: number;
  worstPerShare?: number;
  notes: string[];
}

export interface Leg {
  orderId?: string;
  what?: string;
  clientTs?: string;
  clickToFillMs?: number;
  clickToSentMs?: number;
  ackMs?: number;
  fillPrice: number;
  quote?: { bid: number; ask: number; ts: string; source: 'tape' | 'replay' | 'button' };
  slippageCents?: number;
  vsLimitCents?: number;
}

export interface StatDay {
  day: string;
  trades: TradeView[];
  orders: OrderView[];
  summary: { trades: number; wins: number; pl: number; byScreen: Record<string, { trades: number; pl: number }>; medianClickToFillMs?: number; meanSlippageCents?: number };
}

const P = (e: Stored) => e.payload as Record<string, unknown>;
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;
export const etDay = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
const ms = (iso: string) => Date.parse(iso.replace(/(\.\d{3})\d+/, '$1'));

export function ordersOf(events: Stored[]): Map<string, OrderView> {
  const byCid = new Map<string, OrderView>();
  const cidOf = new Map<string, string>();
  const get = (cid: string, e: Stored) => {
    let o = byCid.get(cid);
    if (!o) byCid.set(cid, (o = { clientOrderId: cid, fills: [], screen: e.app, account: e.account }));
    return o;
  };
  for (const e of events) {
    const p = P(e);
    const kind = str(p.kind);
    let cid = str(p.clientOrderId);
    const oid = str(p.orderId);
    if (!cid && oid) cid = cidOf.get(oid);
    if (!cid) continue;
    const o = get(cid, e);
    if (oid) {
      o.orderId ??= oid;
      cidOf.set(oid, cid);
    }
    if (kind === 'request') {
      const r = (p.request ?? {}) as Record<string, unknown>;
      Object.assign(o, { symbol: str(r.symbol) ?? o.symbol, side: (str(r.side) as 'buy' | 'sell') ?? o.side, qty: num(r.qty) ?? o.qty, type: str(r.type) ?? o.type, limitPrice: num(r.limitPrice) ?? o.limitPrice, clientTs: str(p.clientTs) ?? o.clientTs, what: str(r.intent) ?? o.what });
    } else if (kind === 'sent') {
      Object.assign(o, { what: str(p.what) ?? o.what, symbol: str(p.symbol) ?? o.symbol, side: (str(p.side) as 'buy' | 'sell') ?? o.side, qty: num(p.qty) ?? o.qty, type: str(p.type) ?? o.type, limitPrice: num(p.limitPrice) ?? o.limitPrice, clientTs: str(p.clientTs) ?? o.clientTs, sentTs: str(p.sentTs) });
      o.screen = e.app;
    } else if (kind === 'accepted') {
      o.ackMs = num(p.ackMs);
    } else if (kind === 'refused') {
      o.refused = str(p.reason);
    } else if (kind === 'update') {
      o.status = str(p.status) ?? o.status;
      o.symbol ??= str(p.symbol);
      const ev = str(p.event);
      if (ev === 'new' && str(p.sessionTime)) o.placedSessionTime ??= str(p.sessionTime);
      if ((ev === 'fill' || ev === 'partial_fill') && num(p.qty) && num(p.price)) o.fills.push({ ts: str(p.brokerTs) ?? e.ts, price: num(p.price)!, qty: num(p.qty)!, ...(str(p.sessionTime) ? { sessionTime: str(p.sessionTime)! } : {}) });
    }
  }
  return byCid;
}

export async function statDay(day: string, events: Stored[], md: MarketData): Promise<StatDay> {
  const orders = ordersOf(events);
  const byOid = new Map([...orders.values()].filter((o) => o.orderId).map((o) => [o.orderId!, o]));
  const rewound = new Set<string>();
  for (const e of events) {
    const r = (P(e).rewind ?? undefined) as { undone?: string[] } | undefined;
    for (const id of r?.undone ?? []) rewound.add(id);
  }
  const trades: TradeView[] = [];
  // A pair is recorded again each time another exit piece closes more of it (same id, more shares): the last
  // line is the trade.
  const pairs = new Map<string, Stored>();
  for (const e of events) if (P(e).kind === 'pair_closed') pairs.set(String(P(e).id ?? e.id), e);
  for (const e of pairs.values()) {
    const p = P(e);
    const entryFills = (p.entryFills ?? []) as { orderId?: string; ts: string; price: number; qty: number }[];
    const exitFills = (p.exitFills ?? []) as { orderId?: string; ts: string; price: number; qty: number }[];
    const eo = entryFills[0]?.orderId ? byOid.get(entryFills[0].orderId) : undefined;
    const xo = exitFills[0]?.orderId ? byOid.get(exitFills[0].orderId) : undefined;
    const side = p.side === 'short' ? 'short' : 'long';
    const symbol = String(p.symbol ?? e.symbol ?? '');
    const qty = Number(p.qty);
    const practice = e.account === 'sim' || e.app === 'tutor';
    const notes: string[] = [];
    // Market times: the replay's clock for practice fills (recorded from 0.17.0), the fill times otherwise.
    const sessionOf = (o: OrderView | undefined) => o?.fills.find((f) => f.sessionTime)?.sessionTime;
    const lastSessionOf = (o: OrderView | undefined) => [...(o?.fills ?? [])].reverse().find((f) => f.sessionTime)?.sessionTime;
    let entryTime: string | undefined;
    let exitTime: string | undefined;
    let clock: TradeView['clock'] = 'market';
    if (practice) {
      entryTime = sessionOf(eo);
      exitTime = lastSessionOf(xo);
      clock = entryTime && exitTime ? 'replay' : 'wall';
      if (clock === 'wall') notes.push('practice trade from before 0.17.0: its replay times were not recorded, so it cannot be placed on its candles and its hold time is on the wall clock (at the replay speed)');
    } else {
      entryTime = entryFills[0]?.ts;
      exitTime = exitFills.at(-1)?.ts;
    }
    const openedAt = String(p.openedAt ?? entryFills[0]?.ts ?? e.ts);
    const closedAt = String(p.closedAt ?? exitFills.at(-1)?.ts ?? e.ts);
    const holdSec = clock === 'wall' ? (ms(closedAt) - ms(openedAt)) / 1000 : (ms(exitTime!) - ms(entryTime!)) / 1000;
    const marketDay = clock === 'wall' ? undefined : etDay(entryTime!);
    const leg = async (o: OrderView | undefined, fills: { ts: string; price: number; qty: number }[], buy: boolean): Promise<Leg> => {
      const q = fills.reduce((a, f) => a + f.qty, 0);
      const avg = q ? fills.reduce((a, f) => a + f.price * f.qty, 0) / q : NaN;
      const out: Leg = { fillPrice: round(avg, 4), ...(o?.orderId ? { orderId: o.orderId } : {}), ...(o?.what ? { what: o.what } : {}), ...(o?.clientTs ? { clientTs: o.clientTs } : {}), ...(o?.ackMs != null ? { ackMs: o.ackMs } : {}) };
      if (o?.clientTs && o.fills[0]) out.clickToFillMs = ms(o.fills[0].ts) - ms(o.clientTs);
      if (o?.clientTs && o.sentTs) out.clickToSentMs = ms(o.sentTs) - ms(o.clientTs);
      let quote: Leg['quote'];
      if (!practice && o?.clientTs) {
        const tq = await md.quoteAt(etDay(o.clientTs), symbol, o.clientTs);
        if (tq) quote = { bid: tq.bid, ask: tq.ask, ts: tq.ts, source: 'tape' };
      } else if (practice && o?.placedSessionTime) {
        const tq = await md.quoteAt(etDay(o.placedSessionTime), symbol, o.placedSessionTime);
        if (tq) quote = { bid: tq.bid, ask: tq.ask, ts: tq.ts, source: 'replay' };
      }
      if (!quote && practice && o?.limitPrice != null) quote = { bid: o.limitPrice, ask: o.limitPrice, ts: o.clientTs ?? '', source: 'button' };
      if (quote) {
        out.quote = quote;
        out.slippageCents = round((buy ? avg - quote.ask : quote.bid - avg) * 100, 2);
      }
      if (o?.limitPrice != null && o.type === 'limit') out.vsLimitCents = round((buy ? avg - o.limitPrice : o.limitPrice - avg) * 100, 2);
      return out;
    };
    const entry = await leg(eo, entryFills, side === 'long');
    const exit = await leg(xo, exitFills, side === 'short');
    if (!eo) notes.push('the entry order is not in this day’s record (opened on an earlier day, or imported)');
    const t: TradeView = {
      id: String(p.id ?? e.id),
      symbol,
      side,
      qty,
      entryPrice: Number(p.entryPrice),
      exitPrice: Number(p.exitPrice),
      pl: Number(p.pl),
      plPerShare: qty ? round(Number(p.pl) / qty, 4) : 0,
      screen: eo?.screen ?? e.app,
      account: e.account,
      practice,
      rewound: [eo?.orderId, xo?.orderId].some((id) => id && rewound.has(id)),
      ...(marketDay ? { marketDay } : {}),
      ...(entryTime ? { entryTime } : {}),
      ...(exitTime ? { exitTime } : {}),
      clock,
      openedAt,
      closedAt,
      holdSec: round(holdSec, 1),
      entry,
      exit,
      notes,
    };
    if (marketDay && entryTime && exitTime) {
      try {
        const bars = await md.bars(marketDay, symbol);
        const from = Math.floor(ms(entryTime) / 60_000) * 60_000;
        const to = ms(exitTime);
        const held = bars.filter((b) => ms(b.t) >= from && ms(b.t) <= to);
        if (held.length) {
          const hi = Math.max(...held.map((b) => b.h));
          const lo = Math.min(...held.map((b) => b.l));
          t.bestPerShare = round(side === 'long' ? hi - t.entryPrice : t.entryPrice - lo, 4);
          t.worstPerShare = round(side === 'long' ? lo - t.entryPrice : t.entryPrice - hi, 4);
        }
      } catch {
        notes.push(`no candles in the store for ${symbol} on ${marketDay}`);
      }
    }
    trades.push(t);
  }
  const counted = trades.filter((t) => !t.rewound);
  const byScreen: StatDay['summary']['byScreen'] = {};
  for (const t of counted) {
    const s = (byScreen[t.screen] ??= { trades: 0, pl: 0 });
    s.trades++;
    s.pl = round(s.pl + t.pl);
  }
  const c2f = counted.map((t) => t.entry.clickToFillMs).filter((x): x is number => x != null).sort((a, b) => a - b);
  const slip = counted.map((t) => t.entry.slippageCents).filter((x): x is number => x != null);
  return {
    day,
    trades,
    orders: [...orders.values()],
    summary: {
      trades: counted.length,
      wins: counted.filter((t) => t.pl > 0).length,
      pl: round(counted.reduce((a, t) => a + t.pl, 0)),
      byScreen,
      ...(c2f.length ? { medianClickToFillMs: c2f[Math.floor(c2f.length / 2)]! } : {}),
      ...(slip.length ? { meanSlippageCents: round(slip.reduce((a, x) => a + x, 0) / slip.length, 2) } : {}),
    },
  };
}
