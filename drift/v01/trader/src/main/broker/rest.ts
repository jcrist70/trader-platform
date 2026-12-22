import type { AppConfig } from '../config';
import type { Account, ChartBar } from '../../shared/types';
import {
  dualVolFromAggressor,
  dualVolFromLeeReady,
  dualVolFromTrades,
  type BarTrade,
  type DualVolBar,
  type DualVolPack,
} from '../../shared/dualVolume';
import { parseFeedAggressor, type NbboQuote } from '../../shared/tradeSign';
import { etDayStartMs } from '../store/etDay';

export interface AlpacaOrder {
  id: string;
  client_order_id?: string;
  symbol: string;
  side: 'buy' | 'sell';
  qty: string;
  type: string;
  limit_price: string | null;
  status: string;
  filled_avg_price: string | null;
  filled_qty: string;
  /** Present on nested bracket/OTO responses (child stop / take-profit legs). */
  legs?: AlpacaOrder[];
  order_class?: string;
  stop_price?: string | null;
}

export interface SubmitProtectiveEntryParams {
  symbol: string;
  qty: number;
  side: 'buy' | 'sell';
  limitPrice: number;
  clientOrderId: string;
  /** Alpaca: both legs → bracket; one leg → oto. */
  orderClass: 'bracket' | 'oto';
  /** Absolute stop trigger; omit when SL disabled (oto TP-only). */
  stopPrice?: number;
  /** Absolute take-profit limit; omit when TP disabled (oto SL-only). */
  takeProfitLimit?: number;
}

/** Standalone stop or limit exit on an already-open row — not submitOrder. */
export interface SubmitProtectiveExitParams {
  symbol: string;
  qty: number;
  /** Exit side: sell for a long, buy for a short. */
  side: 'buy' | 'sell';
  clientOrderId: string;
  kind: 'stop' | 'takeProfit';
  price: number;
}

/** Post-fill OCO — stop + take-profit share one qty reservation at Alpaca. */
export interface SubmitProtectiveOcoExitParams {
  symbol: string;
  qty: number;
  side: 'buy' | 'sell';
  clientOrderId: string;
  stopPrice: number;
  takeProfitLimit: number;
}

export interface SubmitOrderParams {
  symbol: string;
  qty: number;
  side: 'buy' | 'sell';
  limitPrice: number;
  /**
   * Entry fill policy:
   * - true  → `day` (partial fills OK; rest until fill/Tol)
   * - false → `fok` (entire qty only, or cancel — no partial position)
   */
  allowPartialFill: boolean;
  /**
   * Idempotency key generated per click. If the submit response is lost, the
   * engine queries /v2/orders:by_client_order_id and adopts the live order
   * instead of reporting a failure while an untracked order works the market.
   */
  clientOrderId: string;
}

export interface SubmitMarketOrderParams {
  symbol: string;
  qty: number;
  side: 'buy' | 'sell';
  /** Idempotency key — see SubmitOrderParams.clientOrderId. */
  clientOrderId: string;
}

export interface AlpacaPosition {
  symbol: string;
  /** Absolute share quantity. */
  qty: number;
  side: 'long' | 'short';
  avgEntryPrice: number;
  /** Alpaca `current_price` (last trade) — source of truth for open mark. */
  currentPrice: number | null;
  /** Alpaca `unrealized_pl` dollars — source of truth when present. */
  unrealizedPl: number | null;
}

export interface AlpacaFillActivity {
  id: string;
  symbol: string;
  /** Normalized direction. Alpaca's raw `sell_short` maps to `sell`. */
  side: 'buy' | 'sell';
  /**
   * Raw Alpaca side (`buy` | `sell` | `sell_short`). Kept because a
   * `sell_short` is a short ENTRY, not a long exit — exit pricing must not
   * consume it, even though FIFO needs it counted as a sell.
   */
  rawSide: string;
  qty: number;
  price: number;
  orderId: string;
  transactionTimeMs: number;
}

export interface FillActivityPage {
  fills: AlpacaFillActivity[];
  /**
   * True when the page cap stopped the walk while the server still had more.
   * Callers must treat this as "history before `oldestFillMs` is unknown", not
   * as "there is no earlier history".
   */
  truncated: boolean;
  oldestFillMs: number | null;
  pagesFetched: number;
  rawSeen: number;
}

export type CancelOrderResult =
  | { status: 'canceled' }
  | { status: 'already_terminal'; body: string }
  | { status: 'rate_limited'; body: string; retryAfterMs: number }
  | { status: 'timeout'; retryAfterMs: number }
  | { status: 'failed'; statusCode: number; body: string };

/** Order-path REST calls — tight timeout so cancel latch cannot stick forever. */
const FETCH_TIMEOUT_ORDER_MS = 3_000;
/** Account, positions, fill history — slightly more headroom. */
const FETCH_TIMEOUT_DEFAULT_MS = 5_000;
/** SIP trade pages can be large; do not use the 5s quote timeout. */
const FETCH_TIMEOUT_TRADES_MS = 25_000;

function isFetchTimeout(err: unknown): boolean {
  return err instanceof Error && err.name === 'TimeoutError';
}

/** T9: Alpaca sub-penny rule — 4dp below $1, 2dp at or above. */
export function formatLimitPrice(price: number): string {
  return price >= 1 ? price.toFixed(2) : price.toFixed(4);
}

const DEFAULT_CANCEL_BACKOFF_MS = 2_000;

/** Alpaca timestamps sometimes use non-standard fractional seconds. */
export function parseAlpacaTimeMs(raw: string): number {
  const normalized = raw.replace('Z', '+00:00').replace(
    /\.(\d+)([+-]\d{2}:\d{2})$/,
    (_m, frac: string, zone: string) => `.${frac.padEnd(3, '0').slice(0, 3)}${zone}`,
  );
  const ms = Date.parse(normalized);
  if (Number.isFinite(ms)) return ms;
  const fallback = Date.parse(raw);
  return fallback;
}

