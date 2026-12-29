/**
 * Filling recordings from Alpaca's history (0.9.4, ADR-0015). The master holds the market-data key, so the
 * master fetches. One operation, `fill`: a day's gaps are the parts of the regular session (09:30–16:00
 * ET) that neither the live recording nor an earlier fill covers. A day never recorded is all gap, so
 * fetching a past day is the same operation.
 *
 * For each gap and symbol, trades, quotes, and 1-minute bars are fetched on the day's own feed (a day never
 * mixes IEX and SIP) and appended to files beside the live tape, which is never rewritten:
 *
 *   <store>/tapes/<feed>/<day>/<SYMBOL>/{trades,quotes,bars}.fill.jsonl   records with src "history", no rx
 *   <store>/tapes/<feed>/<day>/fills.jsonl                                 one line per filled span
 *
 * Plans: with SIP on the key there is no restriction; without it, SIP data younger than 15 minutes is not
 * asked for (Alpaca refuses it), and calls stay under 200 a minute.
 */
import { extend, relOf } from '../catalog/summary.ts';
import { randomUUID } from 'node:crypto';
import { appendFileSync, closeSync, createReadStream, createWriteStream, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, statSync, unlinkSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { join } from 'node:path';
import type { HistoryJob } from '@tp/contracts';
import { AlpacaRestError, type DataKeys, type Feed, isNoSip, normBar, normQuote, normTrade } from './alpaca.ts';
import { etToEpoch } from './replay.ts';
import { readCompacted } from './tape.ts';

export interface Span {
  from: number;
  to: number;
}

/** 09:30–16:00 ET on a New York date, as epoch ms. */
export const sessionOf = (day: string): Span => ({ from: etToEpoch(day, '09:30'), to: etToEpoch(day, '16:00') });

const ms = (iso: string) => Date.parse(iso.replace(/(\.\d{3})\d+/, '$1'));

function jsonLines(file: string): Record<string, unknown>[] {
  if (!existsSync(file)) return [];
  const out: Record<string, unknown>[] = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line) continue;
    try {
      out.push(JSON.parse(line) as Record<string, unknown>);
    } catch {
      /* a line cut short */
    }
  }
  return out;
}

/** The last complete JSON line of a file, read from its end (tapes can be large). */
function lastLine(file: string): Record<string, unknown> | undefined {
  if (!existsSync(file)) return undefined;
  const fd = openSync(file, 'r');
  try {
    const size = fstatSync(fd).size;
    const len = Math.min(size, 64 * 1024);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').split('\n').filter(Boolean).reverse();
    for (const l of lines) {
      try {
        return JSON.parse(l) as Record<string, unknown>;
      } catch {
        /* partial */
      }
    }
  } finally {
    closeSync(fd);
  }
  return undefined;
}

/** When the live stream was recording this day (from segments.jsonl); a recording still open runs to the last thing received. */
export function liveSpans(dayDir: string): Span[] {
  const out: Span[] = [];
  let start: number | undefined;
  for (const s of jsonLines(join(dayDir, 'segments.jsonl'))) {
    const t = ms(String(s.ts));
    if (s.event === 'start') start ??= t;
    else if (s.event === 'stop' && start !== undefined) {
      out.push({ from: start, to: t });
      start = undefined;
    }
  }
  if (start !== undefined) {
    let last = start;
    if (existsSync(dayDir))
      for (const sym of readdirSync(dayDir)) {
        const d = join(dayDir, sym);
        if (!statSync(d).isDirectory()) continue;
        for (const f of ['trades.jsonl', 'quotes.jsonl']) {
          const l = lastLine(join(d, f));
          if (l?.rx) last = Math.max(last, ms(String(l.rx)));
        }
      }
    // A compacted day keeps the latest arrival time per symbol in compacted.json (0.13.0).
    for (const rx of Object.values(readCompacted(dayDir)?.lastRx ?? {})) last = Math.max(last, ms(rx));
    out.push({ from: start, to: last });
  }
  return out;
}

/** Leftovers of a fill that was cut short: never read, removed before the next fill writes. */
export function clearParts(dir: string): void {
  if (!existsSync(dir)) return;
  for (const f of readdirSync(dir)) if (f.endsWith('.fill.jsonl.part')) unlinkSync(join(dir, f));
}

