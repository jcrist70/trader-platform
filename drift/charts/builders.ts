/**
 * The 1-minute candles each tool builds from the same recorded day (0.11.3, ADR-0017).
 *
 *   tape          the day tape's own bars (Alpaca's, from the live stream or history, or an MDX bundle's)
 *   all prints    every trade, no condition filter: what a tool that just aggregates prints draws
 *   mdx-embed     trading-tools' buildBars and DEFAULT_BAR_RULES, ported line for line (canonical.js)
 *   Trader v01    its chart: a live candle from quote mids (applyQuoteToLastBar), merged with Alpaca's polled
 *                 bars (mergePolledBars) as the desk does on every poll, run from the vendored chartBars.ts
 *   tradeTutor v01 / tradeAgent v01   the bars their replay loads for the day (fetchAlpacaSessionBars, run
 *                 from the vendored source against a stand-in for Alpaca that serves the tape's bars)
 */
export interface Candle {
  time: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}
export interface DayTape {
  symbol: string;
  day: string;
  /** Regular session, epoch ms. */
  open: number;
  close: number;
  bars: Candle[];
  barsSource: string;
  trades: { tMs: number; p: number; s: number; c?: string[] }[];
  quotes: { tMs: number; bid: number; ask: number }[];
}

const v01 = (rel: string) => import(new URL(`../v01/${rel}`, import.meta.url).href);

export function fromPrints(trades: DayTape['trades'], keep: (t: DayTape['trades'][number]) => { ohlc: boolean; vol: boolean } = () => ({ ohlc: true, vol: true })): Candle[] {
  const out = new Map<number, Candle & { n: number }>();
  for (const t of trades) {
    const time = Math.floor(t.tMs / 60_000) * 60;
    const k = keep(t);
    let b = out.get(time);
    if (!b) out.set(time, (b = { time, o: NaN, h: -Infinity, l: Infinity, c: NaN, v: 0, n: 0 }));
    if (k.vol) b.v += t.s;
    if (k.ohlc) {
      if (Number.isNaN(b.o)) b.o = t.p;
      b.h = Math.max(b.h, t.p);
      b.l = Math.min(b.l, t.p);
      b.c = t.p;
      b.n++;
    }
  }
  return [...out.values()].filter((b) => b.n > 0).map(({ n: _n, ...b }) => b).sort((a, b) => a.time - b.time);
}

/** trading-tools mdx-embed src/core/canonical.js DEFAULT_BAR_RULES (bar_rules 1.0.0, as in the bundles' manifests). */
export const MDX_EMBED_RULES = {
  ohlcExcludeConditions: ['4', '5', '7', '8', '9', '10', '11', '12', '13', '15', '16', '17', '20', '21', '22', '29', '32', '33', '38', '46', '52', '53'],
  volumeExcludeConditions: ['15', '16', '38'],
};
export function mdxEmbed(trades: DayTape['trades']): Candle[] {
  return fromPrints(trades, (t) => ({
    ohlc: !(t.c ?? []).some((x) => MDX_EMBED_RULES.ohlcExcludeConditions.includes(String(x))),
    vol: !(t.c ?? []).some((x) => MDX_EMBED_RULES.volumeExcludeConditions.includes(String(x))),
  }));
}

export async function traderChart(tape: DayTape): Promise<Candle[] | null> {
  if (!tape.quotes.length) return null;
  const cb = await v01('trader/src/renderer/ui/chartBars.ts');
  type CB = { time: number; open: number; high: number; low: number; close: number; volume: number };
  const polled: CB[] = tape.bars.map((b) => ({ time: b.time, open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v }));
  // The desk seeds the series from the REST bars, then paints each quote into the last bar (a new minute starts
  // a flat bar at the mid), and merges each poll in. Seed with the first bar; merge all polled bars at the end,
  // which is what the chart holds once every minute has been polled.
  let live: CB[] = polled.length ? [{ ...polled[0]! }] : [];
  for (const q of tape.quotes) live = cb.applyQuoteToLastBar(live, { symbol: tape.symbol, bid: q.bid, ask: q.ask, ts: q.tMs }, q.tMs);
  const merged: CB[] = cb.mergePolledBars(live, polled);
  return merged.map((b) => ({ time: b.time, o: b.open, h: b.high, l: b.low, c: b.close, v: b.volume }));
}

/** The bars tradeTutor's or tradeAgent's replay loads for the day, from its own code, served the tape's bars. */
export async function replayLoad(app: 'tutor' | 'agent', tape: DayTape): Promise<{ bars: Candle[]; requested: { from: string; to: string } }> {
  const mod = await v01(`${app}/packages/market-replay/src/alpacaBars.ts`);
  const realFetch = globalThis.fetch;
  let requested = { from: '', to: '' };
  globalThis.fetch = (async (input: string | URL) => {
    const u = new URL(String(input));
    const start = Date.parse(u.searchParams.get('start')!);
    const end = Date.parse(u.searchParams.get('end')!);
    requested = { from: new Date(start).toISOString(), to: new Date(end).toISOString() };
    const bars = tape.bars.filter((b) => b.time * 1000 >= start && b.time * 1000 < end).map((b) => ({ t: new Date(b.time * 1000).toISOString(), o: b.o, h: b.h, l: b.l, c: b.c, v: b.v }));
    return new Response(JSON.stringify({ bars, next_page_token: null }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  try {
    const r = await mod.fetchAlpacaSessionBars({ key: 'k', secret: 's', dataRestUrl: 'https://data.example' }, tape.symbol, tape.day, '1Min');
    return { bars: (r.rthBars as { time: number; open: number; high: number; low: number; close: number; volume: number }[]).map((b) => ({ time: b.time, o: b.open, h: b.high, l: b.low, c: b.close, v: b.volume })), requested };
  } finally {
    globalThis.fetch = realFetch;
  }
}
