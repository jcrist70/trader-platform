/**
 * Summaries of the store's tapes (0.24.0): counted when the data is written, read by the catalog.
 *
 * Each tape file (`tapes/<feed>/<day>/<SYMBOL>/<kind>[.fill].jsonl` or `<kind>.parquet`) gets a small summary at
 *   <store>/index/<the same path>.json
 * holding its records, first and last times, the regular-session minutes it has data in, and how many of its
 * records came from history. Paths are relative to the store, so the summaries travel with it (the Mac to AWS,
 * S3 and back). The tapes tree itself is not touched: nothing that reads tapes, golden hashes or compaction
 * ever sees these files.
 *
 * Who writes them: the recorder every half minute for the files it is appending to; a history fill when its
 * rows join the fill file; compaction from the rows it has in hand. A tape only ever grows (appends), so a
 * summary that covers the first N bytes is brought up to date by reading only what came after (`extend`); the
 * file's first bytes are kept as a check that it is still the same file. A JSON-lines tape is read in 4 MB
 * pieces, yielding between them, so counting never takes the master's memory or blocks its other work.
 *
 * A Parquet tape without a summary (compacted before 0.24.0) is counted from its footer alone: the row count
 * and, where the writer kept them, the time column's smallest and largest values. No column is read.
 */
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import { dirname, join, relative, sep } from 'node:path';
import { replaceFile } from '@tp/instance';
import { sessionOf } from '../market/history.ts';

export interface Summary {
  v: 1;
  /** Bytes of the tape this summary covers (all of it, unless the tape has grown since). */
  bytes: number;
  /** The first bytes' hash (up to 256 of them): the same file, not a new one under the same name. */
  head: string;
  headLen: number;
  records: number;
  first?: string;
  last?: string;
  /** Regular-session minutes (epoch minutes) with at least one record; absent when not known (an old Parquet). */
  minutes?: number[];
  /** Of the records, how many came from history (a fill file, or rows with `src` in Parquet). */
  fromHistory: number;
}

const V = 1;
const HEAD = 256;
const CHUNK = 4 << 20;
const TS = /"(?:ts|t)":"(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?)"/;

export const indexPath = (store: string, rel: string) => join(store, 'index', `${rel}.json`);
export const relOf = (store: string, file: string) => relative(store, file).split(sep).join('/');

function headOf(file: string, len: number): string {
  const fd = openSync(file, 'r');
  try {
    const b = Buffer.alloc(len);
    const n = readSync(fd, b, 0, len, 0);
    return createHash('sha256').update(b.subarray(0, n)).digest('hex').slice(0, 16);
  } finally {
    closeSync(fd);
  }
}

export function readSummary(store: string, rel: string): Summary | undefined {
  try {
    const s = JSON.parse(readFileSync(indexPath(store, rel), 'utf8')) as Summary;
    return s.v === V ? s : undefined;
  } catch {
    return undefined;
  }
}

export function writeSummary(store: string, rel: string, s: Summary): void {
  const p = indexPath(store, rel);
  try {
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(`${p}.tmp`, JSON.stringify(s));
    replaceFile(`${p}.tmp`, p);
  } catch {
    /* counted again next time */
  }
}

export function dropSummary(store: string, rel: string): void {
  rmSync(indexPath(store, rel), { force: true });
}

/** A summary that is current for the tape as it is now (same file, same size), or undefined. */
export function currentSummary(store: string, rel: string): Summary | undefined {
  const file = join(store, rel);
  if (!existsSync(file)) return undefined;
  const s = readSummary(store, rel);
  if (!s) return undefined;
  const size = statSync(file).size;
  return s.bytes === size && headOf(file, s.headLen) === s.head ? s : undefined;
}

/** The day of a tape path (`tapes/<feed>/<day>/…`). */
const dayOf = (rel: string) => /\/(\d{4}-\d{2}-\d{2})\//.exec(`/${rel}`)?.[1] ?? '';

/**
 * Bring a JSON-lines tape's summary up to date: from what it already covers (reading only the bytes after),
 * or from the start. `maxRead` bounds the bytes read this time; past it, the summary is left as it was (the
 * caller asked for only cheap work). Yields between 4 MB pieces.
 */
