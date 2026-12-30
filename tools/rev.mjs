#!/usr/bin/env node
/**
 * `pnpm rev` — record a rev (ADR-0006, docs/REVS.md).
 *
 * Steps, in order; any failure fails the rev:
 *   1. version   root package.json version is valid, not behind the manifest, and has a CHANGELOG section
 *   2. architecture   tools/check-architecture.mjs
 *   3. typecheck      tsc --noEmit
 *   4. tests          node:test, TAP kept
 *   5. specs          OpenAPI, AsyncAPI, JSON Schema
 *   6. smoke          PROD and DEV side by side, restart under a live subscriber
 * Writes proofs/revs/<version>/ (replaced on re-run) and appends a run to proofs/manifest.json.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { arch, platform, release } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const version = pkg.version;
const OUT = join(ROOT, 'proofs', 'revs', version);
const MANIFEST = join(ROOT, 'proofs', 'manifest.json');
const startedAt = new Date();

// Preflight: say plainly what is missing instead of failing somewhere inside a step.
const [maj, min] = process.versions.node.split('.').map(Number);
if (maj < 22 || (maj === 22 && min < 4)) {
  console.error(`trader-platform needs Node 22.4 or later (this is ${process.version}). Install it from https://nodejs.org and run again.`);
  process.exit(1);
}
// Only what the root package.json declares is linked at the top of node_modules; pnpm keeps each workspace
// package's own dependencies (zod, ws) inside that package.
for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })) {
  if (!existsSync(join(ROOT, 'node_modules', dep))) {
    console.error(`node_modules/${dep} is missing. Run "pnpm install" in ${ROOT} first.`);
    process.exit(1);
  }
}

// Windows can briefly hold files in the old proof folder (indexer, antivirus): retry the removal.
rmSync(OUT, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
mkdirSync(OUT, { recursive: true });

const steps = [];
const sh = (cmd, args, opts = {}) => spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', env: { ...(opts.env ?? process.env), FORCE_COLOR: '0', NO_COLOR: '1' }, maxBuffer: 64 * 1024 * 1024 });

function step(name, fn) {
  const t0 = Date.now();
  process.stdout.write(`▸ ${name} … `);
  let ok = false;
  let note = '';
  try {
    ({ ok, note = '' } = fn());
  } catch (err) {
    note = err.message;
  }
  const ms = Date.now() - t0;
  steps.push({ name, ok, ms, note });
  console.log(`${ok ? 'ok' : 'FAILED'} (${(ms / 1000).toFixed(1)} s)${note ? ` — ${note}` : ''}`);
  return ok;
}

function run(file, cmd, args, opts = {}) {
  const r = sh(cmd, args, opts);
  writeFileSync(join(OUT, file), (r.stdout ?? '') + (r.stderr ? `\n--- stderr ---\n${r.stderr}` : ''));
  return r;
}

const semver = (v) => v.split('.').map(Number);
const cmp = (a, b) => {
  const [x, y] = [semver(a), semver(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
};

const manifest = existsSync(MANIFEST) ? JSON.parse(readFileSync(MANIFEST, 'utf8')) : { runs: [] };
const changelog = readFileSync(join(ROOT, 'docs', 'CHANGELOG.md'), 'utf8').replace(/\r\n/g, '\n'); // CRLF-safe
const section = (() => {
  const start = changelog.indexOf(`## [${version}]`);
  if (start < 0) return '';
  const next = changelog.indexOf('\n## [', start + 1);
  return changelog.slice(start, next < 0 ? undefined : next).trim();
})();

// 1. version
const passed = [
  step('version', () => {
    if (!/^\d+\.\d+\.\d+$/.test(version)) return { ok: false, note: `"${version}" is not x.y.z` };
    const highest = manifest.runs.map((r) => r.version).sort(cmp).at(-1);
    if (highest && cmp(version, highest) < 0) return { ok: false, note: `${version} is behind ${highest}; versions never go backwards` };
    if (!section) return { ok: false, note: `docs/CHANGELOG.md has no "## [${version}]" section` };
    writeFileSync(join(OUT, 'CHANGELOG-section.md'), section + '\n');
    const rerun = manifest.runs.some((r) => r.version === version);
    return { ok: true, note: rerun ? `re-run of ${version}` : `new rev ${version}` };
  }),
  // 2. architecture
  step('architecture', () => {
    const r = run('architecture.json', process.execPath, ['tools/check-architecture.mjs', '--json']);
    if (r.status === 0) cpSync(join(ROOT, 'architecture', 'REGISTRY.md'), join(OUT, 'REGISTRY.md'));
    const rep = JSON.parse(r.stdout || '{}');
    return { ok: r.status === 0, note: r.status === 0 ? `${rep.elements?.is} existing, ${rep.elements?.will} planned` : `${rep.problems?.length ?? '?'} problems` };
  }),
  // 3. typecheck
  step('typecheck', () => {
    const tsc = join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
    const r = run('typecheck.txt', process.execPath, [tsc, '--noEmit', '-p', 'tsconfig.json']);
    return { ok: r.status === 0, note: r.status === 0 ? '' : 'see typecheck.txt' };
  }),
  // 4. tests
  step('tests', () => {
    const files = readdirSync(join(ROOT, 'tests')).filter((f) => f.endsWith('.test.ts')).map((f) => `tests/${f}`);
    const r = run('tests.tap', process.execPath, ['--import', 'tsx', '--test', '--test-timeout=300000', '--test-reporter=tap', ...files]);
    const n = (k) => Number((r.stdout.match(new RegExp(`^# ${k} (\\d+)`, 'm')) ?? [])[1] ?? NaN);
    return { ok: r.status === 0 && n('fail') === 0, note: `${n('pass')} passed, ${n('fail')} failed` };
  }),
  // 5. specs
  step('specs', () => {
    const r = run('specs.log', process.execPath, ['--import', 'tsx', 'tools/gen-specs.ts', '--out', 'specs']);
    if (r.status === 0) cpSync(join(ROOT, 'specs'), join(OUT, 'specs'), { recursive: true });
    return { ok: r.status === 0, note: r.status === 0 ? `${JSON.parse(r.stdout).files.length} documents` : 'see specs.log' };
  }),
  // 6. stats: trendstat's synthetic proof through the stats service (about two minutes; skipped, and said
  // so, where this machine has no Python with numpy, pandas, and scikit-learn).
  step('stats', () => {
    const r = run('stats.tap', process.execPath, ['--import', 'tsx', '--test', '--test-timeout=600000', '--test-reporter=tap', 'tests/stats.test.ts'], {
      env: { ...process.env, TP_STATS_PROOF: '1', TP_STATS_PROOF_OUT: join(OUT, 'stats-proof.json') },
    });
    const skipped = /# SKIP no usable Python here: ([^\n]*)/.exec(r.stdout);
    if (skipped) return { ok: true, note: `skipped: no usable Python (${skipped[1]})` };
    const p = existsSync(join(OUT, 'stats-proof.json')) ? JSON.parse(readFileSync(join(OUT, 'stats-proof.json'), 'utf8')) : undefined;
    const v = p?.job?.smoke;
    const note = v ? `trendstat ${p.source.commit} on Python ${p.python.version}: signal ${v.signal.excessBps} bps (${v.signal.verdict?.split('.')[0]}), null ${v.null.excessBps} bps (${v.null.verdict?.split('.')[0]})` : 'see stats.tap';
    return { ok: r.status === 0 && !!v?.passed, note };
  }),
  // 7. drift (ADR-0017): the engine matrix and the speed matrix (on a seeded made-up session) on the vendored
  // v01 sources, always; the code matrix where the
  // v01 repos are beside this one (TP_V01_TRADER, TP_V01_TUTOR, TP_V01_AGENT), else said to be skipped.
  step('drift', () => {
    const e = run('drift-engines.log', process.execPath, ['tools/drift.mjs', 'engines', '--out', join(OUT, 'drift')]);
    if (e.status !== 0) return { ok: false, note: 'engines: see drift-engines.log' };
    const s = run('drift-sources.log', process.execPath, ['tools/drift.mjs', 'sources', '--out', join(OUT, 'drift')]);
    const sp = run('drift-speeds.log', process.execPath, ['tools/drift.mjs', 'speeds', '--synthetic', '--out', join(OUT, 'drift')]);
    if (sp.status !== 0) return { ok: false, note: 'speeds: see drift-speeds.log' };
    const ch = run('drift-charts.log', process.execPath, ['tools/drift.mjs', 'charts', '--synthetic', '--out', join(OUT, 'drift')]);
    if (ch.status !== 0) return { ok: false, note: 'charts: see drift-charts.log' };
    const engines = `${e.stdout.split('\n')[0].replace(/ → .*/, '')}; speeds (made-up session): ${sp.stdout.split('\n')[0].replace(/ → .*/, '').replace(/^.*?: /, '')}; charts (made-up day): ${ch.stdout.split('\n')[0].replace(/ → .*/, '').replace(/^.*?: /, '')}`;
    if (s.status !== 0 && / not found at /.test(s.stderr)) return { ok: true, note: `${engines}; code matrix skipped: v01 repos not here` };
    return { ok: s.status === 0, note: s.status === 0 ? `${engines}; ${s.stdout.split('\n')[0].replace(/ → .*/, '')}` : 'sources: see drift-sources.log' };
  }),
  // 8. smoke
  step('smoke', () => {
    const r = run('smoke.log', process.execPath, ['--import', 'tsx', 'tools/smoke.ts', '--out', join(OUT, 'smoke')]);
    const c = existsSync(join(OUT, 'smoke', 'checks.json')) ? JSON.parse(readFileSync(join(OUT, 'smoke', 'checks.json'), 'utf8')) : { checks: [] };
    const failed = c.checks.filter((x) => !x.ok).map((x) => x.name);
    return { ok: r.status === 0, note: failed.length ? `failed: ${failed.join('; ')}` : `${c.checks.length} checks` };
  }),
];
const ok = passed.every(Boolean);

// Environment and provenance.
const git = (...a) => {
  const r = sh('git', a);
  return r.status === 0 ? r.stdout.trim() : null;
};
const commit = git('rev-parse', 'HEAD');
const dirty = commit ? (git('status', '--porcelain') ?? '') !== '' : null;
const envInfo = { node: process.version, platform: `${platform()} ${release()} ${arch()}`, commit, dirty, startedAt: startedAt.toISOString() };
writeFileSync(join(OUT, 'env.json'), JSON.stringify(envInfo, null, 2) + '\n');

// Summary.
const smokeResult = existsSync(join(OUT, 'smoke', 'checks.json')) ? JSON.parse(readFileSync(join(OUT, 'smoke', 'checks.json'), 'utf8')) : { checks: [] };
const smokeChecks = smokeResult.checks;
const smokeStore = smokeResult.credentialStore ?? 'not recorded';
const summary = `# Rev ${version} — ${ok ? 'PASS' : 'FAIL'}

