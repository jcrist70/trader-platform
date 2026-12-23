/**
 * A simulated Alpaca trading API (paper) for tests: account, positions, orders, cancels, the latest-trade
 * data endpoint, and the `trade_updates` stream with binary frames, in Alpaca's wire format. Market orders
 * fill at 10.50 shortly after they are accepted; limit orders rest until canceled. Symbol REJECT is
 * refused the way Alpaca refuses an order (403).
 */
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { WebSocketServer } from '@tp/service-kit';
import { MOCK_KEYS } from './mock-alpaca.ts';

type Json = Record<string, unknown>;
type Sock = { send(s: Buffer | string): void; close(): void; on(e: string, f: (...a: never[]) => void): void; readyState: number };

export interface MockTrading {
  url: string;
  streamUrl: string;
  ordersReceived: () => number;
  /** The last order body received. */
  lastOrder: () => Json | undefined;
  /** Market orders fill in two parts (60%, then 40%). */
  splitFills: (on: boolean) => void;
  /** The next n fill events are not sent on the stream (the order and position still change). */
  dropStreamFills: (n: number) => void;
  /** Executions in the account's fill history (GET /v2/account/activities/FILL), as reported so far. */
  fillHistory: () => Json[];
  /** The fill history is unavailable (the broker refuses it), so recovery falls back to order totals. */
  refuseFillHistory: (on: boolean) => void;
  /** Order reports (GET /v2/orders) lag position changes by this long. */
  lagOrderReports: (ms: number) => void;
  /** Another program on the account fills an order. */
  externalFill: (symbol: string, side: 'buy' | 'sell', qty: number, price: number, opts?: { stream?: boolean }) => void;
  /** Fill every resting limit order on a symbol at its limit. */
  fillLimits: (symbol: string) => void;
  position: (symbol: string) => number;
  /** Drop every order from today's reports (positions stay): as if they were placed yesterday. */
  forgetOrders: () => void;
  stop: () => Promise<void>;
}

