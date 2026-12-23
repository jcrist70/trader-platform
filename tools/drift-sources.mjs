#!/usr/bin/env node
/**
 * Code drift between Trader v01, tradeTutor v01 and tradeAgent v01 (0.11.0, R0; ADR-0017).
 *
 *   node tools/drift-sources.mjs [--out <dir>]      (pnpm drift sources)
 *
 * Finds every source module the three apps have in common (same file name under src/ or packages/, plus the
 * counterparts named in COUNTERPARTS), compares the copies line by line and writes the matrix to
 * <out>/sources.json and sources.md (default proofs/drift). The repos are only read. Where they are:
 * TP_V01_TRADER, TP_V01_TUTOR, TP_V01_AGENT, else ../PORTFOLIO/<repo> beside this repo.
 *
 * Plain Node with no dependencies, so it runs wherever the repos are.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;
export const APPS = [
  { key: 'trader', name: 'Trader v01', dir: env.TP_V01_TRADER ?? join(REPO, '..', 'PORTFOLIO', 'TRADER-v01') },
  { key: 'tutor', name: 'tradeTutor v01', dir: env.TP_V01_TUTOR ?? join(REPO, '..', 'PORTFOLIO', 'tradeTutor-v01') },
  { key: 'agent', name: 'tradeAgent v01', dir: env.TP_V01_AGENT ?? join(REPO, '..', 'PORTFOLIO', 'tradeAgent-v01') },
];

/** Modules that do the same job under different names. */
export const COUNTERPARTS = [
  { module: 'order engine', files: ['orderEngine.ts', 'FillEngineCore.ts'] },
  { module: 'bracket engine', files: ['bracketOrderEngine.ts', 'BracketFillEngine.ts'] },
];

/** File names every app has for its own wiring: not shared logic. */
const WIRING = new Set(['index.ts', 'main.tsx', 'main.ts', 'App.tsx', 'ipc.ts', 'preload.ts', 'env.d.ts', 'vite-env.d.ts']);
const ROOTS = ['src', 'packages'];
const SKIP_DIRS = new Set(['node_modules', 'dist', 'out', 'build', 'coverage', '.git']);

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name) || e.name.includes('@')) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(e.name) && !/\.(test|spec)\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts') && !/[\\/]testing[\\/]/.test(p)) out.push(p);
  }
  return out;
}

const norm = (text) => text.replace(/\r\n/g, '\n').split('\n').map((l) => l.replace(/\s+$/, ''));
/** Whitespace and import specifiers ('./x' vs './x.js', "" vs '') do not count as drift. */
const canon = (lines) =>
  lines
    .map((l) => l.trim().replace(/"/g, "'").replace(/(from '[^']+?)\.js'/, "$1'").replace(/;$/, ''))
    .filter((l) => l !== '');

/** Lines in common (longest common subsequence), for a similarity of 2·common / (a + b). */
export function common(a, b) {
  const n = a.length;
  const m = b.length;
  let prev = new Uint32Array(m + 1);
  let cur = new Uint32Array(m + 1);
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    [prev, cur] = [cur, prev];
  }
  return prev[m];
}

export function compare(textA, textB) {
  if (textA === textB) return { state: 'identical', similarity: 1, changed: 0 };
  const a = canon(norm(textA));
  const b = canon(norm(textB));
  if (a.join('\n') === b.join('\n')) return { state: 'same code', similarity: 1, changed: 0 };
  // Import statements only say where a module comes from (each app names its own packages: @tt/…, @ta/…).
  const body = (lines) => lines.join('\n').replace(/^import\b[^;]*?from '[^']*'$/gm, '').replace(/^import '[^']*'$/gm, '');
  if (body(a) === body(b)) return { state: 'same code', similarity: 1, changed: 0 };
  const c = common(a, b);
  return { state: 'drifted', similarity: Math.round(((2 * c) / (a.length + b.length)) * 1000) / 1000, changed: a.length + b.length - 2 * c };
}

