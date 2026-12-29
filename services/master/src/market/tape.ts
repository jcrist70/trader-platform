/**
 * One way to read a day tape, compacted or not, and compaction itself (0.13.0, ADR-0019).
 *
 * New data arrives as JSON lines: the recorder writes <kind>.jsonl (each line with its arrival time `rx`),
 * fills and imports write <kind>.fill.jsonl (each with its source `src`). `pnpm tapes compact` turns a finished
 * day into <kind>.parquet (ZSTD), with every field of every line, then checks the Parquet row for row against
 * the lines and only then deletes them. Data that arrives later goes to new JSON lines beside the Parquet;
 * the next compaction folds it in.
 *
 * readTape() returns the records the way the JSON lines hold them, from the Parquet file and any JSON lines,
 * so every reader (replay, gap planning, golden tapes, the drift tools) works the same on both.
 *
 * Lossless means: every field, every row, the order within each source. Timestamps are kept to the
 * nanosecond as integers; their text comes back with nine fraction digits (2026-08-03T13:30:00.046000000Z for
 * a line that said .046Z), which every reader parses to the same instant.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { replaceFile } from '@tp/instance';
import { dropSummary, relOf, summaryFromRows } from '../catalog/summary.ts';
import { readParquet, writeParquet, type ParquetColumn } from './parquet.ts';

export type TapeKind = 'trades' | 'quotes' | 'bars';
export const TAPE_KINDS: TapeKind[] = ['trades', 'quotes', 'bars'];
type Rec = Record<string, unknown>;

/** A column: the JSON key it holds, how it is stored, whether a line may leave it out. */
interface Field {
  key: string;
  type: 'time' | 'double' | 'string' | 'list' | 'bool';
  optional: boolean;
}
const f = (key: string, type: Field['type'], optional = false): Field => ({ key, type, optional });
const COMMON = [f('symbol', 'string'), f('rx', 'time', true), f('src', 'string', true)];
export const FIELDS: Record<TapeKind, { type: string; fields: Field[] }> = {
  trades: { type: 'trade', fields: [f('ts', 'time'), f('price', 'double'), f('size', 'double'), f('exchange', 'string', true), f('conditions', 'list', true), f('id', 'string', true), ...COMMON] },
  quotes: { type: 'quote', fields: [f('ts', 'time'), f('bid', 'double'), f('bidSize', 'double'), f('ask', 'double'), f('askSize', 'double'), ...COMMON] },
  bars: { type: 'bar', fields: [f('t', 'time'), f('o', 'double'), f('h', 'double'), f('l', 'double'), f('c', 'double'), f('v', 'double'), f('vw', 'double', true), f('n', 'double', true), f('corrected', 'bool', true), ...COMMON] },
};

// ---------------------------------------------------------------- time

const ISO = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/;
/** RFC 3339 UTC text to nanoseconds since the epoch. Anything else is refused (it could not come back exact). */
export function isoToNs(s: string): bigint {
  const m = ISO.exec(s);
  if (!m) throw new Error(`not a UTC timestamp the store can keep exactly: ${s}`);
  const sec = Date.parse(`${m[1]}Z`);
  if (!Number.isFinite(sec)) throw new Error(`not a valid time: ${s}`);
  return BigInt(sec) * 1_000_000n + BigInt((m[2] ?? '').padEnd(9, '0'));
}
export function nsToIso(ns: bigint): string {
  const ms = ns / 1_000_000n;
  const frac = ((ns % 1_000_000_000n) + 1_000_000_000n) % 1_000_000_000n;
  return new Date(Number(ms)).toISOString().replace(/\.\d{3}Z$/, `.${frac.toString().padStart(9, '0')}Z`);
}

// ---------------------------------------------------------------- files

function jsonLines(file: string): Rec[] {
  if (!existsSync(file)) return [];
  const out: Rec[] = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line) continue;
    try {
      out.push(JSON.parse(line) as Rec);
    } catch {
      /* a line cut short when the recorder stopped */
    }
  }
  return out;
}

