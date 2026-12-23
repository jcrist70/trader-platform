import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { createClient } from '@tp/client';
import { Health, InstanceInfo, ServicesView, type StreamEvent, type StreamReset } from '@tp/contracts';
import { spawnService, tempHome, tokenFor, waitFor, type Spawned } from './helpers.ts';

describe('two services in one TEST instance', () => {
  const home = tempHome();
  let master: Spawned;
  let engine: Spawned;
  before(async () => {
    master = await spawnService('master', 'test', home);
    engine = await spawnService('order-engine', 'test', home);
  });
  after(async () => {
    await master?.stop();
    await engine?.stop();
  });

  test('they are separate processes with separate ports and boots', () => {
    assert.notEqual(master.proc.pid, engine.proc.pid);
    assert.notEqual(master.port, engine.port);
    assert.notEqual(master.bootId, engine.bootId);
    assert.equal(master.root, engine.root);
  });

  test('/health is open and valid', async () => {
    const h = Health.parse(await (await fetch(`${master.base}/health`)).json());
    assert.equal(h.service, 'master');
    assert.equal(h.mode, 'test');
  });

  test('everything under /v1 needs the service’s own token', async () => {
    assert.equal((await fetch(`${master.base}/v1/instance`)).status, 401);
    const wrong = tokenFor(master.root, 'test', 'order-engine');
    assert.equal((await fetch(`${master.base}/v1/instance`, { headers: { authorization: `Bearer ${wrong}` } })).status, 401, 'the order engine token does not open the master');
    const c = createClient({ baseUrl: master.base, token: tokenFor(master.root, 'test', 'master') });
    const info = InstanceInfo.parse(await c.instance());
    assert.match(info.credentials.namespace, /^trader-platform\.test\.[0-9a-f]{8}$/, 'a TP_HOME instance gets its own namespace');
    assert.equal(info.credentials.backend, 'file');
  });

  test('the master sees both services; the status page (a web URL) shows them', async () => {
    const c = createClient({ baseUrl: master.base, token: tokenFor(master.root, 'test', 'master') });
    const view = ServicesView.parse(await c.get('/v1/services'));
    assert.deepEqual(view.services.map((s) => [s.service, s.running]), [['master', true], ['order-engine', true], ['stats', false]], 'the stats service is listed, and not started by this test');
    const html = await (await fetch(`${master.base}/`)).text();
    assert.match(html, /order-engine/);
    assert.match(html, /TEST/);
  });

  test('each service publishes its own OpenAPI document', async () => {
    const m = (await (await fetch(`${master.base}/openapi.json`)).json()) as { paths: Record<string, unknown> };
    const o = (await (await fetch(`${engine.base}/openapi.json`)).json()) as { paths: Record<string, unknown> };
    assert.ok(m.paths['/v1/services']);
    assert.ok(o.paths['/v1/status']);
  });

  test('WSS health stream: callbacks receive events in sequence', async () => {
    const c = createClient({ baseUrl: master.base, token: tokenFor(master.root, 'test', 'master') });
    const seen: StreamEvent[] = [];
    const sub = c.subscribe('health', { onEvent: (e) => seen.push(e) });
    await waitFor(() => (seen.length >= 3 ? true : undefined));
    sub.close();
    for (let i = 1; i < seen.length; i++) assert.equal(seen[i]!.seq, seen[i - 1]!.seq + 1);
    assert.equal(seen[0]!.source.service, 'master');
  });

  test('a client that reconnects with from=<seq> gets exactly the events it missed', async () => {
    const token = tokenFor(master.root, 'test', 'master');
    const c = createClient({ baseUrl: master.base, token });
    const first: StreamEvent[] = [];
    const s1 = c.subscribe('health', { onEvent: (e) => first.push(e) }, { reconnect: false });
    await waitFor(() => (first.length >= 2 ? true : undefined));
    s1.close();
    const last = first.at(-1)!;
    await new Promise((r) => setTimeout(r, 300)); // events keep flowing while we are away
    const resumed: StreamEvent[] = [];
    const s2 = c.subscribe('health', { onEvent: (e) => resumed.push(e) }, { from: last.seq, boot: last.bootId, reconnect: false });
    await waitFor(() => (resumed.length >= 4 ? true : undefined));
    s2.close();
    assert.equal(resumed[0]!.seq, last.seq + 1, 'no gap and no duplicate');
  });

  test('wrong token or unknown channel is refused on WSS', async () => {
    const tryOpen = (q: string) =>
      new Promise<string>((resolve) => {
        const ws = new WebSocket(`${master.base.replace('http', 'ws')}/ws?${q}`);
        ws.onopen = () => {
          ws.close();
          resolve('open');
        };
        ws.onerror = () => resolve('refused');
      });
    assert.equal(await tryOpen('channel=health&token=nope'), 'refused');
    assert.equal(await tryOpen(`channel=nope&token=${tokenFor(master.root, 'test', 'master')}`), 'refused');
  });

  test('a second master in the same instance refuses to start', async () => {
    await assert.rejects(spawnService('master', 'test', home), /already running/);
  });

  test('a port already in use gives a plain message naming the setting to change, and leaves no lock behind', async () => {
    const other = tempHome();
    await assert.rejects(spawnService('master', 'test', other, { TP_PORT_MASTER: String(master.port) }), /already listening on it.*TP_PORT_MASTER/);
    assert.equal(existsSync(join(other, 'test', 'run', 'master.lock')), false);
  });
});

