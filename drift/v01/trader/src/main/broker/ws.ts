import WebSocket from 'ws';
import type { AppConfig } from '../config';
import type { Quote, TapePrint } from '../../shared/types';
import { parseFeedAggressor } from '../../shared/tradeSign';
import { mainTrace } from '../terminalVerbosity';

export type TradeUpdateHandler = (update: {
  orderId: string;
  event: string;
  symbol: string;
  side: string;
  filledAvgPrice: number | null;
  filledQty: number;
  status: string;
}) => void;

export class AlpacaWs {
  private dataWs: WebSocket | null = null;
  private tradeWs: WebSocket | null = null;
  /** Desired / active quote symbol (uppercase). */
  private symbol = '';
  private quoteHandlers = new Set<(q: Quote) => void>();
  private tapeHandlers = new Set<(p: TapePrint) => void>();
  private tradeHandlers = new Set<TradeUpdateHandler>();
  private tapePrints = 0;
  // T2: independent reconnect timers per socket so one dropping never blocks the
  // other's recovery. `stopped` prevents reconnect loops during shutdown.
  private dataReconnectTimer: NodeJS.Timeout | null = null;
  private tradeReconnectTimer: NodeJS.Timeout | null = null;
  private stopped = false;
  private static readonly RECONNECT_MS = 3000;

  // A half-dead socket emits neither 'close' nor 'error', so reconnect never
  // fires and quotes freeze with no log line at all. Observed 2026-08-06: UI
  // bid/ask and Open P/L held ~$40 off Alpaca for >5s. Detection only — the
  // watchdog reports, it does not reconnect.
  private lastQuoteAtMs = 0;
  private lastDataFrameAtMs = 0;
  private subscribedAtMs = 0;
  private staleSince = 0;
  private lastForcedReconnectAtMs = 0;
  private forcedReconnects = 0;
  private quoteWatchdog: NodeJS.Timeout | null = null;
  private static readonly QUOTE_STALE_MS = 5000;
  private static readonly QUOTE_STALE_RECONNECT_MS = 15_000;
  /** Long enough for a forced reconnect to connect, auth, subscribe and tick. */
  private static readonly FORCED_RECONNECT_COOLDOWN_MS = 30_000;
  private static readonly WATCHDOG_TICK_MS = 1000;

  /**
   * Quote-flow telemetry.
   *
   * The watchdog above only fires at 5s of total silence, which cannot
   * distinguish "the feed is delivering every NBBO change" from "the feed is
   * delivering one update every two seconds" — and on an active name those are
   * very different worlds for a limit price. `getQuoteAgeMs()` reads 1.4-2.0s at
   * order time on names whose REST quote history shows ~18 updates/sec, and
   * nothing in the logs said whether that was the socket, the exchange, or this
   * process being too busy to drain the socket. These counters answer that.
   *
   * `loopLagMaxMs` is the discriminator: it is the observed overrun of this
   * fixed 1s interval, so a large value means the main process was blocked and
   * could not read the socket, while a small value alongside a large
   * `meanGapMs` means the quotes genuinely were not sent.
   *
   * Per-quote cost is a few arithmetic ops; the summary is emitted from the
   * existing 1s timer so nothing logs at stream rate.
   */
  private flowQuotes = 0;
  private flowGapSumMs = 0;
  private flowGapMaxMs = 0;
  private lastFlowLogAtMs = 0;
  private watchdogDueAtMs = 0;
  private loopLagMaxMs = 0;
  private static readonly FLOW_LOG_MS = 10_000;

  /**
   * Market-open gate for forced reconnects. Quotes legitimately stop when the
   * market is closed, so without this the watchdog would churn the socket all
   * night. Defaults to false: no gate wired means never force a reconnect.
   */
  private shouldExpectQuotes: () => boolean = () => false;

  setQuoteExpectation(fn: () => boolean): void {
    this.shouldExpectQuotes = fn;
  }

  /** Age of the newest accepted quote, or null if none has arrived yet. */
  getQuoteAgeMs(): number | null {
    return this.lastQuoteAtMs ? Date.now() - this.lastQuoteAtMs : null;
  }