/** A record as the store keeps it, for comparing: times as nanoseconds, absent fields as absent. */
export function canonical(kind: TapeKind, r: Rec): string {
  const out: unknown[] = [];
  for (const fl of FIELDS[kind].fields) {
    const v = r[fl.key];
    if (v === undefined || v === null) out.push(null);
    else if (fl.type === 'time') out.push(isoToNs(String(v)).toString());
    else if (fl.type === 'list') out.push((v as unknown[]).map(String));
    else out.push(v);
  }
  return JSON.stringify(out);
}

function check(kind: TapeKind, r: Rec, file: string): void {
  const known = new Set(['type', ...FIELDS[kind].fields.map((x) => x.key)]);
  for (const k of Object.keys(r)) if (!known.has(k)) throw new Error(`${file}: field "${k}" is not one the store keeps for ${kind}; not compacting (nothing would be lost silently)`);
  if (r.type !== FIELDS[kind].type) throw new Error(`${file}: a line of type ${String(r.type)} in ${kind}`);
  for (const fl of FIELDS[kind].fields) {
    const v = r[fl.key];
    if (v === undefined || v === null) {
      if (!fl.optional) throw new Error(`${file}: a line without ${fl.key}`);
      continue;
    }
    if (fl.type === 'time') isoToNs(String(v));
    else if (fl.type === 'double' && typeof v !== 'number') throw new Error(`${file}: ${fl.key} is not a number`);
    else if (fl.type === 'string' && typeof v !== 'string') throw new Error(`${file}: ${fl.key} is not text`);
    else if (fl.type === 'list' && !(Array.isArray(v) && v.every((x) => typeof x === 'string'))) throw new Error(`${file}: ${fl.key} is not a list of text`);
    else if (fl.type === 'bool' && typeof v !== 'boolean') throw new Error(`${file}: ${fl.key} is not true or false`);
  }
}

function toColumns(kind: TapeKind, rows: Rec[]): ParquetColumn[] {
  return FIELDS[kind].fields.map((fl) => ({
    name: fl.key,
    type: fl.type === 'time' ? 'INT64' : fl.type === 'double' ? 'DOUBLE' : fl.type === 'bool' ? 'BOOLEAN' : 'STRING',
    nullable: fl.optional,
    data: rows.map((r) => {
      const v = r[fl.key];
      if (v === undefined || v === null) return null;
      if (fl.type === 'time') return isoToNs(String(v));
      // A list is kept as its JSON text: exact, and every Parquet reader can read a string column.
      if (fl.type === 'list') return JSON.stringify(v);
      return v;
    }),
  }));
}

function fromColumns(kind: TapeKind, cols: Record<string, unknown[]>, n: number): Rec[] {
  const out: Rec[] = [];
  const { type, fields } = FIELDS[kind];
  for (let i = 0; i < n; i++) {
    const r: Rec = { type };
    for (const fl of fields) {
      const v = cols[fl.key]?.[i];
      if (v === undefined || v === null) continue;
      if (fl.type === 'time') r[fl.key] = nsToIso(BigInt(v as bigint));
      else if (fl.type === 'list') r[fl.key] = JSON.parse(String(v)) as string[];
      else if (fl.type === 'double') r[fl.key] = Number(v);
      else r[fl.key] = v;
    }
    out.push(r);
  }
  return out;
}

export const parquetFile = (symDir: string, kind: TapeKind) => join(symDir, `${kind}.parquet`);

/**
 * Every record of one kind for one symbol-day: the Parquet file, then the live JSON lines, then the fill JSON
 * lines. A fill record the live tape also holds counts once (counted, not matched: distinct trades can share
 * time, price, size and exchange; 0.11.3).
 */
