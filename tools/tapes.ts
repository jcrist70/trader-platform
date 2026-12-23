/**
 * `pnpm tapes` — what the market-data store holds (0.6.0), and golden tapes (0.9.2). Reads the store
 * directly; the master need not run. TP_STORE or TP_HOME select a non-standard store.
 *
 *   pnpm tapes                                   recorded days and golden tapes
 *   pnpm tapes freeze iex 2026-12-22 [--symbols RGTI ...] [--note "first whole session"]
 *                                                freeze a recorded day as a golden tape
 *   pnpm tapes verify <golden id>                re-hash a golden tape against its manifest
 *   pnpm tapes gaps sip 2026-12-21 [--symbols RGTI ...]
 *                                                what of 09:30–16:00 ET is not recorded or filled
 *   pnpm tapes fill sip 2026-12-21 [--symbols RGTI ...]
 *                                                fill those gaps from Alpaca history (0.9.4); a day never
 *                                                recorded needs --symbols and is fetched whole
 *   pnpm tapes compact [--day 2026-08-03] [--feed sip]
 *                                                finished days (not today) to Parquet (0.13.0), checked row for
 *                                                row before the JSON lines are deleted
 *   pnpm tapes import-mdx [--dir <mdx folder>] [--symbols RGTI ...] [--days 2026-08-03 ...]
 *                                                import MDX bundles (0.10.0), checked against their hashes;
 *                                                default folder MDX_DATA_DIR or ~/Downloads/_DATA/mdx-data
 *   add --mode prod to ask the PROD master (default DEV). gaps and fill need the master running: it
 *   holds the market-data key and does the fetching.
 */
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { HistoryJob, Mode } from '@tp/contracts';
import { instanceRoot, openSecretStore, readServiceRecord, resolveMode } from '@tp/instance';
import { freezeGolden, listGolden, verifyGolden } from '../services/master/src/market/golden.ts';
import { defaultMdxDir, importMdx } from '../services/master/src/market/mdx.ts';
import { listTapes, storeRoot } from '../services/master/src/market/recorder.ts';
import { compactDay, etTodayYmd } from '../services/master/src/market/tape.ts';

const root = storeRoot(process.env);
const argv = process.argv.slice(2);
const cmd = argv[0] ?? 'list';
const kb = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);

const flagValues = (flag: string): string[] | undefined => {
  const i = argv.indexOf(flag);
  if (i < 0) return undefined;
  const out: string[] = [];
  for (let j = i + 1; j < argv.length && !argv[j]!.startsWith('--'); j++) out.push(argv[j]!);
  return out;
};

