/**
 * The store's catalog (0.17.0): one row per feed, day and symbol, saying what the store holds and how fully
 * it covers the regular session, so tradeStat can browse the stored days without reading the tapes.
 *
 * The owner asked for a DuckDB index. DuckDB is a native package that cannot be installed or tested where
 * this rev was built, so the catalog is built in (owner: "Built-in index now, DuckDB later"): the same rows,
 * kept incrementally in the instance's state/catalog.json, behind `CatalogEngine`. A DuckDB engine slots in
 * behind the same interface (`pnpm add @duckdb/node-api`, then one class that loads these rows, or reads the
 * tapes directly with read_json / read_parquet) without changing the routes or tradeStat.
 *
 * Incremental: a file is read again only when its size or modification time changed. Reading counts its
 * records, its first and last timestamps and the regular-session minutes it has data in. Coverage gaps come
 * from the history planner's own reckoning (live spans from segments.jsonl, filled spans from fills.jsonl), so
 * the catalog and `pnpm tapes fill` always agree on what is missing.
 */
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import { dirname, join } from 'node:path';
import { replaceFile } from '@tp/instance';
import { filledSpans, KINDS, kindGaps, liveSpans, sessionOf, type Kind } from '../market/history.ts';
import { listGolden } from '../market/golden.ts';
import { readParquet } from '../market/parquet.ts';

export interface FileStats {
  records: number;
  bytes: number;
  first?: string;
  last?: string;
  /** Regular-session minutes (09:30–16:00 ET) with at least one record. */
  rthMinutes: number;
}

export interface KindStats extends FileStats {
  /** Of which: records fetched afterwards from history (the *.fill.jsonl files, or `src` rows in Parquet). */
  fromHistory: number;
  compacted: boolean;
}

export interface CatalogRow {
  feed: 'iex' | 'sip';
  day: string;
  symbol: string;
  trades?: KindStats;
  quotes?: KindStats;
  bars?: KindStats;
  /** Seconds of the regular session not held, per kind (recorded live or filled from history). */
  gapSeconds: Partial<Record<Kind, number>>;
  /** Share of the regular session's 390 minutes with trades in the store. */
  tradeCoverage: number;
  /** Whole session held for trades and quotes (no gap a minute or longer). */
  complete: boolean;
  golden: string[];
  bytes: number;
}

export interface CatalogQuery {
  feed?: string;
  symbol?: string;
  day?: string;
  from?: string;
  to?: string;
}

/** What tradeStat asks of an index. The built-in engine below; a DuckDB engine later implements the same. */
export interface CatalogEngine {
  readonly name: string;
  rows(q?: CatalogQuery): CatalogRow[];
  refresh(): { scanned: number; reused: number; ms: number };
}

type Cached = { bytes: number; mtimeMs: number; stats: FileStats & { fromHistory?: number } };
const VERSION = 1;

export class BuiltinCatalog implements CatalogEngine {
  readonly name = 'built-in';
  private files = new Map<string, Cached>();
  private list: CatalogRow[] = [];
  private lastScan = 0;

  constructor(
    private readonly store: () => string,
    private readonly stateFile: string,
    private readonly minIntervalMs = 5000,
  ) {
    try {
      const saved = JSON.parse(readFileSync(stateFile, 'utf8')) as { version: number; files: [string, Cached][] };
      if (saved.version === VERSION) this.files = new Map(saved.files);
    } catch {
      /* first run */
    }
  }

  rows(q: CatalogQuery = {}): CatalogRow[] {
    if (Date.now() - this.lastScan > this.minIntervalMs) this.refresh();
    return this.list.filter(
      (r) =>
        (!q.feed || r.feed === q.feed) &&
        (!q.symbol || r.symbol === q.symbol.toUpperCase()) &&
        (!q.day || r.day === q.day) &&
        (!q.from || r.day >= q.from) &&
        (!q.to || r.day <= q.to),
    );
  }

