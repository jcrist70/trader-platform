/**
 * The data folder (0.12.0, ADR-0018): recordings and stats outputs live in ~/trader-platform-data; data from
 * before stays in use where it was until `pnpm data move`, which refuses while a master or stats service runs.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { dataHome, legacyDataPaths, platformDataDir, statsRoot } from '@tp/instance';
import { REPO, tempHome } from './helpers.ts';

const clean = (home: string) => {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: join(home, 'AppData', 'Local') };
  for (const k of ['TP_HOME', 'TP_STORE', 'TP_DATA', 'XDG_DATA_HOME', 'TP_MODE']) delete env[k];
  return env;
};
const run = (env: NodeJS.ProcessEnv, ...args: string[]) => spawnSync(process.execPath, ['--import', 'tsx', ...args], { cwd: REPO, encoding: 'utf8', env });
const where = (env: NodeJS.ProcessEnv) => JSON.parse(run(env, '-e', "import('@tp/instance').then((m) => console.log(JSON.stringify({ store: m.storeRoot(), stats: m.statsRoot('dev', 'x') })))").stdout) as { store: string; stats: string };

test('the data folder is in the home folder; TP_DATA moves it; tests keep their own', () => {
  assert.equal(dataHome({}, '/Users/jc'), '/Users/jc/trader-platform-data');
  assert.equal(dataHome({ TP_DATA: '/data/tp' }, '/Users/jc'), '/data/tp');
  assert.equal(statsRoot('test', '/tmp/x', {}), join('/tmp/x', 'stats'));
  assert.equal(statsRoot('dev', '/root/dev', { TP_HOME: '/root' }), join('/root/dev', 'stats'));
  assert.equal(legacyDataPaths('darwin', {}, '/Users/jc').store, '/Users/jc/Library/Application Support/trader-platform/store');
});

test('old data stays in use until pnpm data move; the move refuses while the master runs', () => {
  const home = tempHome();
  const env = clean(home);
  const old = legacyDataPaths(process.platform, env, home);
  assert.deepEqual(where(env), { store: join(home, 'trader-platform-data', 'store'), stats: join(home, 'trader-platform-data', 'stats', 'dev') }, 'nothing old: the new place');
  mkdirSync(join(old.store, 'tapes', 'sip', '2026-12-22', 'RGTI'), { recursive: true });
  writeFileSync(join(old.store, 'tapes', 'sip', '2026-12-22', 'RGTI', 'trades.jsonl'), '{"type":"trade"}\n');
  mkdirSync(join(old.stats.dev, 'data', 'sip'), { recursive: true });
  assert.deepEqual(where(env), { store: old.store, stats: old.stats.dev }, 'old data: still the old place');

  const runDir = join(platformDataDir(process.platform, env, home), 'dev', 'run');
  mkdirSync(runDir, { recursive: true });
  writeFileSync(join(runDir, 'master.json'), JSON.stringify({ service: 'master', mode: 'dev', pid: process.pid, port: 47510, bootId: 'b', startedAt: new Date().toISOString(), version: '0' }));
  const busy = run(env, 'tools/data.ts', 'move');
  assert.equal(busy.status, 1);
  assert.match(busy.stderr, /stop these first .*DEV master/);

  writeFileSync(join(runDir, 'master.json'), JSON.stringify({ service: 'master', mode: 'dev', pid: 999_999_999, port: 47510, bootId: 'b', startedAt: new Date().toISOString(), version: '0' }));
  const moved = run(env, 'tools/data.ts', 'move');
  assert.equal(moved.status, 0, moved.stderr);
  assert.match(moved.stdout, /recordings \(store\): moved/);
  assert.match(moved.stdout, /stats outputs \(DEV\): moved/);
  assert.ok(!existsSync(old.store));
  assert.equal(readFileSync(join(home, 'trader-platform-data', 'store', 'tapes', 'sip', '2026-12-22', 'RGTI', 'trades.jsonl'), 'utf8'), '{"type":"trade"}\n');
  assert.deepEqual(where(env), { store: join(home, 'trader-platform-data', 'store'), stats: join(home, 'trader-platform-data', 'stats', 'dev') });
  assert.match(run(env, 'tools/data.ts', 'move').stdout, /nothing to move/);
});