  /**
   * Silence measured from the last quote OR the last subscribe, whichever is
   * newer. Using the subscribe time matters: after a reconnect that authenticates
   * but never ticks, there is no "last quote" to age, and the stall would hide.
   */
  private quoteSilenceMs(): number | null {
    const baseline = Math.max(this.lastQuoteAtMs, this.subscribedAtMs);
    return baseline ? Date.now() - baseline : null;
  }

  constructor(private readonly config: AppConfig) {}

  getSymbol(): string {
    return this.symbol;
  }

  setSymbol(symbol: string): void {
    const next = symbol.toUpperCase().trim();
    if (!next) {
      console.warn('[ws:data] setSymbol ignored empty symbol');
      return;
    }
    const prev = this.symbol;
    if (next === prev) {
      if (!this.config.quoteRestOnly) {
        // Re-assert subscription after reconnect / no-op change.
        this.subscribeMarketData();
      }
      return;
    }

    console.log('[ws:data] setSymbol', { from: prev || '(none)', to: next });
    if (this.config.quoteRestOnly) {
      this.symbol = next;
      this.tapePrints = 0;
      return;
    }
    // Alpaca subscribe ADDS to the session set — must unsubscribe the prior
    // symbol or old quotes keep flowing and race the UI / latestQuote cache.
    if (prev) {
      this.unsubscribeMarketData(prev);
    }
    this.symbol = next;
    this.tapePrints = 0;
    this.subscribeMarketData();
  }

  /** Re-send quote subscription for the current symbol (e.g. after market open). */
  refreshQuotes(): void {
    if (!this.config.quoteRestOnly) {
      this.subscribeMarketData();
    }
  }

  onQuote(handler: (q: Quote) => void): () => void {
    this.quoteHandlers.add(handler);
    return () => this.quoteHandlers.delete(handler);
  }

  onTapePrint(handler: (p: TapePrint) => void): () => void {
    this.tapeHandlers.add(handler);
    return () => this.tapeHandlers.delete(handler);
  }

  onTradeUpdate(handler: TradeUpdateHandler): () => void {
    this.tradeHandlers.add(handler);
    return () => this.tradeHandlers.delete(handler);
  }

  start(): void {
    this.stopped = false;
    if (this.config.quoteRestOnly) {
      console.log('[ws:data] REST-only quotes — SIP data stream skipped', {
        profile: this.config.accountProfile,
        note: 'Use profile 1 for live SIP stream; profile 2+ polls REST to avoid connection limit',
      });
    } else {
      this.connectData();
      this.startQuoteWatchdog();
    }
    this.connectTrade();
  }

  stop(): void {
    this.stopped = true;
    if (this.dataReconnectTimer) clearTimeout(this.dataReconnectTimer);
    if (this.tradeReconnectTimer) clearTimeout(this.tradeReconnectTimer);
    if (this.quoteWatchdog) clearInterval(this.quoteWatchdog);
    this.quoteWatchdog = null;
    this.dataReconnectTimer = null;
    this.tradeReconnectTimer = null;
    this.dataWs?.close();
    this.tradeWs?.close();
    this.dataWs = null;
    this.tradeWs = null;
  }