const git = (dir, args) => {
  try {
    return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
};

export function driftSources(apps = APPS) {
  const files = new Map(); // name -> [{app, path, text}]
  const repos = [];
  for (const app of apps) {
    if (!existsSync(app.dir)) throw new Error(`${app.name} not found at ${app.dir} (set TP_V01_${app.key.toUpperCase()})`);
    repos.push({ app: app.key, name: app.name, commit: git(app.dir, ['log', '-1', '--format=%h %cs']) || 'not a git repo', uncommitted: git(app.dir, ['status', '--short']).split('\n').filter(Boolean).length });
    for (const root of ROOTS) {
      for (const p of walk(join(app.dir, root))) {
        const name = basename(p);
        if (WIRING.has(name)) continue;
        const text = readFileSync(p, 'utf8');
        if (!files.has(name)) files.set(name, []);
        files.get(name).push({ app: app.key, path: relative(app.dir, p), text, lines: norm(text).length, sha: createHash('sha256').update(text).digest('hex').slice(0, 12) });
      }
    }
  }
  const groups = [];
  const add = (module, copies) => {
    if (copies.length < 2) return;
    const ref = copies.find((c) => c.app === 'trader') ?? copies.find((c) => c.app === 'tutor') ?? copies[0];
    const rows = copies.map((c) => ({ app: c.app, path: c.path, lines: c.lines, sha: c.sha, ...(c === ref ? { state: 'reference', similarity: 1, changed: 0 } : compare(ref.text, c.text)) }));
    const worst = rows.filter((r) => r.state !== 'reference');
    const state = worst.every((r) => r.state !== 'drifted') ? (worst.every((r) => r.state === 'identical') ? 'identical' : 'same code') : 'drifted';
    groups.push({ module, apps: [...new Set(copies.map((c) => c.app))], state, minSimilarity: Math.min(...worst.map((r) => r.similarity)), copies: rows });
  };
  const counterpartFiles = new Set(COUNTERPARTS.flatMap((c) => c.files));
  for (const [name, copies] of files) if (!counterpartFiles.has(name)) add(name, copies);
  for (const c of COUNTERPARTS) add(c.module, c.files.flatMap((f) => files.get(f) ?? []));
  const order = { drifted: 0, 'same code': 1, identical: 2 };
  for (const g of groups) if (g.state !== 'drifted') g.minSimilarity = 1;
  groups.sort((a, b) => order[a.state] - order[b.state] || a.minSimilarity - b.minSimilarity || a.module.localeCompare(b.module));
  return { generatedAt: new Date().toISOString(), repos, groups };
}

export function toMarkdown(r) {
  const n = (s) => r.groups.filter((g) => g.state === s).length;
  const cell = (g, app) => {
    const cs = g.copies.filter((c) => c.app === app);
    if (!cs.length) return '·';
    return cs.map((c) => (c.state === 'reference' ? `ref (${c.lines})` : c.state === 'drifted' ? `**${Math.round(c.similarity * 100)}%** (${c.changed} lines)` : c.state)).join('<br>');
  };
  const lines = [
    '# Code drift: Trader v01, tradeTutor v01, tradeAgent v01',
    '',
    `Generated ${r.generatedAt} by \`pnpm drift sources\` (ADR-0017). The repos were only read.`,
    '',
    '| App | Commit | Uncommitted files |',
    '|---|---|---|',
    ...r.repos.map((x) => `| ${x.name} | ${x.commit} | ${x.uncommitted} |`),
    '',
    `**${r.groups.length} modules exist in more than one place: ${n('drifted')} have drifted apart, ${n('same code')} differ only in formatting or import spelling, ${n('identical')} are identical.**`,
    '',
    'Each copy is compared with the reference copy (Trader\'s where it has one, else the tutor\'s). A percentage is the share of lines the two copies have in common, ignoring whitespace, blank lines, quote style and `.js` on imports; the line count is lines added plus removed. `same code` means only those or the import lines differ (each app names its own packages, such as \`@tt/shared\` and \`@ta/shared\`). Within one app, a second copy (a package and the app beside it) is compared with the same reference.',
    '',
    '| Module | Trader v01 | tradeTutor v01 | tradeAgent v01 | State |',
    '|---|---|---|---|---|',
    ...r.groups.map((g) => `| \`${g.module}\` | ${cell(g, 'trader')} | ${cell(g, 'tutor')} | ${cell(g, 'agent')} | ${g.state} |`),
    '',
    '## Where each copy lives',
    '',
    ...r.groups.flatMap((g) => [`- \`${g.module}\`: ${g.copies.map((c) => `${c.app} \`${c.path}\` (${c.sha})`).join(', ')}`]),
    '',
  ];
  return lines.join('\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--out');
  const out = resolve(i > 0 ? process.argv[i + 1] : join(REPO, 'proofs', 'drift'));
  try {
    const r = driftSources();
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'sources.json'), JSON.stringify({ ...r, groups: r.groups }, null, 2) + '\n');
    writeFileSync(join(out, 'sources.md'), toMarkdown(r));
    const n = (s) => r.groups.filter((g) => g.state === s).length;
    console.log(`${r.groups.length} shared modules: ${n('drifted')} drifted, ${n('same code')} same code, ${n('identical')} identical → ${join(out, 'sources.md')}`);
    for (const g of r.groups.filter((x) => x.state === 'drifted').slice(0, 12)) console.log(`  ${g.module.padEnd(26)} ${Math.round(g.minSimilarity * 100)}% in common at worst (${g.apps.join(', ')})`);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
