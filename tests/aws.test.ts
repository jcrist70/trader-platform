/**
 * The hosted platform's pieces (0.21.0, ADR-0028): the `aws` credential store against a stand-in for SSM (signed
 * requests, SecureString, the namespace as a path, never a value in a log), and the gateway behind nginx (only the
 * proxy's https and visitor address are believed; Secure cookies; keys may be added over https).
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { test } from 'node:test';
import { fromBase32, hotp, step } from '../services/community/src/mfa.ts';
import { AwsSecretStore, openSecretStore } from '@tp/instance';
import { spawnService, tempHome, tokenFor } from './helpers.ts';

import { CREDS } from './mock-ssm.ts';

/** A stand-in for SSM in its own process (the store calls it synchronously, so it cannot share this one). */
async function mockSsm() {
  const child = spawn(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('./mock-ssm.ts', import.meta.url))], { stdio: ['ignore', 'pipe', 'inherit'] });
  const port = await new Promise<number>((resolve) => child.stdout!.once('data', (d) => resolve(Number(String(d).trim()))));
  const state = async () => (await fetch(`http://127.0.0.1:${port}/__state`).then((r) => r.json())) as Record<string, { value: string; type: string }>;
  return { url: `http://127.0.0.1:${port}/`, state, close: () => child.kill() };
}

test('aws credential store (0.21.0): SSM SecureStrings under the namespace, signed, cached briefly', async () => {
  const ssm = await mockSsm();
  try {
    const env = { ...CREDS, TP_SSM_ENDPOINT: ssm.url, TP_SSM_CACHE_MS: '0', HOME: tempHome() };
    const store = new AwsSecretStore('trader-platform.prod', env);
    assert.equal(store.path, '/trader-platform/prod');
    assert.equal(store.get('broker.paper'), undefined);
    store.set('broker.paper', '{"keyId":"PK1","secret":"s3cr3t"}');
    assert.deepEqual((await ssm.state())['/trader-platform/prod/broker.paper'], { value: '{"keyId":"PK1","secret":"s3cr3t"}', type: 'SecureString' });
    assert.equal(store.get('broker.paper'), '{"keyId":"PK1","secret":"s3cr3t"}');
    // A member's cell is its own path; the owner's list does not include it.
    const member = new AwsSecretStore('trader-platform.prod.u.abc-1', env);
    member.set('data.alpaca', 'x');
    assert.ok('/trader-platform/prod/u/abc-1/data.alpaca' in (await ssm.state()));
    assert.equal(store.get('data.alpaca'), undefined);
    for (let i = 0; i < 12; i++) store.set(`ai.k${i}`, String(i));
    assert.equal(store.get('ai.k11'), '11', 'pages through more than 10');
    assert.equal(store.delete('broker.paper'), true);
    assert.equal(store.delete('broker.paper'), false);
    // The value is sent on stdin, never on a command line; wrong credentials are refused with a plain message.
    const bad = new AwsSecretStore('trader-platform.prod', { ...env, AWS_SECRET_ACCESS_KEY: 'nope' });
    assert.throws(() => bad.get('x'), /SignatureDoesNotMatch/);
    assert.equal(openSecretStore('prod', join(tempHome(), 'prod'), { ...env, TP_SECRET_STORE: 'aws' }).backend, 'aws');
    // Kept 5 minutes (0.22.5: KMS charges each read); a name not found is asked for again, so a new key shows at once.
    const kept = new AwsSecretStore('trader-platform.prod', { ...env, TP_SSM_CACHE_MS: '300000', TP_SSM_MISS_MS: '0' });
    assert.equal(kept.get('ai.k3'), '3');
    store.set('ai.k3', 'changed');
    store.set('ai.brand-new', 'x');
    assert.equal(kept.get('ai.k3'), '3', 'a changed key: the kept one, until the 5 minutes are up');
    assert.equal(kept.get('ai.brand-new'), 'x', 'a new key: at once');
    assert.equal(kept.get('ai.k3'), 'changed', 'and the miss read everything afresh');
    const slow = new AwsSecretStore('trader-platform.prod', { ...env, TP_SSM_CACHE_MS: '300000' });
    slow.get('ai.k3');
    store.set('ai.later', 'y');
    assert.equal(slow.get('ai.later'), undefined, 'misses are asked again at most every 30 seconds');
    // On a workstation with no keys on disk (aws login, SSO), the AWS CLI hands over short-lived credentials.
    const cli = join(tempHome(), 'aws');
    writeFileSync(cli, `#!/bin/sh\necho '{"Version":1,"AccessKeyId":"${CREDS.AWS_ACCESS_KEY_ID}","SecretAccessKey":"${CREDS.AWS_SECRET_ACCESS_KEY}"}'\n`, { mode: 0o755 });
    const signedIn = new AwsSecretStore('trader-platform.prod', { TP_SSM_ENDPOINT: ssm.url, TP_SSM_CACHE_MS: '0', HOME: tempHome(), PATH: process.env.PATH, AWS_PROFILE: 'tf', TP_AWS_CLI: cli });
    assert.equal(signedIn.get('ai.k11'), '11');
  } finally {
    ssm.close();
  }
});

