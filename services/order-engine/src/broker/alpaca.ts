/**
 * Alpaca trading for the order engine: REST (account, positions, orders) and the `trade_updates` stream.
 * Paper and live accounts differ only in their base URLs. Only the order engine loads this (ADR-0001);
 * its keys come from the profile's `broker.<id>` item (ADR-0010).
 */
import type { Account, AccountKind, MarketClock, Order, Position } from '@tp/contracts';

export interface BrokerKeys {
  keyId: string;
  secret: string;
}

export const tradingUrl = (account: AccountKind, env: NodeJS.ProcessEnv = process.env) =>
  env.TP_ALPACA_TRADING_URL ?? (account === 'live' ? 'https://api.alpaca.markets' : 'https://paper-api.alpaca.markets');
export const tradingStreamUrl = (account: AccountKind, env: NodeJS.ProcessEnv = process.env) =>
  env.TP_ALPACA_TRADING_STREAM_URL ?? (account === 'live' ? 'wss://api.alpaca.markets/stream' : 'wss://paper-api.alpaca.markets/stream');
export const dataUrl = (env: NodeJS.ProcessEnv = process.env) => env.TP_ALPACA_DATA_URL ?? 'https://data.alpaca.markets';

export class BrokerError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

type Json = Record<string, unknown>;
const n = (v: unknown) => (v == null || v === '' ? undefined : Number(v));
const s = (v: unknown) => (v == null ? undefined : String(v));

export function normOrder(o: Json, profileId: string): Order {
  const limit = n(o.limit_price);
  const avg = n(o.filled_avg_price);
  return {
    id: String(o.id),
    clientOrderId: String(o.client_order_id ?? ''),
    profileId,
    symbol: String(o.symbol),
    side: o.side === 'sell' ? 'sell' : 'buy',
    qty: n(o.qty) ?? 0,
    filledQty: n(o.filled_qty) ?? 0,
    ...(avg != null ? { filledAvgPrice: avg } : {}),
    type: String(o.order_type ?? o.type ?? ''),
    ...(limit != null ? { limitPrice: limit } : {}),
    timeInForce: String(o.time_in_force ?? ''),
    extendedHours: Boolean(o.extended_hours),
    status: String(o.status ?? ''),
    createdAt: String(o.created_at ?? o.submitted_at ?? new Date().toISOString()),
    ...(o.updated_at ? { updatedAt: String(o.updated_at) } : {}),
    ...(o.filled_at ? { filledAt: String(o.filled_at) } : {}),
  };
}

export function normPosition(p: Json): Position {
  const mv = n(p.market_value);
  const pl = n(p.unrealized_pl);
  const cur = n(p.current_price);
  const lastday = n(p.lastday_price);
  return {
    symbol: String(p.symbol),
    qty: n(p.qty) ?? 0,
    avgEntryPrice: n(p.avg_entry_price) ?? 0,
    ...(mv != null ? { marketValue: mv } : {}),
    ...(pl != null ? { unrealizedPl: pl } : {}),
    ...(cur != null ? { currentPrice: cur } : {}),
    ...(lastday != null ? { lastdayPrice: lastday } : {}),
  };
}

/** One execution from the account's fill history. */
export interface FillActivity {
  id: string;
  orderId: string;
  symbol: string;
  side: 'buy' | 'sell';
  qty: number;
  price: number;
  ts: string;
  cumQty?: number;
}

export class AlpacaTrading {
  constructor(
    readonly profileId: string,
    readonly account: AccountKind,
    private readonly keys: BrokerKeys,
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {}

  private async call<T>(method: string, path: string, body?: unknown, base = tradingUrl(this.account, this.env)): Promise<T> {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: {
        'APCA-API-KEY-ID': this.keys.keyId,
        'APCA-API-SECRET-KEY': this.keys.secret,
        accept: 'application/json',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(10_000),
    });
    const text = await res.text();
    if (!res.ok) {
      let msg = text.slice(0, 300);
      try {
        msg = (JSON.parse(text) as { message?: string }).message ?? msg;
      } catch {
        /* not JSON */
      }
      throw new BrokerError(res.status, `Alpaca ${res.status}: ${msg}`);
    }
    return (text ? JSON.parse(text) : {}) as T;
  }

