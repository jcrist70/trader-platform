/**
 * Where the platform's data is (ADR-0018), and moving it out of the application-data folder.
 *
 *   pnpm data          the data folder, the store and the stats outputs, with sizes; anything left behind
 *   pnpm data move     move recordings and stats outputs from where they were before 0.12.0 into the data
 *                      folder; refused while a master or stats service is running (stop pnpm dev first)
 */
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { dataHome, instanceRoot, legacyDataPaths, pidAlive, readServiceRecord, replaceFile } from '@tp/instance';

const env = process.env;
const size = (p: string): number => {
  if (!existsSync(p)) return 0;
  const st = statSync(p);
  if (!st.isDirectory()) return st.size;
  return readdirSync(p).reduce((a, n) => a + size(join(p, n)), 0);
};
const fmt = (b: number) => (b > 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b > 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.round(b / 1e3)} kB`);
const nonEmpty = (p: string) => existsSync(p) && readdirSync(p).length > 0;

const legacy = legacyDataPaths(process.platform, env);
// Where things belong from 0.12.0 on (storeRoot and statsRoot still answer the old place until the move).
const home = dataHome(env);
const items = [
  { what: 'recordings (store)', from: legacy.store, to: env.TP_STORE ?? (env.TP_HOME ? join(env.TP_HOME, 'store') : join(home, 'store')) },
  ...(['prod', 'dev'] as const).map((m) => ({ what: `stats outputs (${m.toUpperCase()})`, from: legacy.stats[m], to: env.TP_HOME ? join(instanceRoot(m, env), 'stats') : join(home, 'stats', m) })),
];

export function running(): string[] {
  const out: string[] = [];
  for (const mode of ['prod', 'dev'] as const) {
    const root = instanceRoot(mode, env);
    for (const svc of ['master', 'stats'] as const) {
      const rec = readServiceRecord(root, svc);
      if (rec && pidAlive(rec.pid)) out.push(`${mode.toUpperCase()} ${svc} (pid ${rec.pid})`);
    }
  }
  return out;
}

const cmd = process.argv[2];
if (!cmd) {
  console.log(`data folder ${dataHome(env)}${env.TP_DATA ? ' (TP_DATA)' : ''}`);
  for (const i of items) {
    console.log(`  ${i.what.padEnd(24)} ${i.to}  ${fmt(size(i.to))}`);
    if (i.from !== i.to && nonEmpty(i.from)) console.log(`  ${''.padEnd(24)} still in the old place: ${i.from} (${fmt(size(i.from))}); stop pnpm dev and run pnpm data move`);
  }
} else if (cmd === 'move') {
  const busy = running();
  if (busy.length) {
    console.error(`stop these first (Ctrl-C in the pnpm dev window), then run pnpm data move again: ${busy.join(', ')}`);
    process.exit(1);
  }
  let moved = 0;
  let refused = 0;
  for (const i of items) {
    if (i.from === i.to || !nonEmpty(i.from)) continue;
    if (nonEmpty(i.to)) {
      console.error(`  ${i.what}: ${i.to} already has data; left ${i.from} where it is (move or merge it by hand)`);
      refused++;
      continue;
    }
    mkdirSync(dirname(i.to), { recursive: true });
    if (existsSync(i.to)) rmSync(i.to, { recursive: true });
    try {
      replaceFile(i.from, i.to);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
      cpSync(i.from, i.to, { recursive: true, preserveTimestamps: true });
      rmSync(i.from, { recursive: true });
    }
    console.log(`  ${i.what}: moved to ${i.to} (${fmt(size(i.to))})`);
    moved++;
  }
  console.log(moved ? `moved ${moved}; start pnpm dev again` : refused ? '' : 'nothing to move: the data is already in the data folder');
  if (refused) process.exit(1);
} else {
  console.error('usage: pnpm data [move]');
  process.exit(1);
}