  /**
   * Detects a frozen quote stream and, only while the market is open, forces a
   * reconnect. The warning is latched so a quiet or closed market logs once
   * rather than every tick.
   */
  private startQuoteWatchdog(): void {
    if (this.quoteWatchdog) return;
    this.watchdogDueAtMs = Date.now() + AlpacaWs.WATCHDOG_TICK_MS;
    this.quoteWatchdog = setInterval(() => {
      if (this.stopped) return;
      // Measured first and unconditionally: this is the event-loop overrun, and
      // it must be sampled even on ticks that return early below, otherwise the
      // busiest moments are exactly the ones excluded from the measurement.
      const tickNowMs = Date.now();
      if (this.watchdogDueAtMs) {
        const lagMs = tickNowMs - this.watchdogDueAtMs;
        if (lagMs > this.loopLagMaxMs) this.loopLagMaxMs = lagMs;
      }
      this.watchdogDueAtMs = tickNowMs + AlpacaWs.WATCHDOG_TICK_MS;
      this.logQuoteFlow(tickNowMs);

      if (!this.symbol) return;
      const silenceMs = this.quoteSilenceMs();
      if (silenceMs == null) return;

      const marketOpen = this.safeShouldExpectQuotes();
      const socketOpen = this.dataWs?.readyState === WebSocket.OPEN;

      if (silenceMs > AlpacaWs.QUOTE_STALE_MS && !this.staleSince) {
        this.staleSince = Date.now();
        mainTrace('[ws:data] quote stream STALE — UI price and open P/L are frozen', {
          symbol: this.symbol,
          silenceMs,
          quoteAgeMs: this.getQuoteAgeMs(),
          lastDataFrameAgeMs: this.lastDataFrameAtMs
            ? Date.now() - this.lastDataFrameAtMs
            : null,
          socketReadyState: this.dataWs?.readyState ?? null,
          socketOpen,
          marketOpen,
          note: 'socketOpen=true with a rising age means a half-dead connection, not a closed one',
        });
      }

      if (silenceMs <= AlpacaWs.QUOTE_STALE_RECONNECT_MS) return;
      // Closed market silence is expected — never churn the socket for it.
      if (!marketOpen) return;
      const sinceForced = Date.now() - this.lastForcedReconnectAtMs;
      if (
        this.lastForcedReconnectAtMs &&
        sinceForced < AlpacaWs.FORCED_RECONNECT_COOLDOWN_MS
      ) {
        return;
      }
      if (this.dataReconnectTimer) return; // recovery already pending

      this.lastForcedReconnectAtMs = Date.now();
      this.forcedReconnects += 1;
      mainTrace('[ws:data] forcing reconnect — market open but quote stream silent', {
        symbol: this.symbol,
        silenceMs,
        socketReadyState: this.dataWs?.readyState ?? null,
        forcedReconnects: this.forcedReconnects,
        thresholdMs: AlpacaWs.QUOTE_STALE_RECONNECT_MS,
      });
      // terminate() (not close()) — a half-dead peer will not answer a close
      // handshake. This destroys the socket now and fires 'close', which routes
      // into the existing scheduleReconnect('data') recovery path.
      try {
        this.dataWs?.terminate();
      } catch (err) {
        console.error('[ws:data] terminate during forced reconnect failed', err);
        this.scheduleReconnect('data');
      }
    }, AlpacaWs.WATCHDOG_TICK_MS);
  }

  /**
   * Periodic quote-flow summary. Read this to decide where a slow stream comes
   * from before changing anything:
   *
   *   high quotesPerSec, low loopLagMaxMs  → feed healthy
   *   low  quotesPerSec, low loopLagMaxMs  → the feed really is sending this
   *                                          slowly (subscription / venue / halt)
   *   any  quotesPerSec, high loopLagMaxMs → this process is blocking its own
   *                                          event loop and cannot drain the
   *                                          socket; the feed is not the problem
   */
  private logQuoteFlow(nowMs: number): void {
    if (!this.lastFlowLogAtMs) {
      this.lastFlowLogAtMs = nowMs;
      return;
    }
    const elapsedMs = nowMs - this.lastFlowLogAtMs;
    if (elapsedMs < AlpacaWs.FLOW_LOG_MS) return;

    const quotes = this.flowQuotes;
    const loopLagMaxMs = this.loopLagMaxMs;
    const quotesPerSec = Math.round((quotes / elapsedMs) * 10_000) / 10;
    const meanGapMs = quotes > 1 ? Math.round(this.flowGapSumMs / (quotes - 1)) : null;

    console.log('[ws:data] quote flow', {
      symbol: this.symbol || '(none)',
      windowMs: elapsedMs,
      quotes,
      quotesPerSec,
      meanGapMs,
      maxGapMs: quotes > 1 ? this.flowGapMaxMs : null,
      loopLagMaxMs,
      quoteAgeMs: this.getQuoteAgeMs(),
      socketReadyState: this.dataWs?.readyState ?? null,
      marketOpen: this.safeShouldExpectQuotes(),
      verdict:
        loopLagMaxMs > 250
          ? 'MAIN LOOP BLOCKED — this process could not drain the socket; feed is not the cause'
          : quotes === 0
            ? 'no quotes in window — subscription, venue or halt'
            : quotesPerSec < 2
              ? 'feed genuinely slow — loop is idle, quotes were not sent'
              : 'feed healthy',
    });

    this.flowQuotes = 0;
    this.flowGapSumMs = 0;
    this.flowGapMaxMs = 0;
    this.loopLagMaxMs = 0;
    this.lastFlowLogAtMs = nowMs;
  }

