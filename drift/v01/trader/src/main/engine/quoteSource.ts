import { randomUUID } from 'crypto';
import type { BrokerPort, QuoteStreamPort } from './ports';
import { etMinutesSinceRthOpen } from '../store/etDay';
import type { Notification, Quote } from '../../shared/types';

/**
 * Oldest stream quote that may be used as a live mark. Past this the engine
 * fetches REST, and if that also fails it refuses to submit rather than act on
 * a price it cannot vouch for. RGTI-class names tick many times a second, so
 * 500ms of silence already means something is wrong with the stream.
 */
export const QUOTE_MAX_AGE_MS = 500;

/**
 * Oldest EXCHANGE timestamp accepted on a REST quote. Separate from, and looser
 * than, the stream bound: a REST read costs ~200ms of round trip, and measured
 * live quote ages ran 0–838ms across active names. This bound is not there to
 * catch latency — it catches a halted or dead feed still answering with the
 * last quote it saw.
 */
export const REST_QUOTE_MAX_AGE_MS = 2_000;

/**
 * Session-aware relaxation of the two bounds above.
 *
 * Measured on 2026-09-02: between 09:32 and 09:37 ET, Alpaca's SIP data for RGTI
 * ran ~1.4-2.0s behind on BOTH transports at once — the socket delivered quotes
 * 1412ms and 1995ms apart, and `quotes/latest` returned exchange timestamps
 * 1440ms and 2032ms old. The local clock was verified within +/-300ms of Alpaca's
 * server time, so this was upstream lag, not skew and not this process. By 10:05
 * the same endpoint returned quotes at an exchange age of roughly zero
 * (-187ms, -167ms, +128ms over three reads).
 *
 * Against a flat 500ms/2000ms pair that lag makes the first minutes unusable: the
 * cache is always refused, every click pays a REST hop, and a click gets refused
 * outright the moment the REST read crosses 2000ms — which is what happened.
 *
 * So the bounds relax for the opening window and then snap back. This is a
 * deliberate risk trade, not a fix: inside the window an order may be priced off
 * a quote up to QUOTE_MAX_AGE_OPEN_MS old. Every order logs the regime that
 * priced it so the choice is auditable after the fact.
 */
export const QUOTE_OPEN_REGIME_MIN = 5;
export const QUOTE_MAX_AGE_OPEN_MS = 2_500;
export const REST_QUOTE_MAX_AGE_OPEN_MS = 3_000;

export type QuoteRegime = 'open' | 'normal';

export interface QuoteAgeBounds {
  regime: QuoteRegime;
  cachedMaxAgeMs: number;
  restMaxAgeMs: number;
  /** Minutes past 09:30 ET. Negative before the open. */
  minutesSinceOpen: number;
}

/**
 * Which age bounds apply right now.
 *
 * The window is bounded on BOTH sides — `[0, QUOTE_OPEN_REGIME_MIN)` — so
 * pre-market and overnight get the tight bound. Relaxing the bound at 03:00
 * because "the open has not happened yet" would be the opposite of the intent.
 */
