/**
 * The gateway and cells (0.20.0, ADR-0027): every family member reaches the tools in their own cell and nobody
 * else's; the gateway puts the cell's token on and takes the browser's off; a person's own Alpaca paper key goes
 * into their own cell, write only; live keys and live accounts are refused; the owner's support view is looking
 * only until confirmed, and recorded.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import { cellRoot, ensureLayout, FileSecretStore, openSecretStore, scopedStore, SecretScopeError } from '@tp/instance';
import { guardProfiles, loadPolicy } from '../services/order-engine/src/profiles.ts';
import { spawnService, tempHome, tokenFor, waitFor } from './helpers.ts';

class Browser {
  cookie = '';
  constructor(readonly base: string) {}
  async call<T = Record<string, unknown>>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: T; headers: Headers }> {
    const r = await fetch(this.base + path, {
      method,
      redirect: 'manual',
      headers: { ...(method !== 'GET' ? { 'x-tpc': '1', origin: this.base } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(this.cookie ? { cookie: this.cookie } : {}), ...headers },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const set = r.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0]!.endsWith('=') ? '' : set.split(';')[0]!;
    const text = await r.text();
    let parsed: unknown = {};
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = { text };
    }
    return { status: r.status, body: parsed as T, headers: r.headers };
  }
}

test('cells (0.20.0): a user cell is an instance of its own', () => {
  const owner = '/x/trader-platform/dev';
  assert.equal(cellRoot(owner, 'abc-1'), join(owner, 'users', 'abc-1'));
  assert.throws(() => cellRoot(owner, '../etc'), /not a user id/);
  // Paper first: a user's cell refuses live accounts until the owner allows, in every mode.
  const p = [
    { id: 'paper', broker: 'alpaca' as const, account: 'paper' as const, credentialRef: 'broker.paper' },
    { id: 'live', broker: 'alpaca' as const, account: 'live' as const, credentialRef: 'broker.live' },
  ];
  assert.deepEqual(guardProfiles('prod', p, () => true, { live: false }).map((s) => s.accepted), [true, false]);
  assert.match(guardProfiles('prod', p, () => true, { live: false })[1]!.reason!, /paper first/);
  assert.deepEqual(guardProfiles('prod', p, () => true).map((s) => s.accepted), [true, true], "the owner's instance keeps today's rules");
  assert.deepEqual(loadPolicy('/nowhere', 'abc'), { live: false }, "a user's cell without a policy is paper only");
  assert.deepEqual(loadPolicy('/nowhere', undefined), { live: true });
  // The gateway can write a person's keys but never read them.
  const home = tempHome();
  ensureLayout(home);
  const store = scopedStore(new FileSecretStore(home, 'ns'), 'gateway');
  store.set('broker.paper', '{"keyId":"K","secret":"S"}');
  assert.throws(() => store.get('broker.paper'), SecretScopeError);
  assert.throws(() => store.get('data.alpaca'), SecretScopeError);
  assert.throws(() => store.set('token.master', 'x'), SecretScopeError, "another service's token is read only");
});

test('gateway (0.20.0): everyone their own tools, nobody else’s', { timeout: 240_000 }, async () => {
  // Alpaca's paper API, as far as the key check goes: one paper key is accepted, everything else refused.
  const alpaca = createServer((req, res) => {
    const ok = req.url === '/v2/account' && req.headers['apca-api-key-id'] === 'PKGOODPAPERKEY000001';
    res.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' });
    res.end(JSON.stringify(ok ? { status: 'ACTIVE' } : { message: 'unauthorized' }));
  });
  await new Promise<void>((r) => alpaca.listen(0, '127.0.0.1', r));
  const paperUrl = `http://127.0.0.1:${(alpaca.address() as { port: number }).port}`;

  const home = tempHome();
  const quiet = { TP_ALPACA_STREAM_BASE: 'ws://127.0.0.1:9', TP_ALPACA_DATA_URL: 'http://127.0.0.1:9', TP_ALPACA_TRADING_URL: 'http://127.0.0.1:9', TP_ALPACA_TRADING_STREAM_URL: 'ws://127.0.0.1:9' };
  const master = await spawnService('master', 'test', home, quiet);
  const community = await spawnService('community', 'test', home);
  const gateway = await spawnService('gateway', 'test', home, { ...quiet, TP_ALPACA_PAPER_URL: paperUrl });
  try {
    const root = gateway.root;
    const gw = JSON.parse(readFileSync(join(root, 'run', 'gateway-lan.json'), 'utf8')) as { port: number };
    const base = `http://127.0.0.1:${gw.port}`;
    const ctoken = tokenFor(root, 'test', 'community');
    const admin = (method: string, path: string) => fetch(community.base + path, { method, headers: { authorization: `Bearer ${ctoken}` } }).then((r) => r.json() as Promise<Record<string, unknown>>);

    // The community, through the gateway: setup, an invitation, a member joins.
    const owner = new Browser(base);
    const setup = (await admin('POST', '/v1/community/setup')) as { code: string };
    assert.equal((await owner.call('POST', '/api/setup', { code: setup.code, name: 'jcrist', passcode: 'secret-123' })).status, 200);
    const inv = await owner.call<{ invite: { code: string }; links: string[] }>('POST', '/api/invites', { forName: 'Anna' });
    assert.ok(inv.body.links.every((l) => l.includes(`:${gw.port}/`)), 'invitation links carry the gateway’s port');
    const anna = new Browser(base);
    assert.equal((await anna.call('POST', '/api/join', { code: inv.body.invite.code, name: 'Anna', passcode: 'anna-pass' })).status, 200);
    const me = (await anna.call<{ member: { id: string; role: string }; cell: string }>('GET', '/c/me')).body;
    assert.equal(me.member.role, 'member');
    assert.equal(me.cell, me.member.id, "a member's session reaches their own cell");
    const annaId = me.member.id;
    const annaRoot = cellRoot(root, annaId);

    // Not signed in: no tools.
    const anon = new Browser(base);
    assert.equal((await anon.call('GET', '/v1/instance')).status, 401);
    const page = await anon.call('GET', '/trader', undefined, { accept: 'text/html' });
    assert.equal(page.status, 302);
    assert.equal(page.headers.get('location'), '/');

    // Anna's tools are hers: her cell starts on first use, with its own root, namespace and token.
    const first = await anna.call('GET', '/trader', undefined, { accept: 'text/html' });
    assert.equal(first.status, 200);
    const inst = (await anna.call<{ root: string; credentials: { namespace: string } }>('GET', '/v1/instance')).body;
    assert.equal(inst.root, annaRoot);
    assert.notEqual(inst.credentials.namespace, openSecretStore('test', root, { TP_SECRET_STORE: 'file' }).namespace);
    assert.deepEqual(JSON.parse(readFileSync(join(annaRoot, 'config', 'policy.json'), 'utf8')), { live: false }, 'paper first');
    const health = (await fetch(`http://127.0.0.1:${(JSON.parse(readFileSync(join(annaRoot, 'run', 'master.json'), 'utf8')) as { port: number }).port}/health`).then((r) => r.json())) as { user?: string };
    assert.equal(health.user, annaId, "the cell's health names its user");

    // The browser's own credentials never reach a cell; the gateway's choice of cell cannot be steered.
    const ownerMasterToken = tokenFor(root, 'test', 'master');
    const forged = await anna.call<{ root: string }>('GET', '/v1/instance', undefined, { authorization: `Bearer ${ownerMasterToken}` });
    assert.equal(forged.body.root, annaRoot, "another cell's token in the request changes nothing");
    const qs = await anna.call<{ root: string }>('GET', `/v1/instance?token=${ownerMasterToken}&user=owner`, undefined);
    assert.equal(qs.body.root, annaRoot);
    const engine = await anna.call<{ profiles: { id: string }[] }>('GET', '/c/order-engine/v1/status');
    assert.equal(engine.status, 200);
    assert.deepEqual(engine.body.profiles.map((p) => p.id), ['sim'], 'her order engine: the simulator only, until she adds a key');

    // The owner reaches the owner's own instance.
    assert.equal((await owner.call<{ root: string }>('GET', '/v1/instance')).body.root, master.root);

    // Changes need a page of this address; streams too.
    assert.equal((await anna.call('POST', '/c/order-engine/v1/orders', {}, { origin: 'http://evil.example' })).status, 403);
    const wsBase = base.replace('http', 'ws');
    const opened = await new Promise<boolean>((resolve) => {
      const ws = new WebSocket(`${wsBase}/ws?channel=market&token=x`, { headers: { cookie: anna.cookie, origin: base } });
      ws.on('open', () => (ws.close(), resolve(true)));
      ws.on('error', () => resolve(false));
    });
    assert.ok(opened, "the market stream of her own master, through the gateway");
    const refused = await new Promise<boolean>((resolve) => {
      const ws = new WebSocket(`${wsBase}/ws?channel=market`, { headers: { cookie: anna.cookie, origin: 'http://evil.example' } });
      ws.on('open', () => (ws.close(), resolve(false)));
      ws.on('error', () => resolve(true));
    });
    assert.ok(refused);

    // Her own Alpaca paper key, from her own device: checked, stored in her cell, never shown again.
    assert.equal((await anna.call('PUT', '/c/account/keys', { keyId: 'short', secret: 'x' })).status, 400);
    const live = await anna.call<{ detail: string }>('PUT', '/c/account/keys', { keyId: 'AKLIVEKEY00000000001', secret: 'abcdefghijklmnopqrstuvwxyz0123456789ABCD' });
    assert.equal(live.status, 400);
    assert.match(live.body.detail, /paper/);
    const good = await anna.call('PUT', '/c/account/keys', { keyId: 'PKGOODPAPERKEY000001', secret: 'abcdefghijklmnopqrstuvwxyz0123456789ABCD' });
    assert.equal(good.status, 200);
    const acct = (await anna.call<{ keys: { paper: { keyEnd: string } }; live: boolean }>('GET', '/c/account')).body;
    assert.equal(acct.keys.paper.keyEnd, '0001');
    assert.equal(acct.live, false);
    assert.ok(!JSON.stringify(acct).includes('abcdefghij'), 'the secret never comes back');
    const annaStore = openSecretStore('test', annaRoot, { TP_SECRET_STORE: 'file' });
    assert.equal(JSON.parse(annaStore.get('broker.paper')!).keyId, 'PKGOODPAPERKEY000001', 'in her own cell');
    assert.equal(openSecretStore('test', root, { TP_SECRET_STORE: 'file' }).get('broker.paper'), undefined, "not in the owner's");
    const status = await anna.call<{ profiles: { id: string; account: string; accepted: boolean; keys: string }[] }>('GET', '/c/order-engine/v1/status');
    assert.deepEqual(status.body.profiles.find((p) => p.id === 'paper'), { id: 'paper', broker: 'alpaca', account: 'paper', accepted: true, keys: 'present' } as never);
    assert.equal((await owner.call('PUT', '/c/account/keys', { keyId: 'PKGOODPAPERKEY000001', secret: 'abcdefghijklmnopqrstuvwxyz0123456789ABCD' })).status, 400, "the owner's own keys stay on the Mac");

    // Support: the owner looks into Anna's account; changes only after a second confirmation; she sees it all.
    assert.equal((await anna.call('POST', '/c/support', { user: annaId })).status, 404, 'members cannot open another cell');
    assert.equal((await owner.call('POST', '/c/support', { user: annaId })).status, 200);
    assert.equal((await owner.call<{ root: string }>('GET', '/v1/instance')).body.root, annaRoot);
    const banner = await owner.call<{ text: string }>('GET', '/desk', undefined, { accept: 'text/html' });
    assert.match(banner.body.text, /Support: <b>Anna<\/b>/);
    assert.equal((await owner.call('POST', '/v1/record', {})).status, 403, 'looking only');
    assert.equal((await owner.call('POST', '/c/support/allow')).status, 200);
    assert.notEqual((await owner.call('POST', '/v1/record', {})).status, 403, 'allowed after the confirmation');
    assert.equal((await owner.call('DELETE', '/c/support')).status, 200);
    assert.equal((await owner.call<{ root: string }>('GET', '/v1/instance')).body.root, master.root);
    const visits = (await anna.call<{ supportVisits: { event: string; by: string }[] }>('GET', '/c/account')).body.supportVisits.map((v) => v.event);
    assert.deepEqual(visits, ['support_end', 'change', 'changes_allowed', 'support_start']);

    // The owner sees every cell and can stop one.
    const cells = (await owner.call<{ cells: { user: string | null; running: boolean; keys: boolean }[] }>('GET', '/c/cells')).body.cells;
    assert.ok(cells.find((c) => c.user === annaId)?.running);
    assert.equal((await anna.call('GET', '/c/cells')).status, 404, 'members do not');
    assert.equal((await owner.call('POST', `/c/cells/${annaId}/stop`)).status, 200);
    await waitFor(() => !existsSync(join(annaRoot, 'run', 'master.json')) || undefined, 15_000, 100);
  } finally {
    await gateway.stop();
    await community.stop();
    await master.stop();
    alpaca.close();
  }
});
