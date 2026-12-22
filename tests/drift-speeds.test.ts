/**
 * Speed drift (0.11.2, ADR-0017): the virtual clock, and the tutor's and agent's replay on a seeded session at
 * every speed, the same matrix on every run.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { VirtualClock } from '../drift/speeds/clock.ts';
import { REPO, tempHome } from './helpers.ts';

test('the virtual clock fires timers in time order, lets promises settle between them, and moves Date', async () => {
  const c = new VirtualClock(1_000_000);
  c.install();
  const seen: string[] = [];
  try {
    const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
    const loop = (async () => {
      for (let i = 0; i < 3; i++) {
        await sleep(100);
        seen.push(`loop ${Date.now() - 1_000_000}`);
      }
    })();
    const iv = setInterval(() => seen.push(`tick ${Date.now() - 1_000_000}`), 120);
    let done = false;
    void loop.then(() => (done = true));
    await c.run({ done: () => done });
    clearInterval(iv);
    assert.equal(new Date().getTime(), 1_000_300);
  } finally {
    c.uninstall();
  }
  assert.deepEqual(seen, ['loop 100', 'tick 120', 'loop 200', 'tick 240', 'loop 300']);
  assert.ok(Math.abs(Date.now() - new Date().getTime()) < 1000, 'real clock back');
});

test('pnpm drift speeds --synthetic: both apps at six speeds; without a fill delay the fills match at every speed', () => {
  const runs = [1, 2].map(() => {
    const out = join(tempHome(), 'drift');
    const r = spawnSync(process.execPath, ['tools/drift.mjs', 'speeds', '--synthetic', '--out', out], { cwd: REPO, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const j = JSON.parse(readFileSync(join(out, 'speeds.json'), 'utf8')) as { generatedAt?: string; runs: { speed: number }[]; verdicts: { app: string; fillDelaySec: number; tapeSame: boolean; decisionsSame: boolean; recordSame: boolean }[] };
    delete j.generatedAt;
    return j;
  });
  assert.deepEqual(runs[0], runs[1], 'deterministic');
  const r = runs[0]!;
  assert.equal(r.runs.length, 24);
  assert.deepEqual([...new Set(r.runs.map((x) => x.speed))], [1, 2, 5, 10, 30, 100]);
  const v = (app: string, d: number) => r.verdicts.find((x) => x.app === app && x.fillDelaySec === d)!;
  for (const app of ['tutor', 'agent']) {
    assert.ok(v(app, 0).tapeSame && v(app, 0).decisionsSame, `${app}: same chart and fills at every speed without a delay`);
  }
  assert.equal(v('tutor', 0).recordSame, false, 'the tutor stamps rows with this machine’s clock');
  assert.equal(v('agent', 0).recordSame, true, 'the agent stamps rows with the session time');
});