  /** A throwing gate must never kill the watchdog. */
  private safeShouldExpectQuotes(): boolean {
    try {
      return this.shouldExpectQuotes();
    } catch (err) {
      console.error('[ws:data] quote expectation gate threw — assuming closed', err);
      return false;
    }
  }

  private parseMessages(raw: WebSocket.RawData): Record<string, unknown>[] {
    const parsed = JSON.parse(raw.toString()) as unknown;
    if (Array.isArray(parsed)) {
      return parsed as Record<string, unknown>[];
    }
    return [parsed as Record<string, unknown>];
  }

  private connectData(): void {
    const ws = new WebSocket(this.config.wsDataUrl);
    this.dataWs = ws;

    ws.on('open', () => {
      ws.send(
        JSON.stringify({
          action: 'auth',
          key: this.config.alpacaKey,
          secret: this.config.alpacaSecret,
        }),
      );
    });

    ws.on('message', (raw) => {
      try {
        this.lastDataFrameAtMs = Date.now();
        for (const m of this.parseMessages(raw)) {
          if (m.T === 'success' && m.msg === 'authenticated') {
            console.log('[ws:data] authenticated, (re)subscribing quotes+trades for', this.symbol);
            this.subscribeMarketData();
          }
          if (m.T === 'subscription') {
            console.log('[ws:data] subscription ack', {
              quotes: m.quotes,
              trades: m.trades,
              desired: this.symbol,
            });
          }
          if (m.T === 'error') {
            console.error('[ws:data] error', m);
          }
          if (m.T === 't') {
            const sym = String(m.S).toUpperCase();
            if (!this.symbol || sym !== this.symbol) continue;
            const print: TapePrint = {
              symbol: sym,
              tMs: Date.parse(String(m.t)),
              p: Number(m.p),
              s: Number(m.s),
            };
            const aggressor = parseFeedAggressor(
              (m as { tks?: unknown; side?: unknown }).tks ??
                (m as { tks?: unknown; side?: unknown }).side,
            );
            if (aggressor) print.aggressor = aggressor;
            if (!Number.isFinite(print.tMs) || !(print.p > 0) || !(print.s > 0)) {
              continue;
            }
            this.tapePrints += 1;
            if (this.tapePrints <= 3 || this.tapePrints % 50 === 0) {
              console.log('[ws:data] tape print', {
                n: this.tapePrints,
                symbol: print.symbol,
                p: print.p,
                s: print.s,
                tMs: print.tMs,
              });
            }
            for (const h of this.tapeHandlers) h(print);
          }
          if (m.T === 'q') {
            const sym = String(m.S).toUpperCase();
            // Drop leftover quotes from a prior subscription (symbol-switch race).
            if (!this.symbol || sym !== this.symbol) {
              continue;
            }
            const quote: Quote = {
              symbol: sym,
              bid: Number(m.bp),
              ask: Number(m.ap),
              // Alpaca sends `t` as an RFC-3339 string with nanosecond precision.
              // Number() on that is NaN — every streamed quote carried a garbage
              // timestamp. Date.parse truncates to ms, which is what Quote.ts is.
              ts: Date.parse(String(m.t)),
            };
            if (this.staleSince) {
              console.log('[ws:data] quote stream RECOVERED', {
                symbol: sym,
                stalledForMs: Date.now() - this.staleSince,
                bid: quote.bid,
                ask: quote.ask,
              });
              this.staleSince = 0;
            }
            const quoteNowMs = Date.now();
            if (this.lastQuoteAtMs) {
              const gapMs = quoteNowMs - this.lastQuoteAtMs;
              this.flowGapSumMs += gapMs;
              if (gapMs > this.flowGapMaxMs) this.flowGapMaxMs = gapMs;
            }
            this.flowQuotes += 1;
            this.lastQuoteAtMs = quoteNowMs;
            for (const h of this.quoteHandlers) h(quote);
          }
        }
      } catch (err) {
        console.error('[ws:data] message parse failed', err);
      }
    });

    ws.on('close', () => this.scheduleReconnect('data'));
    ws.on('error', (err) => console.error('[ws:data]', err.message));
  }