export type Kind = 'trades' | 'quotes' | 'bars';
export const KINDS: Kind[] = ['trades', 'quotes', 'bars'];

/** Spans filled from history or imported (MDX). A span lists the kinds it holds; none listed means all. */
export function filledSpans(dayDir: string): (Span & { symbols: string[]; kinds: Kind[] })[] {
  return jsonLines(join(dayDir, 'fills.jsonl')).map((f) => ({ from: ms(String(f.from)), to: ms(String(f.to)), symbols: (f.symbols as string[]) ?? [], kinds: (f.kinds as Kind[] | undefined) ?? KINDS }));
}

/**
 * The parts of `window` where some kind is missing, each with the kinds missing there: live spans cover
 * every kind; a filled or imported span covers the kinds it lists.
 */
export function kindGaps(window: Span, live: Span[], filled: (Span & { kinds: Kind[] })[]): (Span & { kinds: Kind[] })[] {
  const out: (Span & { kinds: Kind[] })[] = [];
  const per = new Map<Kind, Span[]>(KINDS.map((k) => [k, gapsIn(window, [...live, ...filled.filter((f) => f.kinds.includes(k))])]));
  const cuts = [...new Set([window.from, window.to, ...[...per.values()].flat().flatMap((g) => [g.from, g.to])])].sort((a, b) => a - b);
  for (let i = 0; i + 1 < cuts.length; i++) {
    const a = cuts[i]!;
    const b = cuts[i + 1]!;
    const kinds = KINDS.filter((k) => per.get(k)!.some((g) => g.from <= a && g.to >= b));
    if (!kinds.length) continue;
    const prev = out[out.length - 1];
    if (prev && prev.to === a && prev.kinds.join() === kinds.join()) prev.to = b;
    else out.push({ from: a, to: b, kinds });
  }
  return out;
}

/** The parts of `window` no span covers. */
export function gapsIn(window: Span, covered: Span[]): Span[] {
  const gaps: Span[] = [];
  let cursor = window.from;
  for (const c of [...covered].sort((a, b) => a.from - b.from)) {
    if (c.to <= cursor || c.from >= window.to) continue;
    if (c.from > cursor) gaps.push({ from: cursor, to: Math.min(c.from, window.to) });
    cursor = Math.max(cursor, Math.min(c.to, window.to));
  }
  if (cursor < window.to) gaps.push({ from: cursor, to: window.to });
  // Gaps under a second are the seam between two recordings, not missing data.
  return gaps.filter((g) => g.to - g.from >= 1000);
}

type Raw = Record<string, unknown>;

export interface HistoryOptions {
  base: string;
  keys: () => DataKeys | undefined;
  /** True when the key's plan includes SIP (the live stream runs on SIP without a fallback). */
  sipPlan: () => boolean;
  log: (event: string, fields?: Record<string, unknown>) => void;
  /** Calls per minute; default 190 without SIP on the plan (Alpaca allows 200), 9000 with it. */
  rpm?: number;
  now?: () => number;
}

export class History {
  private readonly jobs: HistoryJob[] = [];
  private running = false;
  private lastCall = 0;

  constructor(
    private readonly store: string,
    private readonly opts: HistoryOptions,
    private readonly publish: (job: HistoryJob) => void,
  ) {}

  list(): HistoryJob[] {
    return [...this.jobs].reverse();
  }

  get(id: string): HistoryJob | undefined {
    return this.jobs.find((j) => j.id === id);
  }

  /**
   * The gaps of a day for the given symbols: what a fill would fetch. With `warmup` (0.16.6, the tutor), also
   * the 1-minute bars of 04:00–09:30 ET that are neither recorded nor filled: the indicators' warm-up.
   */
  plan(feed: Feed, day: string, symbols?: string[], opts: { warmup?: boolean } = {}): { symbols: string[]; gaps: (Span & { kinds: Kind[] })[]; recordedBefore: boolean } {
    const dir = join(this.store, 'tapes', feed, day);
    const recorded = existsSync(dir) ? readdirSync(dir).filter((s) => statSync(join(dir, s)).isDirectory()) : [];
    const syms = (symbols?.length ? symbols.map((s) => s.toUpperCase()) : recorded).sort();
    const filled = filledSpans(dir).filter((f) => syms.every((s) => f.symbols.includes(s)));
    const gaps = kindGaps(sessionOf(day), liveSpans(dir), filled);
    if (opts.warmup) {
      const pre = { from: etToEpoch(day, '04:00'), to: etToEpoch(day, '09:30') };
      const preGaps = kindGaps(pre, liveSpans(dir), filled)
        .map((g) => ({ ...g, kinds: g.kinds.filter((k) => k === 'bars') }))
        .filter((g) => g.kinds.length && g.to - g.from >= 60_000);
      gaps.unshift(...preGaps);
    }
    return { symbols: syms, gaps, recordedBefore: recorded.length > 0 };
  }

