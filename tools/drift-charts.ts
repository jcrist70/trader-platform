/**
 * Chart drift (0.11.3, ADR-0017): one recorded day's 1-minute candles from each tool, compared minute by minute
 * with the day tape's own bars. Builders: drift/charts/builders.ts.
 *
 *   pnpm drift charts --day 2026-12-22 [--feed sip] [--symbol RGTI]  a day tape in the store
 *   pnpm drift charts --golden <id>                                    a golden tape
 *   pnpm drift charts --synthetic                                      a seeded made-up December day
 *   --out <dir> (default proofs/drift)
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { storeRoot } from '@tp/instance';
import { type Candle, type DayTape, fromPrints, mdxEmbed, replayLoad, traderChart } from '../drift/charts/builders.ts';
import { etOffset } from '../drift/speeds/harness.ts';
import { liveAndFill } from '../drift/speeds/session.ts';
import { verifyVendored } from './drift-engines.ts';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function lines(file: string): Record<string, unknown>[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

export function loadDay(symbolDir: string, day: string, symbol: string): DayTape {
  const off = etOffset(day);
  const open = Date.parse(`${day}T09:30:00${off}`);
  const close = Date.parse(`${day}T16:00:00${off}`);
  const trades: DayTape['trades'] = [];
  for (const r of liveAndFill(symbolDir, 'trades')) trades.push({ tMs: Date.parse(String(r.ts)), p: Number(r.price), s: Number(r.size), ...(Array.isArray(r.conditions) ? { c: r.conditions as string[] } : {}) });
  trades.sort((a, b) => a.tMs - b.tMs);
  const quotes: DayTape['quotes'] = [];
  for (const r of liveAndFill(symbolDir, 'quotes')) if (Number(r.bid) > 0 && Number(r.ask) >= Number(r.bid)) quotes.push({ tMs: Date.parse(String(r.ts)), bid: Number(r.bid), ask: Number(r.ask) });
  quotes.sort((a, b) => a.tMs - b.tMs);
  const bars = new Map<number, Candle>();
  const sources = new Set<string>();
  for (const f of ['bars.jsonl', 'bars.fill.jsonl'])
    for (const r of lines(join(symbolDir, f))) {
      const time = Date.parse(String(r.t)) / 1000;
      bars.set(time, { time, o: Number(r.o), h: Number(r.h), l: Number(r.l), c: Number(r.c), v: Number(r.v) });
      sources.add(f === 'bars.jsonl' ? 'Alpaca live stream' : String(r.src ?? 'history').startsWith('mdx:') ? 'mdx-embed (MDX bundle)' : 'Alpaca history');
    }
  return { symbol, day, open, close, bars: [...bars.values()].sort((a, b) => a.time - b.time), barsSource: [...sources].join(' + ') || 'none', trades, quotes };
}

/** A December day (New York on standard time): pre-market and regular trades, odd lots off the market, quotes. */
export function syntheticDay(): DayTape {
  const day = '2026-12-17';
  const open = Date.parse(`${day}T14:30:00Z`);
  const close = Date.parse(`${day}T21:00:00Z`);
  let seed = 11;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const trades: DayTape['trades'] = [];
  const quotes: DayTape['quotes'] = [];
  let p = 15;
  for (let t = open - 60 * 60_000; t < close; t += Math.floor(200 + rnd() * 2500)) {
    p = Math.max(1, Math.round((p + (rnd() - 0.5) * 0.03) * 100) / 100);
    const odd = rnd() < 0.05;
    trades.push({ tMs: t, p: odd ? Math.round((p + (rnd() < 0.5 ? -0.05 : 0.05)) * 100) / 100 : p, s: odd ? 1 + Math.floor(rnd() * 99) : 100 + Math.floor(rnd() * 400), c: odd ? ['@', 'I'] : ['@'] });
    quotes.push({ tMs: t - 50, bid: Math.round((p - 0.01) * 100) / 100, ask: p });
  }
  // The tape's bars: Alpaca's rule for odd lots (no effect on high, low or last), all prints in volume.
  const bars = fromPrints(trades, (t) => ({ ohlc: !(t.c ?? []).includes('I'), vol: true }));
  return { symbol: 'SYNTH', day, open, close, bars, barsSource: 'made-up, odd lots excluded from OHLC as Alpaca does', trades, quotes };
}