  async getAccount(): Promise<Account> {
    const a = await this.call<Json>('GET', '/v2/account');
    return {
      profileId: this.profileId,
      account: this.account,
      status: String(a.status ?? ''),
      equity: n(a.equity) ?? 0,
      ...(a.last_equity != null ? { lastEquity: n(a.last_equity)! } : {}),
      cash: n(a.cash) ?? 0,
      buyingPower: n(a.buying_power) ?? 0,
      ...(a.daytrade_count != null ? { daytradeCount: n(a.daytrade_count)! } : {}),
      ...(a.pattern_day_trader != null ? { patternDayTrader: Boolean(a.pattern_day_trader) } : {}),
    };
  }

  /** The broker's market clock (GET /v2/clock). */
  /** The simulator only (0.16.7): undo its fills after the replay time `to` (see the master's sim.ts). */
  async simRewind(to: string, since: string): Promise<{ undone: string[]; canceled: string[] }> {
    return this.call('POST', '/v2/rewind', { to, since });
  }

  async getClock(): Promise<MarketClock> {
    const c = await this.call<Json>('GET', '/v2/clock');
    return { isOpen: Boolean(c.is_open), nextOpen: c.next_open ? String(c.next_open) : null, nextClose: c.next_close ? String(c.next_close) : null, timestamp: String(c.timestamp ?? new Date().toISOString()) };
  }

  /**
   * Today's executions from the account's fill history (GET /v2/account/activities/FILL), oldest first:
   * one record per execution with its own price, quantity, and time. Pages of 100, up to `maxPages`.
   */
  async getFills(afterIso: string, maxPages = 20): Promise<FillActivity[]> {
    const out: FillActivity[] = [];
    let token: string | undefined;
    for (let page = 0; page < maxPages; page++) {
      const q = new URLSearchParams({ after: afterIso, direction: 'asc', page_size: '100', ...(token ? { page_token: token } : {}) });
      const list = await this.call<Json[]>('GET', `/v2/account/activities/FILL?${q}`);
      for (const f of list) {
        const qty = n(f.qty);
        const price = n(f.price);
        if (!qty || price == null || !f.order_id) continue;
        out.push({
          id: String(f.id),
          orderId: String(f.order_id),
          symbol: String(f.symbol),
          side: f.side === 'buy' ? 'buy' : 'sell',
          qty: Math.abs(qty),
          price,
          ts: String(f.transaction_time),
          ...(n(f.cum_qty) != null ? { cumQty: n(f.cum_qty)! } : {}),
        });
      }
      if (list.length < 100) break;
      token = String(list[list.length - 1]!.id);
    }
    return out;
  }

  async getPositions(): Promise<Position[]> {
    return (await this.call<Json[]>('GET', '/v2/positions')).map(normPosition);
  }

  async getOrders(status: 'open' | 'all', afterIso: string): Promise<Order[]> {
    const q = new URLSearchParams({ status, after: afterIso, limit: '200', direction: 'desc', nested: 'false' });
    return (await this.call<Json[]>('GET', `/v2/orders?${q}`)).map((o) => normOrder(o, this.profileId));
  }

  async placeOrder(o: {
    symbol: string;
    side: 'buy' | 'sell';
    qty: number;
    type: 'market' | 'limit';
    limitPrice?: number;
    timeInForce: string;
    extendedHours: boolean;
    clientOrderId: string;
  }): Promise<Order> {
    const body: Json = {
      symbol: o.symbol,
      side: o.side,
      qty: String(o.qty),
      type: o.type,
      time_in_force: o.timeInForce,
      client_order_id: o.clientOrderId,
      ...(o.type === 'limit' ? { limit_price: String(o.limitPrice) } : {}),
      ...(o.extendedHours ? { extended_hours: true } : {}),
    };
    return normOrder(await this.call<Json>('POST', '/v2/orders', body), this.profileId);
  }

  async cancelOrder(id: string): Promise<void> {
    await this.call('DELETE', `/v2/orders/${encodeURIComponent(id)}`);
  }

  /** Cancel every open order on the account. */
  async cancelAllOrders(): Promise<void> {
    await this.call('DELETE', '/v2/orders');
  }

  /** Close one position at market: Alpaca sends the opposite side for the whole quantity (sell a long, buy to cover a short). */
  async closePosition(symbol: string): Promise<Order> {
    return normOrder(await this.call<Json>('DELETE', `/v2/positions/${encodeURIComponent(symbol)}`), this.profileId);
  }

