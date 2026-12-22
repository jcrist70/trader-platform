/**
 * `pnpm tapes` — what the market-data store holds (0.6.0), and golden tapes (0.9.2). Reads the store
 * directly; the master need not run. TP_STORE or TP_HOME select a non-standard store.
 *
 *   pnpm tapes                                   recorded days and golden tapes
 *   pnpm tapes freeze iex 2026-12-22 [--symbols RGTI ...] [--note "first whole session"]
 *                                                freeze a recorded day as a golden tape
 *   pnpm tapes verify <golden id>                re-hash a golden tape against its manifest
 */
import { freezeGolden, listGolden, verifyGolden } from '../services/master/src/market/golden.ts';
import { listTapes, storeRoot } from '../services/master/src/market/recorder.ts';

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

if (cmd === 'freeze') {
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
    const f = (k: string) => (t.files[k] ? `${t.files[k]!.lines.toLocaleString('en-US')} ${k}` : `0 ${k}`);
    const bytes = Object.values(t.files).reduce((a, x) => a + x.bytes, 0);
    console.log(`  ${t.day}  ${t.feed.toUpperCase().padEnd(3)}  ${t.symbol.padEnd(6)}  ${f('trades')}, ${f('quotes')}, ${f('bars')}  (${kb(bytes)})`);
  }
  const golden = listGolden(root);
  if (golden.length) {
    console.log('golden tapes');
    for (const g of golden) console.log(`  ${g.id}  ${g.symbols.join(', ')}  ${kb(g.files.reduce((a, f) => a + f.bytes, 0))}${g.note ? `  "${g.note}"` : ''}`);
  }
} else {
  console.error('usage: pnpm tapes [freeze iex|sip YYYY-MM-DD | verify <id>]');
  process.exit(1);
}
