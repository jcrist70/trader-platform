/**
 * Runs one scenario through one v01 engine (0.11.1, ADR-0017) and returns what the engine did, in one shape
 * for every engine: what it refused, the orders it sent, the cancels, and the ledger rows it recorded.
 *
 * Every engine sees the same scripted broker: an order rests until a step fills it; a cancel succeeds and
 * reports what had filled; an exit fills at the touch on arrival. The engines are the vendored v01 sources,
 * unchanged (drift/v01/<app>/SOURCE.json); only their ports are supplied here.
 */
import type { Q, Scenario } from './scenarios.ts';

export type Engine = 'trader' | 'tutor' | 'agent';
export const ENGINES: Engine[] = ['trader', 'tutor', 'agent'];

export interface Sent {
  type: 'limit' | 'market';
  side: 'buy' | 'sell';
  qty: number;
  limit?: number;
  tif?: 'day' | 'fok';
  purpose: 'entry' | 'exit';
}
export interface Row {
  side: 'long' | 'short';
  qty: number;
  entry: number;
  exitQty?: number;
  exit?: number;
  /** When the engine said the fill happened: 'session' (the replayed quote's time), 'wall' (this machine's clock), or 'ledger' (left to the ledger). */
  timeFrom?: 'session' | 'wall' | 'ledger';
}
export interface Observed {
  engine: Engine;
  refused?: string;
  sent: Sent[];
  /** After which step each cancel was sent ('submit' = before any step). */
  cancels: string[];
  rows: Row[];
  errors: string[];
  /** Shares the broker holds at the end (positive long, negative short). */
  position: number;
  /** Everything above in the order it happened, for reading. */
  timeline: string[];
}

/** Replayed quotes carry the session's own time, far from this machine's clock, so a stamp shows its source. */
const SESSION_MS = Date.parse('2026-08-03T14:00:00Z');
const settle = () => new Promise((r) => setTimeout(r, 40));
/** The v01 sources are loaded by URL so the platform's typecheck does not follow into them (they are not ours to fix). */
const v01 = (rel: string) => import(new URL(`../v01/${rel}`, import.meta.url).href);

class Book {
  q: Q;
  atMs = SESSION_MS;
  wallMs = Date.now();
  subs = new Set<(q: Q) => void>();
  constructor(q: Q) {
    this.q = q;
  }
  set(q: Q) {
    this.q = q;
    this.atMs += 1000;
    this.wallMs = Date.now();
    for (const s of this.subs) s(q);
  }
}

interface BrokerOrder {
  id: string;
  side: 'buy' | 'sell';
  qty: number;
  limit: number | null;
  filled: number;
  avg: number | null;
  status: 'new' | 'partially_filled' | 'filled' | 'canceled';
  purpose: 'entry' | 'exit';
}

/** The scripted broker every engine talks to, through its own port shapes. */
class Broker {
  orders = new Map<string, BrokerOrder>();
  n = 0;
  updates = new Set<(o: BrokerOrder, event: string) => void>();
  constructor(
    private readonly obs: Observed,
    private readonly book: Book,
    private readonly cursor: { step: string },
  ) {}
  /** Shares the broker holds that its own fills do not explain (a ledger out of step with the broker). */
  offset = 0;
  submit(s: Sent): BrokerOrder {
    this.obs.sent.push(s);
    this.obs.timeline.push(`${s.side} ${s.qty} ${s.type === 'market' ? 'market' : `lim ${s.limit!.toFixed(2)} ${s.tif}`}`);
    const o: BrokerOrder = { id: `o${++this.n}`, side: s.side, qty: s.qty, limit: s.limit ?? null, filled: 0, avg: null, status: 'new', purpose: s.purpose };
    this.orders.set(o.id, o);
    if (s.purpose === 'exit') {
      // Exits fill on arrival at the touch, after the submit response.
      const px = s.side === 'sell' ? this.book.q[0] : this.book.q[1];
      setTimeout(() => this.fill(o, o.qty, s.limit ?? px), 5);
    }
    return { ...o };
  }
  fill(o: BrokerOrder, total: number, price: number) {
    if (o.status === 'canceled' || o.status === 'filled') return;
    const add = Math.min(total, o.qty) - o.filled;
    if (add <= 0) return;
    o.avg = o.avg == null ? price : (o.avg * o.filled + price * add) / (o.filled + add);
    o.filled += add;
    o.status = o.filled >= o.qty ? 'filled' : 'partially_filled';
    for (const u of this.updates) u({ ...o }, o.status === 'filled' ? 'fill' : 'partial_fill');
  }
  cancel(id: string): BrokerOrder | undefined {
    const o = this.orders.get(id);
    this.obs.cancels.push(this.cursor.step);
    this.obs.timeline.push(`cancel at ${this.cursor.step}`);
    if (!o || o.status === 'filled' || o.status === 'canceled') return o ? { ...o } : undefined;
    o.status = 'canceled';
    setTimeout(() => {
      for (const u of this.updates) u({ ...o }, 'canceled');
    }, 5);
    return { ...o };
  }
  /** Net shares held from fills (positive long, negative short). */
  position(): number {
    let n = this.offset;
    for (const o of this.orders.values()) n += (o.side === 'buy' ? 1 : -1) * o.filled;
    return n;
  }
  entry(): BrokerOrder | undefined {
    return [...this.orders.values()].find((o) => o.purpose === 'entry');
  }
}