export async function readTape(symDir: string, kind: TapeKind): Promise<Rec[]> {
  if (!existsSync(symDir)) return [];
  const pq = parquetFile(symDir, kind);
  const stored: Rec[] = existsSync(pq) ? await readParquetRecords(pq, kind) : [];
  // A compaction that stopped half-way leaves its renamed files; they are still data.
  const pending = (prefix: string) => readdirSync(symDir).filter((n) => n.startsWith(prefix) && n.endsWith('.compacting')).sort().flatMap((n) => jsonLines(join(symDir, n)));
  // The Parquet keeps live and fill records alike (a fill record has src and no arrival time).
  const isFill = (r: Rec) => r.rx === undefined && r.src !== undefined;
  const live = [...stored.filter((r) => !isFill(r)), ...pending(`${kind}.jsonl.`), ...jsonLines(join(symDir, `${kind}.jsonl`))];
  const fill = [...stored.filter(isFill), ...pending(`${kind}.fill.jsonl.`), ...jsonLines(join(symDir, `${kind}.fill.jsonl`))];
  const all = [...live];
  if (!fill.length) return all;
  const key = (r: Rec) => (kind === 'trades' ? `${r.ts}|${r.price}|${r.size}|${r.exchange}` : kind === 'quotes' ? `${r.ts}|${r.bid}|${r.ask}|${r.bidSize}|${r.askSize}` : `${r.t}`);
  const held = new Map<string, number>();
  for (const r of all) if (r.rx !== undefined) held.set(key(r), (held.get(key(r)) ?? 0) + 1);
  for (const r of fill) {
    const n = held.get(key(r)) ?? 0;
    if (n > 0) held.set(key(r), n - 1);
    else all.push(r);
  }
  return all;
}

async function readParquetRecords(file: string, kind: TapeKind): Promise<Rec[]> {
  const { columns, rows } = await readParquet(file, FIELDS[kind].fields.map((x) => x.key));
  return fromColumns(kind, columns, rows);
}

/** True when the symbol-day has anything to read for this kind. */
export function hasTape(symDir: string, kind: TapeKind): boolean {
  return [`${kind}.parquet`, `${kind}.jsonl`, `${kind}.fill.jsonl`].some((n) => existsSync(join(symDir, n)));
}

// ---------------------------------------------------------------- compaction

export interface CompactResult {
  symbol: string;
  kind: TapeKind;
  rows: number;
  jsonlBytes: number;
  parquetBytes: number;
  sha256: string;
}

/**
 * Compacts one symbol-day: for each kind, the existing Parquet plus every JSON line, into a new Parquet file;
 * read back and compared row for row (canonical form, same order) before the JSON lines are deleted. The JSON
 * line files are renamed first, so anything written meanwhile goes to new files and is kept for next time.
 */
