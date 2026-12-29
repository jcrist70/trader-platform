/**
 * Session recorder (0.6.0, ADR-0011): writes everything the market hub receives for the watch list —
 * every trade, every raw quote (before coalescing), every bar — into the market-data store, with the
 * time each event arrived. Append-only JSON lines, one folder per feed, New York trading date, and
 * symbol. One store per machine, shared by every instance; one writer at a time (P4), decided by a
 * lock, so the instance holding the key's live stream records and any other waits as standby.
 *
 *   <store>/tapes/<feed>/<YYYY-MM-DD>/<SYMBOL>/trades.jsonl | quotes.jsonl | bars.jsonl
 *   <store>/tapes/<feed>/<YYYY-MM-DD>/segments.jsonl     when recording was live, and why it stopped
 *
 * The store is TP_STORE if set; else <TP_HOME>/store; else the platform data folder's `store`.
 */
import { extend } from '../catalog/summary.ts';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeSync } from 'node:fs';
import { join, sep } from 'node:path';
import type { MarketBar, MarketQuote, MarketTrade, Mode } from '@tp/contracts';
import { storeRoot } from '@tp/instance';
import { readCompacted } from './tape.ts';
import type { Feed } from './alpaca.ts';

export { storeRoot };

const etFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
const dayCache = new Map<number, string>();
/** New York trading date of an RFC 3339 time, cached per minute. */
export function etDay(iso: string): string {
  const ms = Date.parse(iso.replace(/(\.\d{3})\d+/, '$1'));
  const minute = Math.floor((Number.isFinite(ms) ? ms : Date.now()) / 60_000);
  let d = dayCache.get(minute);
  if (!d) {
    d = etFmt.format(new Date(minute * 60_000));
    if (dayCache.size > 2000) dayCache.clear();
    dayCache.set(minute, d);
  }
  return d;
}

export type RecorderState = 'off' | 'standby' | 'idle' | 'recording';
export interface RecorderStats {
  state: RecorderState;
  store: string;
  feed: Feed;
  day: string;
  symbols: Record<string, { trades: number; quotes: number; bars: number }>;
  events: number;
  bytes: number;
  since?: string;
  message?: string;
}

const pidAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export class Recorder {
  private readonly root: string;
  private readonly lockFile: string;
  private haveLock = false;
  private live = false;
  private feed: Feed = 'sip';
  private buffers = new Map<string, string[]>();
  private flushTimer: NodeJS.Timeout | undefined;
  /** Tapes appended to since their summaries were last brought up to date (0.24.0). */
  private touched = new Set<string>();
  private summaryTimer: NodeJS.Timeout | undefined;
  private lockTimer: NodeJS.Timeout | undefined;
  private stats: RecorderStats;

  constructor(
    private readonly mode: Mode,
    private readonly log: (event: string, fields?: Record<string, unknown>) => void,
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {
    this.root = storeRoot(env);
    this.lockFile = join(this.root, 'recorder.lock');
    const off = env.TP_RECORD === '0';
    this.stats = { state: off ? 'off' : 'idle', store: this.root, feed: this.feed, day: etDay(new Date().toISOString()), symbols: {}, events: 0, bytes: 0 };
  }

  start(): () => void {
    if (this.stats.state === 'off') return () => {};
    mkdirSync(this.root, { recursive: true });
    this.tryLock();
    // A standby instance takes over when the recording instance stops or dies.
    this.lockTimer = setInterval(() => {
      if (!this.haveLock) this.tryLock();
    }, Number(this.env.TP_RECORDER_LOCK_POLL_MS ?? 5000));
    this.flushTimer = setInterval(() => this.flush(), 500);
    // The tapes' summaries, counted as they are written (0.24.0): every half minute only the new lines are read.
    this.summaryTimer = setInterval(() => void this.summarize(), Number(this.env.TP_SUMMARY_MS ?? 30_000));
    return () => this.stop();
  }

  private tryLock(): void {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const fd = openSync(this.lockFile, 'wx');
        writeSync(fd, `${process.pid} ${this.mode}`);
        closeSync(fd);
        this.haveLock = true;
        this.setState(this.live ? 'recording' : 'idle');
        this.log('recorder_lock', { store: this.root });
        if (this.live) this.segment('start', 'took over recording');
        return;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
          this.setState('standby', `cannot write the store: ${(err as Error).message}`);
          return;
        }
        const [pidText, owner] = readFileSync(this.lockFile, 'utf8').split(' ');
        const pid = Number(pidText);
        if (Number.isInteger(pid) && pid > 0 && pid !== process.pid && pidAlive(pid)) {
          this.setState('standby', `the ${String(owner ?? '?').toUpperCase()} master (pid ${pid}) is recording`);
          return;
        }
        rmSync(this.lockFile, { force: true }); // left by a process that died
      }
    }
  }

  private stop(): void {
    clearInterval(this.flushTimer);
    clearInterval(this.lockTimer);
    clearInterval(this.summaryTimer);
    if (this.haveLock) {
      if (this.live) this.segment('stop', 'master stopping');
      this.flush();
      try {
        if (readFileSync(this.lockFile, 'utf8').startsWith(`${process.pid} `)) rmSync(this.lockFile, { force: true });
      } catch {
        /* already gone */
      }
      this.haveLock = false;
    }
  }

  private setState(state: RecorderState, message?: string): void {
    if (this.stats.state === 'off') return;
    if (this.stats.state !== state) this.stats.since = new Date().toISOString();
    this.stats.state = state;
    if (message) this.stats.message = message;
    else delete this.stats.message;
  }

  /** The hub's connection state: recording runs while the stream is live. */
  streamState(live: boolean, feed: Feed, symbols: string[], reason?: string): void {
    const wasLive = this.live;
    const feedChanged = feed !== this.feed;
    if (wasLive && (feedChanged || !live)) this.segment('stop', reason ?? (feedChanged ? `feed changed to ${feed}` : 'stream not live'));
    this.feed = feed;
    this.stats.feed = feed;
    this.live = live;
    if (live && (!wasLive || feedChanged)) this.segment('start', `symbols ${symbols.join(',')}`);
    if (this.haveLock) this.setState(live ? 'recording' : 'idle');
  }

  private segment(event: 'start' | 'stop', note: string): void {
    if (!this.haveLock) return;
    const ts = new Date().toISOString();
    this.push(join('tapes', this.feed, etDay(ts), 'segments.jsonl'), JSON.stringify({ event, ts, mode: this.mode, note }));
  }

  trade(t: MarketTrade): void {
    this.record(t.symbol, 'trades', t.ts, t);
  }
  quote(q: MarketQuote): void {
    this.record(q.symbol, 'quotes', q.ts, q);
  }
  bar(b: MarketBar): void {
    this.record(b.symbol, 'bars', b.t, b);
  }

  private record(symbol: string, kind: 'trades' | 'quotes' | 'bars', ts: string, ev: object): void {
    if (!this.haveLock || !this.live) return;
    const day = etDay(ts);
    if (day !== this.stats.day) {
      this.stats.day = day;
      this.stats.symbols = {};
    }
    const line = JSON.stringify({ rx: new Date().toISOString(), ...ev });
    this.push(join('tapes', this.feed, day, symbol, `${kind}.jsonl`), line);
    const c = (this.stats.symbols[symbol] ??= { trades: 0, quotes: 0, bars: 0 });
    c[kind]++;
    this.stats.events++;
    this.stats.bytes += line.length + 1;
  }

  private push(rel: string, line: string): void {
    const b = this.buffers.get(rel);
    if (b) b.push(line);
    else this.buffers.set(rel, [line]);
  }

  private flush(): void {
    if (!this.buffers.size) return;
    const batches = this.buffers;
    this.buffers = new Map();
    for (const [rel, lines] of batches) {
      const file = join(this.root, rel);
      try {
        mkdirSync(join(file, '..'), { recursive: true });
        appendFileSync(file, lines.join('\n') + '\n');
        if (/(trades|quotes|bars)\.jsonl$/.test(rel)) this.touched.add(rel.split(sep).join('/'));
      } catch (err) {
        this.log('recorder_write_error', { file, message: (err as Error).message });
      }
    }
  }

  private summarizing = false;
  private async summarize(): Promise<void> {
    if (this.summarizing || !this.touched.size) return;
    this.summarizing = true;
    const rels = [...this.touched];
    this.touched.clear();
    try {
      for (const rel of rels) await extend(this.root, rel);
    } catch (err) {
      this.log('summary_error', { message: (err as Error).message });
    } finally {
      this.summarizing = false;
    }
  }

  status(): RecorderStats {
    return structuredClone(this.stats);
  }
}

/** What the store holds: per feed and day, each symbol's file sizes and line counts (counted on request). */
export function listTapes(root: string): { feed: string; day: string; symbol: string; files: Record<string, { lines: number; bytes: number }> }[] {
  const out: { feed: string; day: string; symbol: string; files: Record<string, { lines: number; bytes: number }> }[] = [];
  const tapes = join(root, 'tapes');
  if (!existsSync(tapes)) return out;
  for (const feed of readdirSync(tapes).sort()) {
    for (const day of readdirSync(join(tapes, feed)).sort()) {
      const dayDir = join(tapes, feed, day);
      if (!statSync(dayDir).isDirectory()) continue;
      for (const symbol of readdirSync(dayDir).sort()) {
        const symDir = join(dayDir, symbol);
        if (!statSync(symDir).isDirectory()) continue;
        const files: Record<string, { lines: number; bytes: number }> = {};
        const compacted = readCompacted(dayDir)?.files[symbol] ?? {};
        for (const f of readdirSync(symDir).sort()) {
          if (f.endsWith('.parquet')) {
            // A compacted kind (0.13.0): its rows are counted in compacted.json; the name stays the kind.
            const kind = f.replace('.parquet', '') as 'trades' | 'quotes' | 'bars';
            files[`${kind}.parquet`] = { lines: compacted[kind]?.rows ?? 0, bytes: statSync(join(symDir, f)).size };
            continue;
          }
          const text = readFileSync(join(symDir, f));
          let lines = 0;
          for (const byte of text) if (byte === 10) lines++;
          files[f.replace('.jsonl', '')] = { lines, bytes: text.length };
        }
        out.push({ feed, day, symbol, files });
      }
    }
  }
  return out;
}
