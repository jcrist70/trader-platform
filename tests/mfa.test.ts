/**
 * 2-step sign-in and the owner's Admin page (0.23.0): authenticator codes (RFC 6238), the QR code, setup,
 * a sign-in that waits for its code, recovery codes, one code used once, required for everyone (TP_MFA),
 * resets, sign-ins, and the audit trail.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkTotp, fromBase32, hotp, lastMarketOpen, qrMatrix, step } from '../services/community/src/mfa.ts';
import { spawnService, tempHome, tokenFor } from './helpers.ts';

class Browser {
  cookie = '';
  constructor(readonly base: string) {}
  async call<T = Record<string, unknown>>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
    const r = await fetch(this.base + path, {
      method,
      headers: { ...(method !== 'GET' ? { 'x-tpc': '1' } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(this.cookie ? { cookie: this.cookie } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const set = r.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0]!.endsWith('=') ? '' : set.split(';')[0]!;
    const text = await r.text();
    return { status: r.status, body: (text ? JSON.parse(text) : {}) as T };
  }
}

const codeAt = (secret: string, offset = 0) => hotp(fromBase32(secret), step() + offset);

test('mfa (0.23.0): codes follow RFC 6238; the QR code holds the setup link; the market day', () => {
  const key = Buffer.from('12345678901234567890');
  for (const [t, want] of [[59, '94287082'], [1111111109, '07081804'], [1234567890, '89005924'], [2000000000, '69279037']] as const) assert.equal(hotp(key, Math.floor(t / 30), 8), want);
  const b32 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  assert.equal(checkTotp(b32, hotp(key, 1), -1, 59_000), 1);
  assert.equal(checkTotp(b32, hotp(key, 1), 1, 59_000), undefined, 'a code used once is refused');
  assert.equal(checkTotp(b32, '000000', -1, 59_000), undefined);
  // Market open: 09:30 New York, weekdays (EST in December, EDT in July).
  assert.equal(new Date(lastMarketOpen(Date.parse('2026-12-29T14:31:00Z'))).toISOString(), '2026-12-29T14:30:00.000Z');
  assert.equal(new Date(lastMarketOpen(Date.parse('2026-12-29T14:00:00Z'))).toISOString(), '2026-12-28T14:30:00.000Z');
  assert.equal(new Date(lastMarketOpen(Date.parse('2026-12-27T15:00:00Z'))).toISOString(), '2026-12-25T14:30:00.000Z', 'Sunday: Friday’s');
  assert.equal(new Date(lastMarketOpen(Date.parse('2026-07-01T13:31:00Z'))).toISOString(), '2026-07-01T13:30:00.000Z');
  // The QR code: decoded with OpenCV where it is installed (the developer's machine; CI checks the shape).
  const uri = 'otpauth://totp/Trader%3AAnna?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Trader&algorithm=SHA1&digits=6&period=30';
  const m = qrMatrix(uri);
  assert.equal(m.length, 45, 'version 7 (with its version information)');
  for (const [r, c] of [[0, 0], [0, 38], [38, 0]]) assert.ok(m[r! + 3]![c! + 3] && !m[r! + 1]![c! + 1], 'finder patterns');
  let cv = false;
  try {
    execFileSync('python3', ['-c', 'import cv2'], { stdio: 'ignore' });
    cv = true;
  } catch {
    /* no OpenCV here */
  }
  if (cv) {
    const file = join(tempHome(), 'qr.json');
    writeFileSync(file, JSON.stringify(m.map((row) => row.map((d) => (d ? 1 : 0)))));
    const got = execFileSync('python3', ['-c', `import json,sys,numpy as np,cv2\nm=np.array(json.load(open(sys.argv[1])),dtype=np.uint8)\nimg=np.pad(np.where(m==1,0,255).astype(np.uint8),4,constant_values=255)\nimg=cv2.resize(img,None,fx=10,fy=10,interpolation=cv2.INTER_NEAREST)\nprint(cv2.QRCodeDetector().detectAndDecode(img)[0],end='')`, file], { encoding: 'utf8' });
    assert.equal(got, uri, 'OpenCV reads the setup link back');
  }
});