  fill(feed: Feed, day: string, symbols: string[] | undefined, reason: 'manual' | 'after-close', opts: { warmup?: boolean } = {}): HistoryJob {
    const p = this.plan(feed, day, symbols, opts);
    if (!p.symbols.length) throw new Error(`nothing recorded on ${day} (${feed.toUpperCase()}): name the symbols to fetch`);
    const job: HistoryJob = {
      id: `${Date.now()}-${randomUUID().slice(0, 8)}`,
      feed,
      day,
      symbols: p.symbols,
      reason,
      state: p.gaps.length ? 'queued' : 'done',
      gaps: p.gaps.map((g) => ({ from: new Date(g.from).toISOString(), to: new Date(g.to).toISOString(), ...(g.kinds.length < KINDS.length ? { kinds: g.kinds } : {}) })),
      counts: { trades: 0, quotes: 0, bars: 0 },
      createdAt: new Date().toISOString(),
      ...(p.gaps.length ? {} : { endedAt: new Date().toISOString(), note: 'nothing to fill: the regular session is covered' }),
    };
    this.jobs.push(job);
    this.publish(job);
    void this.next();
    return job;
  }

  private async next(): Promise<void> {
    if (this.running) return;
    const job = this.jobs.find((j) => j.state === 'queued');
    if (!job) return;
    this.running = true;
    try {
      await this.run(job);
    } finally {
      this.running = false;
      void this.next();
    }
  }

