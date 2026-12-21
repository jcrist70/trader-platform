/**
 * `pnpm tapes` — what the session recorder has stored (0.6.0). Reads the store directly; the master
 * need not run. TP_STORE or TP_HOME select a non-standard store.
 */
import { listTapes, storeRoot } from '../services/master/src/market/recorder.ts';

const root = storeRoot(process.env);
const tapes = listTapes(root);
console.log(`store ${root}`);
if (!tapes.length) {
  console.log('  nothing recorded yet: run pnpm dev, open pnpm desk, and add symbols to the watch list during market hours');
  process.exit(0);
}
const kb = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
for (const t of tapes) {
  const f = (k: string) => (t.files[k] ? `${t.files[k]!.lines.toLocaleString('en-US')} ${k}` : `0 ${k}`);
  const bytes = Object.values(t.files).reduce((a, x) => a + x.bytes, 0);
  console.log(`  ${t.day}  ${t.feed.toUpperCase().padEnd(3)}  ${t.symbol.padEnd(6)}  ${f('trades')}, ${f('quotes')}, ${f('bars')}  (${kb(bytes)})`);
}
