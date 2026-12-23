/**
 * Engine drift (0.11.1, ADR-0017): every scenario in drift/engines/scenarios.ts through Trader v01's order
 * engine, tradeTutor v01's fill engine and tradeAgent v01's fill engine, on one scripted broker.
 *
 *   pnpm drift engines [--out <dir>]     (default proofs/drift; writes engines.json and engines.md)
 *
 * The engines are the vendored v01 sources in drift/v01/<app>/, checked against SOURCE.json first. Needs
 * TSX_TSCONFIG_PATH=drift/tsconfig.json (pnpm drift sets it) so the apps' package names resolve.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ENGINES, type Engine, type Observed, runScenario } from '../drift/engines/harness.ts';
import { SCENARIOS, type Scenario } from '../drift/engines/scenarios.ts';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const NAMES: Record<Engine, string> = { trader: 'Trader v01', tutor: 'tradeTutor v01', agent: 'tradeAgent v01' };

interface Source {
  app: string;
  repo: string;
  commit: string;
  files: Record<string, { sha256: string; state: string }>;
}

export function verifyVendored(): Source[] {
  return ENGINES.map((e) => {
    const dir = join(REPO, 'drift', 'v01', e);
    const src = JSON.parse(readFileSync(join(dir, 'SOURCE.json'), 'utf8')) as Source;
    for (const [f, v] of Object.entries(src.files)) {
      const sha = createHash('sha256').update(readFileSync(join(dir, f))).digest('hex');
      if (sha !== v.sha256) throw new Error(`drift/v01/${e}/${f} does not match SOURCE.json: the vendored engine was changed`);
    }
    return src;
  });
}

const px = (n: number) => n.toFixed(2);
export function describe(o: Observed): string {
  return [...o.timeline, o.position === 0 ? 'broker ends flat' : `**broker ends ${o.position > 0 ? 'long' : 'short'} ${Math.abs(o.position)}**`].join('; ');
}

/** What is compared: the orders, cancels, rows, refusals and final position, not message wording or timestamps. */
const key = (o: Observed) => JSON.stringify({ refused: !!o.refused, sent: o.sent, cancels: o.cancels, rows: o.rows.map(({ timeFrom: _t, ...r }) => r), exitRefused: o.errors.length, position: o.position });

export interface EngineDrift {
  generatedAt: string;
  sources: { app: string; repo: string; commit: string; files: number; uncommitted: number }[];
  scenarios: { id: string; title: string; scenario: Scenario; agree: boolean; groups: Engine[][]; observed: Record<Engine, Observed> }[];
  fillTime: Record<Engine, string>;
}

export async function engineDrift(): Promise<EngineDrift> {
  const sources = verifyVendored();
  const scenarios: EngineDrift['scenarios'] = [];
  for (const s of SCENARIOS) {
    const observed = {} as Record<Engine, Observed>;
    for (const e of ENGINES) observed[e] = await runScenario(e, s);
    const groups: Engine[][] = [];
    for (const e of ENGINES) {
      const g = groups.find((x) => key(observed[x[0]!]) === key(observed[e]));
      if (g) g.push(e);
      else groups.push([e]);
    }
    scenarios.push({ id: s.id, title: s.title, scenario: s, agree: groups.length === 1, groups, observed });
  }
  const timeOf = (e: Engine) => scenarios.flatMap((x) => x.observed[e].rows).find((r) => r.timeFrom)?.timeFrom;
  const fillTime = Object.fromEntries(
    ENGINES.map((e) => [
      e,
      timeOf(e) === 'session'
        ? 'passes the replayed quote’s session time to the ledger'
        : e === 'trader'
          ? 'passes no time; the ledger stamps its own clock (live: the session’s time)'
          : 'passes no time; its ledger stamps this machine’s clock, so a replayed trade is recorded at the time it was practised, not the session time',
    ]),
  ) as Record<Engine, string>;
  return {
    generatedAt: new Date().toISOString(),
    sources: sources.map((s) => ({ app: s.app, repo: s.repo, commit: s.commit.slice(0, 7), files: Object.keys(s.files).length, uncommitted: Object.values(s.files).filter((f) => f.state !== 'committed').length })),
    scenarios,
    fillTime,
  };
}