test('gateway behind nginx (0.21.0): only the proxy is believed; Secure cookies; keys over https', { timeout: 120_000 }, async () => {
  const home = tempHome();
  const community = await spawnService('community', 'test', home, { TP_MFA_MAX_AGE_MS: '1500' });
  const alpaca = createServer((req, res) => {
    const ok = req.url === '/v2/account' && String(req.headers['apca-api-key-id']).startsWith('PKGOOD');
    res.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' });
    res.end(JSON.stringify(ok ? { status: 'ACTIVE', account_number: 'PA1234567' } : { message: 'unauthorized' }));
  });
  await new Promise<void>((r) => alpaca.listen(0, '127.0.0.1', r));
  const gateway = await spawnService('gateway', 'test', home, { TP_GATEWAY_PROXY_FROM: '127.0.0.1', TP_ALPACA_PAPER_URL: `http://127.0.0.1:${(alpaca.address() as { port: number }).port}` });
  try {
    const gw = JSON.parse(readFileSync(join(gateway.root, 'run', 'gateway-lan.json'), 'utf8')) as { port: number };
    const base = `http://127.0.0.1:${gw.port}`;
    const host = 'trader.example.com';
    const call = (method: string, path: string, body?: unknown, extra: Record<string, string> = {}) =>
      new Promise<{ status: number; cookie?: string; location?: string; json: () => Promise<Record<string, unknown>> }>((resolve, reject) => {
        const r = request(base + path, { method, headers: { host, 'x-tpc': '1', origin: `https://${host}`, 'content-type': 'application/json', 'x-forwarded-proto': 'https', 'x-real-ip': '203.0.113.7', ...extra } }, (m) => {
          let b = '';
          m.on('data', (d) => (b += d));
          m.on('end', () => resolve({ status: m.statusCode!, ...(m.headers['set-cookie'] ? { cookie: m.headers['set-cookie'][0] } : {}), ...(m.headers.location ? { location: m.headers.location } : {}), json: async () => JSON.parse(b) as Record<string, unknown> }));
        });
        r.on('error', reject);
        r.end(body ? JSON.stringify(body) : undefined);
      });
    const ctoken = tokenFor(gateway.root, 'test', 'community');
    const setup = (await (await fetch(`${community.base}/v1/community/setup`, { method: 'POST', headers: { authorization: `Bearer ${ctoken}` } })).json()) as { code: string };
    const made = await call('POST', '/api/setup', { code: setup.code, name: 'jcrist', passcode: 'secret-123' });
    assert.equal(made.status, 200);
    assert.match(made.cookie ?? '', /;\s*Secure/i, 'https at the proxy: the session cookie is Secure');
    const cookie = made.cookie!.split(';')[0]!;
    // Over https (at the proxy), from a device that is not the Mac: keys may be added.
    const over = ((await (await call('GET', '/api/coach', undefined, { cookie })).json()) as unknown) as { onThisMac: boolean };
    assert.equal(over.onThisMac, true);
    // In clear at the proxy, from elsewhere: not.
    const clear = ((await (await call('GET', '/api/coach', undefined, { cookie, 'x-forwarded-proto': 'http' })).json()) as unknown) as { onThisMac: boolean };
    assert.equal(clear.onThisMac, false, 'the visitor’s real address is passed on, and it is not this machine');
    // A browser cannot claim https itself: the gateway sets that header.
    const forged = ((await (await call('GET', '/api/coach', undefined, { cookie, 'x-forwarded-proto': 'http', 'x-tp-tls': '1' })).json()) as unknown) as { onThisMac: boolean };
    assert.equal(forged.onThisMac, false);
    // The owner's own paper accounts over https (0.22.0): added on the page, into the owner's own store; not in clear.
    assert.equal((await call('POST', '/c/account/keys', { keyId: 'PKGOODPAPERKEY000009', secret: 'abcdefghijklmnopqrstuvwxyz0123456789ABCD' }, { cookie, 'x-forwarded-proto': 'http' })).status, 400);
    const added = await call('POST', '/c/account/keys', { label: 'Main', keyId: 'PKGOODPAPERKEY000009', secret: 'abcdefghijklmnopqrstuvwxyz0123456789ABCD' }, { cookie });
    assert.equal(added.status, 200);
    const mine = (await (await call('GET', '/c/account', undefined, { cookie })).json()) as { accounts: { id: string; label: string }[]; canAddKeys: boolean };
    assert.deepEqual(mine.accounts.map((a) => [a.id, a.label]), [['paper', 'Main']]);
    assert.equal(mine.canAddKeys, true);
    const ownerStore = openSecretStore('test', gateway.root, { TP_SECRET_STORE: 'file' });
    assert.equal(JSON.parse(ownerStore.get('broker.paper')!).keyId, 'PKGOODPAPERKEY000009');
    assert.equal(ownerStore.get('data.alpaca'), undefined, "the owner's market-data key is never touched");

    // 2-step through the gateway (0.23.0): when the time is up (12 hours; 1.5 s here), opening a tool's page goes
    // by the code first and comes back; the screens' own requests are never stopped for it.
    const s = String((await (await call('POST', '/api/mfa/setup', {}, { cookie })).json()).secret).replace(/\s/g, '');
    assert.equal((await call('POST', '/api/mfa/enroll', { code: hotp(fromBase32(s), step()) }, { cookie })).status, 200);
    await new Promise((r) => setTimeout(r, 1700));
    const later = await call('GET', '/tutor?day=1', undefined, { cookie, accept: 'text/html', 'sec-fetch-dest': 'document' });
    assert.deepEqual([later.status, later.location], [302, '/?next=%2Ftutor%3Fday%3D1']);
    assert.notEqual((await call('GET', '/v1/market', undefined, { cookie, accept: 'application/json' })).status, 302, 'not an API call');
    assert.equal((await call('POST', '/api/mfa/verify', { code: hotp(fromBase32(s), step() + 1) }, { cookie })).status, 200);
    assert.notEqual((await call('GET', '/tutor?day=1', undefined, { cookie, accept: 'text/html' })).status, 302, 'given: straight through');
  } finally {
    await gateway.stop();
    await community.stop();
    alpaca.close();
  }
});