test('mfa (0.23.0): setting up, signing in with a code, recovery codes, resets, sign-ins and the audit trail', async () => {
  const home = tempHome();
  const svc = await spawnService('community', 'test', home);
  try {
    const token = tokenFor(svc.root, 'test', 'community');
    const admin = (method: string, path: string) => fetch(svc.base + path, { method, headers: { authorization: `Bearer ${token}` } }).then(async (r) => (await r.json()) as Record<string, unknown>);
    const base = ((await admin('GET', '/v1/community')) as { lan: { local: string } }).lan.local;
    const owner = new Browser(base);
    const setupCode = ((await admin('POST', '/v1/community/setup')) as { code: string }).code;
    assert.equal((await owner.call('POST', '/api/setup', { code: setupCode, name: 'jcrist', passcode: 'secret-123' })).status, 200);
    const inv = await owner.call<{ invite: { code: string } }>('POST', '/api/invites', { forName: 'Anna' });
    const anna = new Browser(base);
    assert.equal((await anna.call('POST', '/api/join', { code: inv.body.invite.code, name: 'Anna', passcode: 'anna-pass' })).status, 200);

    // Anna turns 2-step on: a secret (QR code and text), then the first code; ten recovery codes, once.
    const setup = await anna.call<{ uri: string; secret: string; qr: string }>('POST', '/api/mfa/setup');
    assert.equal(setup.status, 200);
    assert.match(setup.body.uri, /^otpauth:\/\/totp\/Trader%20\(home\)%3AAnna\?secret=[A-Z2-7]{32}&issuer=/);
    assert.match(setup.body.qr, /^<svg /);
    const secret = setup.body.secret.replace(/\s/g, '');
    assert.equal((await anna.call('POST', '/api/mfa/enroll', { code: '000000' })).status, 401);
    const on = await anna.call<{ recovery: string[] }>('POST', '/api/mfa/enroll', { code: codeAt(secret) });
    assert.equal(on.status, 200);
    assert.equal(on.body.recovery.length, 10);
    const state = readState(svc.root);
    assert.ok(!JSON.stringify(state).includes(secret), 'the secret is not in the community’s state');
    assert.ok(!JSON.stringify(state).includes(on.body.recovery[0]!), 'nor the recovery codes, only their hashes');
    assert.deepEqual((await anna.call<{ mfa: unknown }>('GET', '/api/me')).body.mfa, { on: true, required: false, stale: false, recoveryLeft: 10 });

    // Signing in now: the passcode starts it, the code finishes it; until then, nothing opens.
    const phone = new Browser(base);
    const first = await phone.call<{ mfa?: string }>('POST', '/api/signin', { name: 'Anna', passcode: 'anna-pass' });
    assert.deepEqual([first.status, first.body.mfa], [200, 'code']);
    assert.equal((await phone.call('GET', '/api/me')).status, 401);
    assert.equal((await phone.call('GET', '/api/members')).status, 401);
    assert.deepEqual((await phone.call('GET', '/api/mfa/state')).body, { required: false, pending: 'code', name: 'Anna', on: true });
    assert.equal((await phone.call('POST', '/api/mfa/verify', { code: codeAt(secret) })).status, 401, 'the code used to set it up, not again');
    assert.equal((await phone.call('POST', '/api/mfa/verify', { code: codeAt(secret, 1) })).status, 200);
    assert.equal((await phone.call('GET', '/api/me')).status, 200);

    // A recovery code instead (a lost phone): works once.
    const laptop = new Browser(base);
    await laptop.call('POST', '/api/signin', { name: 'Anna', passcode: 'anna-pass' });
    assert.equal((await laptop.call<{ recoveryLeft: number }>('POST', '/api/mfa/verify', { recovery: on.body.recovery[3]!.toUpperCase() })).body.recoveryLeft, 9);
    const tablet = new Browser(base);
    await tablet.call('POST', '/api/signin', { name: 'Anna', passcode: 'anna-pass' });
    assert.equal((await tablet.call('POST', '/api/mfa/verify', { recovery: on.body.recovery[3] })).status, 401, 'once');

    // The owner's Admin page: members with their 2-step, everyone's sign-ins, ending one, resetting 2-step.
    assert.equal((await anna.call('GET', '/api/admin/members')).status, 403);
    const members = (await owner.call<{ members: { name: string; mfa: { recoveryLeft: number } | null; signIns: number }[] }>('GET', '/api/admin/members')).body.members;
    const a = members.find((x) => x.name === 'Anna')!;
    assert.deepEqual([a.mfa?.recoveryLeft, a.signIns], [9, 4]);
    const sessions = (await owner.call<{ sessions: { id: string; name: string; pending?: string; current: boolean }[] }>('GET', '/api/admin/sessions')).body.sessions;
    assert.equal(sessions.filter((x) => x.name === 'Anna').length, 4);
    assert.ok(sessions.some((x) => x.pending === 'code'), 'the tablet, still waiting for its code');
    assert.ok(!JSON.stringify(sessions).includes('hash'));
    const laptopId = sessions.find((x) => x.name === 'Anna' && !x.pending)!.id;
    assert.equal((await owner.call('DELETE', `/api/admin/sessions/${laptopId}`)).status, 200);
    assert.equal((await owner.call('DELETE', `/api/admin/sessions/${sessions.find((x) => x.current)!.id}`)).status, 400, 'not this one');
    const annaId = ((await owner.call<{ members: { id: string; name: string }[] }>('GET', '/api/members')).body.members.find((m) => m.name === 'Anna')!).id;
    const r0 = await owner.call('DELETE', `/api/admin/members/${annaId}/mfa`);
    assert.equal(r0.status, 200, JSON.stringify(r0.body));
    assert.equal((await anna.call('GET', '/api/me')).status, 401, 'signed out everywhere');
    assert.equal(((await new Browser(base).call<{ member?: unknown }>('POST', '/api/signin', { name: 'Anna', passcode: 'anna-pass' })).body.member !== undefined), true, 'a passcode alone again (not required here)');

    // The certificate (no public address in TEST), and the audit trail.
    assert.match(String((await owner.call<{ error: string }>('GET', '/api/admin/certificate')).body.error), /No public address/);
    await new Promise((r) => setTimeout(r, 300));
    const events = (await owner.call<{ events: { event: string; who?: string }[] }>('GET', '/api/admin/audit')).body.events.map((e) => `${e.event}:${e.who ?? ''}`);
    for (const want of ['mfa_on:Anna', 'mfa_recovery_used:Anna', 'session_revoked:Anna', 'mfa_reset:Anna', 'member_joined:Anna', 'invite_made:']) assert.ok(events.includes(want), `audit has ${want}`);
  } finally {
    await svc.stop();
  }
});

