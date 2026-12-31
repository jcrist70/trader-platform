/**
 * The recorded bid and ask at the start of every minute of a stored day (0.42.0): what an order sent when a candle
 * closed would have met. A day's quotes are a hundred megabytes, so they are read once, and what is kept is a few
 * kilobytes in the cell's own cache, made again only when the day's files change. Nothing is made up: a minute
 * without a quote has none.
 */
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { ChartBar } from '@ta/shared';
import { replaceFile } from '@tp/instance';
import { etToEpoch } from '../market/replay.ts';
import { FIELDS, parquetFile } from '../market/tape.ts';
import { readParquet } from '../market/parquet.ts';

/** By the minute it begins, epoch seconds: bid, ask, and how many seconds the quote had stood. */
export type Opens = Map<number, [bid: number, ask: number, age: number]>;
/** Candles this far apart, with no quote either, are a hole in the recording and not a quiet stock. */
export const HOLE_SEC = 300;

const QUOTE = /"bid":\s*([\d.]+).*?"ask":\s*([\d.]+).*?"ts":\s*"([^"]+)"/;
const isQuotes = (n: string) => n === 'quotes.parquet' || /^quotes(\.fill)?\.jsonl(\..*compacting)?$/.test(n);

async function read(symDir: string, files: string[], day: string): Promise<Opens> {
  const [from, to] = [etToEpoch(day, '04:00') / 1000, etToEpoch(day, '16:00') / 1000];
  // The latest quote before each minute begins, whatever order they come in.
  const last = new Map<number, [number, number, number]>();
  const see = (ms: number, bid: number, ask: number) => {
    if (!(bid > 0 && ask >= bid)) return;
    const at = Math.ceil(ms / 60_000) * 60;
    if (at < from || at > to) return;
    const had = last.get(at);
    if (!had || ms >= had[2]) last.set(at, [bid, ask, ms]);
  };
  for (const n of files) {
    if (n === 'quotes.parquet') {
      const { columns, rows } = await readParquet(parquetFile(symDir, 'quotes'), FIELDS.quotes.fields.map((f) => f.key).filter((k) => ['ts', 'bid', 'ask'].includes(k)));
      for (let i = 0; i < rows; i++) see(Number(BigInt(columns.ts![i] as bigint) / 1_000_000n), Number(columns.bid![i]), Number(columns.ask![i]));
      continue;
    }
    for await (const l of createInterface({ input: createReadStream(join(symDir, n), { highWaterMark: 1 << 20 }), crlfDelay: Infinity })) {
      const m = QUOTE.exec(l);
      if (m) see(Date.parse(m[3]!.replace(/(\.\d{3})\d+/, '$1')), Number(m[1]), Number(m[2]));
    }
  }
  const out: Opens = new Map();
  let now: [number, number, number] | undefined;
  for (let t = from; t <= to; t += 60) {
    now = last.get(t) ?? now;
    if (now) out.set(t, [now[0], now[1], Math.round(t - now[2] / 1000)]);
  }
  return out;
}

export async function opensOf(store: string, cache: string, feed: string, day: string, symbol: string): Promise<Opens> {
  const symDir = join(store, 'tapes', feed, day, symbol);
  const files = existsSync(symDir) ? readdirSync(symDir).filter(isQuotes).sort() : [];
  if (!files.length) return new Map();
  const of = files.map((n) => { const s = statSync(join(symDir, n)); return `${n} ${s.size} ${Math.round(s.mtimeMs)}`; }).join('|');
  const file = join(cache, feed, day, `${symbol}.json`);
  try {
    const had = JSON.parse(readFileSync(file, 'utf8')) as { of: string; at: [number, number, number, number][] };
    if (had.of === of) return new Map(had.at.map(([t, b, a, s]) => [t, [b, a, s]]));
  } catch {
    // Not made yet.
  }
  const got = await read(symDir, files, day);
  mkdirSync(join(cache, feed, day), { recursive: true });
  writeFileSync(`${file}.new`, JSON.stringify({ of, at: [...got].map(([t, q]) => [t, ...q]) }));
  replaceFile(`${file}.new`, file);
  return got;
}

/** Candles with the bid and ask they opened at, and the first one after a hole said to be so. */
export function withOpens(bars: ChartBar[], opens: Opens): ChartBar[] {
  if (!opens.size) return bars;
  return bars.map((b, i) => {
    const q = opens.get(b.time);
    const hole = i > 0 && b.time - bars[i - 1]!.time > HOLE_SEC && (!q || q[2] >= HOLE_SEC);
    // A quote that had stood for minutes is not what an order would have met.
    return { ...b, ...(q && q[2] < 60 ? { bid: q[0], ask: q[1] } : {}), ...(hole ? { hole: true as const } : {}) };
  });
}