  private connectTrade(): void {
    const ws = new WebSocket(this.config.wsTradeUrl);
    this.tradeWs = ws;

    ws.on('open', () => {
      ws.send(
        JSON.stringify({
          action: 'authenticate',
          data: {
            key_id: this.config.alpacaKey,
            secret_key: this.config.alpacaSecret,
          },
        }),
      );
    });

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as Record<string, unknown>;
        if (msg.stream === 'authorization' && msg.data) {
          const data = msg.data as { status: string };
          if (data.status === 'authorized') {
            console.log('[ws:trade] authorized, listening to trade_updates');
            ws.send(
              JSON.stringify({
                action: 'listen',
                data: { streams: ['trade_updates'] },
              }),
            );
          }
        }
        if (msg.stream === 'trade_updates' && msg.data) {
          const d = msg.data as Record<string, unknown>;
          const order = d.order as Record<string, unknown> | undefined;
          if (!order) return;
          const update = {
            orderId: String(order.id),
            event: String(d.event),
            symbol: String(order.symbol),
            side: String(order.side),
            filledAvgPrice: order.filled_avg_price
              ? Number(order.filled_avg_price)
              : null,
            filledQty: Number(order.filled_qty ?? 0),
            status: String(order.status),
          };
          for (const h of this.tradeHandlers) {
            try {
              h(update);
            } catch (err) {
              console.error('[ws:trade] trade handler failed', update.orderId, err);
            }
          }
        }
      } catch (err) {
        console.error('[ws:trade] message parse failed', err);
      }
    });

    ws.on('close', () => this.scheduleReconnect('trade'));
    ws.on('error', (err) => console.error('[ws:trade]', err.message));
  }

  private subscribeMarketData(): void {
    if (!this.dataWs || this.dataWs.readyState !== WebSocket.OPEN || !this.symbol) {
      return;
    }
    console.log('[ws:data] subscribe quotes+trades', this.symbol);
    this.subscribedAtMs = Date.now();
    this.dataWs.send(
      JSON.stringify({
        action: 'subscribe',
        quotes: [this.symbol],
        trades: [this.symbol],
      }),
    );
  }

  private unsubscribeMarketData(symbol: string): void {
    if (!this.dataWs || this.dataWs.readyState !== WebSocket.OPEN || !symbol) {
      return;
    }
    console.log('[ws:data] unsubscribe quotes+trades', symbol);
    this.dataWs.send(
      JSON.stringify({
        action: 'unsubscribe',
        quotes: [symbol],
        trades: [symbol],
      }),
    );
  }

  private scheduleReconnect(which: 'data' | 'trade'): void {
    if (this.stopped) return;
    if (which === 'data') {
      if (this.dataReconnectTimer) return;
      console.log('[ws:data] scheduling reconnect in', AlpacaWs.RECONNECT_MS, 'ms');
      this.dataReconnectTimer = setTimeout(() => {
        this.dataReconnectTimer = null;
        if (this.stopped) return;
        console.log('[ws:data] reconnecting');
        this.connectData();
      }, AlpacaWs.RECONNECT_MS);
    } else {
      if (this.tradeReconnectTimer) return;
      console.log('[ws:trade] scheduling reconnect in', AlpacaWs.RECONNECT_MS, 'ms');
      this.tradeReconnectTimer = setTimeout(() => {
        this.tradeReconnectTimer = null;
        if (this.stopped) return;
        console.log('[ws:trade] reconnecting');
        this.connectTrade();
      }, AlpacaWs.RECONNECT_MS);
    }
  }
}
