import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { OrderEngineStatus } from '@tp/contracts';
import { openSecretStore } from '@tp/instance';
import { guardProfiles } from '../services/order-engine/src/profiles.ts';
import { spawnService, tempHome, tokenFor, type Spawned } from './helpers.ts';

const profiles = [
  { id: 'paper-1', broker: 'alpaca', account: 'paper', credentialRef: 'broker.paper-1' },
  { id: 'live-1', broker: 'alpaca', account: 'live', credentialRef: 'broker.live-1' },
];

test('the guard refuses live accounts outside PROD', () => {
  const p = profiles as Parameters<typeof guardProfiles>[1];
  assert.deepEqual(guardProfiles('prod', p).map((s) => s.accepted), [true, true]);
  assert.deepEqual(guardProfiles('dev', p).map((s) => s.accepted), [true, false]);
  assert.deepEqual(guardProfiles('test', p).map((s) => s.accepted), [true, false]);
  assert.match(guardProfiles('dev', p)[1]!.reason!, /not allowed in dev/);
});

describe('PROD and DEV side by side on one machine', () => {
  const home = tempHome();
  const svc: Record<string, Spawned> = {};
  before(async () => {
    for (const mode of ['prod', 'dev'] as const) {
      const cfg = join(home, mode, 'config');
      mkdirSync(cfg, { recursive: true });
      writeFileSync(join(cfg, 'profiles.json'), JSON.stringify(profiles));
      // Keys for the paper profile only; the live profile's item stays empty.
      openSecretStore(mode, join(home, mode), { TP_SECRET_STORE: 'file' }).set('broker.paper-1', JSON.stringify({ keyId: 'PK-TEST', secret: 'not-a-real-secret' }));
      svc[`${mode}.master`] = await spawnService('master', mode, home);
      svc[`${mode}.engine`] = await spawnService('order-engine', mode, home);
    }
  });
  after(async () => {
    for (const s of Object.values(svc)) await s.stop();
  });

  test('four processes, four ports, two roots', () => {
    assert.equal(new Set(Object.values(svc).map((s) => s.port)).size, 4);
    assert.equal(new Set(Object.values(svc).map((s) => s.root)).size, 2);
  });

  test('tokens differ and a DEV token cannot open PROD', async () => {
    const prodTok = tokenFor(svc['prod.master']!.root, 'prod', 'master');
    const devTok = tokenFor(svc['dev.master']!.root, 'dev', 'master');
    assert.notEqual(prodTok, devTok);
    const r = await fetch(`${svc['prod.master']!.base}/v1/instance`, { headers: { authorization: `Bearer ${devTok}` } });
    assert.equal(r.status, 401);
  });

  test('the same configuration is accepted by the PROD order engine and refused for live by DEV', async () => {
    const status = async (mode: 'prod' | 'dev') => {
      const s = svc[`${mode}.engine`]!;
      const r = await fetch(`${s.base}/v1/status`, { headers: { authorization: `Bearer ${tokenFor(s.root, mode, 'order-engine')}` } });
      return OrderEngineStatus.parse(await r.json());
    };
    assert.deepEqual((await status('prod')).profiles.map((p) => p.accepted), [true, true]);
    assert.deepEqual((await status('dev')).profiles.map((p) => [p.id, p.accepted]).slice(0, 2).map((x) => x[1]), [true, false]);
    assert.deepEqual((await status('dev')).profiles.map((p) => p.id).at(-1), 'sim', 'DEV adds the simulator account (0.16.0)');
    assert.ok(!(await status('prod')).profiles.some((p) => p.id === 'sim'), 'PROD has none');
    assert.deepEqual((await status('dev')).profiles.map((p) => p.keys).slice(0, 2), ['present', 'missing'], 'the order engine sees which profiles have keys');
    assert.doesNotMatch(JSON.stringify(await status('dev')), /PK-TEST|not-a-real-secret/, 'and never returns them');
  });

  test('each master sees only its own instance', async () => {
    for (const mode of ['prod', 'dev'] as const) {
      const s = svc[`${mode}.master`]!;
      const r = await fetch(`${s.base}/v1/services`, { headers: { authorization: `Bearer ${tokenFor(s.root, mode, 'master')}` } });
      const v = (await r.json()) as { mode: string; services: { running: boolean; health?: { mode: string } }[] };
      assert.equal(v.mode, mode);
      const up = v.services.filter((x) => x.running);
      assert.equal(up.length, 2, 'this test starts the master and the order engine');
      assert.ok(up.every((x) => x.health?.mode === mode));
    }
  });
});