/** The running master of this mode, to ask for history (it alone holds the market-data key). */
async function master(): Promise<<T>(method: string, path: string, body?: unknown) => Promise<T>> {
  const mi = argv.indexOf('--mode');
  const mode: Mode = resolveMode({ TP_MODE: mi >= 0 ? argv[mi + 1] : 'dev' });
  const r = instanceRoot(mode, process.env);
  const rec = readServiceRecord(r, 'master');
  const token = openSecretStore(mode, r, process.env).get('token.master');
  if (!rec || !token) {
    console.error(`The ${mode.toUpperCase()} master is not running. Start it with: ${mode === 'dev' ? 'pnpm dev' : 'pnpm start:master'}`);
    process.exit(1);
  }
  return async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const res = await fetch(`http://127.0.0.1:${rec.port}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }).catch(() => {
      console.error(`Nothing answers on port ${rec.port}. Start the master with: ${mode === 'dev' ? 'pnpm dev' : 'pnpm start:master'}`);
      process.exit(1);
    });
    const out = (await res.json()) as T & { detail?: string };
    if (!res.ok) {
      console.error(`${res.status}: ${out.detail ?? JSON.stringify(out)}`);
      process.exit(1);
    }
    return out;
  };
}

const et = (iso: string) => new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(iso));

if (cmd === 'compact') {
  const only = flagValues('--day')?.[0];
  const feeds = flagValues('--feed') ?? ['iex', 'sip'];
  const today = etTodayYmd();
  const mb = (n: number) => `${(n / 1e6).toFixed(1)} MB`;
  let any = false;
  try {
    for (const feed of feeds) {
      const dir = join(root, 'tapes', feed);
      if (!existsSync(dir)) continue;
      for (const day of readdirSync(dir).sort()) {
        if ((only && day !== only) || (!only && day >= today)) continue;
        const res = await compactDay(join(dir, day), { today });
        if (!res.length) continue;
        any = true;
        const before = res.reduce((a, r) => a + r.jsonlBytes, 0);
        const after = res.reduce((a, r) => a + r.parquetBytes, 0);
        console.log(`  ${day}  ${feed.toUpperCase().padEnd(3)}  ${res.map((r) => `${r.symbol} ${r.kind} ${r.rows.toLocaleString('en-US')}`).join(', ')}  ${mb(before)} of JSON lines → ${mb(after)} Parquet (checked row for row)`);
      }
    }
    if (!any) console.log(only ? `nothing to compact on ${only}` : 'nothing to compact: every finished day is already compacted');
  } catch (err) {
    console.error((err as Error).message);
    process.exit(1);
  }
} else if (cmd === 'import-mdx') {
  const dir = flagValues('--dir')?.[0] ?? defaultMdxDir(process.env);
  try {
    const res = await importMdx(root, dir, { ...(flagValues('--symbols') ? { symbols: flagValues('--symbols')!.map((s) => s.toUpperCase()) } : {}), ...(flagValues('--days') ? { days: flagValues('--days')! } : {}) });
    if (!res.length) console.log(`no MDX bundles in ${dir}`);
    for (const r of res) console.log(`  ${r.bundle.padEnd(18)} ${r.state}${r.state === 'imported' ? `: ${r.trades.toLocaleString('en-US')} trades, ${r.bars} bars → ${r.feed.toUpperCase()} ${r.day}` : r.reason ? `: ${r.reason}` : ''}`);
    const done = res.filter((r) => r.state === 'imported');
    if (done.length) console.log(`MDX bundles hold no quotes; trendstat needs them. Fetch just the quotes with: ${[...new Set(done.map((r) => `pnpm tapes fill ${r.feed} ${r.day}`))].join(' ; ')}`);
    if (res.some((r) => r.state === 'refused')) process.exit(1);
  } catch (err) {
    console.error((err as Error).message);
    process.exit(1);
  }
} else if (cmd === 'gaps' || cmd === 'fill') {
  const [feed, day] = [argv[1], argv[2]];
  if ((feed !== 'iex' && feed !== 'sip') || !/^\d{4}-\d{2}-\d{2}$/.test(day ?? '')) {
    console.error(`usage: pnpm tapes ${cmd} iex|sip YYYY-MM-DD [--symbols S ...]`);
    process.exit(1);
  }
  const symbols = flagValues('--symbols');
  const call = await master();
  if (cmd === 'gaps') {
    const p = await call<{ symbols: string[]; recordedBefore: boolean; gaps: { from: string; to: string; seconds: number; kinds: string[] }[] }>('GET', `/v1/history?feed=${feed}&day=${day}${symbols ? `&symbols=${symbols.join(',')}` : ''}`);
    console.log(`${feed.toUpperCase()} ${day}  ${p.symbols.join(', ') || '(no symbols recorded; name them with --symbols)'}`);
    if (!p.gaps.length) console.log('  09:30–16:00 ET is fully covered');
    for (const g of p.gaps) console.log(`  gap ${et(g.from)}–${et(g.to)} ET  (${g.seconds} s)${g.kinds.length < 3 ? `  missing ${g.kinds.join(', ')}` : ''}`);
    if (p.gaps.length) console.log(`  ${p.gaps.reduce((a, g) => a + g.seconds, 0)} s missing in ${p.gaps.length} gaps; fill them with: pnpm tapes fill ${feed} ${day}${symbols ? ` --symbols ${symbols.join(' ')}` : ''}`);
  } else {
    let job = await call<HistoryJob>('POST', '/v1/history/fill', { feed, day, ...(symbols ? { symbols } : {}) });
    console.log(`filling ${feed.toUpperCase()} ${day} ${job.symbols.join(', ')}: ${job.gaps.length} gaps`);
    let shown = '';
    while (job.state === 'queued' || job.state === 'running') {
      await new Promise((r) => setTimeout(r, 1000));
      job = await call<HistoryJob>('GET', `/v1/history?id=${job.id}`);
      const line = `  ${job.counts.trades.toLocaleString('en-US')} trades, ${job.counts.quotes.toLocaleString('en-US')} quotes, ${job.counts.bars} bars`;
      if (line !== shown) console.log((shown = line));
    }
    if (job.note) console.log(`  ${job.note}`);
    if (job.state === 'failed') {
      console.error(`FAILED: ${job.error}`);
      process.exit(1);
    }
    console.log(`done: ${job.counts.trades.toLocaleString('en-US')} trades, ${job.counts.quotes.toLocaleString('en-US')} quotes, ${job.counts.bars} bars filled from history`);
  }
} else if (cmd === 'freeze') {
  const [feed, day] = [argv[1], argv[2]];
  if ((feed !== 'iex' && feed !== 'sip') || !/^\d{4}-\d{2}-\d{2}$/.test(day ?? '')) {
    console.error('usage: pnpm tapes freeze iex|sip YYYY-MM-DD [--symbols S ...] [--note "..."]');
    process.exit(1);
  }
  try {
    const symbols = flagValues('--symbols');
    const note = flagValues('--note')?.join(' ');
    const m = freezeGolden(root, feed, day!, { ...(symbols ? { symbols } : {}), ...(note ? { note } : {}), allowToday: argv.includes('--allow-today') });
    console.log(`golden tape ${m.id}`);
    console.log(`  ${m.feed.toUpperCase()} ${m.day}  ${m.symbols.join(', ')}  ${m.files.length} files, ${kb(m.files.reduce((a, f) => a + f.bytes, 0))}`);
    console.log(`  sha256 ${m.sha256}`);
  } catch (err) {
    console.error((err as Error).message);
    process.exit(1);
  }
} else if (cmd === 'verify') {
  const id = argv[1];
  if (!id) {
    console.error('usage: pnpm tapes verify <golden id>');
    process.exit(1);
  }
  try {
    const v = verifyGolden(root, id);
    if (v.ok) console.log(`${id}: OK, ${v.manifest.files.length} files match their hashes`);
    else {
      console.log(`${id}: CHANGED`);
      for (const p of v.problems) console.log(`  ${p}`);
      process.exit(1);
    }
  } catch (err) {
    console.error((err as Error).message);
    process.exit(1);
  }
} else if (cmd === 'list') {
  const tapes = listTapes(root);
  console.log(`store ${root}`);
  if (!tapes.length) console.log('  nothing recorded yet: run pnpm dev, open pnpm desk, and add symbols to the watch list during market hours');
  for (const t of tapes) {
    const f = (k: string) => {
      const stored = t.files[`${k}.parquet`]?.lines ?? 0;
      const live = t.files[k]?.lines ?? 0;
      const filled = t.files[`${k}.fill`]?.lines ?? 0;
      return `${(stored + live).toLocaleString('en-US')} ${k}${filled ? ` (+${filled.toLocaleString('en-US')} filled)` : ''}`;
    };
    const bytes = Object.values(t.files).reduce((a, x) => a + x.bytes, 0);
    const compacted = Object.keys(t.files).some((k) => k.endsWith('.parquet'));
    console.log(`  ${t.day}  ${t.feed.toUpperCase().padEnd(3)}  ${t.symbol.padEnd(6)}  ${f('trades')}, ${f('quotes')}, ${f('bars')}  (${kb(bytes)}${compacted ? ', compacted' : ''})`);
  }
  const golden = listGolden(root);
  if (golden.length) {
    console.log('golden tapes');
    for (const g of golden) console.log(`  ${g.id}  ${g.symbols.join(', ')}  ${kb(g.files.reduce((a, f) => a + f.bytes, 0))}${g.note ? `  "${g.note}"` : ''}`);
  }
} else {
  console.error('usage: pnpm tapes [freeze iex|sip YYYY-MM-DD | verify <id> | gaps iex|sip YYYY-MM-DD | fill iex|sip YYYY-MM-DD | import-mdx]');
  process.exit(1);
}