export async function compactSymbolDay(symDir: string, symbol: string): Promise<CompactResult[]> {
  const out: CompactResult[] = [];
  for (const kind of TAPE_KINDS) {
    const names = [`${kind}.jsonl`, `${kind}.fill.jsonl`].filter((n) => existsSync(join(symDir, n)));
    if (!names.length) continue;
    // Every line is checked first, so a line the store cannot keep stops compaction before anything moves.
    for (const n of names) for (const r of jsonLines(join(symDir, n))) check(kind, r, n);
    // Leftovers of a compaction that stopped half-way are read again, before anything new.
    const taken: string[] = readdirSync(symDir).filter((n) => n.startsWith(`${kind}.`) && n.endsWith('.compacting')).sort();
    for (const n of names) {
      const to = join(symDir, `${n}.${Date.now()}.compacting`);
      replaceFile(join(symDir, n), to);
      taken.push(to.slice(symDir.length + 1));
    }
    const pq = parquetFile(symDir, kind);
    const before: Rec[] = existsSync(pq) ? await readParquetRecords(pq, kind) : [];
    const lines: Rec[] = [];
    let jsonlBytes = 0;
    for (const n of taken) {
      jsonlBytes += statSync(join(symDir, n)).size;
      for (const r of jsonLines(join(symDir, n))) {
        check(kind, r, n);
        lines.push(r);
      }
    }
    const rows = [...before, ...lines];
    const tmp = `${pq}.${process.pid}.tmp`;
    await writeParquet(tmp, toColumns(kind, rows));
    // The check: every row back, in order, field for field.
    const back = await readParquetRecords(tmp, kind);
    if (back.length !== rows.length) throw new Error(`${pq}: wrote ${rows.length} rows, read back ${back.length}; nothing deleted`);
    const h = createHash('sha256');
    for (let i = 0; i < rows.length; i++) {
      const a = canonical(kind, rows[i]!);
      if (a !== canonical(kind, back[i]!)) throw new Error(`${pq}: row ${i + 1} did not come back the same; nothing deleted`);
      h.update(a + '\n');
    }
    replaceFile(tmp, pq);
    for (const n of taken) unlinkSync(join(symDir, n));
    // The new Parquet's summary, from the rows in hand (0.24.0); the JSON-lines tapes it replaced lose theirs.
    // (Only for the store's own tapes: <store>/tapes/<feed>/<day>/<SYMBOL>.)
    if (basename(resolve(symDir, '..', '..', '..')) === 'tapes') {
      const store = resolve(symDir, '..', '..', '..', '..');
      summaryFromRows(store, relOf(store, pq), rows);
      for (const n of names) dropSummary(store, relOf(store, join(symDir, n)));
    }
    out.push({ symbol, kind, rows: rows.length, jsonlBytes, parquetBytes: statSync(pq).size, sha256: h.digest('hex') });
  }
  return out;
}

export interface CompactedDay {
  compactedAt: string;
  /** Per symbol and kind: rows in the Parquet file and the hash of their canonical form. */
  files: Record<string, Partial<Record<TapeKind, { rows: number; bytes: number; sha256: string }>>>;
  /** Per symbol: the latest arrival time on its live tape, for a recording that never logged its stop. */
  lastRx: Record<string, string>;
}
export const compactedPath = (dayDir: string) => join(dayDir, 'compacted.json');
export function readCompacted(dayDir: string): CompactedDay | undefined {
  try {
    return JSON.parse(readFileSync(compactedPath(dayDir), 'utf8')) as CompactedDay;
  } catch {
    return undefined;
  }
}

/** Compacts every symbol of one day tape (not today's: the recorder may still be writing it). */
export async function compactDay(dayDir: string, opts: { allowToday?: boolean; today?: string } = {}): Promise<CompactResult[]> {
  const day = dayDir.split(/[\\/]/).at(-1)!;
  if (!opts.allowToday && day >= (opts.today ?? etTodayYmd())) throw new Error(`${day} is today; compact it after the session`);
  const prev = readCompacted(dayDir) ?? { compactedAt: '', files: {}, lastRx: {} };
  const results: CompactResult[] = [];
  for (const symbol of readdirSync(dayDir).sort()) {
    const symDir = join(dayDir, symbol);
    if (!statSync(symDir).isDirectory()) continue;
    const res = await compactSymbolDay(symDir, symbol);
    if (!res.length) continue;
    results.push(...res);
    for (const r of res) (prev.files[symbol] ??= {})[r.kind] = { rows: r.rows, bytes: r.parquetBytes, sha256: r.sha256 };
    let last = prev.lastRx[symbol] ?? '';
    for (const kind of ['trades', 'quotes'] as const)
      for (const rec of await readTape(symDir, kind)) if (typeof rec.rx === 'string' && Date.parse(rec.rx.slice(0, 23) + 'Z') > Date.parse((last || '1970-01-01T00:00:00.000Z').slice(0, 23) + 'Z')) last = rec.rx;
    if (last) prev.lastRx[symbol] = last;
  }
  if (results.length) {
    prev.compactedAt = new Date().toISOString();
    const tmp = `${compactedPath(dayDir)}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(prev, null, 2) + '\n');
    replaceFile(tmp, compactedPath(dayDir));
  }
  return results;
}

export function etTodayYmd(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
