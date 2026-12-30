/**
 * The gateway and cells (0.20.0, ADR-0027): every family member reaches the tools in their own cell and nobody
 * else's; the gateway puts the cell's token on and takes the browser's off; a person's own Alpaca paper key goes
 * into their own cell, write only; live keys and live accounts are refused; the owner's support view is looking
 * only until confirmed, and recorded.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { X509Certificate } from 'node:crypto';
import { join } from 'node:path';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import { cellRoot, ensureLayout, FileSecretStore, openSecretStore, scopedStore, SecretScopeError } from '@tp/instance';
import { guardProfiles, loadPolicy } from '../services/order-engine/src/profiles.ts';
import { spawnService, tempHome, tokenFor, waitFor } from './helpers.ts';
import { MOCK_KEYS, startMockAlpaca } from './mock-alpaca.ts';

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
    const ok = req.url === '/v2/account' && String(req.headers['apca-api-key-id']).startsWith('PKGOODPAPERKEY');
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
    // Every tool page is her cell's, Trade Agent too (0.25.1: it used to fall through to the community's page).
    for (const [path, title] of [['/tutor', 'Tutor'], ['/stat', 'Trade Stats'], ['/agent', 'Trade Agent']] as const) {
      let r = await anna.call<{ text: string }>('GET', path, undefined, { accept: 'text/html' });
      for (let i = 0; i < 100 && /Starting/.test(r.body.text); i++) {
        await new Promise((ok) => setTimeout(ok, 150));
        r = await anna.call<{ text: string }>('GET', path, undefined, { accept: 'text/html' });
      }
      assert.equal(r.status, 200, path);
      assert.match(r.body.text, new RegExp(`<title>${title} `), `${path} is ${title}'s page`);
    }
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
    assert.equal((await owner.call('PUT', '/c/account/keys', { keyId: 'PKGOODPAPERKEY000001', secret: 'abcdefghijklmnopqrstuvwxyz0123456789ABCD' })).status, 400, "the owner's own keys: over https or on the Mac, not plain http");
    assert.equal((await owner.call<{ canAddKeys: boolean }>('GET', '/c/account')).body.canAddKeys, false);

    // More paper accounts (0.22.0): one more, named; the market-data key stays the first's; the same key twice is refused.
    const second = await anna.call<{ account: { id: string; label: string; keyEnd: string } }>('POST', '/c/account/keys', { label: 'Swing', keyId: 'PKGOODPAPERKEY000002', secret: 'zyxwvutsrqponmlkjihgfedcba9876543210ABCD' });
    assert.equal(second.status, 200);
    assert.deepEqual([second.body.account.id, second.body.account.label, second.body.account.keyEnd], ['paper-2', 'Swing', '0002']);
    assert.equal((await anna.call('POST', '/c/account/keys', { keyId: 'PKGOODPAPERKEY000002', secret: 'zyxwvutsrqponmlkjihgfedcba9876543210ABCD' })).status, 409, 'not twice');
    const listed = (await anna.call<{ accounts: { id: string }[]; canAddKeys: boolean }>('GET', '/c/account')).body;
    assert.deepEqual(listed.accounts.map((a) => a.id), ['paper', 'paper-2']);
    assert.equal(listed.canAddKeys, true);
    assert.ok(!JSON.stringify(listed).includes('zyxwvu'), 'no secret in the list');
    assert.equal(JSON.parse(annaStore.get('broker.paper-2')!).keyId, 'PKGOODPAPERKEY000002');
    assert.equal(JSON.parse(annaStore.get('data.alpaca')!).keyId, 'PKGOODPAPERKEY000001', 'market data stays on the first');
    const both = await anna.call<{ profiles: { id: string; accepted: boolean; keys: string }[] }>('GET', '/c/order-engine/v1/status');
    assert.deepEqual(both.body.profiles.find((p) => p.id === 'paper-2'), { id: 'paper-2', broker: 'alpaca', account: 'paper', accepted: true, keys: 'present' } as never);
    assert.equal((await anna.call('DELETE', '/c/account/keys/paper-2')).status, 200);
    assert.deepEqual((await anna.call<{ accounts: { id: string }[] }>('GET', '/c/account')).body.accounts.map((a) => a.id), ['paper']);
    assert.equal(annaStore.get('broker.paper-2'), undefined);
    assert.equal((await anna.call('DELETE', '/c/account/keys/nope')).status, 404);

    // Support: the owner looks into Anna's account; changes only after a second confirmation; she sees it all.
    assert.equal((await anna.call('POST', '/c/support', { user: annaId })).status, 404, 'members cannot open another cell');
    assert.equal((await anna.call('GET', '/desk')).status, 403, 'the desk is the owner’s page (0.24.8)');
    assert.equal((await anna.call('GET', '/desk', undefined, { accept: 'text/html' })).status, 302, 'a member opening it is taken to the tools');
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

test('gateway TLS (0.20.1): one port, the home CA, https for everything', { timeout: 120_000 }, async () => {
  const home = tempHome();
  const community = await spawnService('community', 'test', home);
  const gateway = await spawnService('gateway', 'test', home, { TP_GATEWAY_TLS: 'on' });
  try {
    const lan = JSON.parse(readFileSync(join(gateway.root, 'run', 'gateway-lan.json'), 'utf8')) as { port: number; tls: boolean };
    assert.equal(lan.tls, true);
    const ca = (JSON.parse(openSecretStore('test', gateway.root, { TP_SECRET_STORE: 'file' }).get('tls.ca')!) as { cert: string }).cert;
    const caX = new X509Certificate(ca);
    assert.ok(caX.ca);
    const server = new X509Certificate((JSON.parse(openSecretStore('test', gateway.root, { TP_SECRET_STORE: 'file' }).get('tls.server')!) as { cert: string }).cert);
    assert.ok(server.checkIssued(caX) && server.verify(caX.publicKey), 'the server certificate is the home CA’s');
    assert.match(server.subjectAltName ?? '', /DNS:localhost/);
    assert.match(server.subjectAltName ?? '', /IP Address:127\.0\.0\.1/);
    assert.match(caX.toString(), /./);

    // Plain HTTP: only the page that installs the home CA, which keeps the path to go on to.
    const plain = await fetch(`http://127.0.0.1:${lan.port}/join?code=ABCDEFGH`);
    const html = await plain.text();
    assert.equal(plain.status, 200);
    assert.match(html, /home certificate/);
    assert.ok(html.includes(`https://127.0.0.1:${lan.port}/join?code=ABCDEFGH`), 'an invitation keeps its code');
    assert.ok(html.includes(caX.fingerprint256), 'the fingerprint to compare');
    const der = Buffer.from(await (await fetch(`http://127.0.0.1:${lan.port}/tls/home-ca.crt`)).arrayBuffer());
    assert.equal(new X509Certificate(der).fingerprint256, caX.fingerprint256);
    const post = await fetch(`http://127.0.0.1:${lan.port}/api/setup`, { method: 'POST', redirect: 'manual' });
    assert.equal(post.status, 308, 'nothing is sent in clear: a change is sent to https');
    assert.equal((await fetch(`http://127.0.0.1:${lan.port}/api/hello`)).status, 200);
    assert.doesNotMatch(await (await fetch(`http://127.0.0.1:${lan.port}/api/hello`)).text(), /setupNeeded/, 'the community is not reached over plain HTTP');

    // HTTPS, trusted through the home CA: the community, and a Secure session cookie.
    const call = (method: string, path: string, body?: unknown, cookie = '', trust = true) =>
      new Promise<{ status: number; body: string; cookie?: string }>((resolve, reject) => {
        const r = httpsRequest(
          { host: '127.0.0.1', port: lan.port, path, method, ...(trust ? { ca } : {}), headers: { origin: `https://127.0.0.1:${lan.port}`, 'x-tpc': '1', 'content-type': 'application/json', ...(cookie ? { cookie } : {}) } },
          (m) => {
            let b = '';
            m.on('data', (d) => (b += d));
            m.on('end', () => resolve({ status: m.statusCode!, body: b, ...(m.headers['set-cookie'] ? { cookie: m.headers['set-cookie'][0] } : {}) }));
          },
        );
        r.on('error', reject);
        r.end(body ? JSON.stringify(body) : undefined);
      });
    await assert.rejects(call('GET', '/api/hello', undefined, '', false), /self-signed|unable to verify|certificate/i, 'a device without the home CA does not trust it');
    assert.match((await call('GET', '/api/hello')).body, /setupNeeded/);
    const ctoken = tokenFor(gateway.root, 'test', 'community');
    const setup = (await (await fetch(`${community.base}/v1/community/setup`, { method: 'POST', headers: { authorization: `Bearer ${ctoken}` } })).json()) as { code: string };
    const made = await call('POST', '/api/setup', { code: setup.code, name: 'jcrist', passcode: 'secret-123' });
    assert.equal(made.status, 200);
    assert.match(made.cookie ?? '', /;\s*Secure/i, 'the session cookie never travels in clear');
    const cookie = made.cookie!.split(';')[0]!;
    assert.match((await call('GET', '/c/me', undefined, cookie)).body, /"role":"owner"/);
  } finally {
    await gateway.stop();
    await community.stop();
  }
});

test("gateway (0.20.2): the owner's market data, shared with the members the owner chooses", { timeout: 240_000 }, async () => {
  const mock = await startMockAlpaca({ feeds: ['sip', 'iex'] });
  const home = tempHome();
  openSecretStore('test', join(home, 'test'), { TP_SECRET_STORE: 'file' }).set('data.alpaca', JSON.stringify(MOCK_KEYS));
  const env = { TP_ALPACA_STREAM_BASE: mock.streamBase, TP_ALPACA_DATA_URL: mock.dataUrl, TP_MARKET_KEY_POLL_MS: '200' };
  const master = await spawnService('master', 'test', home, env);
  const community = await spawnService('community', 'test', home);
  // Members' cells must not reach Alpaca by themselves here: only through the owner's share.
  const gateway = await spawnService('gateway', 'test', home, { TP_ALPACA_STREAM_BASE: 'ws://127.0.0.1:9', TP_ALPACA_DATA_URL: 'http://127.0.0.1:9' });
  try {
    const gw = JSON.parse(readFileSync(join(gateway.root, 'run', 'gateway-lan.json'), 'utf8')) as { port: number };
    const base = `http://127.0.0.1:${gw.port}`;
    const ctoken = tokenFor(gateway.root, 'test', 'community');
    const owner = new Browser(base);
    const setup = (await (await fetch(`${community.base}/v1/community/setup`, { method: 'POST', headers: { authorization: `Bearer ${ctoken}` } })).json()) as { code: string };
    await owner.call('POST', '/api/setup', { code: setup.code, name: 'jcrist', passcode: 'secret-123' });
    const inv = await owner.call<{ invite: { code: string } }>('POST', '/api/invites', { forName: 'Sarah' });
    const sarah = new Browser(base);
    await sarah.call('POST', '/api/join', { code: inv.body.invite.code, name: 'Sarah', passcode: 'sarah-pass' });
    const id = (await sarah.call<{ member: { id: string } }>('GET', '/c/me')).body.member.id;

    // No key and nothing shared: she is told what to do, in her own terms (no terminal commands).
    const none = await sarah.call<{ detail: string }>('GET', '/v1/market/bars?symbol=RGTI');
    assert.equal(none.status, 409);
    assert.match(none.body.detail, /Settings → Your Alpaca account|share/);
    assert.doesNotMatch(none.body.detail, /pnpm/);

    // The owner shares: her bars, history and live stream come through the owner's key, never with it.
    assert.equal((await sarah.call('POST', `/c/cells/${id}/share`, { on: true })).status, 404, 'only the owner shares');
    const on = await owner.call<{ share: boolean; data: string }>('POST', `/c/cells/${id}/share`, { on: true });
    assert.deepEqual(on.body, { share: true, data: 'shared' });
    const bars = await sarah.call<{ feed: string; bars: unknown[] }>('GET', '/v1/market/bars?symbol=RGTI');
    assert.equal(bars.status, 200, JSON.stringify(bars.body));
    assert.equal(bars.body.feed, 'sip');
    assert.ok(bars.body.bars.length > 0);
    assert.equal((await sarah.call<{ data: string }>('GET', '/c/account')).body.data, 'shared');
    assert.equal(openSecretStore('test', cellRoot(gateway.root, id), { TP_SECRET_STORE: 'file' }).get('data.alpaca'), undefined, "the owner's key is never in her cell");
    const fill = await sarah.call<{ id: string }>('POST', '/v1/history/fill', { feed: 'sip', day: '2026-12-09', symbols: ['RGTI'] });
    assert.equal(fill.status, 201, JSON.stringify(fill.body));
    // Headlines (0.20.4) through the owner's data too, and never past the end asked for.
    const news = await sarah.call<{ news: { headline: string }[] }>('GET', `/v1/market/news?symbol=RGTI&start=2026-12-09T05:00:00Z&end=2026-12-09T15:00:00Z`);
    assert.equal(news.status, 200, JSON.stringify(news.body));
    assert.deepEqual(news.body.news.map((n) => n.headline), ['RGTI headline 1', 'RGTI headline 2', 'RGTI headline 3']);
    await waitFor(() => mock.historyCalls.some((c) => c.symbol === 'RGTI' && c.feed === 'sip') || undefined, 15_000, 100);

    assert.equal((await sarah.call('POST', '/v1/market/watch', { symbol: 'QBTS' })).status, 200);
    await waitFor(() => (mock.subscribed.has('QBTS') ? true : undefined), 15_000, 100);
    // The owner's own watch list and recording are not changed by what she watches.
    const ownerMarket = (await owner.call<{ status: { symbols: string[] } }>('GET', '/v1/market')).body;
    assert.ok(!(ownerMarket.status.symbols ?? []).includes('QBTS'));
    const recv = new Promise<boolean>((resolve) => {
      const ws = new WebSocket(`${base.replace('http', 'ws')}/ws?channel=market`, { headers: { cookie: sarah.cookie, origin: base } });
      ws.on('message', (d) => {
        const m = JSON.parse(String(d)) as { data?: { type?: string; symbol?: string } };
        if (m.data?.type === 'trade' && m.data.symbol === 'QBTS') {
          ws.close();
          resolve(true);
        }
      });
      setTimeout(() => (ws.close(), resolve(false)), 10_000);
    });
    await new Promise((r) => setTimeout(r, 500));
    mock.send([{ T: 't', S: 'QBTS', p: 7.77, s: 100, t: new Date().toISOString(), x: 'V', i: 1 }]);
    assert.ok(await recv, "a trade on the owner's stream reaches her own Live Trader");

    // Off: refused at once by the owner's master, and her cell goes back to no data.
    await owner.call('POST', `/c/cells/${id}/share`, { on: false });
    const after = await sarah.call<{ detail: string }>('GET', '/v1/market/bars?symbol=RGTI');
    assert.equal(after.status, 409);
  } finally {
    await gateway.stop();
    await community.stop();
    await master.stop();
    await mock.stop();
  }
});

test('practice from a member’s own data (0.20.3): their cell computes, their browser carries, the community checks', { timeout: 180_000 }, async () => {
  const home = tempHome();
  const quiet = { TP_ALPACA_STREAM_BASE: 'ws://127.0.0.1:9', TP_ALPACA_DATA_URL: 'http://127.0.0.1:9' };
  const community = await spawnService('community', 'test', home);
  const gateway = await spawnService('gateway', 'test', home, quiet);
  try {
    const gw = JSON.parse(readFileSync(join(gateway.root, 'run', 'gateway-lan.json'), 'utf8')) as { port: number };
    const base = `http://127.0.0.1:${gw.port}`;
    const ctoken = tokenFor(gateway.root, 'test', 'community');
    const owner = new Browser(base);
    const setup = (await (await fetch(`${community.base}/v1/community/setup`, { method: 'POST', headers: { authorization: `Bearer ${ctoken}` } })).json()) as { code: string };
    await owner.call('POST', '/api/setup', { code: setup.code, name: 'jcrist', passcode: 'secret-123' });
    const inv = await owner.call<{ invite: { code: string } }>('POST', '/api/invites', { forName: 'Sarah' });
    const sarah = new Browser(base);
    await sarah.call('POST', '/api/join', { code: inv.body.invite.code, name: 'Sarah', passcode: 'sarah-pass' });
    const id = (await sarah.call<{ member: { id: string } }>('GET', '/c/me')).body.member.id;

    // A day in her own store only (as her Tutor would have fetched it).
    const DAY = '2026-12-09';
    const dir = join(home, 'users', id, 'store', 'tapes', 'sip', DAY, 'RGTI');
    mkdirSync(dir, { recursive: true });
    const t0 = Date.parse(`${DAY}T09:30:00-05:00`);
    const trades: string[] = [];
    const quotes: string[] = [];
    for (let i = 0; i < 1200; i++) {
      const ts = new Date(t0 + i * 1000).toISOString();
      const px = 18 + (i % 50) / 100;
      quotes.push(JSON.stringify({ rx: ts, type: 'quote', symbol: 'RGTI', bid: px, bidSize: 3, ask: +(px + 0.01).toFixed(2), askSize: 2, ts }));
      trades.push(JSON.stringify({ rx: ts, type: 'trade', symbol: 'RGTI', price: px, size: 100, ts, exchange: 'V' }));
    }
    writeFileSync(join(dir, 'trades.jsonl'), trades.join('\n') + '\n');
    writeFileSync(join(dir, 'quotes.jsonl'), quotes.join('\n') + '\n');

    const cell = { authorization: 'Bearer gateway' };
    const days = await sarah.call<{ days: { feed: string; day: string; symbols: string[] }[] }>('GET', '/v1/practice/days', undefined, cell);
    assert.equal(days.status, 200, JSON.stringify(days.body));
    assert.deepEqual(days.body.days, [{ feed: 'sip', day: DAY, symbols: ['RGTI'] }]);
    const steps = await sarah.call<{ steps: unknown[]; trades: number; quotes: number }>('GET', `/v1/practice/steps?feed=sip&day=${DAY}&symbol=RGTI&from=09:30&to=09:45`, undefined, cell);
    assert.equal(steps.status, 200, JSON.stringify(steps.body).slice(0, 300));
    assert.ok(steps.body.steps.length >= 150);

    const added = await sarah.call<{ day: { id: string; label: string } }>('POST', '/api/days/own', { feed: 'sip', day: DAY, symbol: 'RGTI', from: '09:30', to: '09:45', ...steps.body });
    assert.equal(added.status, 201, JSON.stringify(added.body).slice(0, 300));
    assert.match(added.body.day.label, /RGTI · Dec 9, 2026 · 09:30–09:45 ET · recorded \(SIP\) · Sarah's data/);
    assert.equal((await sarah.call('POST', '/api/days/own', { feed: 'sip', day: DAY, symbol: 'RGTI', from: '09:30', to: '09:45', steps: [{ s: 5, p: -1, v: 0, bid: null, ask: null, bv: 0, sv: 0 }] })).status, 400, 'made-up or broken steps are refused');
    const listed = (await owner.call<{ days: { id: string }[] }>('GET', '/api/days')).body.days.map((d) => d.id);
    assert.ok(listed.includes(added.body.day.id), 'everyone can play it');
    const session = await owner.call<{ session: { id: string } }>('POST', '/api/practice', { dayId: added.body.day.id });
    assert.equal(session.status, 201, JSON.stringify(session.body).slice(0, 300));
  } finally {
    await gateway.stop();
    await community.stop();
  }
});
