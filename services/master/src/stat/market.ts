/**
 * The store, as tradeStat's measures read it (0.17.0): the quote in force at a moment, and a day's candles.
 * A symbol-day's quotes are read once and kept for the next few questions (the last four symbol-days).
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { MarketQuote } from '@tp/contracts';
import { dayBars, feedFor, type DayBar } from '../market/daybars.ts';
import { readTape } from '../market/tape.ts';
import type { MarketData, Quote } from './trades.ts';

type Book = { feed: string; ms: Float64Array; bid: Float64Array; ask: Float64Array; ts: string[] };
const toMs = (iso: string) => Date.parse(iso.replace(/(\.\d{3})\d+/, '$1'));

export class StoreMarket implements MarketData {
  private books = new Map<string, Promise<Book | undefined>>();
  private barCache = new Map<string, Promise<DayBar[]>>();

  constructor(private readonly store: () => string) {}

  /** What is stored for the symbol-day now, so a day filled from history since is read again. */
  private stamp(day: string, symbol: string): string {
    const parts: string[] = [];
    for (const feed of ['sip', 'iex']) {
      const dir = join(this.store(), 'tapes', feed, day, symbol);
      if (!existsSync(dir)) continue;
      for (const f of readdirSync(dir).sort()) {
        const st = statSync(join(dir, f));
        parts.push(`${feed}/${f}:${st.size}:${st.mtimeMs}`);
      }
    }
    return parts.join('|');
  }

  private book(day: string, symbol: string): Promise<Book | undefined> {
    const key = `${day}|${symbol}|${this.stamp(day, symbol)}`;
    let b = this.books.get(key);
    if (!b) {
      b = this.load(day, symbol);
      this.books.set(key, b);
      while (this.books.size > 4) this.books.delete(this.books.keys().next().value as string);
    }
    return b;
  }

  private async load(day: string, symbol: string): Promise<Book | undefined> {
    const feed = feedFor(this.store(), day, symbol);
    if (!feed) return undefined;
    const qs = ((await readTape(join(this.store(), 'tapes', feed, day, symbol), 'quotes')) as unknown as MarketQuote[])
      .filter((q) => q.bid > 0 && q.ask > 0)
      .map((q) => ({ m: toMs(q.ts), q }))
      .sort((a, b) => a.m - b.m);
    const n = qs.length;
    const book: Book = { feed, ms: new Float64Array(n), bid: new Float64Array(n), ask: new Float64Array(n), ts: new Array<string>(n) };
    qs.forEach((x, i) => {
      book.ms[i] = x.m;
      book.bid[i] = x.q.bid;
      book.ask[i] = x.q.ask;
      book.ts[i] = x.q.ts;
    });
    return book;
  }

  /** The last quote at or before `iso`, if one came within the minute before it. */
  async quoteAt(day: string, symbol: string, iso: string): Promise<(Quote & { feed: string }) | undefined> {
    const b = await this.book(day, symbol);
    if (!b || !b.ms.length) return undefined;
    const t = toMs(iso);
    let lo = 0;
    let hi = b.ms.length - 1;
    if (b.ms[0]! > t) return undefined;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (b.ms[mid]! <= t) lo = mid;
      else hi = mid - 1;
    }
    if (t - b.ms[lo]! > 60_000) return undefined;
    return { bid: b.bid[lo]!, ask: b.ask[lo]!, ts: b.ts[lo]!, feed: b.feed };
  }

  bars(day: string, symbol: string): Promise<DayBar[]> {
    const key = `${day}|${symbol}|${this.stamp(day, symbol)}`;
    let b = this.barCache.get(key);
    if (!b) {
      b = dayBars(this.store(), day, symbol).then((r) => r?.bars ?? []);
      this.barCache.set(key, b);
      while (this.barCache.size > 8) this.barCache.delete(this.barCache.keys().next().value as string);
    }
    return b;
  }

  /** Forget what was read (a day still being recorded changes). */
  forget(day: string): void {
    for (const k of [...this.books.keys()]) if (k.startsWith(`${day}|`)) this.books.delete(k);
    for (const k of [...this.barCache.keys()]) if (k.startsWith(`${day}|`)) this.barCache.delete(k);
  }
}