describe('restart safety (P2)', () => {
  test('after a crash the service restarts on its stale lock and subscribers get a reset, then events from the new boot', async () => {
    const home = tempHome();
    let master = await spawnService('master', 'test', home, { TP_PORT_MASTER: '0' });
    const token = tokenFor(master.root, 'test', 'master');
    const events: StreamEvent[] = [];
    const resets: StreamReset[] = [];
    const firstBoot = master.bootId;
    // Pin the port so the client can find the restarted service at the same address.
    const port = master.port;
    await master.stop('crash'); // no cleanup: lock and run record left behind
    assert.equal(existsSync(join(master.root, 'run', 'master.lock')), true, 'crash leaves the lock');
    master = await spawnService('master', 'test', home, { TP_PORT_MASTER: String(port) });
    assert.notEqual(master.bootId, firstBoot);
    const c = createClient({ baseUrl: `http://127.0.0.1:${port}`, token });
    const sub = c.subscribe('health', { onEvent: (e) => events.push(e), onReset: (r) => resets.push(r) }, { from: 5, boot: firstBoot });
    await waitFor(() => (events.length >= 2 ? true : undefined));
    sub.close();
    assert.equal(resets[0]?.reason, 'new-boot');
    assert.ok(events.every((e) => e.bootId === master.bootId));
    await master.stop();
    assert.equal(existsSync(join(master.root, 'run', 'master.lock')), false, 'clean stop releases the lock');
    assert.equal(existsSync(join(master.root, 'run', 'master.json')), false, 'and removes the run record');
  });

  test('a subscriber keeps going across a restart without the caller doing anything', async () => {
    const home = tempHome();
    let master = await spawnService('master', 'test', home);
    const port = master.port;
    const token = tokenFor(master.root, 'test', 'master');
    const events: StreamEvent[] = [];
    const resets: StreamReset[] = [];
    const c = createClient({ baseUrl: master.base, token });
    const sub = c.subscribe('health', { onEvent: (e) => events.push(e), onReset: (r) => resets.push(r) }, { backoffMs: 50 });
    await waitFor(() => (events.length >= 2 ? true : undefined));
    const before = master.bootId;
    await master.stop();
    master = await spawnService('master', 'test', home, { TP_PORT_MASTER: String(port) });
    await waitFor(() => (events.some((e) => e.bootId === master.bootId) ? true : undefined), 8000);
    sub.close();
    await master.stop();
    assert.ok(events.some((e) => e.bootId === before));
    assert.equal(resets.at(-1)?.reason, 'new-boot');
  });
});
