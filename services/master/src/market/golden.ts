/**
 * Golden tapes (0.9.2, ADR-0014): a recorded day frozen under its content hash, so every tool (the
 * replay, trendstat, later the tutor's simulator and the drift matrices) is tested against exactly the
 * same data.
 *
 *   <store>/golden/<id>/manifest.json            what is in it, and the SHA-256 of every file
 *   <store>/golden/<id>/segments.jsonl           the day's recorded coverage
 *   <store>/golden/<id>/fills.jsonl              spans filled from history (0.9.4), with *.fill.jsonl per symbol
 *   <store>/golden/<id>/<SYMBOL>/{trades,quotes,bars}.jsonl
 *
 * The id is `<feed>-<day>-<first 12 hex of the tape hash>`; the tape hash is the SHA-256 of the sorted
 * list of (path, file SHA-256, bytes). Files are written read-only. `verifyGolden` re-hashes everything;
 * a tape that no longer matches its manifest is refused by every reader.
 */
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { replaceFile } from '@tp/instance';

export interface GoldenFile {
  path: string;
  sha256: string;
  bytes: number;
  lines: number;
}

export interface GoldenManifest {
  id: string;
  feed: 'iex' | 'sip';
  day: string;
  symbols: string[];
  sha256: string;
  files: GoldenFile[];
  createdAt: string;
  note?: string;
}

const sha = (buf: Buffer | string) => createHash('sha256').update(buf).digest('hex');
const lineCount = (buf: Buffer) => {
  let n = 0;
  for (const b of buf) if (b === 10) n++;
  return n;
};

export const goldenRoot = (store: string) => join(store, 'golden');

/** The tape hash: one line per file, sorted by path, so the same data always gives the same id. */
export function tapeHash(files: GoldenFile[]): string {
  return sha([...files].sort((a, b) => a.path.localeCompare(b.path)).map((f) => `${f.path}\t${f.sha256}\t${f.bytes}\n`).join(''));
}

const etToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

export function freezeGolden(store: string, feed: 'iex' | 'sip', day: string, opts: { symbols?: string[]; note?: string; allowToday?: boolean } = {}): GoldenManifest {
  const src = join(store, 'tapes', feed, day);
  if (!existsSync(src)) throw new Error(`nothing recorded on ${day} (${feed.toUpperCase()})`);
  // Today's tape may still be growing: freezing it would freeze half a day.
  if (day === etToday() && !opts.allowToday) throw new Error(`${day} is today and the recorder may still be writing it; freeze it after the session, or now with --allow-today (the regular session is complete after 16:00 ET)`);
  const available = readdirSync(src).filter((s) => statSync(join(src, s)).isDirectory());
  const symbols = (opts.symbols?.length ? opts.symbols.map((s) => s.toUpperCase()).filter((s) => available.includes(s)) : available).sort();
  if (!symbols.length) throw new Error(`none of ${opts.symbols?.join(', ')} was recorded on ${day}`);
  const rel: string[] = [];
  if (existsSync(join(src, 'segments.jsonl'))) rel.push('segments.jsonl');
  if (existsSync(join(src, 'fills.jsonl'))) rel.push('fills.jsonl');
  if (existsSync(join(src, 'compacted.json'))) rel.push('compacted.json');
  for (const s of symbols) for (const f of readdirSync(join(src, s)).sort()) if (f.endsWith('.jsonl') || f.endsWith('.parquet') || f.endsWith('.compacting')) rel.push(`${s}/${f}`);

  // Copy into a temporary folder, hash the copies (not the originals, which may move on), then name it.
  const root = goldenRoot(store);
  const tmp = join(root, `.freezing-${process.pid}-${Date.now()}`);
  const files: GoldenFile[] = [];
  for (const r of rel) {
    const to = join(tmp, ...r.split('/'));
    mkdirSync(join(to, '..'), { recursive: true });
    copyFileSync(join(src, ...r.split('/')), to);
    const buf = readFileSync(to);
    files.push({ path: r, sha256: sha(buf), bytes: buf.length, lines: lineCount(buf) });
  }
  const hash = tapeHash(files);
  const id = `${feed}-${day}-${hash.slice(0, 12)}`;
  const manifest: GoldenManifest = { id, feed, day, symbols, sha256: hash, files, createdAt: new Date().toISOString(), ...(opts.note ? { note: opts.note } : {}) };
  writeFileSync(join(tmp, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  const dest = join(root, id);
  if (existsSync(dest)) {
    // The same data was frozen before: the existing tape is the same tape.
    rmSync(tmp, { recursive: true, force: true });
    return JSON.parse(readFileSync(join(dest, 'manifest.json'), 'utf8')) as GoldenManifest;
  }
  for (const r of [...rel, 'manifest.json']) chmodSync(join(tmp, ...r.split('/')), 0o444);
  replaceFile(tmp, dest); // retries while Windows briefly holds the folder (ADR-0009)
  return manifest;
}

export function readGolden(store: string, id: string): GoldenManifest {
  if (!/^(iex|sip)-\d{4}-\d{2}-\d{2}-[0-9a-f]{12}$/.test(id)) throw new Error(`not a golden tape id: ${id}`);
  const file = join(goldenRoot(store), id, 'manifest.json');
  if (!existsSync(file)) throw new Error(`no golden tape ${id}`);
  return JSON.parse(readFileSync(file, 'utf8')) as GoldenManifest;
}

export function goldenDir(store: string, id: string): string {
  return join(goldenRoot(store), id);
}

/** Re-hash every file against the manifest. */
export function verifyGolden(store: string, id: string): { ok: boolean; problems: string[]; manifest: GoldenManifest } {
  const m = readGolden(store, id);
  const dir = goldenDir(store, id);
  const problems: string[] = [];
  for (const f of m.files) {
    const p = join(dir, ...f.path.split('/'));
    if (!existsSync(p)) {
      problems.push(`${f.path}: missing`);
      continue;
    }
    const buf = readFileSync(p);
    if (buf.length !== f.bytes || sha(buf) !== f.sha256) problems.push(`${f.path}: changed since it was frozen`);
  }
  if (tapeHash(m.files) !== m.sha256 || !m.id.endsWith(m.sha256.slice(0, 12))) problems.push('manifest: its hash does not match its file list');
  return { ok: problems.length === 0, problems, manifest: m };
}

export function listGolden(store: string): GoldenManifest[] {
  const root = goldenRoot(store);
  if (!existsSync(root)) return [];
  const out: GoldenManifest[] = [];
  for (const id of readdirSync(root).sort()) {
    if (id.startsWith('.')) continue;
    try {
      out.push(readGolden(store, id));
    } catch {
      /* not a golden tape */
    }
  }
  return out;
}
