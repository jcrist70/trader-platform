/**
 * Alpaca market data: the real-time stream (v2, SIP or IEX) and the REST calls that seed a chart.
 * Uses Node's built-in WebSocket and fetch. The master is the only process that holds the data key
 * (ADR-0010) and opens one stream per key (Alpaca allows one; a second gets 406).
 */
import type { MarketBar, MarketQuote, MarketSnapshot, MarketTrade } from '@tp/contracts';

export type Feed = 'sip' | 'iex';
export interface DataKeys {
  keyId: string;
  secret: string;
}

export const ALPACA_STREAM_URL = (feed: Feed, env: NodeJS.ProcessEnv = process.env) =>
  `${env.TP_ALPACA_STREAM_BASE ?? 'wss://stream.data.alpaca.markets/v2'}/${feed}`;
export const ALPACA_DATA_URL = (env: NodeJS.ProcessEnv = process.env) => env.TP_ALPACA_DATA_URL ?? 'https://data.alpaca.markets';

// ---------------------------------------------------------------- normalizing

type Raw = Record<string, unknown> & { T: string };
const num = (v: unknown) => (typeof v === 'number' ? v : Number(v));
const str = (v: unknown) => (v == null ? '' : String(v));

export function normTrade(m: Raw): MarketTrade {
  return {
    type: 'trade',
    symbol: str(m.S),
    price: num(m.p),
    size: num(m.s),
    ts: str(m.t),
    ...(m.x ? { exchange: str(m.x) } : {}),
    ...(Array.isArray(m.c) ? { conditions: (m.c as unknown[]).map(str) } : {}),
    ...(m.i != null ? { id: String(m.i) } : {}),
  };
}
export function normQuote(m: Raw): MarketQuote {
  return { type: 'quote', symbol: str(m.S), bid: num(m.bp), bidSize: num(m.bs), ask: num(m.ap), askSize: num(m.as), ts: str(m.t) };
}
export function normBar(m: Raw, corrected = false): MarketBar {
  return {
    type: 'bar',
    symbol: str(m.S),
    t: str(m.t),
    o: num(m.o),
    h: num(m.h),
    l: num(m.l),
    c: num(m.c),
    v: num(m.v),
    ...(m.vw != null ? { vw: num(m.vw) } : {}),
    ...(m.n != null ? { n: num(m.n) } : {}),
    ...(corrected ? { corrected: true } : {}),
  };
}

/** True when Alpaca refused a request because the key's plan has no SIP access. */
export const isNoSip = (err: unknown) => err instanceof AlpacaRestError && (err.status === 403 || err.status === 422) && /sip|subscription/i.test(err.message);

/** Plain words for Alpaca's stream error codes. */
export function explainStreamError(code: number, msg: string, feed: Feed): { state: 'refused' | 'error'; message: string; retryMs: number } {
  switch (code) {
    case 406:
      return {
        state: 'refused',
        message: 'Alpaca allows one market-data stream per key and another program is using it (Trader v01, tradeTutor, or another copy of the master). Close it; the hub retries every 30 s.',
        retryMs: 30_000,
      };
    case 402:
      return { state: 'error', message: 'Alpaca rejected the market-data key. Re-import it: pnpm secrets import <.env> --data alpaca', retryMs: 60_000 };
    case 409:
      return {
        state: 'error',
        message: `This key's Alpaca plan does not include the ${feed.toUpperCase()} feed. ${feed === 'sip' ? 'Set TP_DATA_FEED=iex or use a key with SIP access.' : ''}`.trim(),
        retryMs: 60_000,
      };
    case 405:
      return { state: 'error', message: 'Alpaca symbol limit reached for this plan; remove symbols from the watch list.', retryMs: 30_000 };
    default:
      return { state: 'error', message: `Alpaca stream error ${code}: ${msg}`, retryMs: 10_000 };
  }
}

// ---------------------------------------------------------------- stream

export interface StreamCallbacks {
  onTrade: (t: MarketTrade) => void;
  onQuote: (q: MarketQuote) => void;
  onBar: (b: MarketBar) => void;
  onState: (state: 'connecting' | 'live' | 'refused' | 'error' | 'idle', message?: string) => void;
  /** Alpaca reported an error code; return true when the caller handles it (the stream then stops). */
  onError?: (code: number) => boolean;
  log: (event: string, fields?: Record<string, unknown>) => void;
}

/**
 * One connection to Alpaca's stream, kept open while there are symbols to watch. Reconnects with
 * backoff; on 406 (another program holds the key's one connection) waits 30 s between tries.
 */