  /** Close every position at market and cancel every open order first. */
  async closeAll(): Promise<{ symbol: string; status: number; order?: Order; message?: string }[]> {
    const r = await this.call<{ symbol: string; status: number; body?: Json }[]>('DELETE', '/v2/positions?cancel_orders=true');
    return (Array.isArray(r) ? r : []).map((x) => ({
      symbol: x.symbol,
      status: x.status,
      ...(x.body && x.status < 300 ? { order: normOrder(x.body, this.profileId) } : {}),
      ...(x.body && x.status >= 300 ? { message: String((x.body as { message?: string }).message ?? '') } : {}),
    }));
  }

  /** Latest trade price, for the notional check on market orders (IEX: available to every Alpaca plan). */
  async latestPrice(symbol: string): Promise<number | undefined> {
    try {
      const r = await this.call<{ trade?: { p?: number } }>('GET', `/v2/stocks/${encodeURIComponent(symbol)}/trades/latest?feed=iex`, undefined, dataUrl(this.env));
      return r.trade?.p;
    } catch {
      return undefined;
    }
  }
}

// ---------------------------------------------------------------- trade_updates stream

export interface TradeUpdate {
  event: string;
  order: Json;
  price?: number;
  qty?: number;
  positionQty?: number;
  /** The simulator only (0.17.0): the replay's clock when it happened, so a practice trade can be placed on its day's candles. */
  sessionTime?: string;
  timestamp: string;
}

/** The account's order events. Reconnects with backoff; Alpaca sends these frames as binary. */
export class TradeUpdatesStream {
  private ws: WebSocket | undefined;
  private timer: NodeJS.Timeout | undefined;
  private backoff = 1000;
  private stopped = false;

  constructor(
    private readonly url: string,
    private readonly keys: BrokerKeys,
    private readonly onUpdate: (u: TradeUpdate) => void,
    private readonly onState: (state: 'connecting' | 'live' | 'error', message?: string) => void,
    private readonly log: (event: string, fields?: Record<string, unknown>) => void,
  ) {}

  start(): void {
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
    try {
      this.ws?.close();
    } catch {
      /* closing */
    }
    this.ws = undefined;
  }

  private connect(): void {
    if (this.stopped) return;
    this.onState('connecting');
    const ws = new WebSocket(this.url);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    let ended = false;
    const end = (why: string) => {
      if (ended) return;
      ended = true;
      if (this.ws === ws) this.ws = undefined;
      if (this.stopped) return;
      this.log('trade_stream_closed', { why, retryMs: this.backoff });
      this.timer = setTimeout(() => this.connect(), this.backoff);
      this.backoff = Math.min(this.backoff * 2, 30_000);
    };
    ws.onerror = () => end('error');
    ws.onclose = (e) => end(`close ${e.code}`);
    ws.onopen = () => ws.send(JSON.stringify({ action: 'auth', key: this.keys.keyId, secret: this.keys.secret }));
    ws.onmessage = (e) => {
      let m: { stream?: string; data?: Json };
      try {
        m = JSON.parse(typeof e.data === 'string' ? e.data : Buffer.from(e.data as ArrayBuffer).toString('utf8'));
      } catch {
        return;
      }
      const d = m.data ?? {};
      if (m.stream === 'authorization') {
        if (d.status === 'authorized') ws.send(JSON.stringify({ action: 'listen', data: { streams: ['trade_updates'] } }));
        else {
          this.onState('error', 'Alpaca rejected the trading key for this profile. Re-import it: pnpm secrets import <.env> --broker <profile id>');
          this.backoff = 60_000;
          ws.close();
        }
      } else if (m.stream === 'listening') {
        this.backoff = 1000;
        this.onState('live');
      } else if (m.stream === 'trade_updates') {
        this.onUpdate({
          event: String(d.event),
          order: (d.order ?? {}) as Json,
          ...(d.price != null ? { price: Number(d.price) } : {}),
          ...(d.qty != null ? { qty: Number(d.qty) } : {}),
          ...(d.position_qty != null ? { positionQty: Number(d.position_qty) } : {}),
          ...(typeof d.session_time === 'string' ? { sessionTime: d.session_time } : typeof (d.order as Json | undefined)?.session_time === 'string' ? { sessionTime: String((d.order as Json).session_time) } : {}),
          timestamp: String(d.timestamp ?? new Date().toISOString()),
        });
      }
    };
  }
}
