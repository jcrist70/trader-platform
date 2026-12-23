/**
 * The simulator (0.16.0, ADR-0023): a stand-in for the broker that fills orders against the session being
 * replayed, so practice runs through the same order engine, rules, lots, P/L and record as live trading.
 *
 * It lives in the master, next to the replay it fills against, and speaks the part of Alpaca's trading API
 * the order engine uses (REST under /sim/v2/…, the trade_updates stream at /sim/stream), so the order engine
 * treats it as one more broker account ("sim", DEV and TEST only). Its key is the platform's record token,
 * which only the master and the order engine can read.
 *
 * Fill rules (each one stated, so it can be reviewed like Trader's):
 *  1. It fills only while a replay is loaded (playing or paused), against that replay's quotes.
 *  2. Market order: fills whole at the replayed touch when it arrives: buy at the ask, sell at the bid.
 *  3. Limit order that can trade on arrival (buy: ask ≤ limit; sell: bid ≥ limit): fills whole at the touch,
 *     never worse than its limit.
 *  4. Limit order that cannot: fill-or-kill (and IOC) is canceled at once; a day order rests until a replayed
 *     quote reaches it (buy: ask ≤ limit; sell: bid ≥ limit), then fills whole at its limit.
 *  5. No quote for the symbol in the replay yet: the order is rejected; no price is made up.
 *  6. Whole fills only: quote sizes are not used, and there is no queue position. (tradeTutor v01 also filled
 *     whole, at the limit, against quotes modelled from trade prints; these are the recorded quotes.)
 *  7. Times: the broker's timestamps are this machine's clock, so the order engine's trading day holds; each
 *     order and fill also carries `session_time`, the replay clock when it happened.
 * The account starts with $100,000 cash; equity marks positions at the replayed mid. State is kept in
 * state/sim.json, so a restart of the master does not lose positions the order engine's lots hold.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { join } from 'node:path';
import type { MarketQuote, MarketTrade, ReplayStatus } from '@tp/contracts';
import { replaceFile } from '@tp/instance';
import { WebSocketServer } from '@tp/service-kit';

type Json = Record<string, unknown>;
type Sock = { send(s: Buffer | string): void; close(): void; on(e: string, f: (...a: never[]) => void): void; readyState: number };

export const SIM_START_CASH = 100_000;
const OPEN = new Set(['new', 'accepted', 'partially_filled']);
const r4 = (n: number) => Math.round(n * 10_000) / 10_000;

interface SimState {
  cash: number;
  positions: Record<string, { qty: number; avg: number }>;
  orders: Json[];
  activities: Json[];
}

export interface SimOptions {
  /** The secret the order engine presents (the record token); undefined refuses everything. */
  secret: () => string | undefined;
  /** Instance root, for state/sim.json. */
  root: string;
  log: (event: string, fields?: Record<string, unknown>) => void;
}

export class Simulator {
  private readonly orders = new Map<string, Json>();
  private readonly positions = new Map<string, { qty: number; avg: number }>();
  private activities: Json[] = [];
  private cash = SIM_START_CASH;
  private readonly book = new Map<string, { bid: number; ask: number; ts: string }>();
  private readonly lastTrade = new Map<string, number>();
  private replay: ReplayStatus = { type: 'replay', state: 'off' };
  /** Session time of the latest replayed quote or trade: the replay clock as the simulator last saw it. */
  private sessionTs: string | undefined;
  private readonly listeners = new Set<Sock>();
  private readonly wss = new WebSocketServer({ noServer: true });
  private readonly file: string;
  private saveTimer: NodeJS.Timeout | undefined;

  constructor(private readonly opts: SimOptions) {
    this.file = join(opts.root, 'state', 'sim.json');
    this.load();
  }

  // ------------------------------------------------------------ feed from the replay

  /** A replayed quote: the book moves, and resting limits it reaches fill. */
  quote(q: MarketQuote): void {
    if (!(q.bid > 0) || !(q.ask > 0)) return;
    this.book.set(q.symbol, { bid: q.bid, ask: q.ask, ts: q.ts });
    this.sessionTs = q.ts;
    for (const o of this.orders.values()) {
      if (o.symbol !== q.symbol || o.type !== 'limit' || !OPEN.has(String(o.status))) continue;
      const limit = Number(o.limit_price);
      if (o.side === 'buy' ? q.ask <= limit + 1e-9 : q.bid >= limit - 1e-9) this.execute(o, Number(o.qty) - Number(o.filled_qty), limit);
    }
  }

  trade(t: MarketTrade): void {
    this.lastTrade.set(t.symbol, t.price);
    this.sessionTs = t.ts;
  }

  status(s: ReplayStatus): void {
    if (s.state === 'off') {
      this.book.clear();
      this.sessionTs = undefined;
    }
    this.replay = s;
  }