  refresh(): { scanned: number; reused: number; ms: number } {
    const t0 = Date.now();
    let scanned = 0;
    let reused = 0;
    const seen = new Set<string>();
    const out: CatalogRow[] = [];
    const store = this.store();
    const golden = existsSync(join(store, 'golden')) ? listGolden(store) : [];
    for (const feed of ['iex', 'sip'] as const) {
      const feedDir = join(store, 'tapes', feed);
      if (!existsSync(feedDir)) continue;
      for (const day of readdirSync(feedDir).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort()) {
        const dayDir = join(feedDir, day);
        const session = sessionOf(day);
        const live = liveSpans(dayDir);
        const filled = filledSpans(dayDir);
        for (const symbol of readdirSync(dayDir).filter((s) => statSync(join(dayDir, s)).isDirectory()).sort()) {
          const symDir = join(dayDir, symbol);
          const gaps = kindGaps(session, live, filled.filter((f) => !f.symbols.length || f.symbols.includes(symbol)));
          const row: CatalogRow = { feed, day, symbol, gapSeconds: {}, tradeCoverage: 0, complete: false, golden: golden.filter((g) => g.feed === feed && g.day === day && g.symbols.includes(symbol)).map((g) => g.id), bytes: 0 };
          for (const kind of KINDS) {
            const parts: { name: string; history: boolean }[] = [
              { name: `${kind}.parquet`, history: false },
              { name: `${kind}.jsonl`, history: false },
              { name: `${kind}.fill.jsonl`, history: true },
            ];
            let k: KindStats | undefined;
            const minutes = new Set<number>();
            for (const p of parts) {
              const file = join(symDir, p.name);
              if (!existsSync(file)) continue;
              seen.add(file);
              const st = statSync(file);
              let c = this.files.get(file);
              if (!c || c.bytes !== st.size || c.mtimeMs !== st.mtimeMs) {
                c = { bytes: st.size, mtimeMs: st.mtimeMs, stats: p.name.endsWith('.parquet') ? { records: 0, bytes: st.size, rthMinutes: 0 } : scanJsonl(file, session) };
                this.files.set(file, c);
                scanned++;
              } else reused++;
              const s = c.stats as FileStats & { fromHistory?: number; minuteList?: number[] };
              k ??= { records: 0, bytes: 0, rthMinutes: 0, fromHistory: 0, compacted: false };
              k.records += s.records;
              k.bytes += st.size;
              if (p.history) k.fromHistory += s.records;
              if (p.name.endsWith('.parquet')) k.compacted = true;
              if (s.first && (!k.first || s.first < k.first)) k.first = s.first;
              if (s.last && (!k.last || s.last > k.last)) k.last = s.last;
              for (const m of s.minuteList ?? []) minutes.add(m);
            }
            if (k) {
              k.rthMinutes = minutes.size;
              row[kind] = k;
              row.bytes += k.bytes;
            }
            const g = gaps.filter((x) => x.kinds.includes(kind)).reduce((a, x) => a + (x.to - x.from), 0);
            row.gapSeconds[kind] = Math.round(g / 100) / 10;
          }
          row.tradeCoverage = row.trades ? Math.round((row.trades.rthMinutes / 390) * 1000) / 1000 : 0;
          if (row.trades?.compacted && !row.trades.rthMinutes) row.tradeCoverage = gapCoverage(row.gapSeconds.trades);
          row.complete = !gaps.some((x) => (x.kinds.includes('trades') || x.kinds.includes('quotes')) && x.to - x.from >= 60_000);
          out.push(row);
        }
      }
    }
    for (const f of [...this.files.keys()]) if (!seen.has(f)) this.files.delete(f);
    this.list = out;
    this.lastScan = Date.now();
    if (scanned) {
      try {
        mkdirSync(dirname(this.stateFile), { recursive: true });
        writeFileSync(`${this.stateFile}.tmp`, JSON.stringify({ version: VERSION, files: [...this.files] }));
        replaceFile(`${this.stateFile}.tmp`, this.stateFile);
      } catch {
        /* the index is rebuilt next time */
      }
    }
    return { scanned, reused, ms: Date.now() - t0 };
  }

  /** Counts for a compacted (Parquet) file need its rows; read them once, in the background of a request. */
  async fillParquet(): Promise<number> {
    let n = 0;
    for (const [file, c] of this.files) {
      if (!file.endsWith('.parquet') || c.stats.records) continue;
      try {
        const kind = /\/(trades|quotes|bars)\.parquet$/.exec(file)?.[1];
        const col = kind === 'bars' ? 't' : 'ts';
        const day = /(\d{4}-\d{2}-\d{2})/.exec(file)?.[1] ?? '';
        const { columns, rows } = await readParquet(file, [col]);
        const session = sessionOf(day);
        const minutes = new Set<number>();
        let first: string | undefined;
        let last: string | undefined;
        for (const v of columns[col] ?? []) {
          const ms = typeof v === 'bigint' ? Number(v / 1_000_000n) : Date.parse(String(v));
          const iso = new Date(ms).toISOString();
          if (!first || iso < first) first = iso;
          if (!last || iso > last) last = iso;
          if (ms >= session.from && ms < session.to) minutes.add(Math.floor(ms / 60_000));
        }
        c.stats = { records: rows, bytes: c.bytes, rthMinutes: minutes.size, ...(first ? { first } : {}), ...(last ? { last } : {}), minuteList: [...minutes] } as FileStats;
        n++;
      } catch {
        /* left at zero */
      }
    }
    if (n) this.lastScan = 0;
    return n;
  }
}

const gapCoverage = (gapSec?: number) => Math.max(0, Math.round((1 - (gapSec ?? 0) / 23_400) * 1000) / 1000);

/**
 * Counts a JSON-lines tape without parsing every line: the timestamp field is found by its text. Trades and
 * quotes carry "ts", bars "t"; the arrival time "rx" is not the market's time and is not used.
 */
export function scanJsonl(file: string, session: { from: number; to: number }): FileStats & { minuteList: number[] } {
  const minutes = new Set<number>();
  let records = 0;
  let bytes = 0;
  let first: string | undefined;
  let last: string | undefined;
  const re = /"(?:ts|t)":"(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?)"/g;
  const line = (l: string) => {
    if (!l) return;
    re.lastIndex = 0;
    const m = re.exec(l);
    if (!m) return;
    records++;
    const ts = m[1]!;
    if (!first || ts < first) first = ts;
    if (!last || ts > last) last = ts;
    const ms = Date.parse(ts.slice(0, 19) + 'Z');
    if (ms >= session.from && ms < session.to) minutes.add(Math.floor(ms / 60_000));
  };
  // Read in 4 MB pieces (0.23.1): a day's quotes can be hundreds of MB, and the whole file as one string (with its
  // lines split out) ran the hosted platform's small machine out of memory.
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.alloc(4 << 20);
    const dec = new StringDecoder('utf8');
    let carry = '';
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (!n) break;
      bytes += n;
      const parts = (carry + dec.write(buf.subarray(0, n))).split('\n');
      carry = parts.pop() ?? '';
      for (const p of parts) line(p);
    }
    line(carry + dec.end());
  } finally {
    closeSync(fd);
  }
  return { records, bytes, rthMinutes: minutes.size, ...(first ? { first } : {}), ...(last ? { last } : {}), minuteList: [...minutes] };
}
