/**
 * Platform data in Trader's shapes (0.15.0, ADR-0021). Pure functions, so they are tested on their own.
 * Trader's screens are unchanged; these turn what the master and the order engine say into what the screens
 * were written against.
 */
import type { Account as PAccount, DayPnl, Lot, LotsView, MarketBar, MarketQuote, MarketTrade, TradePair } from '@tp/contracts';
import type { Account, ChartBar, ControlProfileInfo, FillJournalEntry, LedgerRow, Quote, SessionInfo, Side, TapePrint, Totals } from '../shared/types';

export const chartBar = (b: Pick<MarketBar, 't' | 'o' | 'h' | 'l' | 'c' | 'v'>): ChartBar => ({ time: Math.floor(Date.parse(b.t) / 1000), open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v });

export const quote = (q: Pick<MarketQuote, 'symbol' | 'bid' | 'ask' | 'ts'>): Quote => ({ symbol: q.symbol, bid: q.bid, ask: q.ask, ts: Date.parse(q.ts) });

export const tapePrint = (t: Pick<MarketTrade, 'symbol' | 'ts' | 'price' | 'size'>): TapePrint => ({ symbol: t.symbol, tMs: Date.parse(t.ts), p: t.price, s: t.size });

export function account(a: PAccount & { lastEquity?: number }): Account {
  return {
    buyingPower: a.buyingPower,
    cash: a.cash,
    equity: a.equity,
    // Yesterday's equity, when the broker gives it; without it the day's change reads 0, never a made-up number.
    lastEquity: a.lastEquity ?? a.equity,
    accountNumber: a.profileId,
    friendlyName: a.profileId,
    isPaper: a.account === 'paper',
  };
}

export const session = (c: { isOpen: boolean; nextOpen: string | null; nextClose: string | null }): SessionInfo => ({ isOpen: c.isOpen, nextOpen: c.nextOpen, nextClose: c.nextClose });

/** An open lot as a ledger row: what is still held, at its average entry. */
export function lotRow(l: Lot): LedgerRow {
  const t = Date.parse(l.openedAt);
  return { id: l.id, symbol: l.symbol, side: l.side, qty: l.qty, clickPrice: l.entryPrice, fillPrice: l.entryPrice, exitPrice: null, status: 'open', pl: null, brokerOrderId: l.entryOrderId ?? null, createdAt: t, updatedAt: t, manual: l.source !== 'platform' };
}

/** A closed pair as a ledger row. */
export function pairRow(p: TradePair): LedgerRow {
  return { id: p.id, symbol: p.symbol, side: p.side, qty: p.qty, clickPrice: p.entryPrice, fillPrice: p.entryPrice, exitPrice: p.exitPrice, status: 'closed', pl: p.pl, brokerOrderId: null, createdAt: Date.parse(p.openedAt), updatedAt: Date.parse(p.closedAt), manual: p.source !== 'platform' };
}

/** The ledger panel's rows, newest first: open lots, then today's closed pairs. */
export function ledger(view: Pick<LotsView, 'lots' | 'pairs'>): LedgerRow[] {
  return [...view.lots.map(lotRow), ...view.pairs.map(pairRow)].sort((a, b) => b.updatedAt - a.updatedAt);
}

/**
 * Trader's header totals from the platform's lots, pairs and P/L: wins and losses from today's closed pairs,
 * open P/L marked at the latest quote (the bid for a long, the ask for a short), the day's change from equity.
 */
export function totals(view: Pick<LotsView, 'lots' | 'pairs'>, q: Quote | null, acct: Account | null, pnl?: DayPnl | null): Totals {
  let dailyP = 0;
  let dailyL = 0;
  let winCount = 0;
  let lossCount = 0;
  for (const p of view.pairs) {
    if (p.pl > 0) (dailyP += p.pl), winCount++;
    else if (p.pl < 0) (dailyL += p.pl), lossCount++;
  }
  let openPl = 0;
  let openDollarTotal = 0;
  for (const l of view.lots) {
    openDollarTotal += l.qty * l.entryPrice;
    if (q && q.symbol === l.symbol) openPl += l.side === 'long' ? (q.bid - l.entryPrice) * l.qty : (l.entryPrice - q.ask) * l.qty;
  }
  const r2 = (n: number) => Math.round(n * 100) / 100;
  return {
    dailyP: r2(dailyP),
    dailyL: r2(dailyL),
    plRatio: dailyL !== 0 ? Math.round((dailyP / Math.abs(dailyL)) * 100) / 100 : null,
    dailyChange: acct ? r2(acct.equity - acct.lastEquity) : r2(pnl?.total ?? 0),
    openDollarTotal: r2(openDollarTotal),
    openPl: r2(openPl),
    winCount,
    lossCount,
  };
}

