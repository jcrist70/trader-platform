/**
 * One stored day's 1-minute bars for a symbol (0.17.0, moved out of the hub's /v1/replay/bars so tradeStat
 * uses the same candles): the recorded bars, or, when none were recorded, bars built from the recorded
 * trades. Nothing is fetched here.
 */
import { join } from 'node:path';
import type { MarketBar, MarketTrade } from '@tp/contracts';
import { replayDays } from './replay.ts';
import { readTape } from './tape.ts';

export interface DayBar {
  t: string;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

/** The feed a stored day is read from: the one asked for, else the store's own choice for that day (SIP first). */
export function feedFor(store: string, day: string, symbol: string, feed?: string | null): string | undefined {
  return feed ?? replayDays(store).find((d) => d.day === day && d.symbols.includes(symbol))?.feed;
}

export async function dayBars(store: string, day: string, symbol: string, feed?: string | null): Promise<{ feed: string; source: string; bars: DayBar[] } | undefined> {
  const f = feedFor(store, day, symbol, feed);
  if (!f) return undefined;
  const dir = join(store, 'tapes', f, day, symbol);
  const byT = new Map<string, DayBar>();
  for (const b of (await readTape(dir, 'bars')) as unknown as MarketBar[]) byT.set(b.t, { t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v });
  let source = 'recorded bars';
  if (!byT.size) {
    source = 'built from recorded trades';
    for (const t of (await readTape(dir, 'trades')) as unknown as MarketTrade[]) {
      const ms = Date.parse(t.ts.replace(/(\.\d{3})\d+/, '$1'));
      const key = new Date(Math.floor(ms / 60_000) * 60_000).toISOString().replace('.000Z', 'Z');
      const b = byT.get(key);
      if (!b) byT.set(key, { t: key, o: t.price, h: t.price, l: t.price, c: t.price, v: t.size });
      else Object.assign(b, { h: Math.max(b.h, t.price), l: Math.min(b.l, t.price), c: t.price, v: b.v + t.size });
    }
  }
  return { feed: f, source, bars: [...byT.values()].sort((a, b) => Date.parse(a.t) - Date.parse(b.t)) };
}