export function quoteAgeBounds(atMs: number = Date.now()): QuoteAgeBounds {
  const minutesSinceOpen = etMinutesSinceRthOpen(atMs);
  const inOpenWindow =
    minutesSinceOpen >= 0 && minutesSinceOpen < QUOTE_OPEN_REGIME_MIN;
  return {
    regime: inOpenWindow ? 'open' : 'normal',
    cachedMaxAgeMs: inOpenWindow ? QUOTE_MAX_AGE_OPEN_MS : QUOTE_MAX_AGE_MS,
    restMaxAgeMs: inOpenWindow ? REST_QUOTE_MAX_AGE_OPEN_MS : REST_QUOTE_MAX_AGE_MS,
    minutesSinceOpen: Math.round(minutesSinceOpen * 10) / 10,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * The only way the engine is allowed to learn a price.
 *
 * Policy: never trade blind. Every method here either returns a quote whose age
 * has been checked against a live-market bound, or throws. There is deliberately
 * no accessor that hands back the cached quote at an arbitrary age — that shape
 * is how a frozen feed reached an order path in the first place.
 */
export class QuoteSource {
  constructor(
    private readonly rest: BrokerPort,
    private readonly ws: QuoteStreamPort,
    private readonly getSharedQuote: () => Quote | null,
    private readonly notify: (n: Notification) => void,
  ) {}

  /** True when the stream has ticked recently enough to be believed. */
  isStreamFresh(): boolean {
    const ageMs = this.ws.getQuoteAgeMs();
    return ageMs != null && ageMs <= QUOTE_MAX_AGE_MS;
  }

  /**
   * Exchange age of the quote sitting in the shared cache, or null when there is
   * no usable cached quote for `symbol`.
   *
   * This asks "how old is this PRICE", which is a different question from
   * `isStreamFresh()`'s "how long has the SOCKET been silent". Conflating the two
   * is what broke the order path — see cachedIfFresh.
   *
   * Both writers stamp `ts` with the EXCHANGE timestamp (ws.ts `Date.parse(m.t)`
   * for streamed quotes, rest.ts `getLatestQuote().tsMs` for polled ones), so the
   * two sources are directly comparable. A non-finite `ts` is treated as unusable
   * rather than as age zero — fail closed, never price off a quote whose age
   * cannot be established.
   */
  private cachedQuoteAgeMs(symbol: string): number | null {
    const cached = this.getSharedQuote();
    if (cached?.symbol !== symbol.toUpperCase()) return null;
    if (!Number.isFinite(cached.ts)) return null;
    return Date.now() - cached.ts;
  }

  /** The cached quote, but only while it is young enough to act on. */
  cachedIfFresh(symbol: string): Quote | null {
    const cached = this.getSharedQuote();
    if (cached?.symbol !== symbol.toUpperCase()) return null;

    // NONDESTRUCTIVE 2026-09-02 — previous line, kept for reference:
    //   return this.isStreamFresh() ? cached : null;
    //
    // That gate made the shared cache unusable by construction. ipc.ts refreshes
    // this same cache from REST *only* when `ws.getQuoteAgeMs() > QUOTE_MAX_AGE_MS`
    // (the 'stream-stale-fallback' poller), and isStreamFresh() returns false under
    // exactly that same condition. Identical predicate, opposite intent: every
    // REST-polled price landed in the cache and was then refused here, so
    //   - every click paid a second REST round trip on the critical path, and
    //   - sampleWindow's pushStream() could never once succeed, which is why smart
    //     entry had no window to pick a favorable touch from.
    // This now measures the age of the price it is about to trade on, instead of
    // measuring socket silence as a proxy for it.
    const ageMs = this.cachedQuoteAgeMs(symbol);
    if (ageMs == null) return null;
    return ageMs <= quoteAgeBounds().cachedMaxAgeMs ? cached : null;
  }

  /**
   * A price good enough to act on, or an error that stops the action.
   *
   * The cached stream quote is trusted only while it is younger than
   * QUOTE_MAX_AGE_MS; past that it is treated as absent and a REST quote is
   * fetched. If neither source yields a live price the caller must NOT submit —
   * the operator closes in the Alpaca UI instead.
   */
  async require(
    symbol: string,
    action: string,
    qty: number,
    opts?: { notifyOnRestFallback?: boolean },
  ): Promise<Quote> {
    const sym = symbol.toUpperCase();
    const cached = this.cachedIfFresh(sym);
    if (cached) return cached;

    const streamAgeMs = this.ws.getQuoteAgeMs();
    const cachedSymbol = this.getSharedQuote()?.symbol ?? null;
    // Both ages are logged because they answer different questions and can
    // disagree: a silent socket (high streamAgeMs) with a REST-refreshed cache
    // (low cachedQuoteAgeMs) is a healthy price on a sick feed, and the old log
    // could not tell those apart.
    const cachedQuoteAgeMs = this.cachedQuoteAgeMs(sym);
    const bounds = quoteAgeBounds();
    console.warn('[quotes] cached quote unusable — falling back to REST', {
      symbol: sym,
      action,
      qty,
      streamAgeMs,
      cachedQuoteAgeMs,
      regime: bounds.regime,
      minutesSinceOpen: bounds.minutesSinceOpen,
      maxAgeMs: bounds.cachedMaxAgeMs,
      cachedSymbol,
      reason:
        cachedSymbol !== sym
          ? 'no cached quote for symbol'
          : cachedQuoteAgeMs == null
            ? 'cached quote has no usable exchange timestamp'
            : `cached quote ${cachedQuoteAgeMs}ms old at the exchange (max ${bounds.cachedMaxAgeMs}ms in '${bounds.regime}' regime)`,
    });

    try {
      const fresh = await this.fresh(sym);
      // Exits show no price to the operator, so the fallback is worth saying out
      // loud. Entries already display their limit in the `requested` notify, and
      // one banner per click would be noise.
      if (opts?.notifyOnRestFallback !== false) {
        this.notify({
          id: randomUUID(),
          kind: 'info',
          message: `Quote stream stale (${streamAgeMs ?? '—'}ms) — ${sym} mark taken from REST`,
          ts: Date.now(),
        });
      }
      return fresh;
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      console.error('[quotes] NO LIVE PRICE — refusing to submit', {
        symbol: sym,
        action,
        qty,
        streamAgeMs,
        restError: detail,
      });
      throw new Error(
        `No live price for ${sym} — ${action.toUpperCase()} ${qty} NOT sent. Close it in the Alpaca UI. (stream ${
          streamAgeMs == null ? 'never ticked' : `${streamAgeMs}ms old`
        }; REST: ${detail})`,
      );
    }
  }

  /**
   * Always hit REST.
   *
   * Rejects a quote whose EXCHANGE timestamp is stale even though the HTTP call
   * succeeded. That is the halt / upstream-outage case: the endpoint answers in
   * 200ms with a quote from minutes ago. A fast response is not a live market.
   */
  async fresh(symbol: string): Promise<Quote> {
    const sym = symbol.toUpperCase();
    const bounds = quoteAgeBounds();
    const q = await this.rest.getLatestQuote(sym);
    const quoteAgeMs = Number.isFinite(q.tsMs) ? Date.now() - q.tsMs : null;

    if (quoteAgeMs == null) {
      throw new Error(
        `No usable quote timestamp for ${sym} — refusing to price off a quote whose age cannot be verified`,
      );
    }
    if (quoteAgeMs > bounds.restMaxAgeMs) {
      console.error('[quotes] REST quote is stale at the exchange', {
        symbol: sym,
        quoteAgeMs,
        maxAgeMs: bounds.restMaxAgeMs,
        regime: bounds.regime,
        minutesSinceOpen: bounds.minutesSinceOpen,
        bid: q.bid,
        ask: q.ask,
        note: 'HTTP succeeded but the market is not quoting — halt or upstream feed outage',
      });
      throw new Error(
        `${sym} quote is ${(quoteAgeMs / 1000).toFixed(1)}s old at the exchange (max ${
          bounds.restMaxAgeMs / 1000
        }s in '${bounds.regime}' regime) — halted or feed down, not priced`,
      );
    }

    const quote: Quote = { symbol: sym, bid: q.bid, ask: q.ask, ts: q.tsMs };
    console.log('[quotes] fresh REST quote', {
      symbol: quote.symbol,
      bid: quote.bid,
      ask: quote.ask,
      quoteAgeMs,
      regime: bounds.regime,
      minutesSinceOpen: bounds.minutesSinceOpen,
      maxAgeMs: bounds.restMaxAgeMs,
    });
    return quote;
  }

  /**
   * Quotes observed over `windowMs`, oldest first, always including a read taken
   * after the window closes.
   *
   * Finding 12: this used to REST-poll roughly every 50ms regardless of the
   * stream, which is where the ~11 round trips per click came from. A live
   * stream already delivers every NBBO change, so REST is now the fallback for a
   * quiet or stalled feed rather than the primary source.
   */
  async sampleWindow(symbol: string, windowMs: number): Promise<Quote[]> {
    const sym = symbol.toUpperCase();
    const samples: Quote[] = [];
    let staleCacheSkips = 0;
    let restCalls = 0;
    let duplicateCacheSkips = 0;
    let cacheSamples = 0;
    /** Exchange ts of the last quote accepted from the cache — dedupe key. */
    let lastCachedTs: number | null = null;

    const push = (q: Quote | null | undefined): void => {
      if (!q || q.symbol !== sym) return;
      if (!(q.bid > 0) || !(q.ask > 0) || q.ask < q.bid) return;
      samples.push(q);
    };

    // Never sample a frozen feed. A stalled quote would otherwise contribute the
    // same value dozens of times and the window best (min ask / max bid) would
    // price the order off a level that no longer exists.
    const pushStream = (): boolean => {
      const cached = this.getSharedQuote();
      if (cached?.symbol !== sym) return false;

      // NONDESTRUCTIVE 2026-09-02 — previous gate, kept for reference:
      //   if (!this.isStreamFresh()) { staleCacheSkips += 1; return false; }
      // Same defect as cachedIfFresh: it measured socket silence rather than the
      // age of the cached price, so whenever the socket ran slow EVERY sample
      // fell through to REST. At ~200-400ms per REST round trip a 250ms window
      // yields one or two reads, and `windowBest` over one sample is just the
      // current touch — the favorable-touch pick had nothing to choose from.
      const ageMs = Number.isFinite(cached.ts) ? Date.now() - cached.ts : null;
      if (ageMs == null || ageMs > quoteAgeBounds().cachedMaxAgeMs) {
        staleCacheSkips += 1;
        return false;
      }
      // The loop revisits the cache every ~25ms, so without this the same NBBO
      // update would be counted many times and sampleCount would overstate how
      // much of the book the window actually saw.
      if (lastCachedTs != null && cached.ts === lastCachedTs) {
        duplicateCacheSkips += 1;
        return true;
      }
      lastCachedTs = cached.ts;
      cacheSamples += 1;
      push(cached);
      return true;
    };
    const pushRest = async (): Promise<void> => {
      restCalls += 1;
      push(await this.fresh(sym));
    };

    if (!pushStream()) await pushRest();

    if (windowMs > 0) {
      const deadline = Date.now() + windowMs;
      let lastRest = Date.now();
      while (Date.now() < deadline) {
        await sleep(Math.min(25, deadline - Date.now()));
        if (pushStream()) continue;
        if (Date.now() - lastRest >= 50 && Date.now() < deadline) {
          lastRest = Date.now();
          try {
            await pushRest();
          } catch (err) {
            console.warn('[quotes] sample REST quote failed', err);
          }
        }
      }
    }

    // The final read decides marketability at submit, so it must be the book as
    // it is now — stream when live, REST otherwise.
    if (!pushStream()) {
      try {
        await pushRest();
      } catch (err) {
        console.warn('[quotes] sample final REST quote failed', err);
      }
    }

    // sampleCount is the number of DISTINCT books the window observed. One
    // sample means there was nothing to choose between, so a "favorable touch"
    // result from this window is the current touch by definition — that is the
    // signal to look at when smart entry appears to give no advantage.
    console.log('[quotes] sampleWindow', {
      symbol: sym,
      windowMs,
      sampleCount: samples.length,
      restCalls,
      staleCacheSkips,
      duplicateCacheSkips,
      cacheSamples,
      streamAgeMs: this.ws.getQuoteAgeMs(),
      distinctBids: [...new Set(samples.map((s) => s.bid))].length,
      distinctAsks: [...new Set(samples.map((s) => s.ask))].length,
      bids: samples.map((s) => s.bid),
      asks: samples.map((s) => s.ask),
      note:
        samples.length <= 1
          ? 'single sample — no window to pick a favorable touch from'
          : 'window has multiple books — favorable touch is a real choice',
    });
    return samples;
  }
}
