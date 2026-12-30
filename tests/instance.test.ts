import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { acquireLock, AlreadyRunningError, IS_WINDOWS, platformDataDir, replaceFile, ensureLayout, ensureServiceToken, FileSecretStore, instanceRoot, credentialNamespace, PORT_BLOCKS, resolveMode, resolvePort } from '@tp/instance';
import { tempHome } from './helpers.ts';

test('mode defaults to dev and rejects anything but prod, dev, test', () => {
  assert.equal(resolveMode({}), 'dev');
  assert.equal(resolveMode({ TP_MODE: 'PROD' }), 'prod');
  assert.throws(() => resolveMode({ TP_MODE: 'staging' }));
});

test('PROD, DEV, and TEST never share a root, a port block, or a credential namespace', () => {
  const home = tempHome();
  const roots = (['prod', 'dev', 'test'] as const).map((m) => instanceRoot(m, { TP_HOME: home }));
  assert.equal(new Set(roots).size, 3);
  const ports = [PORT_BLOCKS.prod.master, PORT_BLOCKS.prod['order-engine'], PORT_BLOCKS.dev.master, PORT_BLOCKS.dev['order-engine']];
  assert.equal(new Set(ports).size, 4);
  assert.equal(PORT_BLOCKS.test.master, 0, 'TEST uses ephemeral ports');
  assert.notEqual(credentialNamespace('prod', roots[0]!), credentialNamespace('dev', roots[1]!));
  assert.equal(resolvePort('prod', 'master', { TP_PORT_MASTER: '0' }), 0);
  assert.throws(() => resolvePort('prod', 'master', { TP_PORT_MASTER: 'x' }));
});

test('TEST without TP_HOME gets a fresh temporary root each time', () => {
  const a = instanceRoot('test', {});
  const b = instanceRoot('test', {});
  assert.notEqual(a, b);
});

test('tokens are generated once, stored 0600, and namespaced by mode', () => {
  const home = tempHome();
  const root = instanceRoot('dev', { TP_HOME: home });
  ensureLayout(root);
  const store = new FileSecretStore(root, credentialNamespace('dev', root));
  const t1 = ensureServiceToken(store, 'master');
  const t2 = ensureServiceToken(store, 'master');
  assert.equal(t1, t2);
  assert.match(t1, /^[0-9a-f]{64}$/);
  if (!IS_WINDOWS) {
    // POSIX modes; on Windows the per-user profile folder limits access instead (ADR-0009).
    assert.equal(statSync(join(root, 'secrets', 'store.json')).mode & 0o777, 0o600);
    assert.equal(statSync(join(root, 'secrets')).mode & 0o777, 0o700);
  }
  const prodStore = new FileSecretStore(root, credentialNamespace('prod', root));
  assert.equal(prodStore.get('token.master'), undefined, 'another namespace cannot read it');
});

test('one process per service per instance; a dead owner’s lock is taken over', () => {
  const home = tempHome();
  const root = instanceRoot('dev', { TP_HOME: home });
  ensureLayout(root);
  const release = acquireLock(root, 'master');
  writeFileSync(join(root, 'run', 'master.lock'), String(process.pid));
  assert.throws(() => acquireLock(root, 'master'), AlreadyRunningError);
  release();
  assert.equal(existsSync(join(root, 'run', 'master.lock')), false);
  writeFileSync(join(root, 'run', 'master.lock'), '999999'); // a pid that is not running
  const release2 = acquireLock(root, 'master');
  release2();
});

test('each platform keeps instances in its own per-user application-data folder', () => {
  assert.equal(platformDataDir('darwin', {}, '/Users/jc'), '/Users/jc/Library/Application Support/trader-platform');
  assert.equal(platformDataDir('win32', { LOCALAPPDATA: 'C:\\Users\\jc\\AppData\\Local' }, 'C:\\Users\\jc'), 'C:\\Users\\jc\\AppData\\Local\\trader-platform');
  assert.equal(platformDataDir('win32', {}, 'C:\\Users\\jc'), 'C:\\Users\\jc\\AppData\\Local\\trader-platform');
  assert.equal(platformDataDir('linux', {}, '/home/jc'), '/home/jc/.local/share/trader-platform');
  assert.equal(platformDataDir('linux', { XDG_DATA_HOME: '/data' }, '/home/jc'), '/data/trader-platform');
});

test('replaceFile swaps a file in place', () => {
  const dir = tempHome();
  writeFileSync(join(dir, 'a.tmp'), 'new');
  writeFileSync(join(dir, 'a'), 'old');
  replaceFile(join(dir, 'a.tmp'), join(dir, 'a'));
  assert.equal(readFileSync(join(dir, 'a'), 'utf8'), 'new');
  assert.equal(existsSync(join(dir, 'a.tmp')), false);
});

test('the file key store: services that write at the same moment lose nothing', async () => {
  const { spawn } = await import('node:child_process');
  const { FileSecretStore } = await import('@tp/instance');
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const root = mkdtempSync(join(tmpdir(), 'tp-keys-'));
  // Eight processes, each waiting for the same moment, each with ten names of its own.
  const code = `import { FileSecretStore } from '@tp/instance'; const s = new FileSecretStore(process.argv[1], 'ns'); while (Date.now() < Number(process.argv[3])); for (let i = 0; i < 10; i++) s.set('token.' + process.argv[2] + '-' + i, 'v' + i);`;
  const at = String(Date.now() + 3000);
  const codes = await Promise.all(Array.from({ length: 8 }, (_, n) => new Promise((ok) => spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code, root, String(n), at], { cwd: join(import.meta.dirname, '..'), stdio: 'inherit' }).on('exit', ok))));
  assert.deepEqual(codes, Array(8).fill(0));
  const store = new FileSecretStore(root, 'ns');
  const lost = Array.from({ length: 80 }, (_, k) => `token.${Math.floor(k / 10)}-${k % 10}`).filter((name) => store.get(name) === undefined);
  assert.deepEqual(lost, []);
  assert.equal(store.delete('token.0-0'), true);
  assert.equal(store.delete('token.0-0'), false);
  // A lock left by a process that died does not hold the next one up for good.
  writeFileSync(join(root, 'secrets', 'store.json.lock'), '');
  const t0 = Date.now();
  store.set('token.after', 'x');
  assert.equal(store.get('token.after'), 'x');
  assert.ok(Date.now() - t0 < 5000);
});