export interface BuilderResult {
  name: string;
  note: string;
  /** Minutes of the regular session the builder has, and the reference has. */
  sessionMinutes: number;
  missing: number;
  outside: number;
  /** Minutes where open, high, low or close differ from the reference by half a cent or more. */
  differ: { o: number; h: number; l: number; c: number; any: number };
  maxDiff: number;
  volumePct: number | null;
  firstLast: [string, string];
  examples: string[];
}
export interface ChartDrift {
  generatedAt: string;
  tape: { source: string; symbol: string; day: string; barsSource: string; bars: number; trades: number; quotes: number };
  builders: BuilderResult[];
}

const et = (sec: number) => new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hour12: false }).format(sec * 1000);

export function compare(name: string, note: string, built: Candle[], tape: DayTape): BuilderResult {
  const inSession = (b: Candle) => b.time * 1000 >= tape.open && b.time * 1000 < tape.close;
  const ref = new Map(tape.bars.filter(inSession).map((b) => [b.time, b]));
  const mine = new Map(built.filter(inSession).map((b) => [b.time, b]));
  const differ = { o: 0, h: 0, l: 0, c: 0, any: 0 };
  let maxDiff = 0;
  let vRef = 0;
  let vMine = 0;
  const examples: string[] = [];
  for (const [t, r] of ref) {
    const m = mine.get(t);
    if (!m) continue;
    vRef += r.v;
    vMine += m.v;
    let any = false;
    for (const k of ['o', 'h', 'l', 'c'] as const) {
      const d = Math.abs(m[k] - r[k]);
      if (d >= 0.005 - 1e-9) {
        differ[k]++;
        any = true;
        maxDiff = Math.max(maxDiff, d);
      }
    }
    if (any) {
      differ.any++;
      if (examples.length < 3) examples.push(`${et(t)}: ${[m.o, m.h, m.l, m.c].map((x) => x.toFixed(2)).join('/')} vs ${[r.o, r.h, r.l, r.c].map((x) => x.toFixed(2)).join('/')}`);
    }
  }
  const all = built.map((b) => b.time).sort((a, b) => a - b);
  return {
    name,
    note,
    sessionMinutes: mine.size,
    missing: [...ref.keys()].filter((t) => !mine.has(t)).length,
    outside: built.filter((b) => !inSession(b)).length,
    differ,
    maxDiff: Math.round(maxDiff * 10000) / 10000,
    volumePct: vRef > 0 ? Math.round(((vMine - vRef) / vRef) * 10000) / 100 : null,
    firstLast: all.length ? [et(all[0]!), et(all.at(-1)!)] : ['—', '—'],
    examples,
  };
}

export async function chartDrift(tape: DayTape, source: string): Promise<ChartDrift> {
  verifyVendored();
  const builders: BuilderResult[] = [];
  builders.push(compare('tape', `the day tape's own bars (${tape.barsSource}); the reference`, tape.bars, tape));
  builders.push(compare('all prints', 'every trade, no condition filter', fromPrints(tape.trades), tape));
  builders.push(compare('mdx-embed', 'trading-tools buildBars with its bar rules (numeric condition codes)', mdxEmbed(tape.trades), tape));
  const trader = await traderChart(tape);
  if (trader) builders.push(compare('Trader v01 chart', 'live candle from quote mids merged with polled bars (chartBars.ts)', trader, tape));
  for (const app of ['tutor', 'agent'] as const) {
    const r = await replayLoad(app, tape);
    builders.push(compare(`${app === 'tutor' ? 'tradeTutor' : 'tradeAgent'} v01 replay`, `bars its replay loads for the day (alpacaBars.ts); asked Alpaca for ${r.requested.from.slice(11, 16)}–${r.requested.to.slice(11, 16)} UTC`, r.bars, tape));
  }
  return { generatedAt: new Date().toISOString(), tape: { source, symbol: tape.symbol, day: tape.day, barsSource: tape.barsSource, bars: tape.bars.length, trades: tape.trades.length, quotes: tape.quotes.length }, builders };
}