test('mfa (0.23.0): required for everyone (TP_MFA=required): setting it up finishes the first sign-in', async () => {
  const home = tempHome();
  const svc = await spawnService('community', 'test', home, { TP_MFA: 'required', TP_MFA_MAX_AGE_MS: '1500' });
  try {
    const token = tokenFor(svc.root, 'test', 'community');
    const admin = (method: string, path: string) => fetch(svc.base + path, { method, headers: { authorization: `Bearer ${token}` } }).then(async (r) => (await r.json()) as Record<string, unknown>);
    const base = ((await admin('GET', '/v1/community')) as { lan: { local: string } }).lan.local;
    const owner = new Browser(base);
    const setupCode = ((await admin('POST', '/v1/community/setup')) as { code: string }).code;
    const made = await owner.call<{ mfa?: string }>('POST', '/api/setup', { code: setupCode, name: 'jcrist', passcode: 'secret-123' });
    assert.equal(made.body.mfa, 'enroll');
    assert.equal((await owner.call('GET', '/api/me')).status, 401);
    assert.equal((await owner.call('POST', '/api/mfa/verify', { code: '123456' })).status, 409, 'nothing to check yet: set it up first');
    const s = (await owner.call<{ secret: string }>('POST', '/api/mfa/setup')).body.secret.replace(/\s/g, '');
    assert.equal((await owner.call('POST', '/api/mfa/enroll', { code: codeAt(s) })).status, 200);
    const me = await owner.call<{ mfa: { on: boolean; required: boolean } }>('GET', '/api/me');
    assert.deepEqual([me.status, me.body.mfa.on, me.body.mfa.required], [200, true, true]);
    assert.equal((await owner.call('DELETE', '/api/mfa', { code: codeAt(s, 1) })).status, 400, 'cannot be turned off here');
    // After the time is up (12 hours; 1.5 s here) the next page load asks again, but nothing is stopped meanwhile.
    await new Promise((r) => setTimeout(r, 1700));
    const stale = await owner.call<{ mfa: { stale: boolean } }>('GET', '/api/me');
    assert.deepEqual([stale.status, stale.body.mfa.stale], [200, true]);
    assert.equal((await owner.call('GET', '/api/members')).status, 200, 'requests go on: only a page load asks');
    assert.equal((await owner.call('POST', '/api/mfa/verify', { code: codeAt(s, 1) })).status, 200);
    assert.equal((await owner.call<{ mfa: { stale: boolean } }>('GET', '/api/me')).body.mfa.stale, false);
    // The owner's reset code (from the platform's own machine) also clears a lost authenticator.
    const again = ((await admin('POST', '/v1/community/setup')) as { code: string }).code;
    const reset = await new Browser(base).call<{ mfa?: string }>('POST', '/api/setup', { code: again, name: 'jcrist', passcode: 'secret-456' });
    assert.equal(reset.body.mfa, 'enroll', 'set it up again');
  } finally {
    await svc.stop();
  }
});

function readState(root: string): unknown {
  return JSON.parse(execFileSync('cat', [join(root, 'state', 'community.json')], { encoding: 'utf8' }));
}
