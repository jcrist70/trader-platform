/**
 * Credentials (ADR-0010): which store, which namespace, which service may read what, migration from the
 * old file store, the `pnpm secrets` tool, and — on macOS and Windows — a round trip through the real
 * OS credential store.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { platform } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  credentialNamespace,
  ensureLayout,
  inScope,
  loadOsKeyring,
  MemoryKeyring,
  openSecretStore,
  OsSecretStore,
  platformDataDir,
  SECRET_NAME,
  SecretScopeError,
  SecretStoreUnavailableError,
  scopedStore,
} from '@tp/instance';
import { REPO, tempHome } from './helpers.ts';

test('the standard instances use trader-platform.<mode>; any other folder gets its own namespace', () => {
  assert.equal(credentialNamespace('prod', join(platformDataDir(), 'prod')), 'trader-platform.prod');
  assert.equal(credentialNamespace('dev', join(platformDataDir(), 'dev')), 'trader-platform.dev');
  const a = credentialNamespace('prod', join(tempHome(), 'prod'));
  const b = credentialNamespace('prod', join(tempHome(), 'prod'));
  assert.match(a, /^trader-platform\.prod\.[0-9a-f]{8}$/);
  assert.notEqual(a, b, 'two smoke runs never share credentials, and neither touches the real PROD items');
});

test('PROD and DEV use the OS store, TEST a file; TP_SECRET_STORE overrides', () => {
  const kr = new MemoryKeyring();
  const home = tempHome();
  assert.equal(openSecretStore('prod', join(home, 'prod'), {}, kr).backend, 'os');
  assert.equal(openSecretStore('dev', join(home, 'dev'), {}, kr).backend, 'os');
  assert.equal(openSecretStore('test', join(home, 'test'), {}, kr).backend, 'file');
  assert.equal(openSecretStore('dev', join(home, 'dev'), { TP_SECRET_STORE: 'file' }, kr).backend, 'file');
  assert.equal(openSecretStore('test', join(home, 'test'), { TP_SECRET_STORE: 'os' }, kr).backend, 'os');
  assert.throws(() => openSecretStore('dev', join(home, 'dev'), { TP_SECRET_STORE: 'vault' }, kr), SecretStoreUnavailableError);
});

const moduleState = loadOsKeyring();
test(
  'when the OS store cannot be loaded, PROD and DEV refuse with a plain message instead of writing a file',
  { skip: moduleState instanceof Error ? false : 'the OS store module is installed here' },
  () => {
    assert.throws(() => openSecretStore('dev', join(tempHome(), 'dev'), {}), /pnpm install.*TP_SECRET_STORE=file/s);
  },
);

test('item names are token.<service>, broker.<id>, or data.<provider>', () => {
  for (const ok of ['token.master', 'token.order-engine', 'broker.paper-1', 'data.alpaca']) assert.match(ok, SECRET_NAME);
  for (const bad of ['token.other', 'broker.', 'Broker.X', 'data.ALPACA', 'alpaca', 'broker.paper_1']) assert.doesNotMatch(bad, SECRET_NAME);
});

test('the order engine holds the trading keys, the master the market-data keys, each its own token', () => {
  assert.ok(inScope('order-engine', 'broker.paper-1'));
  assert.ok(inScope('order-engine', 'token.order-engine'));
  assert.ok(!inScope('order-engine', 'data.alpaca'));
  assert.ok(!inScope('order-engine', 'token.master'));
  assert.ok(inScope('master', 'data.alpaca'));
  assert.ok(inScope('master', 'token.master'));
  assert.ok(!inScope('master', 'broker.paper-1'));
  assert.ok(!inScope('master', 'broker.live-1'));
  // 0.18.9: the master reads the order engine's and the stats service's tokens (to open the tools signed in),
  // and may never change them.
  assert.ok(inScope('master', 'token.order-engine'));
  assert.ok(!inScope('stats', 'token.order-engine'));
  assert.ok(!inScope('community', 'token.order-engine'));
  assert.ok(!inScope('community', 'token.master'));
  {
    const s = new OsSecretStore('trader-platform.test.scope-ro', new MemoryKeyring());
    s.set('token.order-engine', 'e');
    const m = scopedStore(s, 'master');
    assert.equal(m.get('token.order-engine'), 'e');
    assert.throws(() => m.set('token.order-engine', 'x'), SecretScopeError);
    assert.throws(() => m.delete('token.order-engine'), SecretScopeError);
  }

  const store = new OsSecretStore('trader-platform.test.scope', new MemoryKeyring());
  store.set('broker.paper-1', 'k');
  store.set('data.alpaca', 'd');
  const master = scopedStore(store, 'master');
  const engine = scopedStore(store, 'order-engine');
  assert.throws(() => master.get('broker.paper-1'), SecretScopeError);
  assert.throws(() => master.set('broker.paper-1', 'x'), SecretScopeError);
  assert.throws(() => master.delete('broker.paper-1'), SecretScopeError);
  assert.throws(() => engine.get('data.alpaca'), SecretScopeError);
  assert.equal(engine.get('broker.paper-1'), 'k');
  assert.equal(master.get('data.alpaca'), 'd');
});

test('entries from the old file store move into the OS store and the file is removed', () => {
  const root = join(tempHome(), 'dev');
  ensureLayout(root);
  const file = join(root, 'secrets', 'store.json');
  writeFileSync(file, JSON.stringify({ 'trader-platform.dev/token.master': 'old-master-token', 'trader-platform.prod/token.master': 'not-this-mode' }));
  const kr = new MemoryKeyring();
  const store = openSecretStore('dev', root, {}, kr);
  assert.equal(store.get('token.master'), 'old-master-token', 'the master keeps its token, so clients keep working');
  assert.equal(existsSync(file), false);
  assert.equal([...kr.items.values()].includes('not-this-mode'), false, 'another mode’s entries are not taken');
});

test('pnpm secrets imports a v01 .env into the right items and never prints a value', () => {
  const home = tempHome();
  mkdirSync(join(home, 'dev', 'config'), { recursive: true });
  writeFileSync(join(home, 'dev', 'config', 'profiles.json'), JSON.stringify([{ id: 'paper-1', broker: 'alpaca', account: 'paper', credentialRef: 'broker.paper-1' }]));
  const envFile = join(home, 'trader.env');
  writeFileSync(envFile, ['# v01 settings', 'ALPACA_KEY=PKTESTKEYID123', 'ALPACA_SECRET="s3cr3t-value-xyz"', 'ALPACA_DATA_FEED=sip', 'LLM_API_KEY=llm-secret-999', ''].join('\n'));
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ['--import', 'tsx', 'tools/secrets.ts', ...args], {
      cwd: REPO,
      encoding: 'utf8',
      env: { ...process.env, TP_HOME: home, TP_SECRET_STORE: 'file' },
    });

  const imp = run('import', envFile, '--broker', 'paper-1', '--data', 'alpaca');
  assert.equal(imp.status, 0, imp.stderr);
  assert.match(imp.stdout, /stored {2}broker\.paper-1/);
  assert.match(imp.stdout, /stored {2}data\.alpaca/);
  assert.match(imp.stdout, /not imported \(no home yet\): LLM_API_KEY/);
  const list = run('list');
  assert.match(list.stdout, /present {2}broker\.paper-1/);
  assert.match(list.stdout, /present {2}data\.alpaca/);
  for (const out of [imp.stdout + imp.stderr, list.stdout + list.stderr]) {
    for (const secret of ['PKTESTKEYID123', 's3cr3t-value-xyz', 'llm-secret-999']) assert.ok(!out.includes(secret), `printed ${secret}`);
  }
  const stored = JSON.parse(openSecretStore('dev', join(home, 'dev'), { TP_SECRET_STORE: 'file' }).get('broker.paper-1')!);
  assert.deepEqual(stored, { keyId: 'PKTESTKEYID123', secret: 's3cr3t-value-xyz' });

  assert.match(run('delete', 'data.alpaca').stdout, /deleted {2}data\.alpaca/);
  assert.match(run('list').stdout, /missing {2}data\.alpaca/);
  assert.notEqual(run('import', envFile).status, 0, 'refuses without saying where the keys go');
  assert.notEqual(run('set', 'token.master').status, 0, 'service tokens are not set by hand');
  assert.ok(!readFileSync(join(home, 'dev', 'secrets', 'store.json'), 'utf8').includes('llm-secret-999'));

  // v01's second account (0.15.3): --account 2 reads ALPACA_KEY_2 and ALPACA_SECRET_2.
  assert.notEqual(run('import', envFile, '--broker', 'paper-2', '--account', '2').status, 0, 'no second account in this file: refused');
  writeFileSync(envFile, ['ALPACA_KEY=PKTESTKEYID123', 'ALPACA_SECRET=s3cr3t-value-xyz', 'ALPACA_KEY_2=PKSECONDKEY456', 'ALPACA_SECRET_2=second-secret-789', ''].join('\n'));
  const two = run('import', envFile, '--broker', 'paper-2', '--account', '2');
  assert.equal(two.status, 0, two.stderr);
  assert.ok(!(two.stdout + two.stderr).includes('second-secret-789') && !(two.stdout + two.stderr).includes('PKSECONDKEY456'));
  assert.deepEqual(JSON.parse(openSecretStore('dev', join(home, 'dev'), { TP_SECRET_STORE: 'file' }).get('broker.paper-2')!), { keyId: 'PKSECONDKEY456', secret: 'second-secret-789' });
  assert.notEqual(run('import', envFile, '--broker', 'paper-2', '--account', 'x').status, 0);
});

const osKeyring = moduleState;
const realOs = (platform() === 'darwin' || platform() === 'win32') && !(osKeyring instanceof Error);
test(
  `round trip through the real OS credential store (${platform() === 'darwin' ? 'macOS Keychain' : platform() === 'win32' ? 'Windows Credential Manager' : 'macOS and Windows only'})`,
  { skip: realOs ? false : osKeyring instanceof Error ? osKeyring.message : 'the OS store is required on macOS and Windows only' },
  () => {
    const store = new OsSecretStore(`trader-platform.test.${randomUUID().slice(0, 8)}`, osKeyring as Exclude<typeof osKeyring, Error>);
    assert.equal(store.get('token.master'), undefined, 'a missing item reads as missing, not as an error');
    store.set('token.master', 'value-1');
    assert.equal(store.get('token.master'), 'value-1');
    store.set('token.master', 'value-2');
    assert.equal(store.get('token.master'), 'value-2', 'set replaces');
    assert.equal(store.delete('token.master'), true);
    assert.equal(store.get('token.master'), undefined);
    assert.equal(store.delete('token.master'), false, 'deleting a missing item is not an error');
  },
);
