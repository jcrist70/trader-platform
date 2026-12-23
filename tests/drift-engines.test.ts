/**
 * Engine drift (0.11.1, ADR-0017): the vendored v01 engines are intact, every scenario runs on every engine,
 * and the matrix comes out the same on every run.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { REPO, tempHome } from './helpers.ts';

test('pnpm drift engines: twelve scenarios on three engines, the same result every run', () => {
  const runs = [1, 2].map(() => {
    const out = join(tempHome(), 'drift');
    const r = spawnSync(process.execPath, ['tools/drift.mjs', 'engines', '--out', out], { cwd: REPO, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const j = JSON.parse(readFileSync(join(out, 'engines.json'), 'utf8')) as { generatedAt?: string; sources: { commit: string }[]; scenarios: { id: string; agree: boolean; observed: Record<string, { position: number; sent: unknown[]; refused?: string }> }[] };
    delete j.generatedAt;
    return j;
  });
  assert.deepEqual(runs[0], runs[1], 'deterministic');
  const r = runs[0]!;
  assert.deepEqual(r.sources.map((s) => s.commit), ['936b68d', 'a643a85', '9212f86']);
  assert.equal(r.scenarios.length, 12);
  const by = Object.fromEntries(r.scenarios.map((s) => [s.id, s]));
  for (const id of ['entry-fill-exit', 'short-fill-cover', 'closed', 'tol-two-ticks', 'partial-then-tol', 'partial-then-exit']) assert.ok(by[id]!.agree, `${id} agrees`);
  // What each engine did where they differ, as measured on the vendored sources.
  assert.deepEqual(['trader', 'tutor', 'agent'].map((e) => by['double-exit']!.observed[e]!.position), [0, -100, -100]);
  assert.deepEqual(['trader', 'tutor', 'agent'].map((e) => by['exit-broker-holds-less']!.observed[e]!.position), [0, -40, -40]);
  assert.deepEqual(['trader', 'tutor', 'agent'].map((e) => !!by['moved-two-ticks-before-submit']!.observed[e]!.refused), [true, false, false]);
});
