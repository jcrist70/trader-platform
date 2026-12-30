/**
 * Lot book (0.7.0): the platform's own record of what is open and how each exit pairs with its entry.
 * The broker nets everything into one position per symbol; the lot book keeps the lots the person traded.
 *
 * Rules (owner, 2026-12-21):
 *  - Lots on a symbol are all long or all short: multiple buys or multiple sells, never both at once.
 *  - Every execution is kept as reported (0.7.1): a lot lists the pieces that built it, and a closed
 *    trade lists its entry and exit pieces; its exit price is the average of its exit pieces. An exit
 *    that fills in pieces is one trade, not one per piece. Shares an order ended without are kept as
 *    'unfilled' on the lot (entry) or the trade (exit).
 *  - An exit closes the lot it names, its whole quantity, and touches no other lot.
 *  - Flatten closes every lot of a symbol; flatten all closes every lot.
 *  - Every broker order has a link. Fills are applied per link, once: the link counts the quantity and
 *    notional already applied, so a fill the stream missed is recovered from the order's totals at the
 *    broker's own average price, and nothing is ever applied twice. A price is never made up.
 *  - Orders sent by another program on the account (Trader v01, the broker's site) are external: a fill
 *    that adds to the position opens an external lot; one that reduces it closes lots oldest first.
 *  - Exit or flatten shares that find no lot (the broker sold shares whose fill was reported late, or
 *    shares held from before the lots began) are kept as unmatched exits for the day. A late report on
 *    the other side pairs with them first, so it never opens a lot that was already closed.
 *
 * Pure: no I/O. The order engine persists `snapshot()` and journals every change it reports.
 */
import { randomBytes } from 'node:crypto';
import type { FillPiece, Lot, TradePair } from '@tp/contracts';

export type LinkKind = 'entry' | 'exit' | 'flatten' | 'external' | 'imported';
export interface Link {
  clientOrderId: string;
  orderId?: string;
  kind: LinkKind;
  symbol: string;
  /** Broker side of the order. */
  side: 'buy' | 'sell';
  /** entry: the lot it opens (created on the first fill). exit/flatten: the lots it closes, in order. */
  lotIds: string[];
  appliedQty: number;
  appliedNotional: number;
  /** Shares the order asked for, when the platform sent it. */
  qty?: number;
  /** When the link was made or last applied a fill; links are only forgotten after their day ends. */
  ts?: string;
  /**
   * Where each applied execution ended in the order (the order's filled total right after it). The stream
   * and the fill history both report it, so a piece is recognised whichever source brings it, in any order.
   */
  appliedEnds?: number[];
  /** Up to this filled total the order was brought from its totals (no pieces known); later reports inside it are duplicates. */
  coveredTo?: number;
  clientTs?: string;
  /** The screen that sent the order (0.16.7), so its fills are recorded under that screen. */
  screen?: 'desk' | 'trader' | 'tutor' | 'agent';
  /** The strategy and version that sent it, id@version (0.28.0); absent for an order a person sent. */
  strategy?: string;
  done: boolean;
}

/** One execution on its way into the book. */
type Piece = { qty: number; price: number; ts: string; orderId?: string; fromTotals?: boolean };

/** Exit shares that found no lot yet, waiting for the late report of the entry they closed. */
export interface UnmatchedExit {
  symbol: string;
  /** The side of the lot these shares would have closed. */
  lotSide: 'long' | 'short';
  qty: number;
  price: number;
  ts: string;
  source: TradePair['source'];
  closedBy?: string;
  orderId?: string;
}

export interface BookState {
  lots: Lot[];
  pairs: TradePair[];
  links: Link[];
  unmatched?: UnmatchedExit[];
}

export interface Change {
  opened: Lot[];
  added: { lot: Lot; qty: number; price: number }[];
  pairs: TradePair[];
  /** Shares of an exit or flatten fill that no lot was left to take (the broker sold more than the lots held). */
  unmatched: number;
  /** Shares of a late-reported entry that paired with exit shares already waiting for them. */
  lateMatched?: number;
}

