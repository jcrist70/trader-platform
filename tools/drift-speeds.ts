/**
 * Speed drift (0.11.2, ADR-0017): one recorded session replayed through tradeTutor v01's and tradeAgent v01's
 * practice stacks at 1×, 2×, 5×, 10×, 30× and the fastest the replayer allows, with the same clicks at the same
 * session times, on a virtual clock. Is the record the same at every speed?
 *
 *   pnpm drift speeds --golden <id>                       a golden tape (pnpm tapes freeze)
 *   pnpm drift speeds --day 2026-08-03 [--feed sip] [--symbol RGTI]   a day tape in the store
 *   pnpm drift speeds --synthetic                          a seeded made-up session (for pnpm rev)
 *   options: --from 09:30:00 --to 16:00:00 --out <dir> (default proofs/drift)
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { storeRoot } from '@tp/instance';
import { type Click, runAtSpeed, type Session, type SpeedRun } from '../drift/speeds/harness.ts';
import { loadSession } from '../drift/speeds/session.ts';
import { verifyVendored } from './drift-engines.ts';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const SPEEDS = [1, 2, 5, 10, 30, 100];
export const FILL_DELAYS = [0, 2];

/** Clicks through the session: every 20 minutes a long or a short, flattened 8 minutes later; tolerance one cent. */
export function clicksFor(from: string, to: string): Click[] {
  const sec = (hms: string) => hms.split(':').reduce((a, x) => a * 60 + Number(x), 0);
  const hms = (s: number) => [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map((x) => String(x).padStart(2, '0')).join(':');
  const out: Click[] = [];
  let n = 0;
  for (let t = sec(from) + 5 * 60; t + 8 * 60 < sec(to); t += 20 * 60) {
    out.push({ at: hms(t), do: n++ % 2 ? 'short' : 'long', qty: 100, tol: 0.01 });
    out.push({ at: hms(t + 8 * 60), do: 'flatten' });
  }
  return out;
}

/** A seeded random walk with uneven trade spacing, for runs without a recorded day. */
export function syntheticSession(day = '2026-08-03', minutes = 120): Session {
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const open = Date.parse(`${day}T13:30:00Z`);
  const trades: Session['trades'] = [];
  let p = 15;
  for (let t = open; t < open + minutes * 60_000; t += Math.floor(50 + rnd() * 3000)) {
    p = Math.max(1, Math.round((p + (rnd() - 0.5) * 0.04) * 100) / 100);
    trades.push({ tMs: t, p, s: 1 + Math.floor(rnd() * 300) });
  }
  const bars = new Map<number, Session['bars'][number]>();
  for (const tr of trades) {
    const time = Math.floor(tr.tMs / 60_000) * 60;
    const b = bars.get(time);
    if (!b) bars.set(time, { time, open: tr.p, high: tr.p, low: tr.p, close: tr.p, volume: tr.s });
    else Object.assign(b, { high: Math.max(b.high, tr.p), low: Math.min(b.low, tr.p), close: tr.p, volume: b.volume + tr.s });
  }
  return { symbol: 'SYNTH', day, bars: [...bars.values()], trades };
}

export interface SpeedDrift {
  generatedAt: string;
  session: { source: string; symbol: string; day: string; from: string; to: string; bars: number; trades: number };
  clicks: Click[];
  runs: SpeedRun[];
  verdicts: { app: string; fillDelaySec: number; tapeSame: boolean; decisionsSame: boolean; recordSame: boolean; differences: string[] }[];
}

export async function speedDrift(session: Session, source: string, from: string, to: string): Promise<SpeedDrift> {
  verifyVendored();
  const clicks = clicksFor(from, to);
  const runs: SpeedRun[] = [];
  const verdicts: SpeedDrift['verdicts'] = [];
  for (const app of ['tutor', 'agent'] as const) {
    for (const d of FILL_DELAYS) {
      const rs: SpeedRun[] = [];
      for (const sp of SPEEDS) rs.push(await runAtSpeed(app, session, clicks, sp, d));
      runs.push(...rs);
      const base = rs[0]!;
      const differences: string[] = [];
      for (const r of rs.slice(1)) {
        const plain = (e: SpeedRun['events'][number] | undefined) => (e ? JSON.stringify({ ...e, stamped: undefined }) : '');
        const i = r.events.findIndex((e, k) => plain(e) !== plain(base.events[k]));
        if (i >= 0 || r.events.length !== base.events.length) {
          const k = i >= 0 ? i : Math.min(r.events.length, base.events.length);
          const a = base.events[k];
          const b = r.events[k];
          differences.push(`${r.speed}×: event ${k + 1} ${b ? `${b.what}${b.side ? ` ${b.side} ${b.qty} @ ${b.price}` : ''} at ${b.session}` : 'missing'} where 1× has ${a ? `${a.what}${a.side ? ` ${a.side} ${a.qty} @ ${a.price}` : ''} at ${a.session}` : 'nothing'}`);
        }
      }
      verdicts.push({ app, fillDelaySec: d, tapeSame: rs.every((r) => r.tapeHash === base.tapeHash), decisionsSame: rs.every((r) => r.decisionHash === base.decisionHash), recordSame: rs.every((r) => r.recordHash === base.recordHash), differences });
    }
  }
  return { generatedAt: new Date().toISOString(), session: { source, symbol: session.symbol, day: session.day, from, to, bars: session.bars.length, trades: session.trades.length }, clicks, runs, verdicts };
}

const NAME = { tutor: 'tradeTutor v01', agent: 'tradeAgent v01' } as const;
export function toMarkdown(r: SpeedDrift): string {
  const sessionSec = r.session.bars * 60;
  const yes = (b: boolean) => (b ? 'same' : '**differs**');
  return [
    '# Speed drift: tradeTutor v01 and tradeAgent v01 replay',
    '',
    `Generated ${r.generatedAt} by \`pnpm drift speeds\` (ADR-0017). Session: ${r.session.source}, ${r.session.symbol} ${r.session.day} ${r.session.from}–${r.session.to} ET (${r.session.bars} bars, ${r.session.trades.toLocaleString('en-US')} trades). Each app's own replayer, quote model, fill engine and historic fill adapter, unchanged, run on a virtual clock at ${SPEEDS.map((s) => `${s}×`).join(', ')} (${SPEEDS.at(-1)}× is the fastest its replayer allows). The same ${r.clicks.length} clicks happen at the same session times at every speed: every 20 minutes a long or short of 100 with a one-cent tolerance, flattened 8 minutes later. Fill delay is the apps' "fill delay" setting (0 is their default).`,
    '',
    '| App | Fill delay | Chart shown (bars, ticks) | Fills: price, quantity, session time | Record as the app’s ledger stamps it |',
    '|---|---|---|---|---|',
    ...r.verdicts.map((v) => `| ${NAME[v.app as 'tutor']} | ${v.fillDelaySec} s | ${yes(v.tapeSame)} | ${yes(v.decisionsSame)} | ${yes(v.recordSame)} |`),
    '',
    '## Where a speed differs from 1×',
    '',
    ...r.verdicts.flatMap((v) => (v.differences.length ? [`- ${NAME[v.app as 'tutor']}, fill delay ${v.fillDelaySec} s:`, ...v.differences.map((d) => `  - ${d}`)] : [`- ${NAME[v.app as 'tutor']}, fill delay ${v.fillDelaySec} s: no difference in fills.`])),
    '',
    '## How long each replay takes, and the speed it really runs at',
    '',
    '| App | Fill delay | ' + SPEEDS.map((s) => `${s}×`).join(' | ') + ' |',
    '|---|---|' + SPEEDS.map(() => '---').join('|') + '|',
    ...r.verdicts.map((v) => {
      const rs = r.runs.filter((x) => x.app === v.app && x.fillDelaySec === v.fillDelaySec);
      return `| ${NAME[v.app as 'tutor']} | ${v.fillDelaySec} s | ` + rs.map((x) => `${Math.round(x.wallMs / 1000)} s (${(sessionSec / (x.wallMs / 1000)).toFixed(1)}×)`).join(' | ') + ' |';
    }),
    '',
    'The record column compares the time each app’s ledger writes on a row. The agent’s engine passes the replayed session time; the tutor’s passes none, so its ledger writes this machine’s clock, and a faster replay writes earlier times. Fill delay is checked by the historic adapter every 50 ms of this machine’s time, which is more session time at a higher speed, so with a delay the fill lands later in the session, after more ticks of tolerance checks.',
    '',
  ].join('\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (k: string) => {
    const i = process.argv.indexOf(k);
    return i > 0 ? process.argv[i + 1] : undefined;
  };
  const from = arg('--from') ?? '09:30:00';
  const to = arg('--to') ?? '16:00:00';
  const out = resolve(arg('--out') ?? join(REPO, 'proofs', 'drift'));
  try {
    let session: Session;
    let source: string;
    if (process.argv.includes('--synthetic')) {
      session = syntheticSession();
      source = 'a seeded made-up session (no recorded day given)';
    } else if (arg('--golden')) {
      const dir = join(storeRoot(), 'golden', arg('--golden')!);
      if (!existsSync(dir)) throw new Error(`no golden tape ${arg('--golden')} in ${join(storeRoot(), 'golden')}`);
      const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as { day: string; symbols: string[] };
      const symbol = arg('--symbol') ?? m.symbols[0]!;
      session = await loadSession(join(dir, symbol), m.day, symbol, { from, to });
      source = `golden tape ${arg('--golden')}`;
    } else if (arg('--day')) {
      const feed = arg('--feed') ?? 'sip';
      const dayDir = join(storeRoot(), 'tapes', feed, arg('--day')!);
      const symbol = arg('--symbol') ?? (existsSync(dayDir) ? readdirSync(dayDir).find((n) => /^[A-Z.]+$/.test(n)) : undefined);
      if (!symbol) throw new Error(`no recording in ${dayDir}`);
      session = await loadSession(join(dayDir, symbol), arg('--day')!, symbol, { from, to });
      source = `${feed.toUpperCase()} day tape in the store`;
    } else throw new Error('usage: pnpm drift speeds --golden <id> | --day YYYY-MM-DD [--feed sip] [--symbol S] | --synthetic');
    const r = await speedDrift(session, source, process.argv.includes('--synthetic') ? '09:30:00' : from, process.argv.includes('--synthetic') ? '11:30:00' : to);
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'speeds.json'), JSON.stringify(r, null, 2) + '\n');
    writeFileSync(join(out, 'speeds.md'), toMarkdown(r));
    const bad = r.verdicts.filter((v) => !v.decisionsSame);
    console.log(`${r.verdicts.length} replays × ${SPEEDS.length} speeds: fills the same at every speed in ${r.verdicts.length - bad.length}, differ in ${bad.length} → ${join(out, 'speeds.md')}`);
    for (const v of bad) console.log(`  ${v.app} fill delay ${v.fillDelaySec} s: ${v.differences.length} speeds differ from 1×`);
    process.exit(0);
  } catch (err) {
    console.error((err as Error).message);
    process.exit(1);
  }
}