export async function extend(store: string, rel: string, maxRead = Infinity): Promise<Summary | undefined> {
  const file = join(store, rel);
  if (!existsSync(file)) return undefined;
  if (rel.endsWith('.parquet')) return parquetSummary(store, rel);
  const size = statSync(file).size;
  let s = readSummary(store, rel);
  if (s && (s.bytes > size || headOf(file, s.headLen) !== s.head)) s = undefined; // another file now
  if (s && s.bytes === size) return s;
  const from = s?.bytes ?? 0;
  if (size - from > maxRead) return undefined;
  const session = sessionOf(dayOf(rel));
  const history = rel.endsWith('.fill.jsonl');
  const minutes = new Set<number>(s?.minutes ?? []);
  let records = s?.records ?? 0;
  let first = s?.first;
  let last = s?.last;
  let fromHistory = s?.fromHistory ?? 0;
  const line = (l: string) => {
    if (!l) return;
    const m = TS.exec(l);
    if (!m) return;
    records++;
    if (history || l.includes('"src":"')) fromHistory++;
    const ts = m[1]!;
    if (!first || ts < first) first = ts;
    if (!last || ts > last) last = ts;
    const ms = Date.parse(ts.slice(0, 19) + 'Z');
    if (ms >= session.from && ms < session.to) minutes.add(Math.floor(ms / 60_000));
  };
  // Read up to the size seen now; a partly written last line is left for next time (a summary ends on a line).
  const fd = openSync(file, 'r');
  let covered = from;
  try {
    const buf = Buffer.alloc(CHUNK);
    const dec = new StringDecoder('utf8');
    let pos = from;
    let carry = '';
    while (pos < size) {
      const n = readSync(fd, buf, 0, Math.min(CHUNK, size - pos), pos);
      if (!n) break;
      pos += n;
      const text = carry + dec.write(buf.subarray(0, n));
      const cut = text.lastIndexOf('\n');
      if (cut < 0) {
        carry = text;
        continue;
      }
      for (const l of text.slice(0, cut).split('\n')) line(l);
      carry = text.slice(cut + 1);
      covered = pos - Buffer.byteLength(carry);
      await new Promise((r) => setImmediate(r));
    }
  } finally {
    closeSync(fd);
  }
  const headLen = Math.min(HEAD, covered);
  const out: Summary = { v: V, bytes: covered, head: headOf(file, headLen), headLen, records, ...(first ? { first } : {}), ...(last ? { last } : {}), minutes: [...minutes].sort((a, b) => a - b), fromHistory };
  writeSummary(store, rel, out);
  return out;
}

/** From the rows compaction has in hand: written beside the new Parquet file, nothing read again. */
export function summaryFromRows(store: string, rel: string, rows: Record<string, unknown>[]): void {
  const file = join(store, rel);
  const session = sessionOf(dayOf(rel));
  const minutes = new Set<number>();
  let first: string | undefined;
  let last: string | undefined;
  let fromHistory = 0;
  for (const r of rows) {
    const ts = String(r.ts ?? r.t ?? '');
    if (!ts) continue;
    if (r.src) fromHistory++;
    if (!first || ts < first) first = ts;
    if (!last || ts > last) last = ts;
    const ms = Date.parse(ts.slice(0, 19) + 'Z');
    if (ms >= session.from && ms < session.to) minutes.add(Math.floor(ms / 60_000));
  }
  const size = statSync(file).size;
  const headLen = Math.min(HEAD, size);
  writeSummary(store, rel, { v: V, bytes: size, head: headOf(file, headLen), headLen, records: rows.length, ...(first ? { first } : {}), ...(last ? { last } : {}), minutes: [...minutes].sort((a, b) => a - b), fromHistory });
}

/**
 * A Parquet tape: its summary if current; otherwise its footer alone (rows; the time column's min and max where
 * kept), without minutes. Only the file's last few KB are read.
 */
export async function parquetSummary(store: string, rel: string): Promise<Summary | undefined> {
  const cur = currentSummary(store, rel);
  if (cur) return cur;
  const file = join(store, rel);
  const size = statSync(file).size;
  const fd = openSync(file, 'r');
  try {
    const tail = Buffer.alloc(8);
    readSync(fd, tail, 0, 8, size - 8);
    if (tail.subarray(4).toString('latin1') !== 'PAR1') return undefined;
    const metaLen = tail.readUInt32LE(0);
    const foot = Buffer.alloc(metaLen + 8);
    readSync(fd, foot, 0, metaLen + 8, size - metaLen - 8);
    const hp = (await import('hyparquet')) as unknown as {
      parquetMetadata: (b: ArrayBuffer) => { num_rows: bigint | number; row_groups: { columns: { meta_data?: { path_in_schema: string[]; statistics?: { min_value?: unknown; max_value?: unknown; min?: unknown; max?: unknown } } }[] }[] };
    };
    const meta = hp.parquetMetadata(foot.buffer.slice(foot.byteOffset, foot.byteOffset + foot.byteLength) as ArrayBuffer);
    let first: string | undefined;
    let last: string | undefined;
    for (const g of meta.row_groups ?? [])
      for (const c of g.columns ?? []) {
        const name = c.meta_data?.path_in_schema?.[0];
        if (name !== 'ts' && name !== 't') continue;
        const st = c.meta_data?.statistics;
        const lo = toIso(st?.min_value ?? st?.min);
        const hi = toIso(st?.max_value ?? st?.max);
        if (lo && (!first || lo < first)) first = lo;
        if (hi && (!last || hi > last)) last = hi;
      }
    const headLen = Math.min(HEAD, size);
    const s: Summary = { v: V, bytes: size, head: headOf(file, headLen), headLen, records: Number(meta.num_rows), ...(first ? { first } : {}), ...(last ? { last } : {}), fromHistory: 0 };
    writeSummary(store, rel, s);
    return s;
  } catch {
    return undefined;
  } finally {
    closeSync(fd);
  }
}

/** A time column's statistic: nanoseconds (bigint or number), a Date, or text. */
function toIso(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v === 'bigint') return new Date(Number(v / 1_000_000n)).toISOString();
  if (typeof v === 'number') return new Date(v > 1e15 ? v / 1e6 : v).toISOString();
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'string' && /^\d{4}-/.test(v)) return v;
  return undefined;
}