export async function startMockTrading(): Promise<MockTrading> {
  const orders = new Map<string, Json>();
  const positions = new Map<string, { qty: number; avg: number }>();
  const listeners = new Set<Sock>();
  let received = 0;
  let last: Json | undefined;
  let split = false;
  let drop = 0;
  let lagMs = 0;
  // What GET /v2/orders reports: a copy that can lag behind the live order.
  const reported = new Map<string, Json>();
  // The account's fill history: one record per execution, appearing with the same lag as order reports.
  const activities: Json[] = [];
  let refuseActivities = false;
  const report = (o: Json) => {
    const copy = { ...o };
    if (lagMs > 0) setTimeout(() => reported.set(String(o.id), copy), lagMs);
    else reported.set(String(o.id), copy);
  };
  /** One execution: position, order totals, the stream event (unless dropped), and the order report. */
  const execute = (o: Json, qty: number, price: number, opts: { stream?: boolean } = {}) => {
    const symbol = String(o.symbol);
    const pos = positions.get(symbol) ?? { qty: 0, avg: price };
    const signed = o.side === 'sell' ? -qty : qty;
    if (Math.sign(pos.qty) === Math.sign(signed) || pos.qty === 0) pos.avg = (pos.avg * Math.abs(pos.qty) + price * qty) / (Math.abs(pos.qty) + qty);
    pos.qty += signed;
    if (pos.qty === 0) positions.delete(symbol);
    else positions.set(symbol, pos);
    const prevQty = Number(o.filled_qty);
    const prevAvg = Number(o.filled_avg_price ?? 0);
    const cum = prevQty + qty;
    const done = cum >= Number(o.qty);
    Object.assign(o, {
      filled_qty: String(cum),
      filled_avg_price: String((prevAvg * prevQty + price * qty) / cum),
      status: done ? 'filled' : 'partially_filled',
      ...(done ? { filled_at: new Date().toISOString() } : {}),
      updated_at: new Date().toISOString(),
    });
    report(o);
    const act: Json = {
      id: `${Date.now()}${String(activities.length).padStart(4, '0')}::${randomUUID()}`,
      activity_type: 'FILL',
      transaction_time: new Date().toISOString(),
      type: done ? 'fill' : 'partial_fill',
      price: String(price),
      qty: String(qty),
      side: o.side,
      symbol,
      leaves_qty: String(Number(o.qty) - cum),
      cum_qty: String(cum),
      order_id: o.id,
      order_status: done ? 'filled' : 'partially_filled',
    };
    if (lagMs > 0) setTimeout(() => activities.push(act), lagMs);
    else activities.push(act);
    if (opts.stream === false || drop > 0) {
      if (opts.stream !== false) drop--;
      return;
    }
    push(done ? 'fill' : 'partial_fill', { ...o }, { price: String(price), qty: String(qty), position_qty: String(pos.qty) });
  };
  const push = (event: string, order: Json, extra: Json = {}) => {
    const frame = Buffer.from(JSON.stringify({ stream: 'trade_updates', data: { event, order, timestamp: new Date().toISOString(), ...extra } }));
    for (const ws of listeners) if (ws.readyState === 1) ws.send(frame);
  };
  const ok = (req: { headers: Record<string, string | string[] | undefined> }) =>
    req.headers['apca-api-key-id'] === MOCK_KEYS.keyId && req.headers['apca-api-secret-key'] === MOCK_KEYS.secret;

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const reply = (status: number, body?: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(body === undefined ? '' : JSON.stringify(body));
    };
    if (!ok(req)) return reply(401, { message: 'unauthorized.' });
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? (JSON.parse(Buffer.concat(chunks).toString()) as Json) : {};

    if (req.method === 'GET' && url.pathname === '/v2/account') {
      return reply(200, { status: 'ACTIVE', equity: '100000', last_equity: '99500', cash: '100000', buying_power: '400000', daytrade_count: 0, pattern_day_trader: false });
    }
    if (req.method === 'GET' && url.pathname === '/v2/clock') {
      return reply(200, { timestamp: new Date().toISOString(), is_open: true, next_open: '2026-12-23T14:30:00Z', next_close: '2026-12-22T21:00:00Z' });
    }
    if (req.method === 'GET' && url.pathname === '/v2/positions') {
      return reply(200, [...positions].map(([symbol, p]) => ({ symbol, qty: String(p.qty), avg_entry_price: String(p.avg), market_value: String(p.qty * 10.5), unrealized_pl: String((10.5 - p.avg) * p.qty), current_price: '10.5', side: p.qty >= 0 ? 'long' : 'short' })));
    }
    if (req.method === 'GET' && /^\/v2\/stocks\/[A-Z.]+\/trades\/latest$/.test(url.pathname)) {
      return reply(200, { symbol: url.pathname.split('/')[3], trade: { t: new Date().toISOString(), p: 10.5, s: 100, x: 'V' } });
    }
    if (req.method === 'GET' && url.pathname === '/v2/account/activities/FILL') {
      if (refuseActivities) return reply(403, { message: 'forbidden.' });
      const after = url.searchParams.get('after') ?? '';
      const size = Number(url.searchParams.get('page_size') ?? 100);
      const token = url.searchParams.get('page_token');
      let list = activities.filter((a) => String(a.transaction_time) > after);
      if (token) list = list.slice(list.findIndex((a) => a.id === token) + 1);
      return reply(200, list.slice(0, size));
    }
    if (req.method === 'GET' && url.pathname === '/v2/orders') {
      const status = url.searchParams.get('status');
      const list = [...reported.values()].filter((o) => status === 'all' || !['filled', 'canceled', 'rejected', 'expired'].includes(String(o.status)));
      return reply(200, list.reverse());
    }
    if (req.method === 'POST' && url.pathname === '/v2/orders') {
      received++;
      if (body.symbol === 'REJECT') return reply(403, { code: 40310000, message: 'insufficient buying power' });
      const now = new Date().toISOString();
      const o: Json = {
        id: randomUUID(),
        client_order_id: body.client_order_id,
        created_at: now,
        submitted_at: now,
        updated_at: now,
        symbol: body.symbol,
        qty: body.qty,
        filled_qty: '0',
        filled_avg_price: null,
        order_type: body.type,
        type: body.type,
        side: body.side,
        time_in_force: body.time_in_force,
        limit_price: body.limit_price ?? null,
        extended_hours: body.extended_hours ?? false,
        status: 'accepted',
      };
      orders.set(String(o.id), o);
      last = body;
      report(o);
      setTimeout(() => {
        o.status = 'new';
        report(o);
        push('new', { ...o });
        if (body.type === 'market') {
          const qty = Number(body.qty);
          setTimeout(() => {
            if (split && qty > 1 && body.time_in_force !== 'fok') {
              const first = Math.ceil(qty * 0.6);
              execute(o, first, 10.5);
              setTimeout(() => execute(o, qty - first, 10.52), 30);
            } else execute(o, qty, 10.5);
          }, 30);
        }
      }, 20);
      return reply(200, o);
    }
    if (req.method === 'DELETE' && url.pathname === '/v2/orders') {
      for (const o of orders.values()) if (['new', 'accepted', 'partially_filled'].includes(String(o.status))) { o.status = 'canceled'; report(o); push('canceled', { ...o }); }
      return reply(207, []);
    }
    const cancel = url.pathname.match(/^\/v2\/orders\/(.+)$/);
    if (req.method === 'DELETE' && cancel) {
      const o = orders.get(cancel[1]!);
      if (!o) return reply(404, { message: 'order not found' });
      setTimeout(() => {
        if (o.status === 'filled') return;
        o.status = 'canceled';
        report(o);
        push('canceled', { ...o });
      }, 20);
      return reply(204);
    }
    return reply(404, { message: 'not found' });
  });

  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    wss.handleUpgrade(req, socket, head, (raw) => {
      const ws = raw as unknown as Sock;
      ws.on('close', () => listeners.delete(ws));
      ws.on('message', (data: Buffer) => {
        const m = JSON.parse(String(data)) as { action: string; key?: string; secret?: string };
        if (m.action === 'auth') {
          const good = m.key === MOCK_KEYS.keyId && m.secret === MOCK_KEYS.secret;
          ws.send(Buffer.from(JSON.stringify({ stream: 'authorization', data: { action: 'authenticate', status: good ? 'authorized' : 'unauthorized' } })));
          if (!good) ws.close();
        } else if (m.action === 'listen') {
          listeners.add(ws);
          ws.send(Buffer.from(JSON.stringify({ stream: 'listening', data: { streams: ['trade_updates'] } })));
        }
      });
    });
  });

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}`,
    streamUrl: `ws://127.0.0.1:${port}/stream`,
    ordersReceived: () => received,
    lastOrder: () => last,
    splitFills: (on) => {
      split = on;
    },
    dropStreamFills: (k) => {
      drop = k;
    },
    lagOrderReports: (ms) => {
      lagMs = ms;
    },
    externalFill: (symbol, side, qty, price, opts = {}) => {
      const now = new Date().toISOString();
      const o: Json = { id: randomUUID(), client_order_id: `v01-${randomUUID().slice(0, 8)}`, created_at: now, submitted_at: now, updated_at: now, symbol, qty: String(qty), filled_qty: '0', filled_avg_price: null, order_type: 'market', type: 'market', side, time_in_force: 'day', limit_price: null, extended_hours: false, status: 'new' };
      orders.set(String(o.id), o);
      if (split && qty > 1) {
        const first = Math.ceil(qty * 0.6);
        execute(o, first, price, opts);
        execute(o, qty - first, Math.round((price + 0.01) * 100) / 100, opts);
      } else execute(o, qty, price, opts);
    },
    fillLimits: (symbol) => {
      for (const o of orders.values()) if (o.symbol === symbol && o.type === 'limit' && ['new', 'accepted', 'partially_filled'].includes(String(o.status))) execute(o, Number(o.qty) - Number(o.filled_qty), Number(o.limit_price));
    },
    position: (symbol) => positions.get(symbol)?.qty ?? 0,
    forgetOrders: () => {
      orders.clear();
      reported.clear();
      activities.length = 0;
    },
    fillHistory: () => activities,
    refuseFillHistory: (on) => {
      refuseActivities = on;
    },
    stop: () =>
      new Promise((r) => {
        for (const ws of listeners) ws.close();
        wss.close(() => server.close(() => r()));
        server.closeAllConnections();
      }),
  };
}