function quiet<T>(fn: () => Promise<T>): Promise<T> {
  const saved = { log: console.log, warn: console.warn, info: console.info, error: console.error, debug: console.debug };
  console.log = console.warn = console.info = console.error = console.debug = () => {};
  return fn().finally(() => Object.assign(console, saved));
}

interface Driver {
  place(): Promise<{ ok: boolean; error?: string }>;
  exit(): Promise<{ ok: boolean; error?: string }>;
  stop(): void;
}

// ---- Trader v01 -----------------------------------------------------------------------------------------

async function traderDriver(s: Scenario, obs: Observed, book: Book, broker: Broker): Promise<Driver> {
  const { OrderEngine } = await v01('trader/src/main/engine/orderEngine.ts');
  const rows = new Map<string, Record<string, unknown>>();
  const quoteSubs = new Set<(q: { symbol: string; bid: number; ask: number; ts: number }) => void>();
  const tradeSubs = new Set<(u: { orderId: string; event: string; symbol: string; side: string; filledAvgPrice: number | null; filledQty: number; status: string }) => void>();
  book.subs.add((q) => {
    for (const h of quoteSubs) h({ symbol: 'RGTI', bid: q[0], ask: q[1], ts: Date.now() });
  });
  broker.updates.add((o, event) => {
    for (const h of tradeSubs) h({ orderId: o.id, event, symbol: 'RGTI', side: o.side, filledAvgPrice: o.avg, filledQty: o.filled, status: o.status });
  });
  const alpaca = (o: BrokerOrder | undefined) =>
    o && { id: o.id, symbol: 'RGTI', side: o.side, qty: String(o.qty), type: o.limit == null ? 'market' : 'limit', limit_price: o.limit == null ? null : String(o.limit), status: o.status, filled_avg_price: o.avg == null ? null : String(o.avg), filled_qty: String(o.filled) };
  const rest = {
    submitOrder: async (p: { symbol: string; qty: number; side: 'buy' | 'sell'; limitPrice: number; allowPartialFill: boolean; clientOrderId: string }) =>
      alpaca(broker.submit({ type: 'limit', side: p.side, qty: p.qty, limit: p.limitPrice, tif: p.allowPartialFill ? 'day' : 'fok', purpose: p.clientOrderId.includes('exit') ? 'exit' : 'entry' }))!,
    submitMarketOrder: async (p: { qty: number; side: 'buy' | 'sell' }) => alpaca(broker.submit({ type: 'market', side: p.side, qty: p.qty, purpose: 'exit' }))!,
    cancelOrder: async (id: string) => {
      const o = broker.cancel(id);
      return o && o.status !== 'canceled' ? { status: 'already_terminal' as const, body: o.status } : { status: 'canceled' as const };
    },
    getOrder: async (id: string) => alpaca(broker.orders.get(id))!,
    getOrderByClientOrderId: async () => null,
    getLatestQuote: async () => ({ bid: book.q[0], ask: book.q[1], tsMs: Date.now() }),
    getPositions: async () => {
      const net = broker.position();
      return net !== 0 ? [{ symbol: 'RGTI', qty: Math.abs(net), side: net > 0 ? ('long' as const) : ('short' as const), avgEntryPrice: broker.entry()?.avg ?? 0, currentPrice: null, unrealizedPl: null }] : [];
    },
  };
  let rowN = 0;
  const ledger = {
    get: (id: string) => (rows.get(id) ?? null) as never,
    createFromFill: (p: { symbol: string; side: 'long' | 'short'; qty: number; clickPrice: number; fillPrice: number; brokerOrderId: string }) => {
      const row = { id: `r${++rowN}`, symbol: p.symbol, side: p.side, qty: p.qty, clickPrice: p.clickPrice, fillPrice: p.fillPrice, exitPrice: null, status: 'open', pl: null, brokerOrderId: p.brokerOrderId, createdAt: Date.now(), updatedAt: Date.now(), manual: false };
      rows.set(row.id, row);
      obs.rows.push({ side: p.side, qty: p.qty, entry: p.fillPrice, timeFrom: 'ledger' });
      obs.timeline.push(`row ${p.side} ${p.qty} @ ${p.fillPrice.toFixed(2)}`);
      return row as never;
    },
    closeFromFill: (p: { rowId: string; exitPrice: number }) => {
      const row = rows.get(p.rowId)!;
      Object.assign(row, { status: 'closed', exitPrice: p.exitPrice });
      Object.assign(obs.rows[Number(p.rowId.slice(1)) - 1]!, { exitQty: Number(row.qty), exit: p.exitPrice });
      obs.timeline.push(`row closed ${row.qty} @ ${p.exitPrice.toFixed(2)}`);
      return row as never;
    },
    closePartialFromFill: (p: { rowId: string; exitQty: number; exitPrice: number }) => {
      const row = rows.get(p.rowId)!;
      Object.assign(row, { qty: Number(row.qty) - p.exitQty });
      const r = obs.rows[Number(p.rowId.slice(1)) - 1]!;
      Object.assign(r, { exitQty: (r.exitQty ?? 0) + p.exitQty, exit: p.exitPrice });
      obs.timeline.push(`row closed ${p.exitQty} @ ${p.exitPrice.toFixed(2)}, ${Number(row.qty)} left open`);
      return row as never;
    },
  };
  const engine = new OrderEngine(
    rest as never,
    { isRegularOpen: async () => s.open !== false },
    { onQuote: (h: never) => (quoteSubs.add(h), () => quoteSubs.delete(h)), onTradeUpdate: (h: never) => (tradeSubs.add(h), () => tradeSubs.delete(h)), getQuoteAgeMs: () => Date.now() - book.wallMs } as never,
    ledger as never,
    { append: (e: unknown) => e as never },
    { notify: () => {}, orderState: () => {}, ledgerChanged: () => {} },
    0.005,
    () => ({ symbol: 'RGTI', bid: book.q[0], ask: book.q[1], ts: Date.now() }),
  );
  engine.start();
  const req = { symbol: 'RGTI', qty: s.qty, tol: s.tol, allowPartialFill: s.allowPartialFill, clickBid: s.click[0], clickAsk: s.click[1], smartEntryPricing: false, entrySampleMs: 0 };
  const openRow = () => [...rows.values()].find((r) => r.status === 'open');
  return {
    place: () => (s.side === 'long' ? engine.placeLong(req) : engine.placeShort(req)),
    exit: async () => {
      const row = openRow();
      if (!row) return { ok: false, error: 'no open row' };
      return row.side === 'long' ? engine.sell(String(row.id)) : engine.cover(String(row.id));
    },
    stop: () => engine.stop(),
  };
}