function parseRetryAfterMs(res: Response, body: string): number {
  const header = res.headers.get('retry-after');
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.min(Math.round(seconds * 1000), 30_000);
    }
  }
  const match = body.match(/retry.*?(\d+)\s*(?:ms|millisecond)?/i);
  if (match) {
    const n = Number(match[1]);
    if (Number.isFinite(n) && n > 0) {
      return n < 1000 ? Math.min(n * 1000, 30_000) : Math.min(n, 30_000);
    }
  }
  return DEFAULT_CANCEL_BACKOFF_MS;
}

/**
 * Alpaca FILL activities report THREE sides for equities: `buy`, `sell`, and
 * `sell_short` (a short entry). Verified against the live paper account:
 * 260 of 1000 activities were `sell_short`.
 *
 * Dropping `sell_short` silently deletes every short ENTRY from the fill
 * history, so FIFO never opens the short lot and the later covering buys look
 * like brand-new long lots. Measured effect on 2026-08-06: today-only FIFO came
 * out at -321.28 with 44 phantom open lots, while the true value (all sides) was
 * -107.25 — exactly Alpaca's day P/L. That mismatch is what makes
 * `ledgerSync` refuse the closed-row rebuild.
 *
 * Returns null for a side we do not understand, so the caller can skip it
 * loudly rather than mis-signing a real execution.
 */
export function normalizeFillSide(raw: string): 'buy' | 'sell' | null {
  const side = raw.trim().toLowerCase();
  // sell, sell_short
  if (side === 'sell' || side.startsWith('sell')) return 'sell';
  // buy, buy_to_cover
  if (side === 'buy' || side.startsWith('buy')) return 'buy';
  return null;
}

function isAlreadyTerminalCancel(statusCode: number, body: string): boolean {
  if (statusCode !== 422) return false;
  return /already in|filled|canceled|cancelled|expired|done_for_day/i.test(body);
}

/**
 * Turn an Alpaca error response into a sentence the operator can act on.
 *
 * Alpaca rejects with a JSON body, e.g.
 *   {"code":40310000,"message":"insufficient qty available for order (requested: 1000, available: 595)"}
 * and that `message` is the only thing that explains a refused click. Surfacing
 * the raw blob (or worse, discarding it) is how ~20 consecutive rejections on
 * 2026-09-02 produced no readable reason anywhere: the broker had said exactly
 * what was wrong every single time.
 *
 * Falls back to the raw text for any shape we do not recognize — an unexpected
 * body is still evidence and must never be swallowed.
 */
export function describeBrokerError(status: number, body: string): string {
  const raw = body.trim();
  try {
    const parsed = JSON.parse(raw) as { message?: unknown; code?: unknown };
    if (typeof parsed.message === 'string' && parsed.message.trim()) {
      const code = parsed.code != null ? ` [code ${String(parsed.code)}]` : '';
      return `${parsed.message.trim()}${code} (HTTP ${status})`;
    }
  } catch {
    // Not JSON. Fall through and report the body verbatim.
  }
  return `HTTP ${status}: ${raw || '(empty body)'}`;
}

export class AlpacaRest {
  constructor(private readonly config: AppConfig) {}

  private tradeCache: {
    symbol: string;
    dayStartMs: number;
    trades: BarTrade[];
  } | null = null;

  private quoteCache: {
    symbol: string;
    dayStartMs: number;
    quotes: NbboQuote[];
    truncated: boolean;
  } | null = null;

