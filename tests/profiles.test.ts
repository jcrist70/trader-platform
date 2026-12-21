/** `pnpm profiles` and the `pnpm secrets list` index (0.3.1). */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { REPO, tempHome } from './helpers.ts';

const tool = (home: string, script: string, ...args: string[]) =>
  spawnSync(process.execPath, ['--import', 'tsx', `tools/${script}.ts`, ...args], {
    cwd: REPO,
    encoding: 'utf8',
    env: { ...process.env, TP_HOME: home, TP_SECRET_STORE: 'file' },
  });

test('secrets list shows an imported broker item even before a profile names it', () => {
  const home = tempHome();
  const env = join(home, 'v01.env');
  writeFileSync(env, 'ALPACA_KEY=PKLISTTEST\nALPACA_SECRET=list-secret-value\n');
  const imp = tool(home, 'secrets', 'import', env, '--broker', 'paper-1', '--data', 'alpaca');
  assert.equal(imp.status, 0, imp.stderr);
  assert.match(imp.stdout, /next {4}pnpm profiles add paper-1 --account paper/);
  const list = tool(home, 'secrets', 'list').stdout;
  assert.match(list, /present {2}broker\.paper-1 {2}\(no profile names it yet/);
  assert.match(list, /missing {2}token\.master {2}\(made when the service first starts\)/);
  const index = readFileSync(join(home, 'dev', 'config', 'credential-items.json'), 'utf8');
  assert.ok(!index.includes('list-secret-value') && !index.includes('PKLISTTEST'), 'the index holds names only');
  tool(home, 'secrets', 'delete', 'broker.paper-1');
  assert.doesNotMatch(tool(home, 'secrets', 'list').stdout, /broker\.paper-1/);
});

test('profiles add, list, and remove; the guard and key presence show in the list', () => {
  const home = tempHome();
  const env = join(home, 'v01.env');
  writeFileSync(env, 'ALPACA_KEY=PKPROF\nALPACA_SECRET=prof-secret\n');
  tool(home, 'secrets', 'import', env, '--broker', 'paper-1');

  const add = tool(home, 'profiles', 'add', 'paper-1', '--account', 'paper');
  assert.equal(add.status, 0, add.stderr);
  assert.match(add.stdout, /paper-1 +paper +accepted +keys present +broker\.paper-1/);
  const live = tool(home, 'profiles', 'add', 'live-1', '--account', 'live');
  assert.match(live.stdout, /DEV always refuses live accounts/);
  assert.match(live.stdout, /live-1 +live +refused +keys missing +broker\.live-1 +\(live accounts are not allowed in dev\)/);
  assert.notEqual(tool(home, 'profiles', 'add', 'paper-1', '--account', 'paper').status, 0, 'no duplicate ids');
  assert.notEqual(tool(home, 'profiles', 'add', 'Bad_Id', '--account', 'paper').status, 0);
  assert.notEqual(tool(home, 'profiles', 'add', 'x', '--account', 'margin').status, 0);

  const saved = JSON.parse(readFileSync(join(home, 'dev', 'config', 'profiles.json'), 'utf8'));
  assert.deepEqual(saved.map((p: { id: string; credentialRef: string }) => [p.id, p.credentialRef]), [['paper-1', 'broker.paper-1'], ['live-1', 'broker.live-1']]);

  const rm = tool(home, 'profiles', 'remove', 'live-1');
  assert.equal(rm.status, 0);
  assert.doesNotMatch(tool(home, 'profiles', 'list').stdout, /live-1/);
  assert.ok(!(add.stdout + live.stdout + rm.stdout).includes('prof-secret'));
});