export function toMarkdown(r: EngineDrift): string {
  const differ = r.scenarios.filter((s) => !s.agree);
  const lines = [
    '# Engine drift: Trader v01, tradeTutor v01, tradeAgent v01',
    '',
    `Generated ${r.generatedAt} by \`pnpm drift engines\` (ADR-0017). Each scenario runs through each app's own engine, unchanged, on the same scripted broker: an order rests until the scenario fills it, a cancel succeeds, an exit fills at the touch.`,
    '',
    '| App | Commit | Engine files | Uncommitted when copied |',
    '|---|---|---|---|',
    ...r.sources.map((s) => `| ${NAMES[s.app as Engine]} | ${s.commit} | ${s.files} | ${s.uncommitted} |`),
    '',
    `**${r.scenarios.length} scenarios: the three engines agree on ${r.scenarios.length - differ.length} and differ on ${differ.length}.**`,
    '',
    '| Scenario | Trader v01 | tradeTutor v01 | tradeAgent v01 | Same? |',
    '|---|---|---|---|---|',
    ...r.scenarios.map((s) => `| **${s.title}** (\`${s.id}\`) | ${describe(s.observed.trader)} | ${describe(s.observed.tutor)} | ${describe(s.observed.agent)} | ${s.agree ? 'yes' : `no: ${s.groups.map((g) => g.map((e) => NAMES[e].split(' ')[0]).join(' + ')).join(' vs ')}`} |`),
    '',
    'Compared: orders sent (type, side, quantity, limit, time in force), cancels and when, ledger rows, refusals, exit refusals, and the position the broker ends with. Message wording is not compared.',
    '',
    '## Time recorded for a fill',
    '',
    ...(Object.entries(r.fillTime) as [Engine, string][]).map(([e, t]) => `- ${NAMES[e]}: ${t}.`),
    '',
    '## Scenarios',
    '',
    ...r.scenarios.map((s) => {
      const sc = s.scenario;
      return `- \`${s.id}\`: ${sc.side} ${sc.qty}, tol ${sc.tol}, ${sc.allowPartialFill ? 'partial fills allowed (day)' : 'full only (fok)'}, click ${px(sc.click[0])}/${px(sc.click[1])}${sc.atSubmit ? `, book ${px(sc.atSubmit[0])}/${px(sc.atSubmit[1])} at submit` : ''}${sc.open === false ? ', session closed' : ''}${sc.brokerHolds != null ? `, broker holds ${sc.brokerHolds}` : ''}; steps: ${sc.steps.map((st, i) => `${i + 1}. ${typeof st === 'string' ? st : 'quote' in st ? `book ${px(st.quote[0])}/${px(st.quote[1])}` : `fill to ${st.fill}`}`).join(', ') || 'none'}`;
    }),
    '',
  ];
  return lines.join('\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--out');
  const out = resolve(i > 0 ? process.argv[i + 1]! : join(REPO, 'proofs', 'drift'));
  try {
    const r = await engineDrift();
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'engines.json'), JSON.stringify(r, null, 2) + '\n');
    writeFileSync(join(out, 'engines.md'), toMarkdown(r));
    const differ = r.scenarios.filter((s) => !s.agree);
    console.log(`${r.scenarios.length} scenarios: engines agree on ${r.scenarios.length - differ.length}, differ on ${differ.length} → ${join(out, 'engines.md')}`);
    for (const s of differ) console.log(`  ${s.id.padEnd(30)} ${s.groups.map((g) => g.join('+')).join(' vs ')}`);
    process.exit(0);
  } catch (err) {
    console.error((err as Error).message);
    process.exit(1);
  }
}