  private fetchBroker(
    url: string,
    init: RequestInit = {},
    timeoutMs = FETCH_TIMEOUT_DEFAULT_MS,
  ): Promise<Response> {
    return fetch(url, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
    });
  }

  async getAccount(): Promise<Account> {
    const res = await this.fetchBroker(`${this.config.baseUrl}/v2/account`, {
      headers: this.headers(),
    });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Account request failed (${res.status}): ${body}`);
    }
    const data = (await res.json()) as {
      buying_power: string;
      cash: string;
      equity: string;
      last_equity: string;
      account_number: string;
    };
    return {
      buyingPower: Number(data.buying_power),
      cash: Number(data.cash),
      equity: Number(data.equity),
      lastEquity: Number(data.last_equity),
      accountNumber: data.account_number,
      friendlyName: this.config.accountName,
      isPaper: this.config.isPaper,
    };
  }

  async submitOrder(params: SubmitOrderParams): Promise<AlpacaOrder> {
    // Full only = FOK: Alpaca executes only if the entire qty can fill; else cancel.
    // Allow = day: may partial-fill and rest until fill or Tol cancel.
    // (Alpaca docs: fok = entire quantity or canceled; day may partially_filled.)
    const timeInForce = params.allowPartialFill ? 'day' : 'fok';
    const body = {
      symbol: params.symbol.toUpperCase(),
      qty: String(params.qty),
      side: params.side,
      type: 'limit',
      time_in_force: timeInForce,
      limit_price: formatLimitPrice(params.limitPrice),
      extended_hours: false,
      client_order_id: params.clientOrderId,
    };
    console.log('[rest] submitOrder', {
      symbol: body.symbol,
      qty: body.qty,
      side: body.side,
      timeInForce,
      limitPrice: body.limit_price,
      allowPartialFill: params.allowPartialFill,
      fillPolicy: params.allowPartialFill ? 'partial_ok_day' : 'full_only_fok',
      clientOrderId: params.clientOrderId,
    });
    const res = await this.fetchBroker(
      `${this.config.baseUrl}/v2/orders`,
      {
        method: 'POST',
        headers: {
          ...this.headers(),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      },
      FETCH_TIMEOUT_ORDER_MS,
    );
    if (!res.ok) {
      const text = await res.text();
      const reason = describeBrokerError(res.status, text);
      // Logged HERE, at the only point where status and body both exist. The
      // caller re-throws through a recovery path, and until 2026-09-02 nothing
      // on that path printed the reason.
      console.error('[rest] submitOrder REJECTED by broker', {
        symbol: body.symbol,
        qty: body.qty,
        side: body.side,
        timeInForce,
        limitPrice: body.limit_price,
        clientOrderId: params.clientOrderId,
        status: res.status,
        reason,
        rawBody: text,
      });
      throw new Error(`Order submit failed — ${reason}`);
    }
    const order = (await res.json()) as AlpacaOrder;
    console.log('[rest] submitOrder accepted', {
      orderId: order.id,
      status: order.status,
      symbol: order.symbol,
      side: order.side,
      limit: order.limit_price,
      qty: order.qty,
      filledQty: order.filled_qty,
      filledAvgPrice: order.filled_avg_price,
      timeInForce: timeInForce,
    });
    return order;
  }

  /**
   * Parallel protective entry submit — DOES NOT alter submitOrder.
   * Uses Alpaca order_class bracket (both legs) or oto (one leg).
   * TIF is always `day` (Alpaca forbids fok for advanced order classes).
   */
  async submitProtectiveEntryOrder(
    params: SubmitProtectiveEntryParams,
  ): Promise<AlpacaOrder> {
    const body: Record<string, unknown> = {
      symbol: params.symbol.toUpperCase(),
      qty: String(params.qty),
      side: params.side,
      type: 'limit',
      time_in_force: 'day',
      limit_price: formatLimitPrice(params.limitPrice),
      extended_hours: false,
      client_order_id: params.clientOrderId,
      order_class: params.orderClass,
    };
    if (params.takeProfitLimit != null) {
      body.take_profit = { limit_price: formatLimitPrice(params.takeProfitLimit) };
    }
    if (params.stopPrice != null) {
      body.stop_loss = { stop_price: formatLimitPrice(params.stopPrice) };
    }
    console.log('[rest] submitProtectiveEntryOrder', {
      symbol: body.symbol,
      qty: body.qty,
      side: body.side,
      orderClass: params.orderClass,
      limitPrice: body.limit_price,
      stopPrice: params.stopPrice ?? null,
      takeProfitLimit: params.takeProfitLimit ?? null,
      timeInForce: 'day',
      clientOrderId: params.clientOrderId,
      note: 'parallel path — plain submitOrder untouched',
    });
    const res = await this.fetchBroker(
      `${this.config.baseUrl}/v2/orders`,
      {
        method: 'POST',
        headers: {
          ...this.headers(),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      },
      FETCH_TIMEOUT_ORDER_MS,
    );
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Protective order submit failed (${res.status}): ${text}`);
    }
    const order = (await res.json()) as AlpacaOrder;
    console.log('[rest] submitProtectiveEntryOrder accepted', {
      orderId: order.id,
      status: order.status,
      orderClass: order.order_class ?? params.orderClass,
      symbol: order.symbol,
      side: order.side,
      limit: order.limit_price,
      qty: order.qty,
      filledQty: order.filled_qty,
      filledAvgPrice: order.filled_avg_price,
      legCount: Array.isArray(order.legs) ? order.legs.length : 0,
      legIds: Array.isArray(order.legs) ? order.legs.map((l) => l.id) : [],
    });
    return order;
  }

  /**
   * Parallel post-fill exit — DOES NOT alter submitOrder or submitMarketOrder.
   * Stop = Alpaca `stop`; take-profit = `limit`. TIF day.
   */
  async submitProtectiveExitOrder(
    params: SubmitProtectiveExitParams,
  ): Promise<AlpacaOrder> {
    const price = formatLimitPrice(params.price);
    const body: Record<string, unknown> = {
      symbol: params.symbol.toUpperCase(),
      qty: String(params.qty),
      side: params.side,
      time_in_force: 'day',
      extended_hours: false,
      client_order_id: params.clientOrderId,
    };
    if (params.kind === 'stop') {
      body.type = 'stop';
      body.stop_price = price;
    } else {
      body.type = 'limit';
      body.limit_price = price;
    }
    console.log('[rest] submitProtectiveExitOrder', {
      symbol: body.symbol,
      qty: body.qty,
      side: body.side,
      kind: params.kind,
      price,
      timeInForce: 'day',
      clientOrderId: params.clientOrderId,
      note: 'parallel path — plain submitOrder / submitMarketOrder untouched',
    });
    const res = await this.fetchBroker(
      `${this.config.baseUrl}/v2/orders`,
      {
        method: 'POST',
        headers: {
          ...this.headers(),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      },
      FETCH_TIMEOUT_ORDER_MS,
    );
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Protective exit submit failed (${res.status}): ${text}`);
    }
    const order = (await res.json()) as AlpacaOrder;
    console.log('[rest] submitProtectiveExitOrder accepted', {
      orderId: order.id,
      status: order.status,
      type: order.type,
      symbol: order.symbol,
      side: order.side,
      stop: order.stop_price ?? null,
      limit: order.limit_price,
      qty: order.qty,
      filledQty: order.filled_qty,
      filledAvgPrice: order.filled_avg_price,
    });
    return order;
  }

  /** Nested=true so bracket/OTO child legs are included. */
  async getOrderNested(orderId: string): Promise<AlpacaOrder> {
    const res = await this.fetchBroker(
      `${this.config.baseUrl}/v2/orders/${orderId}?nested=true`,
      { headers: this.headers() },
      FETCH_TIMEOUT_ORDER_MS,
    );
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Get nested order failed (${res.status}): ${text}`);
    }
    const order = (await res.json()) as AlpacaOrder;
    console.log('[rest] getOrderNested', {
      orderId: order.id,
      status: order.status,
      orderClass: order.order_class ?? null,
      legCount: Array.isArray(order.legs) ? order.legs.length : 0,
      legIds: Array.isArray(order.legs) ? order.legs.map((l) => l.id) : [],
    });
    return order;
  }

  /**
   * Post-fill OCO exit — Alpaca reserves qty once for stop + take-profit together.
   * Parent is the take-profit limit; stop is the child leg when nested=true.
   */
  async submitProtectiveOcoExitOrder(
    params: SubmitProtectiveOcoExitParams,
  ): Promise<AlpacaOrder> {
    const stopPrice = formatLimitPrice(params.stopPrice);
    const takeProfitLimit = formatLimitPrice(params.takeProfitLimit);
    const body: Record<string, unknown> = {
      symbol: params.symbol.toUpperCase(),
      qty: String(params.qty),
      side: params.side,
      type: 'limit',
      time_in_force: 'day',
      extended_hours: false,
      client_order_id: params.clientOrderId,
      order_class: 'oco',
      take_profit: { limit_price: takeProfitLimit },
      stop_loss: { stop_price: stopPrice },
    };
    console.log('[rest] submitProtectiveOcoExitOrder', {
      symbol: body.symbol,
      qty: body.qty,
      side: body.side,
      stopPrice,
      takeProfitLimit,
      timeInForce: 'day',
      clientOrderId: params.clientOrderId,
      note: 'parallel path — OCO post-fill exit',
    });
    const res = await this.fetchBroker(
      `${this.config.baseUrl}/v2/orders`,
      {
        method: 'POST',
        headers: {
          ...this.headers(),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      },
      FETCH_TIMEOUT_ORDER_MS,
    );
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Protective OCO exit submit failed (${res.status}): ${text}`);
    }
    const order = (await res.json()) as AlpacaOrder;
    console.log('[rest] submitProtectiveOcoExitOrder accepted', {
      orderId: order.id,
      status: order.status,
      orderClass: order.order_class ?? 'oco',
      symbol: order.symbol,
      side: order.side,
      qty: order.qty,
      legCount: Array.isArray(order.legs) ? order.legs.length : 0,
    });
    return order;
  }

  /** Open/working orders for a symbol — used to release qty held by orphan exits. */
  async listOpenOrders(symbol: string): Promise<AlpacaOrder[]> {
    const sym = symbol.toUpperCase();
    const url = `${this.config.baseUrl}/v2/orders?status=open&symbols=${encodeURIComponent(sym)}&limit=500&direction=desc`;
    const res = await this.fetchBroker(url, { headers: this.headers() }, FETCH_TIMEOUT_ORDER_MS);
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`List open orders failed (${res.status}): ${text}`);
    }
    const orders = (await res.json()) as AlpacaOrder[];
    console.log('[rest] listOpenOrders', {
      symbol: sym,
      count: orders.length,
      orderIds: orders.map((o) => o.id),
    });
    return orders;
  }

  async submitMarketOrder(params: SubmitMarketOrderParams): Promise<AlpacaOrder> {
    const body = {
      symbol: params.symbol.toUpperCase(),
      qty: String(params.qty),
      side: params.side,
      type: 'market',
      time_in_force: 'day',
      extended_hours: false,
      client_order_id: params.clientOrderId,
    };
    console.log('[rest] submitMarketOrder', {
      symbol: body.symbol,
      qty: body.qty,
      side: body.side,
      clientOrderId: params.clientOrderId,
    });
    const res = await this.fetchBroker(
      `${this.config.baseUrl}/v2/orders`,
      {
        method: 'POST',
        headers: {
          ...this.headers(),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      },
      FETCH_TIMEOUT_ORDER_MS,
    );
    if (!res.ok) {
      const text = await res.text();
      const reason = describeBrokerError(res.status, text);
      console.error('[rest] submitMarketOrder REJECTED by broker', {
        symbol: body.symbol,
        qty: body.qty,
        side: body.side,
        clientOrderId: params.clientOrderId,
        status: res.status,
        reason,
        rawBody: text,
      });
      throw new Error(`Market order submit failed — ${reason}`);
    }
    return (await res.json()) as AlpacaOrder;
  }

  async cancelOrder(orderId: string): Promise<CancelOrderResult> {
    let res: Response;
    try {
      res = await this.fetchBroker(
        `${this.config.baseUrl}/v2/orders/${orderId}`,
        {
          method: 'DELETE',
          headers: this.headers(),
        },
        FETCH_TIMEOUT_ORDER_MS,
      );
    } catch (err) {
      if (isFetchTimeout(err)) {
        console.warn('[rest] cancelOrder timed out', { orderId });
        return { status: 'timeout', retryAfterMs: DEFAULT_CANCEL_BACKOFF_MS };
      }
      throw err;
    }
    if (res.ok || res.status === 204) {
      return { status: 'canceled' };
    }
    const body = await res.text();
    if (isAlreadyTerminalCancel(res.status, body)) {
      console.log('[rest] cancelOrder already terminal', { orderId, body });
      return { status: 'already_terminal', body };
    }
    if (res.status === 429) {
      const retryAfterMs = parseRetryAfterMs(res, body);
      console.warn('[rest] cancelOrder rate limited', { orderId, retryAfterMs, body });
      return { status: 'rate_limited', body, retryAfterMs };
    }
    console.error('[rest] cancelOrder failed', { orderId, statusCode: res.status, body });
    return { status: 'failed', statusCode: res.status, body };
  }

  /**
   * Lookup by the client-assigned idempotency key. Returns null when the
   * broker has no such order (404) — i.e. the failed submit truly never landed.
   */
  async getOrderByClientOrderId(clientOrderId: string): Promise<AlpacaOrder | null> {
    const url = `${this.config.baseUrl}/v2/orders:by_client_order_id?client_order_id=${encodeURIComponent(clientOrderId)}`;
    const res = await this.fetchBroker(url, { headers: this.headers() }, FETCH_TIMEOUT_ORDER_MS);
    if (res.status === 404) {
      console.log('[rest] getOrderByClientOrderId — no order at broker', { clientOrderId });
      return null;
    }
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Get order by client_order_id failed (${res.status}): ${text}`);
    }
    const order = (await res.json()) as AlpacaOrder;
    console.log('[rest] getOrderByClientOrderId — order exists', {
      clientOrderId,
      orderId: order.id,
      status: order.status,
      filledQty: order.filled_qty,
      filledAvgPrice: order.filled_avg_price,
    });
    return order;
  }

  async getOrder(orderId: string): Promise<AlpacaOrder> {
    const res = await this.fetchBroker(
      `${this.config.baseUrl}/v2/orders/${orderId}`,
      { headers: this.headers() },
      FETCH_TIMEOUT_ORDER_MS,
    );
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Get order failed (${res.status}): ${text}`);
    }
    return (await res.json()) as AlpacaOrder;
  }

  async getPositions(): Promise<AlpacaPosition[]> {
    const res = await this.fetchBroker(`${this.config.baseUrl}/v2/positions`, {
      headers: this.headers(),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Positions request failed (${res.status}): ${text}`);
    }
    const data = (await res.json()) as Array<{
      symbol: string;
      qty: string;
      side: string;
      avg_entry_price: string;
      current_price?: string | null;
      unrealized_pl?: string | null;
    }>;
    const positions = data.map((p) => {
      const side = p.side === 'short' ? 'short' : 'long';
      const qty = Math.abs(Number(p.qty));
      const avgEntryPrice = Number(p.avg_entry_price);
      if (!(qty > 0) || !Number.isFinite(avgEntryPrice)) {
        throw new Error(
          `Invalid position payload for ${p.symbol}: qty=${p.qty} avg=${p.avg_entry_price}`,
        );
      }
      const currentPriceRaw =
        p.current_price != null && p.current_price !== ''
          ? Number(p.current_price)
          : null;
      const unrealizedPlRaw =
        p.unrealized_pl != null && p.unrealized_pl !== ''
          ? Number(p.unrealized_pl)
          : null;
      return {
        symbol: p.symbol.toUpperCase(),
        qty,
        side: side as 'long' | 'short',
        avgEntryPrice,
        currentPrice:
          currentPriceRaw != null && Number.isFinite(currentPriceRaw)
            ? currentPriceRaw
            : null,
        unrealizedPl:
          unrealizedPlRaw != null && Number.isFinite(unrealizedPlRaw)
            ? unrealizedPlRaw
            : null,
      };
    });
    console.log('[rest] getPositions', {
      count: positions.length,
      symbols: positions.map(
        (p) =>
          `${p.side}:${p.qty} ${p.symbol} mark=${p.currentPrice} upl=${p.unrealizedPl}`,
      ),
    });
    return positions;
  }

  /**
   * FILL activities, newest first. Used to rebuild today's realized P/L and to
   * price exits the operator took outside TRADER. No fabricated prices.
   *
   * Prefer `afterMs` over a page count. A fixed cap answers "the most recent N
   * fills", which is not a question the ledger ever asks — it needs "every fill
   * since <instant>", and a cap silently truncates that. With `afterMs` the
   * server bounds the result set, so a normal sync fetches FEWER pages than the
   * old blind cap did, and `truncated` reports honestly when the bound was still
   * not enough rather than leaving the gap implicit.
   */
  async getFillActivities(opts?: {
    pageSize?: number;
    maxPages?: number;
    /** Only activities created at or after this instant. */
    afterMs?: number;
  }): Promise<FillActivityPage> {
    const pageSize = opts?.pageSize ?? 100;
    const maxPages = opts?.maxPages ?? 5;
    const afterMs = opts?.afterMs;
    const fills: AlpacaFillActivity[] = [];
    let pageToken: string | undefined;
    // Diagnostics: silent drops here corrupt day P/L, so every drop is counted.
    let pagesFetched = 0;
    let rawSeen = 0;
    let skippedIncomplete = 0;
    let skippedUnknownSide = 0;
    let skippedUnparseable = 0;
    let lastPageWasFull = false;
    const sideCounts: Record<string, number> = {};

    for (let page = 0; page < maxPages; page++) {
      const params = new URLSearchParams({
        page_size: String(pageSize),
        direction: 'desc',
      });
      // `after` is exclusive at the server, so step back a second to guarantee a
      // fill landing exactly on the boundary instant is still returned.
      if (afterMs != null && Number.isFinite(afterMs)) {
        params.set('after', new Date(afterMs - 1000).toISOString());
      }
      if (pageToken) params.set('page_token', pageToken);

      const url = `${this.config.baseUrl}/v2/account/activities/FILL?${params}`;
      const res = await this.fetchBroker(url, { headers: this.headers() });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(`Fill activities request failed (${res.status}): ${text}`);
      }

      const batch = (await res.json()) as Array<{
        id: string;
        activity_type?: string;
        symbol?: string;
        side?: string;
        qty?: string;
        price?: string;
        order_id?: string;
        transaction_time?: string;
      }>;

      if (!Array.isArray(batch) || batch.length === 0) {
        lastPageWasFull = false;
        break;
      }
      pagesFetched += 1;
      rawSeen += batch.length;
      lastPageWasFull = batch.length >= pageSize;

      for (const a of batch) {
        if (a.side) {
          const key = a.side.toLowerCase();
          sideCounts[key] = (sideCounts[key] ?? 0) + 1;
        }
        if (!a.symbol || !a.side || !a.qty || !a.price || !a.order_id || !a.transaction_time) {
          skippedIncomplete += 1;
          console.warn('[rest] getFillActivities skipping incomplete activity', a.id);
          continue;
        }
        // `sell_short` is a real short ENTRY — normalize, never drop (see
        // normalizeFillSide). Dropping it corrupts FIFO day P/L.
        const side = normalizeFillSide(a.side);
        if (!side) {
          skippedUnknownSide += 1;
          console.error('[rest] getFillActivities UNKNOWN side — activity dropped', {
            id: a.id,
            side: a.side,
            symbol: a.symbol,
            qty: a.qty,
          });
          continue;
        }
        const qty = Number(a.qty);
        const price = Number(a.price);
        const transactionTimeMs = parseAlpacaTimeMs(a.transaction_time);
        if (!(qty > 0) || !Number.isFinite(price) || !Number.isFinite(transactionTimeMs)) {
          skippedUnparseable += 1;
          console.warn('[rest] getFillActivities skipping unparseable activity', {
            id: a.id,
            transaction_time: a.transaction_time,
          });
          continue;
        }
        fills.push({
          id: a.id,
          symbol: a.symbol.toUpperCase(),
          side,
          rawSide: a.side.toLowerCase(),
          qty,
          price,
          orderId: a.order_id,
          transactionTimeMs,
        });
      }

      if (batch.length < pageSize) break;
      pageToken = batch[batch.length - 1]?.id;
      if (!pageToken) break;
    }

    // Truncated only if we stopped because of the cap AND the last page was
    // full — a short final page means the server had nothing more to give.
    const truncated = pagesFetched >= maxPages && lastPageWasFull;
    const oldestFillMs = fills.length
      ? Math.min(...fills.map((f) => f.transactionTimeMs))
      : null;
    console.log('[rest] getFillActivities', {
      count: fills.length,
      rawSeen,
      pagesFetched,
      maxPages,
      afterMs: afterMs ?? null,
      afterIso: afterMs != null ? new Date(afterMs).toISOString() : null,
      rawSidesSeen: sideCounts,
      skippedIncomplete,
      skippedUnknownSide,
      skippedUnparseable,
      // History older than the oldest fetched fill is invisible to ledger sync.
      historyTruncatedAtPageCap: truncated,
      oldestFillMs,
      oldestFillIso: oldestFillMs != null ? new Date(oldestFillMs).toISOString() : null,
      coversRequestedWindow: afterMs == null ? null : !truncated,
    });
    if (truncated) {
      console.error(
        '[rest] getFillActivities hit the page cap — older fill history NOT fetched',
        {
          pagesFetched,
          pageSize,
          maxRows: pageSize * maxPages,
          requestedAfterIso: afterMs != null ? new Date(afterMs).toISOString() : null,
          oldestFetchedIso:
            oldestFillMs != null ? new Date(oldestFillMs).toISOString() : null,
          impact: 'ledger sync cannot see fills older than oldestFetchedIso',
        },
      );
    }
    return { fills, truncated, oldestFillMs, pagesFetched, rawSeen };
  }

  /**
   * Latest NBBO quote INCLUDING the exchange timestamp.
   *
   * `tsMs` is not decoration. A fast HTTP response only proves the endpoint is
   * up — during a halt or an upstream feed outage this endpoint keeps returning
   * the last known quote, which can be minutes old. Without the timestamp the
   * caller cannot tell "the market is quoting" from "the market stopped".
   * tsMs is NaN when Alpaca omits or changes the field; callers must treat that
   * as unusable rather than assume it is current.
   */
  async getLatestQuote(
    symbol: string,
  ): Promise<{ bid: number; ask: number; tsMs: number }> {
    const sym = symbol.toUpperCase();
    const url = `${this.config.dataRestUrl}/v2/stocks/${sym}/quotes/latest?feed=${this.config.dataFeed}`;
    const res = await this.fetchBroker(url, { headers: this.headers() }, FETCH_TIMEOUT_ORDER_MS);
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Quote request failed (${res.status}): ${text}`);
    }
    const data = (await res.json()) as {
      quote: { bp: number; ap: number; t?: string };
    };
    // Nanosecond precision (e.g. 2026-08-06T17:02:58.696828528Z); Date.parse
    // truncates to ms. Number() on this string yields NaN — do not use it.
    const tsMs = data.quote.t ? Date.parse(data.quote.t) : Number.NaN;
    if (!Number.isFinite(tsMs)) {
      console.error('[rest] getLatestQuote missing/unparseable quote timestamp', {
        symbol: sym,
        rawT: data.quote.t ?? null,
      });
    }
    return { bid: data.quote.bp, ask: data.quote.ap, tsMs };
  }

  /**
   * Today's Alpaca 1-minute bars for the candle pane. Empty array is a real
   * empty session — never invents candles.
   */
  async getStockBars(symbol: string): Promise<ChartBar[]> {
    const sym = symbol.toUpperCase();
    const startMs = etDayStartMs(Date.now());
    const startIso = new Date(startMs).toISOString();
    const bars: ChartBar[] = [];
    let pageToken: string | null = null;
    let pages = 0;
    const skipped: Array<{ t: string | null; reason: string }> = [];

    do {
      pages += 1;
      const params = new URLSearchParams({
        timeframe: '1Min',
        start: startIso,
        limit: '10000',
        feed: this.config.dataFeed,
        adjustment: 'raw',
      });
      if (pageToken) params.set('page_token', pageToken);
      const url = `${this.config.dataRestUrl}/v2/stocks/${sym}/bars?${params.toString()}`;
      const res = await this.fetchBroker(url, { headers: this.headers() }, FETCH_TIMEOUT_DEFAULT_MS);
      if (!res.ok) {
        const text = await res.text();
        throw new Error(`Bars request failed (${res.status}): ${text}`);
      }
      const data = (await res.json()) as {
        bars?: Array<{ t?: string; o?: number; h?: number; l?: number; c?: number; v?: number }>;
        next_page_token?: string | null;
      };
      for (const b of data.bars ?? []) {
        const tMs = b.t ? Date.parse(b.t) : Number.NaN;
        const open = Number(b.o);
        const high = Number(b.h);
        const low = Number(b.l);
        const close = Number(b.c);
        const vol = Number(b.v);
        if (!Number.isFinite(tMs) || tMs <= 0) {
          skipped.push({ t: b.t ?? null, reason: 'bad_time' });
          continue;
        }
        if (![open, high, low, close].every((n) => Number.isFinite(n) && n > 0)) {
          skipped.push({ t: b.t ?? null, reason: 'bad_ohlc' });
          continue;
        }
        bars.push({
          time: Math.floor(tMs / 1000),
          open,
          high,
          low,
          close,
          volume: Number.isFinite(vol) && vol >= 0 ? vol : 0,
        });
      }
      pageToken = data.next_page_token ?? null;
    } while (pageToken && pages < 5);

    console.log('[rest] getStockBars', {
      symbol: sym,
      feed: this.config.dataFeed,
      startIso,
      pages,
      count: bars.length,
      skipped: skipped.length,
      skippedSample: skipped.slice(0, 5),
      firstTime: bars[0]?.time ?? null,
      lastTime: bars[bars.length - 1]?.time ?? null,
      lastClose: bars[bars.length - 1]?.close ?? null,
      firstVolume: bars[0]?.volume ?? null,
      lastVolume: bars[bars.length - 1]?.volume ?? null,
      volumeSum: bars.reduce((s, b) => s + (b.volume ?? 0), 0),
    });
    return bars;
  }

  /**
   * Today's SIP prints, incrementally cached. Empty array is a real empty tape —
   * never fabricates trades.
   */
  async getStockTrades(symbol: string): Promise<BarTrade[]> {
    const sym = symbol.toUpperCase();
    const dayStartMs = etDayStartMs(Date.now());
    const cached =
      this.tradeCache &&
      this.tradeCache.symbol === sym &&
      this.tradeCache.dayStartMs === dayStartMs
        ? this.tradeCache
        : null;
    const startMs = cached?.trades.length
      ? cached.trades[cached.trades.length - 1]!.tMs + 1
      : dayStartMs;
    const fetched = await this.fetchTradesRange(sym, startMs, Date.now());
    if (!cached) {
      this.tradeCache = { symbol: sym, dayStartMs, trades: fetched };
    } else if (fetched.length) {
      cached.trades.push(...fetched);
    }
    console.log('[rest] getStockTrades', {
      symbol: sym,
      feed: this.config.dataFeed,
      incremental: Boolean(cached),
      fetched: fetched.length,
      total: this.tradeCache?.trades.length ?? 0,
      startMs,
      firstT: this.tradeCache?.trades[0]?.tMs ?? null,
      lastT: this.tradeCache?.trades[this.tradeCache.trades.length - 1]?.tMs ?? null,
    });
    return this.tradeCache?.trades ?? [];
  }

  async getDualVolume(symbol: string): Promise<DualVolBar[]> {
    const [bars, trades] = await Promise.all([
      this.getStockBars(symbol),
      this.getStockTrades(symbol),
    ]);
    const dual = dualVolFromTrades(bars, trades);
    const last = dual[dual.length - 1] ?? null;
    console.log('[rest] getDualVolume', {
      symbol: symbol.toUpperCase(),
      bars: bars.length,
      trades: trades.length,
      dualBars: dual.length,
      lastBuy: last?.buyVol ?? null,
      lastSell: last?.sellVol ?? null,
      lastDelta: last?.delta ?? null,
      lastTrades: last?.tradeCount ?? null,
      sideMethod: 'tick-rule',
    });
    return dual;
  }

  /**
   * Tick-rule + Lee–Ready + aggressor DualVol from the same SIP tape/quotes.
   * Aggressor bars are empty when the feed sent no taker side (US SIP stocks).
   */
  async getDualVolumePack(symbol: string): Promise<DualVolPack> {
    const [bars, trades] = await Promise.all([
      this.getStockBars(symbol),
      this.getStockTrades(symbol),
    ]);
    let quotePage: { quotes: NbboQuote[]; truncated: boolean } = {
      quotes: [],
      truncated: false,
    };
    try {
      quotePage = await this.getStockQuotes(symbol);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error('[rest] getStockQuotes failed — Lee–Ready pane empty, tick-rule still from trades', {
        symbol: symbol.toUpperCase(),
        message,
      });
    }
    const tick = dualVolFromTrades(bars, trades);
    const lr = dualVolFromLeeReady(bars, trades, quotePage.quotes);
    const agg = dualVolFromAggressor(bars, trades);
    const pack: DualVolPack = {
      tick,
      leeReady: lr.bars,
      aggressor: agg.bars,
      trades: trades.length,
      quotes: quotePage.quotes.length,
      lrClassified: lr.classified,
      lrUnclassified: lr.unclassified,
      aggressorSided: agg.sided,
      aggressorUnsigned: agg.unsigned,
      quotesTruncated: quotePage.truncated,
    };
    console.log('[rest] getDualVolumePack', {
      symbol: symbol.toUpperCase(),
      bars: bars.length,
      trades: pack.trades,
      quotes: pack.quotes,
      quotesTruncated: pack.quotesTruncated,
      tickBars: tick.length,
      lrBars: lr.bars.length,
      lrClassified: lr.classified,
      lrUnclassified: lr.unclassified,
      aggressorBars: agg.bars.length,
      aggressorSided: agg.sided,
      aggressorUnsigned: agg.unsigned,
      note:
        agg.sided === 0
          ? 'SIP stock trades have no aggressor/taker field — aggressor pane stays empty'
          : 'feed sent taker side on some prints',
    });
    return pack;
  }

  /**
   * Today's SIP NBBO quotes, incrementally cached. Empty array is a real empty
   * book — never fabricates bid/ask. Truncation is reported, not smoothed over.
   */
  async getStockQuotes(symbol: string): Promise<{ quotes: NbboQuote[]; truncated: boolean }> {
    const sym = symbol.toUpperCase();
    const dayStartMs = etDayStartMs(Date.now());
    const cached =
      this.quoteCache &&
      this.quoteCache.symbol === sym &&
      this.quoteCache.dayStartMs === dayStartMs
        ? this.quoteCache
        : null;
    const startMs = cached?.quotes.length
      ? cached.quotes[cached.quotes.length - 1]!.tMs + 1
      : dayStartMs;
    const fetched = await this.fetchQuotesRange(sym, startMs, Date.now());
    if (!cached) {
      this.quoteCache = {
        symbol: sym,
        dayStartMs,
        quotes: fetched.quotes,
        truncated: fetched.truncated,
      };
    } else if (fetched.quotes.length) {
      cached.quotes.push(...fetched.quotes);
      cached.truncated = cached.truncated || fetched.truncated;
    } else {
      cached.truncated = cached.truncated || fetched.truncated;
    }
    console.log('[rest] getStockQuotes', {
      symbol: sym,
      feed: this.config.dataFeed,
      incremental: Boolean(cached),
      fetched: fetched.quotes.length,
      total: this.quoteCache?.quotes.length ?? 0,
      truncated: this.quoteCache?.truncated ?? false,
      startMs,
      firstT: this.quoteCache?.quotes[0]?.tMs ?? null,
      lastT: this.quoteCache?.quotes[this.quoteCache.quotes.length - 1]?.tMs ?? null,
    });
    return {
      quotes: this.quoteCache?.quotes ?? [],
      truncated: this.quoteCache?.truncated ?? false,
    };
  }

  private async fetchTradesRange(
    symbol: string,
    startMs: number,
    endMs: number,
  ): Promise<BarTrade[]> {
    const startIso = new Date(startMs).toISOString();
    const endIso = new Date(endMs).toISOString();
    const all: BarTrade[] = [];
    let pageToken: string | null = null;
    let pages = 0;
    let skipped = 0;

    do {
      pages += 1;
      const params = new URLSearchParams({
        start: startIso,
        end: endIso,
        limit: '10000',
        feed: this.config.dataFeed,
        sort: 'asc',
      });
      if (pageToken) params.set('page_token', pageToken);
      const url = `${this.config.dataRestUrl}/v2/stocks/${symbol}/trades?${params.toString()}`;
      const res = await this.fetchBroker(
        url,
        { headers: this.headers() },
        FETCH_TIMEOUT_TRADES_MS,
      );
      if (!res.ok) {
        const text = await res.text();
        throw new Error(`Trades request failed (${res.status}): ${text}`);
      }
      const data = (await res.json()) as {
        trades?: Array<{
          t?: string;
          p?: number;
          s?: number;
          u?: string;
          tks?: string;
          side?: string;
        }>;
        next_page_token?: string | null;
      };
      for (const r of data.trades ?? []) {
        if (r.u === 'canceled' || r.u === 'incorrect') {
          skipped += 1;
          continue;
        }
        const tMs = r.t ? Date.parse(r.t) : Number.NaN;
        const p = Number(r.p);
        const s = Number(r.s ?? 0);
        if (!Number.isFinite(tMs) || tMs <= 0 || !(p > 0) || !(s > 0)) {
          skipped += 1;
          continue;
        }
        const aggressor = parseFeedAggressor(r.tks ?? r.side);
        all.push(aggressor ? { tMs, p, s, aggressor } : { tMs, p, s });
      }
      pageToken = data.next_page_token ?? null;
      console.log('[rest] trades page', {
        symbol,
        page: pages,
        batch: data.trades?.length ?? 0,
        total: all.length,
        skipped,
        hasMore: Boolean(pageToken),
      });
    } while (pageToken && pages < 80);

    return all;
  }

  private async fetchQuotesRange(
    symbol: string,
    startMs: number,
    endMs: number,
  ): Promise<{ quotes: NbboQuote[]; truncated: boolean }> {
    const startIso = new Date(startMs).toISOString();
    const endIso = new Date(endMs).toISOString();
    const quotes: NbboQuote[] = [];
    let pageToken: string | null = null;
    let pages = 0;
    let skipped = 0;
    const maxPages = 80;

    do {
      pages += 1;
      const params = new URLSearchParams({
        start: startIso,
        end: endIso,
        limit: '10000',
        feed: this.config.dataFeed,
        sort: 'asc',
      });
      if (pageToken) params.set('page_token', pageToken);
      const url = `${this.config.dataRestUrl}/v2/stocks/${symbol}/quotes?${params.toString()}`;
      const res = await this.fetchBroker(
        url,
        { headers: this.headers() },
        FETCH_TIMEOUT_TRADES_MS,
      );
      if (!res.ok) {
        const text = await res.text();
        throw new Error(`Quotes request failed (${res.status}): ${text}`);
      }
      const data = (await res.json()) as {
        quotes?: Array<{ t?: string; bp?: number; ap?: number }>;
        next_page_token?: string | null;
      };
      for (const r of data.quotes ?? []) {
        const tMs = r.t ? Date.parse(r.t) : Number.NaN;
        const bid = Number(r.bp);
        const ask = Number(r.ap);
        if (!Number.isFinite(tMs) || tMs <= 0 || !(bid > 0) || !(ask > 0) || ask < bid) {
          skipped += 1;
          continue;
        }
        quotes.push({ tMs, bid, ask });
      }
      pageToken = data.next_page_token ?? null;
      console.log('[rest] quotes page', {
        symbol,
        page: pages,
        batch: data.quotes?.length ?? 0,
        total: quotes.length,
        skipped,
        hasMore: Boolean(pageToken),
      });
    } while (pageToken && pages < maxPages);

    const truncated = Boolean(pageToken);
    if (truncated) {
      console.error('[rest] quotes truncated at page cap — Lee–Ready will miss later prints', {
        symbol,
        pages,
        quotes: quotes.length,
        maxPages,
      });
    }
    return { quotes, truncated };
  }

  private headers(): Record<string, string> {
    return {
      'APCA-API-KEY-ID': this.config.alpacaKey,
      'APCA-API-SECRET-KEY': this.config.alpacaSecret,
    };
  }
}
