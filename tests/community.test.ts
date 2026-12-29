/**
 * The community service (0.18.0, ADR-0026): owner setup from the loopback API, invitations, sign-in, the
 * guards on the home-network side, chat with live updates, the feed, milestones from suggestions, and the
 * screens it serves.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import { spawnService, tempHome, tokenFor, waitFor } from './helpers.ts';

class Browser {
  cookie = '';
  constructor(readonly base: string) {}
  async call<T = Record<string, unknown>>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: T }> {
    const r = await fetch(this.base + path, {
      method,
      headers: { ...(method !== 'GET' ? { 'x-tpc': '1' } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(this.cookie ? { cookie: this.cookie } : {}), ...headers },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const set = r.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0]!.endsWith('=') ? '' : set.split(';')[0]!;
    const text = await r.text();
    return { status: r.status, body: (text ? JSON.parse(text) : {}) as T };
  }
}

test('community (0.18.0): setup, invitations, sign-in, guards, chat, feed and milestones', async () => {
  const home = tempHome();
  const svc = await spawnService('community', 'test', home);
  try {
    const token = tokenFor(svc.root, 'test', 'community');
    const admin = (method: string, path: string, body?: unknown) =>
      fetch(svc.base + path, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }).then(async (r) => ({ status: r.status, body: (await r.json()) as Record<string, unknown> }));
    const info = (await admin('GET', '/v1/community')).body as { lan: { port: number; local: string }; owner: null };
    assert.equal(info.owner, null);
    const lanFile = JSON.parse(readFileSync(join(svc.root, 'run', 'community-lan.json'), 'utf8')) as { port: number; host: string };
    assert.deepEqual([lanFile.port, lanFile.host], [info.lan.port, '127.0.0.1'], 'in TEST the home-network side listens on loopback only');
    const base = info.lan.local;

    // The screens.
    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy') ?? '', /default-src 'self'/);
    assert.ok((await (await fetch(`${base}/app.js`)).text()).length > 100_000);
    assert.equal((await fetch(`${base}/join?code=X`)).status, 200, 'any app path serves the app');

    // Owner setup with the code from the loopback API.
    const owner = new Browser(base);
    assert.equal((await owner.call('GET', '/api/hello')).body.setupNeeded, true);
    assert.equal((await owner.call('POST', '/api/setup', { code: 'WRONGONE', name: 'jcrist', passcode: 'secret-123' })).status, 403);
    const setup = (await admin('POST', '/v1/community/setup')).body as { code: string };
    const made = await owner.call<{ member: { role: string } }>('POST', '/api/setup', { code: setup.code, name: 'jcrist', passcode: 'secret-123' });
    assert.equal(made.status, 200);
    assert.equal(made.body.member.role, 'owner');
    assert.ok(owner.cookie.startsWith('tpc='));
    assert.equal((await new Browser(base).call('POST', '/api/setup', { code: setup.code, name: 'jcrist', passcode: 'other-123' })).status, 403, 'the setup code works once');
    const me = (await owner.call<{ startHere: { id: string; done: boolean }[] }>('GET', '/api/me')).body;
    assert.deepEqual(me.startHere.map((s) => s.id), ['invite', 'hello', 'milestone', 'practice', 'coach', 'share']);

    // Guards.
    assert.equal((await new Browser(base).call('GET', '/api/me')).status, 401);
    assert.equal((await owner.call('POST', '/api/posts', { text: 'x' }, { 'x-tpc': '' })).status, 403, 'state changes need the x-tpc header');
    assert.equal((await owner.call('POST', '/api/posts', { text: 'x' }, { origin: 'http://evil.example' })).status, 403, 'and no other site’s Origin');
    const state = readFileSync(join(svc.root, 'state', 'community.json'), 'utf8').length ? readFileSync(join(svc.root, 'state', 'community.json'), 'utf8') : '';
    assert.ok(!state.includes('secret-123'), 'the passcode is never stored');

    // An invitation; a family member joins and signs in on another device.
    const inv = await owner.call<{ invite: { code: string } }>('POST', '/api/invites', { forName: 'Anna' });
    assert.equal(inv.status, 201);
    const code = inv.body.invite.code;
    assert.match(code, /^[A-Z2-9]{8}$/);
    const anna = new Browser(base);
    assert.deepEqual((await anna.call('GET', `/api/invite?code=${code}`)).body, { valid: true, forName: 'Anna' });
    assert.equal((await anna.call('POST', '/api/join', { code, name: 'jcrist', passcode: 'anna-pass' })).status, 409, 'names are unique');
    assert.equal((await anna.call('POST', '/api/join', { code, name: 'Anna', passcode: 'anna-pass' })).status, 200);
    assert.equal((await new Browser(base).call('POST', '/api/join', { code, name: 'Bob', passcode: 'bob-pass1' })).status, 403, 'an invitation works once');
    assert.equal((await anna.call('POST', '/api/invites', {})).status, 403, 'only the owner invites');
    const phone = new Browser(base);
    for (let i = 0; i < 5; i++) assert.equal((await phone.call('POST', '/api/signin', { name: 'Anna', passcode: 'wrong-pass' })).status, 401);
    assert.equal((await phone.call('POST', '/api/signin', { name: 'Anna', passcode: 'anna-pass' })).status, 429, 'five wrong passcodes lock the name for a minute');

    // The owner gives Anna a new passcode (0.21.1): a one-time link; her name stays; her other sign-ins end.
    const resetId = (await anna.call<{ member: { id: string } }>('GET', '/api/me')).body.member.id;
    assert.equal((await anna.call('POST', `/api/members/${resetId}/reset`, {})).status, 403, 'only the owner');
    const rl = await owner.call<{ invite: { code: string }; links: string[] }>('POST', `/api/members/${resetId}/reset`, {});
    assert.equal(rl.status, 201);
    assert.deepEqual((await new Browser(base).call('GET', `/api/invite?code=${rl.body.invite.code}`)).body, { valid: true, forName: 'Anna', reset: true });
    const laptop = new Browser(base);
    const renewed = await laptop.call<{ member: { name: string } }>('POST', '/api/join', { code: rl.body.invite.code, name: 'Someone else', passcode: 'anna-new-1' });
    assert.equal(renewed.status, 200);
    assert.equal(renewed.body.member.name, 'Anna', 'the name stays');
    assert.equal((await anna.call('GET', '/api/me')).status, 401, 'her other sign-ins end');
    assert.equal((await new Browser(base).call('POST', '/api/join', { code: rl.body.invite.code, name: 'Anna', passcode: 'again-123' })).status, 403, 'the link works once');
    assert.equal((await owner.call<{ members: unknown[] }>('GET', '/api/members')).body.members.length, 2, 'no new member');
    anna.cookie = laptop.cookie;

    // My account (0.22.0): where I am signed in; a new passcode ends the other sign-ins; so does "sign out the others".
    const tablet = new Browser(base);
    assert.equal((await tablet.call('POST', '/api/signin', { name: 'jcrist', passcode: 'secret-123' })).status, 200);
    const seen = (await owner.call<{ sessions: { current: boolean }[] }>('GET', '/api/me/sessions')).body.sessions;
    assert.deepEqual(seen.map((x) => x.current).sort(), [false, true]);
    assert.ok(!JSON.stringify(seen).includes('hash'), 'no tokens or hashes');
    assert.equal((await owner.call('PUT', '/api/me/passcode', { current: 'wrong-one', next: 'newsecret-1' })).status, 403);
    assert.equal((await owner.call('PUT', '/api/me/passcode', { current: 'secret-123', next: 'newsecret-1' })).status, 200);
    assert.equal((await owner.call('GET', '/api/me')).status, 200, 'this device stays signed in');
    assert.equal((await tablet.call('GET', '/api/me')).status, 401, 'the others are signed out');
    assert.equal((await new Browser(base).call('POST', '/api/signin', { name: 'jcrist', passcode: 'secret-123' })).status, 401, 'the old passcode is gone');
    assert.equal((await tablet.call('POST', '/api/signin', { name: 'jcrist', passcode: 'newsecret-1' })).status, 200);
    assert.equal((await owner.call<{ ended: number }>('POST', '/api/me/signout-others', {})).body.ended, 1);
    assert.equal((await tablet.call('GET', '/api/me')).status, 401);

    // Live chat: Anna's socket hears the owner's message; unread counts; the welcome line.
    const heard: { type: string; message?: { text: string } }[] = [];
    const ws = new WebSocket(`${base.replace('http', 'ws')}/api/ws`, { headers: { cookie: anna.cookie, origin: base } });
    ws.on('message', (d: Buffer) => heard.push(JSON.parse(String(d)) as { type: string; message?: { text: string } }));
    await new Promise((r) => ws.once('open', r));
    const bad = new WebSocket(`${base.replace('http', 'ws')}/api/ws`, { headers: { cookie: anna.cookie, origin: 'http://evil.example' } });
    await new Promise<void>((r) => bad.once('error', () => r()));
    const sent = await owner.call<{ message: { id: string } }>('POST', '/api/rooms/family/messages', { text: 'Hello family!' });
    assert.equal(sent.status, 201);
    await waitFor(() => heard.find((e) => e.type === 'message' && e.message?.text === 'Hello family!'), 3000);
    const rooms = (await anna.call<{ rooms: { id: string; unread: number }[] }>('GET', '/api/rooms')).body.rooms;
    assert.equal(rooms.find((r) => r.id === 'family')!.unread, 1);
    const msgs = (await anna.call<{ messages: { text: string; celebrate?: { title: string } }[] }>('GET', '/api/rooms/family/messages')).body.messages;
    assert.match(msgs[0]!.celebrate!.title, /Anna joined/);
    ws.close();

    // Milestones: pick suggestions; reaching one is told only to its member; sharing posts it.
    const ms = (await owner.call<{ suggestions: { id: string; title: string }[] }>('GET', '/api/milestones')).body;
    assert.ok(ms.suggestions.length >= 10, 'a list of suggestions');
    await owner.call('POST', '/api/milestones', { suggestion: 'cheer-10' });
    const annaMs = await anna.call<{ milestone: { id: string; reached: boolean; progress: number } }>('POST', '/api/milestones', { suggestion: 'hello' });
    assert.equal(annaMs.body.milestone.progress, 0);
    await anna.call('POST', '/api/rooms/family/messages', { text: 'Hi everyone' });
    const mine = (await anna.call<{ mine: { id: string; reached: boolean }[] }>('GET', '/api/milestones')).body.mine;
    assert.equal(mine[0]!.reached, true, 'measured: one message reaches "Say hello in chat"');
    assert.equal((await anna.call('POST', `/api/milestones/${encodeURIComponent(mine[0]!.id)}/share`, {})).status, 200);
    const feed = (await owner.call<{ posts: { kind: string; milestone?: { title: string } }[] }>('GET', '/api/posts')).body.posts;
    assert.equal(feed[0]!.kind, 'milestone');
    assert.equal((await owner.call<{ messages: { celebrate?: { title: string } }[] }>('GET', '/api/rooms/wins/messages')).body.messages.length, 1);
    assert.equal((await anna.call('POST', '/api/milestones', { title: 'Mine', metric: 'not-a-metric', target: 3 })).status, 400, 'progress is only ever counted, never typed in');

    // Feed: a post, a cheer and a reply.
    const p = await anna.call<{ post: { id: string } }>('POST', '/api/posts', { text: 'First practice tomorrow!' });
    await owner.call('POST', `/api/posts/${p.body.post.id}/react`);
    const replied = await owner.call<{ post: { reactions: string[]; comments: unknown[] } }>('POST', `/api/posts/${p.body.post.id}/comments`, { text: 'Good luck!' });
    assert.deepEqual([replied.body.post.reactions.length, replied.body.post.comments.length], [1, 1]);
    const ownerPost = await owner.call<{ post: { id: string } }>('POST', '/api/posts', { text: 'Rules for Friday: two trades max.' });
    assert.equal((await anna.call('DELETE', `/api/posts/${ownerPost.body.post.id}`)).status, 403, 'only the author or the owner removes a post');
    assert.equal((await owner.call('DELETE', `/api/posts/${p.body.post.id}`)).status, 200, 'the owner can remove any post');

    // The owner removes a member: signed out, cannot sign back in.
    const members = (await owner.call<{ members: { id: string; name: string }[] }>('GET', '/api/members')).body.members;
    const annaId = members.find((m) => m.name === 'Anna')!.id;
    assert.equal((await owner.call('DELETE', `/api/members/${annaId}`)).status, 200);
    assert.equal((await anna.call('GET', '/api/me')).status, 401);
  } finally {
    await svc.stop();
  }
});