const id = (p: string) => `${p}-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
const round2 = (n: number) => Math.round(n * 100) / 100;
const lotSideFor = (orderSide: 'buy' | 'sell'): 'long' | 'short' => (orderSide === 'buy' ? 'long' : 'short');

export class LotBook {
  lots: Lot[];
  pairs: TradePair[];
  unmatched: UnmatchedExit[];
  private links = new Map<string, Link>();

  constructor(state?: BookState) {
    this.lots = (state?.lots ?? []).map((l) => ({ ...l, fills: l.fills ?? [] }));
    this.pairs = (state?.pairs ?? []).map((p) => ({ ...p, entryFills: p.entryFills ?? [], exitFills: p.exitFills ?? [] }));
    this.unmatched = state?.unmatched ?? [];
    for (const l of state?.links ?? []) this.links.set(l.clientOrderId, l);
  }

  snapshot(): BookState {
    return { lots: this.lots, pairs: this.pairs, links: [...this.links.values()], unmatched: this.unmatched };
  }

  setScreen(clientOrderId: string, screen: 'desk' | 'trader' | 'tutor' | 'agent', strategy?: string): void {
    const l = this.links.get(clientOrderId);
    if (l) l.screen = screen;
    if (l && strategy) l.strategy = strategy;
  }

  /** Put the book back to an earlier copy (0.16.7: the simulator account's rewind). */
  restore(state: BookState): void {
    const s = structuredClone(state);
    this.lots = s.lots.map((l) => ({ ...l, fills: l.fills ?? [] }));
    this.pairs = s.pairs.map((p) => ({ ...p, entryFills: p.entryFills ?? [], exitFills: p.exitFills ?? [] }));
    this.unmatched = s.unmatched ?? [];
    this.links.clear();
    for (const l of s.links ?? []) this.links.set(l.clientOrderId, l);
  }

  // ------------------------------------------------------------ reading

  openLots(symbol?: string): Lot[] {
    return this.lots.filter((l) => l.qty > 0 && (!symbol || l.symbol === symbol)).sort((a, b) => a.openedAt.localeCompare(b.openedAt));
  }
  direction(symbol: string): 'long' | 'short' | undefined {
    return this.openLots(symbol)[0]?.side;
  }
  /** Shares the lots hold on a symbol (long positive, short negative). */
  netQty(symbol: string): number {
    return this.openLots(symbol).reduce((a, l) => a + (l.side === 'long' ? l.qty : -l.qty), 0);
  }
  symbols(): string[] {
    return [...new Set(this.openLots().map((l) => l.symbol))];
  }
  link(clientOrderId: string): Link | undefined {
    return this.links.get(clientOrderId);
  }
  /** The link that already holds this broker order, whatever client id it was found under. */
  linkByOrderId(orderId: string): Link | undefined {
    for (const l of this.links.values()) if (l.orderId === orderId) return l;
    return undefined;
  }
  workingLinks(symbol?: string): Link[] {
    return [...this.links.values()].filter((l) => !l.done && (!symbol || l.symbol === symbol));
  }
  pairsOn(day: string, dayOf: (iso: string) => string): TradePair[] {
    return this.pairs.filter((p) => dayOf(p.closedAt) === day);
  }

  // ------------------------------------------------------------ intents (checked before an order is sent)

  /** Why an entry on this side is not allowed now, or undefined. */
  refuseEntry(symbol: string, side: 'buy' | 'sell'): string | undefined {
    const want = lotSideFor(side);
    const dir = this.direction(symbol);
    if (dir && dir !== want) {
      return `${symbol} has open ${dir} lots: exit them (Sell or Cover each lot, or Flatten) before entering ${want}`;
    }
    const opposite = this.workingLinks(symbol).find((l) => l.kind === 'entry' && lotSideFor(l.side) !== want);
    if (opposite) return `${symbol} has a working ${lotSideFor(opposite.side)} entry; cancel it before entering ${want}`;
    return undefined;
  }

  /** Why this lot cannot be exited now, or the order to send. */
  planExit(lotId: string): { refuse: string } | { lot: Lot; side: 'buy' | 'sell'; qty: number } {
    const lot = this.lots.find((l) => l.id === lotId);
    if (!lot || lot.qty <= 0) return { refuse: `lot ${lotId} is not open` };
    if (lot.exitWorking) return { refuse: `lot ${lotId} already has a working exit; cancel it first` };
    return { lot, side: lot.side === 'long' ? 'sell' : 'buy', qty: lot.qty };
  }

  registerEntry(clientOrderId: string, symbol: string, side: 'buy' | 'sell', clientTs?: string, qty?: number): void {
    this.links.set(clientOrderId, { clientOrderId, kind: 'entry', symbol, side, lotIds: [], appliedQty: 0, appliedNotional: 0, done: false, ts: new Date().toISOString(), ...(qty != null ? { qty } : {}), ...(clientTs ? { clientTs } : {}) });
  }

  registerExit(clientOrderId: string, lot: Lot, type: string, limitPrice: number | undefined, clientTs?: string): void {
    this.links.set(clientOrderId, {
      clientOrderId,
      kind: 'exit',
      symbol: lot.symbol,
      side: lot.side === 'long' ? 'sell' : 'buy',
      lotIds: [lot.id],
      appliedQty: 0,
      appliedNotional: 0,
      ts: new Date().toISOString(),
      qty: lot.qty,
      done: false,
      ...(clientTs ? { clientTs } : {}),
    });
    lot.exitWorking = { clientOrderId, type, ...(limitPrice != null ? { limitPrice } : {}) };
  }

  registerFlatten(clientOrderId: string, symbol: string, side: 'buy' | 'sell', clientTs?: string, qty?: number): void {
    const lots = this.openLots(symbol);
    this.links.set(clientOrderId, { clientOrderId, kind: 'flatten', symbol, side, lotIds: lots.map((l) => l.id), appliedQty: 0, appliedNotional: 0, done: false, ts: new Date().toISOString(), ...(qty != null ? { qty } : {}), ...(clientTs ? { clientTs } : {}) });
  }

  setOrderId(clientOrderId: string, orderId: string): void {
    const l = this.links.get(clientOrderId);
    if (l) l.orderId = orderId;
  }

  /**
   * The order is over (filled, canceled, expired, or refused): release its lot lock, and record any shares
   * it ended without as unfilled on the lot it built or the trade it closed.
   */
  finish(clientOrderId: string): void {
    const l = this.links.get(clientOrderId);
    if (!l || l.done) return;
    l.done = true;
    for (const lot of this.lots) if (lot.exitWorking?.clientOrderId === clientOrderId) delete lot.exitWorking;
    const short = l.qty != null && l.appliedQty > 0 ? l.qty - l.appliedQty : 0;
    if (short <= 0) return;
    if (l.kind === 'entry') {
      const lot = this.lots.find((x) => x.id === l.lotIds[0]);
      if (lot) lot.unfilled = short;
    } else if (l.kind === 'exit' || l.kind === 'flatten') {
      const last = this.pairs.filter((p) => p.closedBy === clientOrderId).at(-1);
      if (last) last.unfilled = short;
    }
  }

  // ------------------------------------------------------------ fills

  /**
   * Apply one execution reported by the stream. Unknown orders (another program on the account) become
   * external links. Returns undefined when the link has already applied this much (a duplicate).
   */
  applyFill(o: { clientOrderId: string; orderId?: string; symbol: string; side: 'buy' | 'sell'; qty: number; price: number; ts: string; cumQty?: number }): Change | undefined {
    const link = this.ensureLink(o.clientOrderId, o.orderId, o.symbol, o.side);
    // An execution is known by where it ends in the order; the same piece from the stream and from the
    // fill history, or delivered twice, is applied once.
    if (o.cumQty != null) {
      const ends = (link.appliedEnds ??= []);
      if (ends.includes(o.cumQty) || (link.coveredTo != null && o.cumQty <= link.coveredTo)) return undefined;
      ends.push(o.cumQty);
    }
    return this.apply(link, { qty: o.qty, price: o.price, ts: o.ts, ...(o.orderId ?? link.orderId ? { orderId: o.orderId ?? link.orderId } : {}) });
  }

  /**
   * Bring a link up to the broker's totals for its order (the safety net for fills the stream did not
   * report). The missing shares are priced from the broker's own average: the order's total notional less
   * what was already applied. Returns undefined when nothing was missing.
   */
  applyOrderTotals(o: { clientOrderId: string; orderId: string; symbol: string; side: 'buy' | 'sell'; filledQty: number; filledAvgPrice?: number; ts: string; terminal: boolean }):
    | (Change & { recoveredQty: number; price: number })
    | undefined {
    const link = this.ensureLink(o.clientOrderId, o.orderId, o.symbol, o.side);
    let result: (Change & { recoveredQty: number; price: number }) | undefined;
    const missing = o.filledQty - link.appliedQty;
    if (missing > 0 && o.filledAvgPrice != null) {
      const price = round4((o.filledAvgPrice * o.filledQty - link.appliedNotional) / missing);
      result = { ...this.apply(link, { qty: missing, price, ts: o.ts, orderId: o.orderId, fromTotals: true }), recoveredQty: missing, price };
      link.coveredTo = o.filledQty;
    }
    if (o.terminal) this.finish(o.clientOrderId);
    return result;
  }

  private ensureLink(clientOrderId: string, orderId: string | undefined, symbol: string, side: 'buy' | 'sell'): Link {
    let link = this.links.get(clientOrderId);
    if (!link) {
      link = { clientOrderId, kind: 'external', symbol, side, lotIds: [], appliedQty: 0, appliedNotional: 0, done: false };
      this.links.set(clientOrderId, link);
    }
    if (orderId && !link.orderId) link.orderId = orderId;
    return link;
  }

  private apply(link: Link, piece: Piece): Change {
    const change: Change = { opened: [], added: [], pairs: [], unmatched: 0 };
    if (piece.qty <= 0) return change;
    link.appliedQty += piece.qty;
    link.appliedNotional += piece.qty * piece.price;
    if (!link.ts || piece.ts > link.ts) link.ts = piece.ts;
    const want = lotSideFor(link.side);

    if (link.kind === 'exit' || link.kind === 'flatten') {
      const targets = link.lotIds.map((i) => this.lots.find((l) => l.id === i)).filter((l): l is Lot => !!l && l.qty > 0);
      return this.close(link, piece, targets, change);
    }
    if (link.kind === 'external' || link.kind === 'imported') {
      // Against open lots of the other side, another program's fill closes them, oldest first;
      // anything beyond them opens a lot on its own side.
      const dir = this.direction(link.symbol);
      if (dir && dir !== want) {
        this.close(link, piece, this.openLots(link.symbol), change);
        if (change.unmatched <= 0) return change;
        piece = { ...piece, qty: change.unmatched };
        change.unmatched = 0;
        link.lotIds = [];
      }
    }
    this.add(link, want, piece, change);
    return change;
  }

  private add(link: Link, side: 'long' | 'short', piece: Piece, change: Change): void {
    let { qty } = piece;
    const { price, ts } = piece;
    // A late report first pairs with exit shares that were waiting for it. The platform's own new
    // entries never do: they are not late reports.
    for (const u of link.kind === 'entry' ? [] : this.unmatched.filter((x) => x.symbol === link.symbol && x.lotSide === side)) {
      if (qty <= 0) break;
      const m = Math.min(qty, u.qty);
      const pl = side === 'long' ? (u.price - price) * m : (price - u.price) * m;
      const lotId = id('lot');
      const pair: TradePair = {
        id: id('pair'), lotId, symbol: link.symbol, side, qty: m, entryPrice: price, exitPrice: u.price, pl: round2(pl), openedAt: ts, closedAt: u.ts, source: u.source,
        entryFills: [{ ...piece, qty: m }],
        exitFills: [{ qty: m, price: u.price, ts: u.ts, ...(u.orderId ? { orderId: u.orderId } : {}) }],
        ...(u.closedBy ? { closedBy: u.closedBy } : {}),
      };
      this.pairs.push(pair);
      change.pairs.push(pair);
      change.lateMatched = (change.lateMatched ?? 0) + m;
      u.qty -= m;
      qty -= m;
    }
    this.unmatched = this.unmatched.filter((u) => u.qty > 0);
    if (qty <= 0) return;
    let lot = this.lots.find((l) => l.id === link.lotIds[0] && l.qty > 0);
    if (!lot) {
      lot = {
        id: id('lot'),
        symbol: link.symbol,
        side,
        qty: 0,
        entryQty: 0,
        entryPrice: 0,
        openedAt: ts,
        fills: [],
        source: link.kind === 'entry' ? 'platform' : link.kind === 'imported' ? 'imported' : 'external',
        ...(link.orderId ? { entryOrderId: link.orderId } : {}),
        ...(link.clientTs ? { clientTs: link.clientTs } : {}),
      };
      this.lots.push(lot);
      link.lotIds = [lot.id];
      change.opened.push(lot);
    }
    const notional = lot.entryPrice * lot.entryQty + price * qty;
    lot.entryQty += qty;
    lot.qty += qty;
    lot.entryPrice = round4(notional / lot.entryQty);
    lot.fills.push({ ...piece, qty });
    lot.fills.sort((x, y) => x.ts.localeCompare(y.ts));
    change.added.push({ lot, qty, price });
  }

  private close(link: Link, piece: Piece, targets: Lot[], change: Change): Change {
    const { price, ts } = piece;
    let left = piece.qty;
    for (const lot of targets) {
      if (left <= 0) break;
      const m = Math.min(left, lot.qty);
      if (m <= 0) continue;
      lot.qty -= m;
      left -= m;
      // One trade per lot per exit order: the pieces of the same exit add to it.
      let pair = this.pairs.find((p) => p.lotId === lot.id && p.closedBy === link.clientOrderId);
      if (!pair) {
        pair = {
          id: id('pair'),
          lotId: lot.id,
          symbol: lot.symbol,
          side: lot.side,
          qty: 0,
          entryPrice: lot.entryPrice,
          exitPrice: price,
          pl: 0,
          openedAt: lot.openedAt,
          closedAt: ts,
          source: link.kind === 'exit' ? 'platform' : link.kind === 'flatten' ? 'flatten' : link.kind === 'imported' ? 'imported' : 'external',
          entryFills: [],
          exitFills: [],
          closedBy: link.clientOrderId,
        };
        this.pairs.push(pair);
      }
      pair.exitFills.push({ ...piece, qty: m });
      pair.exitFills.sort((x, y) => x.ts.localeCompare(y.ts));
      pair.qty += m;
      pair.exitPrice = round4(pair.exitFills.reduce((a, f) => a + f.qty * f.price, 0) / pair.qty);
      pair.entryPrice = lot.entryPrice;
      pair.entryFills = [...lot.fills];
      pair.closedAt = ts;
      pair.pl = round2(lot.side === 'long' ? (pair.exitPrice - pair.entryPrice) * pair.qty : (pair.entryPrice - pair.exitPrice) * pair.qty);
      if (!change.pairs.includes(pair)) change.pairs.push(pair);
      if (lot.qty === 0) delete lot.exitWorking;
    }
    change.unmatched = left;
    if (left > 0 && (link.kind === 'exit' || link.kind === 'flatten')) {
      // Keep them until the entry they closed is reported.
      this.unmatched.push({
        symbol: link.symbol,
        lotSide: link.side === 'sell' ? 'long' : 'short',
        qty: left,
        price,
        ts,
        source: link.kind === 'exit' ? 'platform' : 'flatten',
        closedBy: link.clientOrderId,
        ...(piece.orderId ? { orderId: piece.orderId } : {}),
      });
    }
    return change;
  }

  /**
   * Clear the closed side of the book (0.16.6, the simulator account's Clear): its pairs, closed lots and
   * unmatched exits. Open lots and order links stay, so a fill the broker reports again is still known.
   */
  clearClosed(): number {
    const n = this.pairs.length;
    this.pairs = [];
    this.unmatched = [];
    this.lots = this.lots.filter((l) => l.qty > 0);
    return n;
  }

  /** Forget closed lots and pairs from before `day` (they stay in the journal). */
  rollDay(day: string, dayOf: (iso: string) => string): void {
    this.pairs = this.pairs.filter((p) => dayOf(p.closedAt) >= day);
    this.unmatched = this.unmatched.filter((u) => dayOf(u.ts) >= day);
    this.lots = this.lots.filter((l) => l.qty > 0 || dayOf(l.openedAt) >= day);
    // A finished order's link is kept for the whole of its day, whether or not a lot names it, so the
    // broker's report of that order is always recognised as already applied.
    for (const [k, l] of this.links) {
      const lastDay = l.ts ? dayOf(l.ts) : undefined;
      if (l.done && lastDay !== undefined && lastDay < day && !this.lots.some((x) => x.qty > 0 && l.lotIds.includes(x.id))) this.links.delete(k);
    }
  }
}

const round4 = (n: number) => Math.round(n * 10_000) / 10_000;
