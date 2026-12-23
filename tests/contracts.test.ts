import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BrokerProfile, Health, Mode, StreamMessage } from '@tp/contracts';
import { asyncApi, jsonSchemas, openApi } from '@tp/contracts/specs';

test('modes are exactly prod, dev, test', () => {
  assert.deepEqual(Mode.options, ['prod', 'dev', 'test']);
});

test('health rejects missing fields and accepts a full record', () => {
  assert.equal(Health.safeParse({ ok: true }).success, false);
  const h = { ok: true, service: 'master', mode: 'dev', version: '0.1.0', contracts: '0.1.0', bootId: 'b', startedAt: new Date().toISOString(), uptimeMs: 1, pid: 1 };
  assert.equal(Health.safeParse(h).success, true);
});

test('a broker profile names a credential item, never holds a key', () => {
  const ok = BrokerProfile.safeParse({ id: 'p1', broker: 'alpaca', account: 'paper', credentialRef: 'broker.p1' });
  assert.equal(ok.success, true);
  const withKey = BrokerProfile.safeParse({ id: 'p1', broker: 'alpaca', account: 'paper', credentialRef: 'broker.p1', apiKey: 'AK…' });
  assert.equal(withKey.success, false, 'unknown fields such as apiKey are rejected');
  const outOfScope = BrokerProfile.safeParse({ id: 'p1', broker: 'alpaca', account: 'paper', credentialRef: 'data.alpaca' });
  assert.equal(outOfScope.success, false, 'a profile can only name a broker.* item');
});

test('stream messages are either an event or a reset', () => {
  const source = { service: 'master', mode: 'test' };
  assert.equal(StreamMessage.safeParse({ kind: 'event', channel: 'health', seq: 1, bootId: 'b', ts: 't', source, data: {} }).success, true);
  assert.equal(StreamMessage.safeParse({ kind: 'reset', channel: 'health', bootId: 'b', reason: 'new-boot', firstSeq: 0, source }).success, true);
  assert.equal(StreamMessage.safeParse({ kind: 'other' }).success, false);
});

test('specs are generated from the same schemas', () => {
  const schemas = jsonSchemas();
  assert.ok(schemas.Health && schemas.StreamEvent && schemas.BrokerProfile);
  const m = openApi('master', '0.1.0') as { paths: Record<string, unknown>; components: { schemas: Record<string, unknown> } };
  assert.ok(m.paths['/health'] && m.paths['/v1/services'] && m.paths['/']);
  assert.ok(m.components.schemas.ServicesView);
  const o = openApi('order-engine', '0.1.0') as { paths: Record<string, unknown> };
  assert.ok(o.paths['/v1/status'] && !o.paths['/v1/services'], 'each service documents only its own routes');
  const a = asyncApi('master', '0.1.0') as { channels: Record<string, unknown> };
  assert.ok(a.channels.health);
});

test('every $ref in every generated document resolves inside that document', () => {
  const docs = (['master', 'order-engine', 'stats'] as const).flatMap((s) => [openApi(s, '0.1.0'), asyncApi(s, '0.1.0')]);
  for (const doc of docs) {
    const refs = [...JSON.stringify(doc).matchAll(/"\$ref":"#\/([^"]+)"/g)].map((m) => m[1]!);
    assert.ok(refs.length > 0);
    for (const path of refs) {
      let node: unknown = doc;
      for (const key of path.split('/')) node = (node as Record<string, unknown> | undefined)?.[key];
      assert.notEqual(node, undefined, `unresolved #/${path}`);
    }
  }
});

test('the OpenAPI documents list every route the services serve', () => {
  const m = Object.keys((openApi('master', '0') as { paths: object }).paths);
  const o = Object.keys((openApi('order-engine', '0') as { paths: object }).paths);
  for (const p of ['/desk', '/v1/market', '/v1/market/watch', '/v1/market/bars', '/v1/market/snapshot', '/v1/recorder', '/v1/tapes', '/v1/replay', '/v1/replay/start', '/v1/replay/control', '/v1/history', '/v1/history/fill']) assert.ok(m.includes(p), p);
  for (const p of ['/v1/broker', '/v1/positions', '/v1/orders', '/v1/orders/cancel', '/v1/positions/close', '/v1/positions/close-all', '/v1/lots', '/v1/lots/reconcile', '/v1/lots/flatten', '/v1/lots/flatten-all']) assert.ok(o.includes(p), p);
  const st = Object.keys((openApi('stats', '0') as { paths: object }).paths);
  for (const p of ['/v1/stats', '/v1/stats/bars', '/v1/stats/jobs']) assert.ok(st.includes(p), p);
});