export class AlpacaStream {
  private ws: WebSocket | undefined;
  private wanted = new Set<string>();
  private subscribed = new Set<string>();
  private authed = false;
  private retryTimer: NodeJS.Timeout | undefined;
  private backoff = 1000;
  private stopped = false;
  private nextRetryMs: number | undefined;
  /** Until this settles the stream does not connect: the key's previous connection is still closing (0.24.3). */
  private after: Promise<void> | undefined;
  /** Quick retries left for a 406 right after taking over from our own stream (Alpaca may lag in letting go). */
  private handoverTries = 0;

  constructor(
    private readonly url: string,
    private readonly feed: Feed,
    private readonly keys: () => DataKeys | undefined,
    private readonly cb: StreamCallbacks,
  ) {}

  setSymbols(symbols: Iterable<string>): void {
    this.wanted = new Set(symbols);
    if (this.wanted.size === 0) {
      this.close();
      this.cb.onState('idle');
      return;
    }
    if (!this.ws) return this.connect();
    if (this.authed) this.syncSubscriptions();
  }

  /**
   * Stops for good. Settles once Alpaca has the connection closed (or after 3 s): the key has one connection, so a
   * stream that replaces this one waits for it (0.24.3). Before, the new one could be refused (406) and wait 30 s.
   */
  stop(): Promise<void> {
    this.stopped = true;
    const ws = this.ws;
    this.close();
    if (!ws || ws.readyState === WebSocket.CLOSED) return Promise.resolve();
    return new Promise((done) => {
      const t = setTimeout(done, 3000);
      ws.addEventListener('close', () => {
        clearTimeout(t);
        done();
      });
    });
  }

  /** Connects only once `closed` settles: the stream this one replaces has let go of the key's connection. */
  waitFor(closed: Promise<void>): void {
    const p = closed.then(() => {
      if (this.after !== p) return;
      this.after = undefined;
      this.connect();
    });
    this.after = p;
    this.handoverTries = 5;
  }

  private close(): void {
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    const ws = this.ws;
    this.ws = undefined;
    this.authed = false;
    this.subscribed.clear();
    try {
      ws?.close();
    } catch {
      /* already closed */
    }
  }

  private connect(): void {
    if (this.stopped || this.ws || this.after || this.wanted.size === 0) return;
    const keys = this.keys();
    if (!keys) return; // the hub reports no-keys
    this.cb.onState('connecting');
    const ws = new WebSocket(this.url);
    this.ws = ws;
    let ended = false;
    const end = (why: string) => {
      if (ended) return;
      ended = true;
      if (this.ws === ws) {
        this.ws = undefined;
        this.authed = false;
        this.subscribed.clear();
      }
      if (this.stopped || this.wanted.size === 0) return;
      const wait = this.nextRetryMs ?? this.backoff;
      this.nextRetryMs = undefined;
      this.backoff = Math.min(this.backoff * 2, 30_000);
      this.cb.log('alpaca_stream_closed', { why, retryMs: wait });
      clearTimeout(this.retryTimer);
      this.retryTimer = setTimeout(() => this.connect(), wait);
    };
    ws.onerror = () => end('error');
    ws.onclose = (e) => end(`close ${e.code}`);
    ws.onmessage = (e) => {
      let msgs: Raw[];
      try {
        msgs = JSON.parse(typeof e.data === 'string' ? e.data : Buffer.from(e.data as ArrayBuffer).toString('utf8')) as Raw[];
      } catch {
        return;
      }
      for (const m of Array.isArray(msgs) ? msgs : [msgs]) this.handle(ws, m, keys);
    };
  }

  private handle(ws: WebSocket, m: Raw, keys: DataKeys): void {
    switch (m.T) {
      case 't':
        return this.cb.onTrade(normTrade(m));
      case 'q':
        return this.cb.onQuote(normQuote(m));
      case 'b':
        return this.cb.onBar(normBar(m));
      case 'u':
        return this.cb.onBar(normBar(m, true));
      case 'success':
        if (m.msg === 'connected') ws.send(JSON.stringify({ action: 'auth', key: keys.keyId, secret: keys.secret }));
        if (m.msg === 'authenticated') {
          this.authed = true;
          this.handoverTries = 0;
          this.backoff = 1000;
          this.cb.onState('live');
          this.syncSubscriptions();
        }
        return;
      case 'subscription': {
        const trades = (m.trades as string[] | undefined) ?? [];
        this.subscribed = new Set(trades);
        this.cb.log('alpaca_subscribed', { symbols: trades });
        return;
      }
      case 'error': {
        if (this.cb.onError?.(num(m.code))) {
          this.cb.log('alpaca_stream_error_handled', { code: m.code, msg: m.msg });
          this.stop();
          return;
        }
        const e = explainStreamError(num(m.code), str(m.msg), this.feed);
        if (num(m.code) === 406 && this.handoverTries > 0) {
          // Our own previous connection is still counted: try again in a second, not 30 (0.24.3).
          this.handoverTries--;
          this.nextRetryMs = 1000;
        } else {
          this.cb.onState(e.state, e.message);
          this.nextRetryMs = e.retryMs;
        }
        this.cb.log('alpaca_stream_error', { code: m.code, msg: m.msg });
        try {
          ws.close();
        } catch {
          /* closing */
        }
        return;
      }
    }
  }

