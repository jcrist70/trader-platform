/**
 * Importing MDX bundles into the market-data store (0.10.0, R0; ADR-0016). An MDX bundle (trading-tools'
 * mdx-embed, MDX-FORMAT.md) is one symbol-session: trades in integer ticks and nanoseconds, 1-minute bars,
 * a manifest with a SHA-256 per file. The bundle is checked against its hashes first; a bundle that does not
 * match is refused.
 *
 * Imported data goes beside any live tape exactly as a history fill does (ADR-0015), marked with its source:
 *
 *   <store>/tapes/<feed>/<day>/<SYMBOL>/trades.fill.jsonl   src "mdx:<bundle id>"
 *   <store>/tapes/<feed>/<day>/<SYMBOL>/bars.fill.jsonl     src "mdx:<bundle id>"
 *   <store>/tapes/<feed>/<day>/fills.jsonl                  { source: "mdx", bundle, sha256, kinds: [trades, bars] }
 *
 * The span covers only the kinds the bundle holds, so a fill from history afterwards fetches just what is
 * missing (quotes, when the bundle has none). Importing the same bundle twice does nothing.
 */
import { createHash } from 'node:crypto';
import { appendFileSync, createReadStream, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { MarketBar, MarketTrade } from '@tp/contracts';
import { sessionOf } from './history.ts';

export interface MdxManifest {
  id: string;
  symbol: string;
  date: string;
  tick_size: { num: number; den: number };
  adjustment?: { mode: string };
  provider?: string;
  request?: { feed?: string; extended?: boolean; withQuotes?: boolean };
  counts?: { trades?: number; quotes?: number };
  session?: { first_trade_ns?: number; last_trade_ns?: number };
  files: Record<string, { sha256: string }>;
}

export interface MdxImport {
  bundle: string;
  feed: 'iex' | 'sip';
  day: string;
  symbol: string;
  trades: number;
  bars: number;
  state: 'imported' | 'already imported' | 'refused';
  reason?: string;
}

export const defaultMdxDir = (env: NodeJS.ProcessEnv = process.env) => env.MDX_DATA_DIR ?? join(env.HOME ?? env.USERPROFILE ?? '', 'Downloads', '_DATA', 'mdx-data');

async function sha256File(file: string): Promise<string> {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(file)) h.update(chunk as Buffer);
  return h.digest('hex');
}

/** Nanoseconds since the epoch as RFC 3339 with all nine digits, the way the live stream gives them. */
export function nsToIso(ns: number | bigint | string): string {
  const n = BigInt(ns);
  const ms = n / 1_000_000n;
  const frac = (n % 1_000_000_000n).toString().padStart(9, '0');
  return new Date(Number(ms)).toISOString().replace(/\.\d{3}Z$/, `.${frac}Z`);
}

/** A price in ticks as a decimal number, without float noise (ticks × num / den, rounded to the tick's decimals). */
export function ticksToPrice(p: number, tick: { num: number; den: number }): number {
  const decimals = Math.max(0, Math.ceil(Math.log10(tick.den / tick.num)) + 2);
  return Number(((p * tick.num) / tick.den).toFixed(decimals));
}

async function* lines(file: string): AsyncGenerator<Record<string, unknown>> {
  const rl = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line) continue;
    try {
      // Nanosecond integers exceed 2^53; keep them exact as strings.
      yield JSON.parse(line.replace(/"t":(\d{16,})/, '"t":"$1"')) as Record<string, unknown>;
    } catch {
      /* skip */
    }
  }
}

