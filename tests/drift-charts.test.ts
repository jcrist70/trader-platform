/** Chart drift (0.11.3, ADR-0017) on the seeded made-up December day: the same table on every run. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { REPO, tempHome } from './helpers.ts';

test('pnpm drift charts --synthetic: every builder against the tape; the tutor’s replay window on a winter day', () => {
  const runs = [1, 2].map(() => {
    const out = join(tempHome(), 'drift');
    const r = spawnSync(process.execPath, ['tools/drift.mjs', 'charts', '--synthetic', '--out', out], { cwd: REPO, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const j = JSON.parse(readFileSync(join(out, 'charts.json'), 'utf8')) as { generatedAt?: string; builders: { name: string; missing: number; outside: number; differ: { any: number }; firstLast: string[] }[] };
    delete j.generatedAt;
    return j;
  });
  assert.deepEqual(runs[0], runs[1], 'deterministic');
  const by = Object.fromEntries(runs[0]!.builders.map((b) => [b.name, b]));
  assert.deepEqual(Object.keys(by), ['tape', 'all prints', 'mdx-embed', 'Trader v01 chart', 'tradeTutor v01 replay', 'tradeAgent v01 replay']);
  assert.equal(by['tape']!.differ.any, 0);
  // New York is on standard time in December; the v01 replays assume daylight time (-04:00).
  for (const app of ['tradeTutor v01 replay', 'tradeAgent v01 replay']) {
    assert.deepEqual([by[app]!.firstLast, by[app]!.missing, by[app]!.outside], [['08:30', '14:59'], 60, 60]);
  }
  assert.ok(by['all prints']!.differ.any > 0, 'odd lots move the high and low when nothing filters them');
});
