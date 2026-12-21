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
  stop: () => Promise<void>;
}

export async function startMockTrading(): Promise<MockTrading> {
  const orders = new Map<string, Json>();
  const positions = new Map<string, { qty: number; avg: number }>();
  const listeners = new Set<Sock>();
  let received = 0;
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
      return reply(200, { status: 'ACTIVE', equity: '100000', cash: '100000', buying_power: '400000', daytrade_count: 0, pattern_day_trader: false });
    }
    if (req.method === 'GET' && url.pathname === '/v2/positions') {
      return reply(200, [...positions].map(([symbol, p]) => ({ symbol, qty: String(p.qty), avg_entry_price: String(p.avg), market_value: String(p.qty * 10.5), unrealized_pl: '0', current_price: '10.5', side: p.qty >= 0 ? 'long' : 'short' })));
    }
    if (req.method === 'GET' && /^\/v2\/stocks\/[A-Z.]+\/trades\/latest$/.test(url.pathname)) {
      return reply(200, { symbol: url.pathname.split('/')[3], trade: { t: new Date().toISOString(), p: 10.5, s: 100, x: 'V' } });
    }
    if (req.method === 'GET' && url.pathname === '/v2/orders') {
      const status = url.searchParams.get('status');
      const list = [...orders.values()].filter((o) => status === 'all' || !['filled', 'canceled', 'rejected', 'expired'].includes(String(o.status)));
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
      setTimeout(() => {
        o.status = 'new';
        push('new', { ...o });
        if (body.type === 'market') {
          setTimeout(() => {
            const qty = Number(body.qty);
            const signed = body.side === 'sell' ? -qty : qty;
            const pos = positions.get(String(body.symbol)) ?? { qty: 0, avg: 10.5 };
            pos.qty += signed;
            if (pos.qty === 0) positions.delete(String(body.symbol));
            else positions.set(String(body.symbol), pos);
            Object.assign(o, { status: 'filled', filled_qty: String(qty), filled_avg_price: '10.5', filled_at: new Date().toISOString() });
            push('fill', { ...o }, { price: '10.5', qty: String(qty), position_qty: String(pos.qty) });
          }, 30);
        }
      }, 20);
      return reply(200, o);
    }
    const placeMarket = (symbol: string, side: 'buy' | 'sell', qty: number): Json => {
      const now = new Date().toISOString();
      const o: Json = { id: randomUUID(), client_order_id: randomUUID(), created_at: now, submitted_at: now, symbol, qty: String(qty), filled_qty: '0', filled_avg_price: null, order_type: 'market', type: 'market', side, time_in_force: 'day', limit_price: null, extended_hours: false, status: 'accepted' };
      orders.set(String(o.id), o);
      setTimeout(() => {
        const pos = positions.get(symbol) ?? { qty: 0, avg: 10.5 };
        pos.qty += side === 'sell' ? -qty : qty;
        if (pos.qty === 0) positions.delete(symbol);
        else positions.set(symbol, pos);
        Object.assign(o, { status: 'filled', filled_qty: String(qty), filled_avg_price: '10.5', filled_at: new Date().toISOString() });
        push('fill', { ...o }, { price: '10.5', qty: String(qty), position_qty: String(pos.qty) });
      }, 30);
      return o;
    };
    const closeOne = url.pathname.match(/^\/v2\/positions\/([A-Z.]+)$/);
    if (req.method === 'DELETE' && closeOne) {
      const pos = positions.get(closeOne[1]!);
      if (!pos) return reply(404, { code: 40410000, message: 'position not found' });
      return reply(200, placeMarket(closeOne[1]!, pos.qty > 0 ? 'sell' : 'buy', Math.abs(pos.qty)));
    }
    if (req.method === 'DELETE' && url.pathname === '/v2/positions') {
      if (url.searchParams.get('cancel_orders') === 'true') for (const o of orders.values()) if (!['filled', 'canceled'].includes(String(o.status))) { o.status = 'canceled'; push('canceled', { ...o }); }
      return reply(207, [...positions].map(([symbol, p]) => ({ symbol, status: 200, body: placeMarket(symbol, p.qty > 0 ? 'sell' : 'buy', Math.abs(p.qty)) })));
    }
    const cancel = url.pathname.match(/^\/v2\/orders\/(.+)$/);
    if (req.method === 'DELETE' && cancel) {
      const o = orders.get(cancel[1]!);
      if (!o) return reply(404, { message: 'order not found' });
      setTimeout(() => {
        o.status = 'canceled';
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
    stop: () =>
      new Promise((r) => {
        for (const ws of listeners) ws.close();
        wss.close(() => server.close(() => r()));
        server.closeAllConnections();
      }),
  };
}