  private async call<T>(path: string, keys: DataKeys): Promise<T> {
    const rpm = this.opts.rpm ?? (this.opts.sipPlan() ? 9000 : 190);
    for (let attempt = 0; ; attempt++) {
      const wait = this.lastCall + 60_000 / rpm - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      this.lastCall = Date.now();
      const res = await fetch(`${this.opts.base}${path}`, { headers: { 'APCA-API-KEY-ID': keys.keyId, 'APCA-API-SECRET-KEY': keys.secret, accept: 'application/json' }, signal: AbortSignal.timeout(30_000) });
      const text = await res.text();
      if (res.status === 429 && attempt < 5) {
        await new Promise((r) => setTimeout(r, Number(res.headers.get('retry-after') ?? 60) * 1000));
        continue;
      }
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
  }

  private async fetchAll(kind: 'trades' | 'quotes' | 'bars', symbol: string, feed: Feed, from: number, to: number, keys: DataKeys, onPage: (rows: Raw[]) => void): Promise<void> {
    let token: string | undefined;
    for (;;) {
      const q = new URLSearchParams({ start: new Date(from).toISOString(), end: new Date(to).toISOString(), limit: '10000', feed, sort: 'asc', ...(kind === 'bars' ? { timeframe: '1Min', adjustment: 'raw' } : {}) });
      if (token) q.set('page_token', token);
      const r = await this.call<Record<string, unknown>>(`/v2/stocks/${encodeURIComponent(symbol)}/${kind}?${q}`, keys);
      onPage(((r[kind] as Raw[] | null) ?? []) as Raw[]);
      token = (r.next_page_token as string | null) ?? undefined;
      if (!token) return;
    }
  }

  private async run(job: HistoryJob): Promise<void> {
    const keys = this.opts.keys();
    if (!keys) {
      Object.assign(job, { state: 'failed', error: 'no market-data key: pnpm secrets import', endedAt: new Date().toISOString() });
      return this.publish(job);
    }
    Object.assign(job, { state: 'running', startedAt: new Date().toISOString() });
    this.publish(job);
    const dayDir = join(this.store, 'tapes', job.feed, job.day);
    const now = (this.opts.now ?? Date.now)();
    // Without SIP on the plan, Alpaca refuses SIP data younger than 15 minutes: leave that part for later.
    // The master may not know the plan yet (it learns it when the stream refuses SIP); a refusal here teaches
    // the same thing, and the gap is fetched again up to the limit (0.11.3).
    let limit = job.feed === 'sip' && !this.opts.sipPlan() ? now - 15 * 60_000 - 60_000 : now;
    try {
      for (const g of job.gaps) {
        const gap = async () => {
          const kinds = (g.kinds ?? KINDS) as Kind[];
          const from = Date.parse(g.from);
          const to = Math.min(Date.parse(g.to), limit);
          if (to <= from) {
            job.note = 'part of a gap is younger than 15 minutes; SIP without the subscription allows it later';
            return;
          }
          // Rows go to *.fill.jsonl.part first and join the fill file only when the whole gap is fetched, just
          // before its span is recorded: a fill cut short (a restart) leaves only parts, removed when it runs again.
          const parts: [string, string][] = [];
          for (const symbol of job.symbols) {
            const dir = join(dayDir, symbol);
            mkdirSync(dir, { recursive: true });
            clearParts(dir);
            const append = (file: string, rows: string[]) => {
              if (!rows.length) return;
              const part = join(dir, `${file}.part`);
              if (!parts.some(([p]) => p === part)) parts.push([part, join(dir, file)]);
              appendFileSync(part, rows.join('\n') + '\n');
            };
            if (kinds.includes('trades')) await this.fetchAll('trades', symbol, job.feed, from, to, keys, (rows) => {
              append('trades.fill.jsonl', rows.map((r) => JSON.stringify({ ...normTrade({ ...r, T: 't', S: symbol }), src: 'history' })));
              job.counts.trades += rows.length;
            });
            if (kinds.includes('quotes')) await this.fetchAll('quotes', symbol, job.feed, from, to, keys, (rows) => {
              append('quotes.fill.jsonl', rows.map((r) => JSON.stringify({ ...normQuote({ ...r, T: 'q', S: symbol }), src: 'history' })));
              job.counts.quotes += rows.length;
            });
            // Bars whose minute starts in the gap.
            if (kinds.includes('bars')) await this.fetchAll('bars', symbol, job.feed, from, to, keys, (rows) => {
              const inGap = rows.filter((r) => {
                const t = ms(String(r.t));
                return t >= from && t < to;
              });
              append('bars.fill.jsonl', inGap.map((r) => JSON.stringify({ ...normBar({ ...r, T: 'b', S: symbol } as Raw & { T: string }), src: 'history' })));
              job.counts.bars += inGap.length;
            });
            this.publish(job);
          }
          for (const [part, file] of parts) {
            await pipeline(createReadStream(part), createWriteStream(file, { flags: 'a' }));
            unlinkSync(part);
            // Counted as it joins the fill file (0.24.0): only the rows just added are read.
            await extend(this.store, relOf(this.store, file)).catch(() => undefined);
          }
          mkdirSync(dayDir, { recursive: true });
          appendFileSync(join(dayDir, 'fills.jsonl'), JSON.stringify({ from: new Date(from).toISOString(), to: new Date(to).toISOString(), feed: job.feed, symbols: job.symbols, kinds, source: 'history', filledAt: new Date().toISOString(), reason: job.reason, job: job.id }) + '\n');
        };
        const counts = { ...job.counts };
        try {
          await gap();
        } catch (err) {
          if (!(job.feed === 'sip' && limit === now && isNoSip(err))) throw err;
          limit = now - 15 * 60_000 - 60_000;
          job.counts = counts;
          await gap();
        }
      }
      Object.assign(job, { state: 'done', endedAt: new Date().toISOString() });
      this.opts.log('history_fill', { id: job.id, feed: job.feed, day: job.day, symbols: job.symbols, gaps: job.gaps.length, counts: job.counts });
    } catch (err) {
      const message = isNoSip(err) ? `${(err as Error).message} (this key's plan has no SIP; fill on the IEX feed, or wait 15 minutes)` : (err as Error).message;
      Object.assign(job, { state: 'failed', error: message, endedAt: new Date().toISOString() });
      this.opts.log('history_fill_error', { id: job.id, message });
    }
    this.publish(job);
  }
}