  private syncSubscriptions(): void {
    const ws = this.ws;
    if (!ws || !this.authed) return;
    const add = [...this.wanted].filter((s) => !this.subscribed.has(s));
    const remove = [...this.subscribed].filter((s) => !this.wanted.has(s));
    if (add.length) ws.send(JSON.stringify({ action: 'subscribe', trades: add, quotes: add, bars: add, updatedBars: add }));
    if (remove.length) ws.send(JSON.stringify({ action: 'unsubscribe', trades: remove, quotes: remove, bars: remove, updatedBars: remove }));
    for (const s of add) this.subscribed.add(s);
    for (const s of remove) this.subscribed.delete(s);
  }
}

// ---------------------------------------------------------------- REST

export class AlpacaRestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function get<T>(base: string, path: string, keys: DataKeys): Promise<T> {
  const res = await fetch(`${base}${path}`, {
    headers: { 'APCA-API-KEY-ID': keys.keyId, 'APCA-API-SECRET-KEY': keys.secret, accept: 'application/json' },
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
    throw new AlpacaRestError(res.status, `Alpaca ${res.status}: ${msg}`);
  }
  return JSON.parse(text) as T;
}

/** 04:00 America/New_York on the given ET date (YYYY-MM-DD), as RFC 3339 UTC. */
export function premarketStart(etDate: string): string {
  // Find the UTC offset of New York on that date at noon (no DST change happens between 04:00 and noon).
  const noonUtc = new Date(`${etDate}T12:00:00Z`);
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'shortOffset' }).formatToParts(noonUtc);
  const off = parts.find((p) => p.type === 'timeZoneName')?.value ?? 'GMT-5'; // e.g. "GMT-5"
  const hours = Number(off.replace('GMT', '') || '0');
  return new Date(Date.UTC(Number(etDate.slice(0, 4)), Number(etDate.slice(5, 7)) - 1, Number(etDate.slice(8, 10)), 4 - hours, 0, 0)).toISOString();
}

export function etToday(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

type RawBar = { t: string; o: number; h: number; l: number; c: number; v: number; vw?: number; n?: number };

export async function fetchBars(base: string, keys: DataKeys, symbol: string, feed: Feed, etDate = etToday()): Promise<RawBar[]> {
  const out: RawBar[] = [];
  let token: string | undefined;
  for (let page = 0; page < 5; page++) {
    const q = new URLSearchParams({ timeframe: '1Min', start: premarketStart(etDate), limit: '10000', feed, adjustment: 'raw', sort: 'asc' });
    if (token) q.set('page_token', token);
    const r = await get<{ bars: RawBar[] | null; next_page_token?: string | null }>(base, `/v2/stocks/${encodeURIComponent(symbol)}/bars?${q}`, keys);
    out.push(...(r.bars ?? []));
    token = r.next_page_token ?? undefined;
    if (!token) break;
  }
  return out.map(({ t, o, h, l, c, v, vw, n }) => ({ t, o, h, l, c, v, ...(vw != null ? { vw } : {}), ...(n != null ? { n } : {}) }));
}

export async function fetchSnapshot(base: string, keys: DataKeys, symbol: string, feed: Feed): Promise<MarketSnapshot> {
  type S = {
    latestTrade?: Raw;
    latestQuote?: Raw;
    dailyBar?: RawBar;
    prevDailyBar?: RawBar;
  };
  const r = await get<S>(base, `/v2/stocks/${encodeURIComponent(symbol)}/snapshot?feed=${feed}`, keys);
  const trade = r.latestTrade ? normTrade({ ...r.latestTrade, T: 't', S: symbol }) : undefined;
  const quote = r.latestQuote ? normQuote({ ...r.latestQuote, T: 'q', S: symbol }) : undefined;
  return {
    symbol,
    ...(trade ? { lastTrade: { price: trade.price, size: trade.size, ts: trade.ts, ...(trade.exchange ? { exchange: trade.exchange } : {}) } } : {}),
    ...(quote ? { quote: { bid: quote.bid, bidSize: quote.bidSize, ask: quote.ask, askSize: quote.askSize, ts: quote.ts } } : {}),
    ...(r.prevDailyBar ? { prevClose: r.prevDailyBar.c } : {}),
    ...(r.dailyBar ? { dayOpen: r.dailyBar.o, dayHigh: r.dailyBar.h, dayLow: r.dailyBar.l, dayVolume: r.dailyBar.v } : {}),
  };
}