export function toMarkdown(r: ChartDrift): string {
  const ref = r.builders[0]!;
  return [
    '# Chart drift: the 1-minute candles each tool builds',
    '',
    `Generated ${r.generatedAt} by \`pnpm drift charts\` (ADR-0017). Day: ${r.tape.source}, ${r.tape.symbol} ${r.tape.day} (${r.tape.bars} bars from ${r.tape.barsSource}, ${r.tape.trades.toLocaleString('en-US')} trades, ${r.tape.quotes.toLocaleString('en-US')} quotes). Each builder's candles are compared minute by minute with the tape's own bars over the regular session (09:30–16:00 New York time, ${ref.sessionMinutes} minutes). A difference is half a cent or more.`,
    '',
    '| Builder | Minutes it draws (first–last, ET) | Session minutes missing | Minutes outside the session | Minutes that differ (open / high / low / close) | Largest difference | Volume vs tape |',
    '|---|---|---|---|---|---|---|',
    ...r.builders.map((b) => `| **${b.name}**: ${b.note} | ${b.sessionMinutes + b.outside} (${b.firstLast[0]}–${b.firstLast[1]}) | ${b.missing} | ${b.outside} | ${b.differ.any} (${b.differ.o} / ${b.differ.h} / ${b.differ.l} / ${b.differ.c}) | ${b.maxDiff ? `$${b.maxDiff.toFixed(2)}` : '—'} | ${b.volumePct == null ? '—' : `${b.volumePct >= 0 ? '+' : ''}${b.volumePct}%`} |`),
    '',
    '## Examples (builder vs tape, open/high/low/close)',
    '',
    ...r.builders.filter((b) => b.examples.length).flatMap((b) => [`- ${b.name}: ${b.examples.join('; ')}`]),
    '',
    r.tape.quotes ? '' : 'Trader v01’s chart needs quotes for the day (its live candle is drawn from quote mids); this tape has none, so it is not in the table. `pnpm tapes fill` fetches them.',
    '',
  ].join('\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (k: string) => {
    const i = process.argv.indexOf(k);
    return i > 0 ? process.argv[i + 1] : undefined;
  };
  const out = resolve(arg('--out') ?? join(REPO, 'proofs', 'drift'));
  try {
    let tape: DayTape;
    let source: string;
    if (process.argv.includes('--synthetic')) {
      tape = syntheticDay();
      source = 'a seeded made-up December day';
    } else if (arg('--golden')) {
      const dir = join(storeRoot(), 'golden', arg('--golden')!);
      const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as { day: string; symbols: string[] };
      const symbol = arg('--symbol') ?? m.symbols[0]!;
      tape = loadDay(join(dir, symbol), m.day, symbol);
      source = `golden tape ${arg('--golden')}`;
    } else if (arg('--day')) {
      const feed = arg('--feed') ?? 'sip';
      const dayDir = join(storeRoot(), 'tapes', feed, arg('--day')!);
      const symbol = arg('--symbol') ?? (existsSync(dayDir) ? readdirSync(dayDir).find((n) => /^[A-Z.]+$/.test(n)) : undefined);
      if (!symbol) throw new Error(`no recording in ${dayDir}`);
      tape = loadDay(join(dayDir, symbol), arg('--day')!, symbol);
      source = `${feed.toUpperCase()} day tape in the store`;
    } else throw new Error('usage: pnpm drift charts --day YYYY-MM-DD [--feed sip] [--symbol S] | --golden <id> | --synthetic');
    if (!tape.bars.length) throw new Error(`the tape has no bars to compare with (${tape.day})`);
    const r = await chartDrift(tape, source);
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'charts.json'), JSON.stringify(r, null, 2) + '\n');
    writeFileSync(join(out, 'charts.md'), toMarkdown(r));
    console.log(`${r.builders.length - 1} builders against ${r.tape.symbol} ${r.tape.day}: ${r.builders.slice(1).filter((b) => b.differ.any || b.missing).length} draw different candles → ${join(out, 'charts.md')}`);
    for (const b of r.builders.slice(1)) console.log(`  ${b.name.padEnd(22)} ${b.differ.any} minutes differ, ${b.missing} missing, ${b.outside} outside the session`);
    process.exit(0);
  } catch (err) {
    console.error((err as Error).message);
    process.exit(1);
  }
}