// ---- tradeTutor v01 and tradeAgent v01 ------------------------------------------------------------------

async function fillEngineDriver(app: 'tutor' | 'agent', s: Scenario, obs: Observed, book: Book, broker: Broker): Promise<Driver> {
  const mod = await v01(`${app}/packages/fill-engine/src/FillEngineCore.ts`);
  const quote = () => ({ symbol: 'RGTI', bid: book.q[0], ask: book.q[1], atMs: book.atMs, feedLabel: 'SIP', spread: Math.round((book.q[1] - book.q[0]) * 100) / 100 });
  const snap = (o: BrokerOrder) => ({ id: o.id, symbol: 'RGTI', side: o.side, qty: o.qty, filledQty: o.filled, filledAvgPrice: o.avg, status: o.status, ...(o.limit != null ? { limitPrice: o.limit } : {}) });
  const orderSubs = new Set<(u: { orderId: string; event: string; symbol: string; side: string; filledAvgPrice: number | null; filledQty: number; status: string }) => void>();
  broker.updates.add((o, event) => {
    for (const h of orderSubs) h({ orderId: o.id, event, symbol: 'RGTI', side: o.side, filledAvgPrice: o.avg, filledQty: o.filled, status: o.status });
  });
  const quotes = {
    getFreshQuote: async () => quote(),
    subscribeQuotes: (_sym: string, cb: (q: ReturnType<typeof quote>) => void) => {
      const h = () => cb(quote());
      book.subs.add(h);
      return () => book.subs.delete(h);
    },
  };
  const sink = {
    submitEntry: async (r: { qty: number; side: 'long' | 'short'; limitPrice: number; allowPartialFill: boolean }) =>
      snap(broker.submit({ type: 'limit', side: r.side === 'long' ? 'buy' : 'sell', qty: r.qty, limit: r.limitPrice, tif: r.allowPartialFill ? 'day' : 'fok', purpose: 'entry' })),
    submitExit: async (r: { qty: number; brokerSide: 'buy' | 'sell' }) => snap(broker.submit({ type: 'market', side: r.brokerSide, qty: r.qty, purpose: 'exit' })),
    cancel: async (id: string) => {
      const o = broker.cancel(id);
      return { ok: !!o, orderId: id, status: o?.status ?? 'canceled', filledQty: o?.filled ?? 0, filledAvgPrice: o?.avg ?? null };
    },
    getOrder: async (id: string) => snap(broker.orders.get(id)!),
    subscribeOrderUpdates: (cb: never) => (orderSubs.add(cb), () => orderSubs.delete(cb)),
  };
  const rows: { id: string; symbol: string; side: 'long' | 'short'; qty: number; entryAvg: number; status: 'open' | 'closed' }[] = [];
  const ledger = {
    createFromFill: (i: { symbol: string; side: 'long' | 'short'; qty: number; entryAvg: number; openedAtMs?: number }) => {
      const row = { id: `r${rows.length + 1}`, symbol: i.symbol, side: i.side, qty: i.qty, entryAvg: i.entryAvg, status: 'open' as const };
      rows.push(row);
      obs.rows.push({ side: i.side, qty: i.qty, entry: i.entryAvg, timeFrom: i.openedAtMs == null ? 'ledger' : Math.abs(i.openedAtMs - book.atMs) < 60_000 ? 'session' : 'wall' });
      obs.timeline.push(`row ${i.side} ${i.qty} @ ${i.entryAvg.toFixed(2)}`);
      return { id: row.id };
    },
    closeFromFill: (i: { rowId: string; qty: number; exitAvg: number }) => {
      const row = rows.find((r) => r.id === i.rowId)!;
      (row as { status: string }).status = 'closed';
      Object.assign(obs.rows[rows.indexOf(row)]!, { exitQty: i.qty, exit: i.exitAvg });
      obs.timeline.push(`row closed ${i.qty} @ ${i.exitAvg.toFixed(2)}`);
    },
    listOpen: () => rows.filter((r) => r.status === 'open'),
    get: (id: string) => rows.find((r) => r.id === id) ?? null,
  };
  const engine = new mod.FillEngineCore(quotes as never, sink as never, { isSessionOpen: async () => s.open !== false }, ledger as never, { event: () => {} }, { notify: () => {}, orderState: () => {}, ledgerChanged: () => {} });
  engine.start('RGTI');
  const req = { symbol: 'RGTI', qty: s.qty, tol: s.tol, allowPartialFill: s.allowPartialFill };
  return {
    place: () => (s.side === 'long' ? engine.placeLong(req) : engine.placeShort(req)),
    exit: () => engine.flatten(),
    stop: () => engine.stop(),
  };
}

