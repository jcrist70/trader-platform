/**
 * The store's catalog (0.17.0; 0.24.0): one row per feed, day and symbol, saying what the store holds and how
 * fully it covers the regular session, so tradeStat can browse the stored days without reading the tapes.
 *
 * 0.24.0: the catalog lists, it does not count. Days, symbols, feeds and sizes come from the folders; the counts
 * (records, first and last, session minutes, from history) come from each tape's summary, written when the tape
 * was written (summary.ts: the recorder, history fills, compaction). A tape without one shows as not counted yet,
 * and is counted only when asked for (`count`: the rows the person opened or chose), once, and kept. A tape
 * that grew a little since its summary (today's, while recording) is brought up to date by reading only the new
 * part. A Parquet tape's rows come from its footer. Coverage gaps come from the history planner's own reckoning
 * (live spans from segments.jsonl, filled spans from fills.jsonl), so the catalog and `pnpm tapes fill` agree.
 *
 * The owner asked for a DuckDB index; the built-in one stays behind `CatalogEngine` (owner: "Built-in index now,
 * DuckDB later"): a DuckDB engine slots in behind the same interface without changing the routes or tradeStat.
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { filledSpans, KINDS, kindGaps, liveSpans, sessionOf, type Kind } from '../market/history.ts';
import { listGolden } from '../market/golden.ts';
import { extend, parquetSummary, type Summary } from './summary.ts';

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
  /** Every tape of this kind counted (0.24.0); false: records and times are partial until counted. */
  counted: boolean;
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
  /** Share of the regular session's 390 minutes with trades in the store (held, from the gaps, until counted). */
  tradeCoverage: number;
  /** Whole session held for trades and quotes (no gap a minute or longer). */
  complete: boolean;
  golden: string[];
  bytes: number;
  /** All its tapes counted (0.24.0). */
  counted: boolean;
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
  /** `count`: count the tapes of these rows that have no summary yet (reading them once), instead of leaving them. */
  rows(q?: CatalogQuery, opts?: { count?: boolean }): Promise<CatalogRow[]>;
}

/** Without `count`, a summary is brought up to date only if that reads this little (today's recording). */
const CHEAP = () => Number(process.env.TP_CATALOG_CHEAP_BYTES ?? 8 << 20);

export class BuiltinCatalog implements CatalogEngine {
  readonly name = 'built-in';
  constructor(private readonly store: () => string) {}

  async rows(q: CatalogQuery = {}, opts: { count?: boolean } = {}): Promise<CatalogRow[]> {
    const out: CatalogRow[] = [];
    const store = this.store();
    const golden = existsSync(join(store, 'golden')) ? listGolden(store) : [];
    const sym = q.symbol?.toUpperCase();
    for (const feed of ['iex', 'sip'] as const) {
      if (q.feed && q.feed !== feed) continue;
      const feedDir = join(store, 'tapes', feed);
      if (!existsSync(feedDir)) continue;
      for (const day of readdirSync(feedDir).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort()) {
        if ((q.day && day !== q.day) || (q.from && day < q.from) || (q.to && day > q.to)) continue;
        const dayDir = join(feedDir, day);
        const session = sessionOf(day);
        const live = liveSpans(dayDir);
        const filled = filledSpans(dayDir);
        for (const symbol of readdirSync(dayDir).filter((s) => statSync(join(dayDir, s)).isDirectory()).sort()) {
          if (sym && symbol !== sym) continue;
          const symDir = join(dayDir, symbol);
          const gaps = kindGaps(session, live, filled.filter((f) => !f.symbols.length || f.symbols.includes(symbol)));
          const row: CatalogRow = { feed, day, symbol, gapSeconds: {}, tradeCoverage: 0, complete: false, golden: golden.filter((g) => g.feed === feed && g.day === day && g.symbols.includes(symbol)).map((g) => g.id), bytes: 0, counted: true };
          let minutesKnown = true;
          for (const kind of KINDS) {
            let k: KindStats | undefined;
            const minutes = new Set<number>();
            for (const name of [`${kind}.parquet`, `${kind}.jsonl`, `${kind}.fill.jsonl`]) {
              const file = join(symDir, name);
              if (!existsSync(file)) continue;
              const size = statSync(file).size;
              const rel = `tapes/${feed}/${day}/${symbol}/${name}`;
              const s: Summary | undefined = name.endsWith('.parquet') ? await parquetSummary(store, rel) : await extend(store, rel, opts.count ? Infinity : CHEAP());
              k ??= { records: 0, bytes: 0, rthMinutes: 0, fromHistory: 0, compacted: false, counted: true };
              k.bytes += size;
              if (name.endsWith('.parquet')) k.compacted = true;
              if (!s) {
                k.counted = false;
                continue;
              }
              k.records += s.records;
              k.fromHistory += s.fromHistory;
              if (s.first && (!k.first || s.first < k.first)) k.first = s.first;
              if (s.last && (!k.last || s.last > k.last)) k.last = s.last;
              if (s.minutes) for (const m of s.minutes) minutes.add(m);
              else if (kind === 'trades') minutesKnown = false;
            }
            if (k) {
              k.rthMinutes = minutes.size;
              row[kind] = k;
              row.bytes += k.bytes;
              if (!k.counted) row.counted = false;
            }
            const g = gaps.filter((x) => x.kinds.includes(kind)).reduce((a, x) => a + (x.to - x.from), 0);
            row.gapSeconds[kind] = Math.round(g / 100) / 10;
          }
          // Minutes with trades when counted; otherwise how much of the session is held (from the gaps).
          row.tradeCoverage = row.trades?.counted && minutesKnown ? Math.round((row.trades.rthMinutes / 390) * 1000) / 1000 : gapCoverage(row.gapSeconds.trades);
          row.complete = !gaps.some((x) => (x.kinds.includes('trades') || x.kinds.includes('quotes')) && x.to - x.from >= 60_000);
          out.push(row);
        }
      }
    }
    return out;
  }
}

const gapCoverage = (gapSec?: number) => Math.max(0, Math.round((1 - (gapSec ?? 0) / 23_400) * 1000) / 1000);