export async function importMdxBundle(store: string, bundleDir: string): Promise<MdxImport> {
  const m = JSON.parse(readFileSync(join(bundleDir, 'manifest.json'), 'utf8')) as MdxManifest;
  const feed = m.request?.feed === 'iex' ? 'iex' : 'sip';
  const base: MdxImport = { bundle: m.id, feed, day: m.date, symbol: m.symbol, trades: 0, bars: 0, state: 'refused' };
  if (m.adjustment && m.adjustment.mode !== 'raw') return { ...base, reason: `adjustment ${m.adjustment.mode}: the store keeps raw prices` };
  for (const f of ['trades.jsonl', 'bars/1m.jsonl']) {
    const want = m.files[f]?.sha256;
    if (!want || !existsSync(join(bundleDir, f))) return { ...base, reason: `${f} missing from the bundle` };
    if ((await sha256File(join(bundleDir, f))) !== want) return { ...base, reason: `${f} does not match its SHA-256 in the manifest` };
  }
  const dayDir = join(store, 'tapes', feed, m.date);
  const fills = existsSync(join(dayDir, 'fills.jsonl')) ? readFileSync(join(dayDir, 'fills.jsonl'), 'utf8') : '';
  if (fills.split('\n').some((l) => l.includes(`"bundle":"${m.id}"`))) return { ...base, state: 'already imported' };

  const symDir = join(dayDir, m.symbol);
  mkdirSync(symDir, { recursive: true });
  const src = `mdx:${m.id}`;
  let buf: string[] = [];
  const flush = (file: string) => {
    if (buf.length) appendFileSync(join(symDir, file), buf.join('\n') + '\n');
    buf = [];
  };
  let trades = 0;
  for await (const r of lines(join(bundleDir, 'trades.jsonl'))) {
    const t: MarketTrade & { src: string } = {
      type: 'trade',
      symbol: m.symbol,
      price: ticksToPrice(Number(r.p), m.tick_size),
      size: Number(r.s),
      ts: nsToIso(r.t as string),
      ...(r.x ? { exchange: String(r.x) } : {}),
      ...(Array.isArray(r.c) ? { conditions: (r.c as unknown[]).map(String) } : {}),
      ...(r.i != null ? { id: String(r.i) } : {}),
      src,
    };
    buf.push(JSON.stringify(t));
    trades++;
    if (buf.length >= 10_000) flush('trades.fill.jsonl');
  }
  flush('trades.fill.jsonl');
  let bars = 0;
  for await (const r of lines(join(bundleDir, 'bars', '1m.jsonl'))) {
    const b: MarketBar & { src: string } = {
      type: 'bar',
      symbol: m.symbol,
      t: nsToIso(r.t as string).replace('.000000000Z', 'Z'),
      o: ticksToPrice(Number(r.o), m.tick_size),
      h: ticksToPrice(Number(r.h), m.tick_size),
      l: ticksToPrice(Number(r.l), m.tick_size),
      c: ticksToPrice(Number(r.c), m.tick_size),
      v: Number(r.v),
      ...(r.n != null ? { n: Number(r.n) } : {}),
      ...(r.vw != null ? { vw: Number(((Number(r.vw) * m.tick_size.num) / m.tick_size.den).toFixed(6)) } : {}),
      src,
    };
    buf.push(JSON.stringify(b));
    bars++;
  }
  flush('bars.fill.jsonl');
  // The span the bundle covers: its regular session (bundles are regular-session unless extended).
  const s = sessionOf(m.date);
  appendFileSync(
    join(dayDir, 'fills.jsonl'),
    JSON.stringify({ from: new Date(s.from).toISOString(), to: new Date(s.to).toISOString(), feed, symbols: [m.symbol], kinds: ['trades', 'bars'], source: 'mdx', bundle: m.id, sha256: m.files['trades.jsonl']!.sha256, filledAt: new Date().toISOString() }) + '\n',
  );
  return { ...base, trades, bars, state: 'imported' };
}

/** Every bundle in an MDX data folder (SYMBOL_YYYY-MM-DD.mdx), optionally only some symbols or days. */
export async function importMdx(store: string, dir: string, opts: { symbols?: string[]; days?: string[] } = {}): Promise<MdxImport[]> {
  if (!existsSync(dir)) throw new Error(`no MDX folder at ${dir} (set MDX_DATA_DIR or pass --dir)`);
  const out: MdxImport[] = [];
  for (const name of readdirSync(dir).sort()) {
    const m = /^([A-Z.]+)_(\d{4}-\d{2}-\d{2})\.mdx$/.exec(name);
    if (!m) continue;
    if (opts.symbols?.length && !opts.symbols.includes(m[1]!)) continue;
    if (opts.days?.length && !opts.days.includes(m[2]!)) continue;
    if (!existsSync(join(dir, name, 'manifest.json'))) continue;
    out.push(await importMdxBundle(store, join(dir, name)));
  }
  return out;
}