export async function runScenario(engine: Engine, s: Scenario): Promise<Observed> {
  const obs: Observed = { engine, sent: [], cancels: [], rows: [], errors: [], position: 0, timeline: [] };
  const book = new Book(s.click);
  const cursor = { step: 'submit' };
  const broker = new Broker(obs, book, cursor);
  return quiet(async () => {
    const d = engine === 'trader' ? await traderDriver(s, obs, book, broker) : await fillEngineDriver(engine, s, obs, book, broker);
    try {
      if (s.atSubmit) book.set(s.atSubmit);
      const placed = await d.place();
      if (!placed.ok) {
        obs.refused = placed.error ?? 'refused';
        obs.timeline.push(`refused: “${obs.refused.split(' — ')[0]!.split(';')[0]}”`);
      }
      await settle();
      for (const [i, step] of s.steps.entries()) {
        cursor.step = `step ${i + 1}`;
        if (step === 'exit' || step === 'exit twice') {
          const res = await (step === 'exit' ? d.exit().then((r) => [r]) : Promise.all([d.exit(), d.exit()]));
          for (const r of res)
            if (!r.ok) {
              obs.errors.push(r.error ?? 'exit refused');
              obs.timeline.push(`exit refused: “${r.error}”`);
            }
        } else if ('quote' in step) book.set(step.quote);
        else if ('fill' in step) {
          const o = broker.entry();
          if (o) broker.fill(o, step.fill, o.limit ?? book.q[1]);
          if (o && s.brokerHolds != null && o.filled >= s.qty) broker.offset = (s.side === 'long' ? 1 : -1) * (s.brokerHolds - s.qty);
        }
        await settle();
      }
      await settle();
      obs.position = broker.position();
    } finally {
      d.stop();
    }
    return obs;
  });
}