  private open(): boolean {
    return this.replay.state === 'playing' || this.replay.state === 'paused';
  }

  private sessionTime(): string | undefined {
    return this.sessionTs ?? this.replay.clock;
  }

  // ------------------------------------------------------------ state

  private load(): void {
    if (!existsSync(this.file)) return;
    try {
      const s = JSON.parse(readFileSync(this.file, 'utf8')) as SimState;
      this.cash = s.cash;
      for (const [k, v] of Object.entries(s.positions)) this.positions.set(k, v);
      for (const o of s.orders) this.orders.set(String(o.id), o);
      this.activities = s.activities;
    } catch (err) {
      this.opts.log('sim_state_unreadable', { message: (err as Error).message });
    }
  }

  private save(): void {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.saveNow(), 100);
  }

  saveNow(): void {
    clearTimeout(this.saveTimer);
    mkdirSync(join(this.opts.root, 'state'), { recursive: true });
    // Today's orders and fills only; older ones are in the record.
    const cut = Date.now() - 36 * 3_600_000;
    const state: SimState = {
      cash: this.cash,
      positions: Object.fromEntries(this.positions),
      orders: [...this.orders.values()].filter((o) => OPEN.has(String(o.status)) || Date.parse(String(o.updated_at)) > cut),
      activities: this.activities.filter((a) => Date.parse(String(a.transaction_time)) > cut),
    };
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(state));
    replaceFile(tmp, this.file);
  }

  stop(): void {
    this.saveNow();
    for (const ws of this.listeners) ws.close();
    this.wss.close();
  }

  // ------------------------------------------------------------ matching

  private push(event: string, order: Json, extra: Json = {}): void {
    const frame = Buffer.from(JSON.stringify({ stream: 'trade_updates', data: { event, order: { ...order }, timestamp: new Date().toISOString(), ...extra } }));
    for (const ws of this.listeners) if (ws.readyState === 1) ws.send(frame);
  }

  private mark(symbol: string, fallback: number): number {
    const q = this.book.get(symbol);
    return q ? (q.bid + q.ask) / 2 : (this.lastTrade.get(symbol) ?? fallback);
  }

  private execute(o: Json, qty: number, price: number): void {
    const symbol = String(o.symbol);
    const pos = this.positions.get(symbol) ?? { qty: 0, avg: price };
    const signed = o.side === 'sell' ? -qty : qty;
    if (Math.sign(pos.qty) === Math.sign(signed) || pos.qty === 0) pos.avg = (pos.avg * Math.abs(pos.qty) + price * qty) / (Math.abs(pos.qty) + qty);
    else if (Math.abs(signed) > Math.abs(pos.qty)) pos.avg = price; // crossed through flat: the rest opens at this price
    pos.qty += signed;
    if (pos.qty === 0) this.positions.delete(symbol);
    else this.positions.set(symbol, pos);
    this.cash = r4(this.cash - signed * price);
    const cum = Number(o.filled_qty) + qty;
    const prevAvg = Number(o.filled_avg_price ?? 0);
    const done = cum >= Number(o.qty);
    const now = new Date().toISOString();
    const session = this.sessionTime();
    Object.assign(o, {
      filled_qty: String(cum),
      filled_avg_price: String(r4((prevAvg * Number(o.filled_qty) + price * qty) / cum)),
      status: done ? 'filled' : 'partially_filled',
      ...(done ? { filled_at: now } : {}),
      updated_at: now,
      ...(session ? { session_time: session } : {}),
    });
    this.activities.push({
      id: `${Date.now()}${String(this.activities.length).padStart(4, '0')}::${randomUUID()}`,
      activity_type: 'FILL',
      transaction_time: now,
      ...(session ? { session_time: session } : {}),
      type: done ? 'fill' : 'partial_fill',
      price: String(price),
      qty: String(qty),
      side: o.side,
      symbol,
      leaves_qty: String(Number(o.qty) - cum),
      cum_qty: String(cum),
      order_id: o.id,
      order_status: o.status,
    });
    this.opts.log('sim_fill', { orderId: o.id, symbol, side: o.side, qty, price, session });
    this.push(done ? 'fill' : 'partial_fill', o, { price: String(price), qty: String(qty), position_qty: String(pos.qty), ...(session ? { session_time: session } : {}) });
    this.save();
  }

  private cancel(o: Json): void {
    if (!OPEN.has(String(o.status))) return;
    o.status = 'canceled';
    o.canceled_at = o.updated_at = new Date().toISOString();
    this.push('canceled', o);
    this.save();
  }

  /** What happens to an order when it arrives (rules 2–5). */
  private arrive(o: Json): void {
    const q = this.book.get(String(o.symbol));
    if (!q) return; // checked before accepting
    const buy = o.side === 'buy';
    const touch = buy ? q.ask : q.bid;
    if (o.type === 'market') return this.execute(o, Number(o.qty), touch);
    const limit = Number(o.limit_price);
    if (buy ? touch <= limit + 1e-9 : touch >= limit - 1e-9) return this.execute(o, Number(o.qty), touch);
    if (o.time_in_force === 'fok' || o.time_in_force === 'ioc') this.cancel(o);
  }

  private submit(body: Json): { status: number; body: Json } {
    const symbol = String(body.symbol ?? '').toUpperCase();
    const qty = Number(body.qty);
    const side = body.side;
    const type = body.type;
    if (!symbol || !(qty > 0) || !Number.isInteger(qty) || (side !== 'buy' && side !== 'sell') || (type !== 'market' && type !== 'limit')) {
      return { status: 422, body: { code: 42210000, message: 'invalid order: symbol, whole qty, side buy|sell, type market|limit' } };
    }
    if (type === 'limit' && !(Number(body.limit_price) > 0)) return { status: 422, body: { code: 42210000, message: 'a limit order needs limit_price' } };
    if (!this.open()) return { status: 403, body: { code: 40310000, message: 'the simulator fills against a replay: start a replay first (DEV)' } };
    if (!this.book.has(symbol)) return { status: 403, body: { code: 40310000, message: `no replayed quote for ${symbol} yet: the replay has not reached a quote for it` } };
    const now = new Date().toISOString();
    const session = this.sessionTime();
    const o: Json = {
      id: randomUUID(),
      client_order_id: body.client_order_id ?? randomUUID(),
      created_at: now,
      submitted_at: now,
      updated_at: now,
      ...(session ? { session_time: session } : {}),
      symbol,
      qty: String(qty),
      filled_qty: '0',
      filled_avg_price: null,
      order_type: type,
      type,
      side,
      time_in_force: body.time_in_force ?? 'day',
      limit_price: type === 'limit' ? String(body.limit_price) : null,
      extended_hours: body.extended_hours ?? false,
      status: 'new',
    };
    this.orders.set(String(o.id), o);
    this.opts.log('sim_order', { orderId: o.id, symbol, side, qty, type, limit: o.limit_price, tif: o.time_in_force, session });
    // Like the broker: the reply first, then the stream's new and, if it trades, its fill.
    setImmediate(() => {
      this.push('new', o);
      this.arrive(o);
      this.save();
    });
    return { status: 200, body: { ...o } };
  }

  // ------------------------------------------------------------ the broker's REST and stream

  private authorized(key: unknown, secret: unknown): boolean {
    const s = this.opts.secret();
    return !!s && key === 'sim' && secret === s;
  }

  /** Handles /sim/…; returns false for any other path. */
  async http(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const url = new URL(req.url ?? '/', 'http://x');
    if (!url.pathname.startsWith('/sim/')) return false;
    const path = url.pathname.slice(4);
    const reply = (status: number, body?: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(body === undefined ? '' : JSON.stringify(body));
    };
    if (!this.authorized(req.headers['apca-api-key-id'], req.headers['apca-api-secret-key'])) {
      reply(401, { message: 'unauthorized.' });
      return true;
    }
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    let body: Json = {};
    try {
      body = chunks.length ? (JSON.parse(Buffer.concat(chunks).toString()) as Json) : {};
    } catch {
      reply(400, { message: 'body is not JSON' });
      return true;
    }
    const m = req.method;
    if (m === 'GET' && path === '/v2/account') {
      let equity = this.cash;
      for (const [s, p] of this.positions) equity += p.qty * this.mark(s, p.avg);
      equity = r4(equity);
      reply(200, { id: 'sim', account_number: 'sim', status: 'ACTIVE', equity: String(equity), last_equity: String(SIM_START_CASH), cash: String(this.cash), buying_power: String(r4(Math.max(0, equity) * 4)), daytrade_count: 0, pattern_day_trader: false });
    } else if (m === 'GET' && path === '/v2/clock') {
      reply(200, { timestamp: this.sessionTime() ?? new Date().toISOString(), is_open: this.open(), next_open: null, next_close: null });
    } else if (m === 'GET' && path === '/v2/positions') {
      reply(200, [...this.positions].map(([symbol, p]) => {
        const px = this.mark(symbol, p.avg);
        return { symbol, qty: String(p.qty), avg_entry_price: String(p.avg), market_value: String(r4(p.qty * px)), unrealized_pl: String(r4((px - p.avg) * p.qty)), current_price: String(px), side: p.qty >= 0 ? 'long' : 'short' };
      }));
    } else if (m === 'GET' && /^\/v2\/stocks\/[A-Z0-9.-]+\/trades\/latest$/.test(path)) {
      const symbol = path.split('/')[3]!;
      const p = this.lastTrade.get(symbol) ?? (this.book.has(symbol) ? this.mark(symbol, 0) : undefined);
      if (p == null) reply(404, { message: `no replayed trade for ${symbol}` });
      else reply(200, { symbol, trade: { t: this.sessionTime() ?? new Date().toISOString(), p, s: 0, x: 'SIM' } });
    } else if (m === 'GET' && path === '/v2/account/activities/FILL') {
      const after = url.searchParams.get('after') ?? '';
      const size = Number(url.searchParams.get('page_size') ?? 100);
      const token = url.searchParams.get('page_token');
      let list = this.activities.filter((a) => String(a.transaction_time) > after);
      if (token) list = list.slice(list.findIndex((a) => a.id === token) + 1);
      reply(200, list.slice(0, size));
    } else if (m === 'GET' && path === '/v2/orders') {
      const status = url.searchParams.get('status');
      const after = url.searchParams.get('after') ?? '';
      const list = [...this.orders.values()].filter((o) => String(o.created_at) > after && (status === 'all' || OPEN.has(String(o.status))));
      reply(200, list.reverse());
    } else if (m === 'POST' && path === '/v2/orders') {
      const r = this.submit(body);
      reply(r.status, r.body);
    } else if (m === 'DELETE' && path === '/v2/orders') {
      const done = [...this.orders.values()].filter((o) => OPEN.has(String(o.status)));
      for (const o of done) this.cancel(o);
      reply(207, done.map((o) => ({ id: o.id, status: 200 })));
    } else if (m === 'DELETE' && /^\/v2\/orders\/[^/]+$/.test(path)) {
      const o = this.orders.get(path.slice('/v2/orders/'.length));
      if (!o) reply(404, { message: 'order not found' });
      else if (!OPEN.has(String(o.status))) reply(422, { message: `order is ${o.status}` });
      else {
        setImmediate(() => this.cancel(o));
        reply(204);
      }
    } else if (m === 'DELETE' && /^\/v2\/positions\/[^/]+$/.test(path)) {
      const symbol = path.slice('/v2/positions/'.length).toUpperCase();
      const p = this.positions.get(symbol);
      if (!p) reply(404, { message: 'position does not exist' });
      else {
        const r = this.submit({ symbol, qty: Math.abs(p.qty), side: p.qty > 0 ? 'sell' : 'buy', type: 'market', time_in_force: 'day' });
        reply(r.status, r.body);
      }
    } else if (m === 'DELETE' && path === '/v2/positions') {
      const out = [...this.positions].map(([symbol, p]) => {
        const r = this.submit({ symbol, qty: Math.abs(p.qty), side: p.qty > 0 ? 'sell' : 'buy', type: 'market', time_in_force: 'day' });
        return { symbol, status: r.status, body: r.body };
      });
      reply(207, out);
    } else reply(404, { message: 'not found' });
    return true;
  }

  /** Handles the /sim/stream upgrade (Alpaca's trade_updates protocol); returns false for any other path. */
  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname !== '/sim/stream') return false;
    this.wss.handleUpgrade(req, socket, head, (raw) => {
      const ws = raw as unknown as Sock;
      ws.on('close', () => this.listeners.delete(ws));
      ws.on('message', (data: Buffer) => {
        let m: { action?: string; key?: string; secret?: string };
        try {
          m = JSON.parse(String(data)) as typeof m;
        } catch {
          return;
        }
        if (m.action === 'auth') {
          const good = this.authorized(m.key, m.secret);
          ws.send(Buffer.from(JSON.stringify({ stream: 'authorization', data: { action: 'authenticate', status: good ? 'authorized' : 'unauthorized' } })));
          if (!good) ws.close();
        } else if (m.action === 'listen') {
          this.listeners.add(ws);
          ws.send(Buffer.from(JSON.stringify({ stream: 'listening', data: { streams: ['trade_updates'] } })));
        }
      });
    });
    return true;
  }

  /** For the tutor screens and the desk: the account at a glance. */
  view(): { open: boolean; session?: string; quotes: Record<string, { bid: number; ask: number }>; cash: number; positions: { symbol: string; qty: number; avg: number }[]; workingOrders: number } {
    return {
      open: this.open(),
      quotes: Object.fromEntries([...this.book].map(([s, q]) => [s, { bid: q.bid, ask: q.ask }])),
      ...(this.sessionTime() ? { session: this.sessionTime()! } : {}),
      cash: this.cash,
      positions: [...this.positions].map(([symbol, p]) => ({ symbol, qty: p.qty, avg: p.avg })),
      workingOrders: [...this.orders.values()].filter((o) => OPEN.has(String(o.status))).length,
    };
  }
}
