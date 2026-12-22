/** The code drift matrix (0.11.0, ADR-0017) on three small made-up repos laid out like the v01 apps. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { REPO, tempHome } from './helpers.ts';

function put(root: string, rel: string, text: string) {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
}

test('pnpm drift sources: identical, same code, drifted, counterparts; wiring and tests left out', () => {
  const home = tempHome();
  const [trader, tutor, agent] = ['trader', 'tutor', 'agent'].map((k) => join(home, k));
  const engine = Array.from({ length: 20 }, (_, i) => `export const rule${i} = ${i};`).join('\n') + '\n';
  put(trader!, 'src/main/engine/orderEngine.ts', engine);
  put(tutor!, 'packages/fill-engine/src/FillEngineCore.ts', engine.replace('rule3 = 3', 'rule3 = 33').replace('rule4 = 4', 'rule4 = 44'));
  put(trader!, 'src/shared/same.ts', 'export const a = 1;\n');
  put(tutor!, 'src/renderer/src/same.ts', 'export const a = 1;\n');
  put(tutor!, 'packages/market-replay/src/clock.ts', 'import type { C } from "@tt/fill-engine";\nexport const now = (c: C) => c.now();\n');
  put(agent!, 'packages/market-replay/src/clock.ts', "import type { C } from '@ta/fill-engine'\n\nexport const now = (c: C) => c.now()   \n");
  for (const r of [trader!, tutor!, agent!]) {
    put(r, 'src/index.ts', `export * from './${r}';\n`);
    put(r, 'src/only.test.ts', 'test();\n');
  }
  const out = join(home, 'out');
  const res = spawnSync(process.execPath, ['tools/drift.mjs', 'sources', '--out', out], { cwd: REPO, encoding: 'utf8', env: { ...process.env, TP_V01_TRADER: trader, TP_V01_TUTOR: tutor, TP_V01_AGENT: agent } });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /^3 shared modules: 1 drifted, 1 same code, 1 identical/);
  const r = JSON.parse(readFileSync(join(out, 'sources.json'), 'utf8')) as { groups: { module: string; state: string; minSimilarity: number; copies: { app: string; changed: number }[] }[] };
  const by = Object.fromEntries(r.groups.map((g) => [g.module, g]));
  assert.deepEqual(Object.keys(by).sort(), ['clock.ts', 'order engine', 'same.ts']);
  assert.equal(by['order engine']!.state, 'drifted');
  assert.equal(by['order engine']!.minSimilarity, 0.9);
  assert.equal(by['order engine']!.copies.find((c) => c.app === 'tutor')!.changed, 4);
  assert.equal(by['clock.ts']!.state, 'same code');
  assert.equal(by['same.ts']!.state, 'identical');
  assert.match(readFileSync(join(out, 'sources.md'), 'utf8'), /\| `order engine` \| ref \(21\) \| \*\*90%\*\* \(4 lines\) \| · \| drifted \|/);

  const missing = spawnSync(process.execPath, ['tools/drift.mjs', 'sources', '--out', out], { cwd: REPO, encoding: 'utf8', env: { ...process.env, TP_V01_TRADER: join(home, 'nowhere'), TP_V01_TUTOR: tutor, TP_V01_AGENT: agent } });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Trader v01 not found at /);
});