/** Trader v01's per-account accent and header colours (src/shared/accountProfile.ts), account 1 first. */
const ACCENTS = ['#3b82f6', '#a855f7', '#14b8a6', '#f97316', '#ec4899'];
const HEADER_BG = ['#152a4a', '#3b1860', '#0f3d34', '#4a2810', '#4a1535'];
/** Trader numbers its account profiles from 1; the platform names them. The order is the order engine's. */
export function profiles(ids: string[]): ControlProfileInfo[] {
  return ids.map((id, i) => ({ id: i + 1, label: id, accentColor: ACCENTS[i % ACCENTS.length]!, headerBgColor: HEADER_BG[i % HEADER_BG.length]! }));
}

/** One event of the platform's record, as GET /v1/record returns it (only the fields used here). */
export interface RecordLine {
  ts: string;
  payload: Record<string, unknown>;
}

/**
 * Today's executions in Trader v01's fill-journal shape (0.15.3), built from the order engine's events in the
 * platform's record: what was sent (`sent`), and each execution the broker reported (`update` fill and
 * partial_fill). Only orders the platform sent are listed. The click price is the order's limit for an entry
 * (the price on the button); an exit at market has none, so its click price and edge are left empty. An exit's
 * P/L is the sum of the pairs it closed, on its last execution.
 */
export function fillJournal(events: RecordLine[], pairs: Pick<TradePair, 'pl' | 'closedBy'>[] = []): FillJournalEntry[] {
  const sent = new Map<string, Record<string, unknown>>();
  for (const e of events) if (e.payload.kind === 'sent' && typeof e.payload.clientOrderId === 'string') sent.set(e.payload.clientOrderId, e.payload);
  const plByExit = new Map<string, number>();
  for (const p of pairs) if (p.closedBy) plByExit.set(p.closedBy, (plByExit.get(p.closedBy) ?? 0) + p.pl);
  const filledSoFar = new Map<string, number>();
  const out: FillJournalEntry[] = [];
  for (const e of events) {
    const u = e.payload;
    if (u.kind !== 'update' || (u.event !== 'fill' && u.event !== 'partial_fill')) continue;
    const coid = String(u.clientOrderId ?? '');
    const s = sent.get(coid);
    if (!s) continue;
    const qty = Number(u.qty);
    const price = Number(u.price);
    if (!(qty > 0) || !(price > 0)) continue;
    const kind: FillJournalEntry['kind'] = s.what === 'entry' ? 'entry' : 'exit';
    const buy = s.side === 'buy';
    const side: Side = kind === 'entry' ? (buy ? 'long' : 'short') : buy ? 'short' : 'long';
    const orderQty = Number(s.qty);
    const filled = (filledSoFar.get(coid) ?? 0) + qty;
    filledSoFar.set(coid, filled);
    const click = kind === 'entry' && typeof s.limitPrice === 'number' ? s.limitPrice : null;
    const edge = click == null ? null : Math.round((side === 'long' ? click - price : price - click) * 100 * 100) / 100;
    const last = u.event === 'fill';
    const pl = kind === 'exit' && last && plByExit.has(coid) ? Math.round(plByExit.get(coid)! * 100) / 100 : null;
    const ts = Date.parse(String(u.brokerTs ?? e.ts));
    out.push({
      id: `${coid}-${out.length}`,
      ts: Number.isFinite(ts) ? ts : Date.parse(e.ts),
      kind,
      outcome: 'recorded',
      symbol: String(u.symbol ?? s.symbol),
      side,
      orderQty,
      filledQty: qty,
      partial: !last || filled < orderQty,
      clickPrice: click as number,
      fillPrice: price,
      edgeCents: edge,
      exitPrice: kind === 'exit' ? price : null,
      pl,
      brokerOrderId: String(u.orderId ?? ''),
      clientOrderId: coid,
      ledgerRowId: null,
      allowPartialFill: s.timeInForce !== 'fok',
      error: null,
    });
  }
  return out.sort((a, b) => a.ts - b.ts);
}