- **Recorded:** ${startedAt.toISOString()}
- **Node:** ${envInfo.node} on ${envInfo.platform}
- **Commit:** ${commit ? `\`${commit}\`${dirty ? ' (uncommitted changes present)' : ''}` : 'not a git repository yet'}
- **Credential store:** ${smokeStore}

## Steps

| Step | Result | Time | Note |
|---|---|---|---|
${steps.map((s) => `| ${s.name} | ${s.ok ? 'pass' : '**FAIL**'} | ${(s.ms / 1000).toFixed(1)} s | ${s.note.replace(/\|/g, '/')} |`).join('\n')}

## Observed in the smoke run

${smokeChecks.map((c) => `- ${c.ok ? '✅' : '❌'} ${c.name}`).join('\n') || '_smoke run did not complete_'}

## What this rev delivers

${section.split('\n').slice(1).join('\n').trim()}

## Files

| File | What it shows |
|---|---|
| \`CHANGELOG-section.md\` | The rev's own description |
| \`architecture.json\`, \`REGISTRY.md\` | Registry check result and the generated registry |
| \`typecheck.txt\` | Compiler output (empty when clean) |
| \`tests.tap\` | Every test and its result |
| \`specs/\` | OpenAPI, AsyncAPI, and JSON Schema as served by this rev |
| \`smoke/\` | Health, instance, services, and status pages from PROD and DEV; order-engine profile decisions; the auth check; the heartbeat stream across a restart; \`checks.json\` |
| \`env.json\` | Node, platform, commit |
`;
writeFileSync(join(OUT, 'SUMMARY.md'), summary);

// Manifest: one entry per run, with a hash of every artifact.
const files = [];
const walk = (dir) => {
  for (const f of readdirSync(dir).sort()) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p);
    else files.push({ path: relative(ROOT, p), sha256: createHash('sha256').update(readFileSync(p)).digest('hex') });
  }
};
walk(OUT);
manifest.runs.push({ version, ok, ...envInfo, finishedAt: new Date().toISOString(), steps: steps.map(({ name, ok, ms }) => ({ name, ok, ms })), files });
writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + '\n');

console.log(`\nrev ${version}: ${ok ? 'PASS' : 'FAIL'} → ${relative(ROOT, join(OUT, 'SUMMARY.md'))}`);
process.exit(ok ? 0 : 1);
