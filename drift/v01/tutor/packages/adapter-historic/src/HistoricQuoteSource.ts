import type { QuoteSource } from "@tt/fill-engine";
import type { Quote } from "@tt/shared";
import { modelQuoteFromRefPrice } from "./historicQuote.js";

/**
 * Mode A quote source — M1 implements hist-model on current tick refPrice.
 * Priority hooks for hist-nbbo / hist-trade+model reserved for later.
 */
export class HistoricQuoteSource implements QuoteSource {
  private current: Quote | null = null;
  private listeners = new Set<(q: Quote) => void>();

  /** Push tick-referenced quote (call from BarReplayer on each real SIP trade print). */
  updateFromTick(symbol: string, refPrice: number, atMs: number): Quote {
    const q = modelQuoteFromRefPrice({
      symbol,
      refPrice,
      atMs,
      quoteSource: "hist-trade+model",
    });
    this.current = q;
    for (const cb of this.listeners) cb(q);
    return q;
  }

  clear(): void {
    this.current = null;
  }

  getCurrent(): Quote | null {
    return this.current ? { ...this.current } : null;
  }

  async getFreshQuote(symbol: string): Promise<Quote> {
    if (!this.current || this.current.symbol !== symbol.toUpperCase()) {
      throw new Error(
        `No historic quote for ${symbol} — wait for replay tick / load session`,
      );
    }
    return { ...this.current };
  }

  subscribeQuotes(_symbol: string, cb: (q: Quote) => void): () => void {
    this.listeners.add(cb);
    if (this.current) cb(this.current);
    return () => this.listeners.delete(cb);
  }
}
