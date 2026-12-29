/**
 * Signed-in links (0.18.5; kept across restarts in 0.18.9): the master signs the owner's browser in with its own
 * cookie, so the community's Tools menu can open the tools without ever holding a token.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { spawnService, tempHome, tokenFor } from './helpers.ts';

test('master sessions: sign in once, then open tools by link, also after a restart', async () => {
  const home = tempHome();
  let svc = await spawnService('master', 'test', home);
  try {
    const token = tokenFor(svc.root, 'test', 'master');
    assert.equal((await fetch(`${svc.base}/v1/session`, { method: 'POST', body: '{}' })).status, 401, 'signing in needs the master token');
    const r = await fetch(`${svc.base}/v1/session`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 200);
    const set = r.headers.get('set-cookie') ?? '';
    assert.match(set, /^tpm=[\w-]+; HttpOnly; SameSite=Strict; Path=\/; Max-Age=\d+$/);
    const cookie = set.split(';')[0]!;
    assert.ok(!readFileSync(join(svc.root, 'state', 'sessions.json'), 'utf8').includes(cookie.slice(4)), 'only the cookie’s hash is kept');
    const tokens = (base: string, h: Record<string, string>) => fetch(`${base}/v1/session/tokens`, { headers: h });
    assert.equal((await tokens(svc.base, { cookie })).status, 403, 'needs the page’s own header');
    assert.equal((await tokens(svc.base, { cookie, 'x-tp-session': '1', origin: 'http://192.168.1.20:47545' })).status, 403, 'not from another origin');
    assert.equal((await tokens(svc.base, { cookie, 'x-tp-session': '1', 'sec-fetch-site': 'cross-site' })).status, 403);
    assert.equal((await tokens(svc.base, { 'x-tp-session': '1' })).status, 401, 'no cookie, no tokens');
    assert.equal((await tokens(svc.base, { cookie: 'tpm=forged', 'x-tp-session': '1' })).status, 401);
    const ok = await tokens(svc.base, { cookie, 'x-tp-session': '1', 'sec-fetch-site': 'same-origin' });
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { t: token }, 'no order engine or stats service running here: the master’s token only');
    for (const p of ['/open?app=trader', '/signin']) {
      const page = await fetch(svc.base + p);
      assert.equal(page.status, 200);
      assert.match(page.headers.get('content-type') ?? '', /text\/html/);
      assert.doesNotMatch(await page.text(), new RegExp(token), 'the pages carry no token');
    }

    // A restart (a code change in DEV, or a new day) keeps the browser signed in.
    await svc.stop();
    svc = await spawnService('master', 'test', home);
    const again = await tokens(svc.base, { cookie, 'x-tp-session': '1' });
    assert.equal(again.status, 200);
    assert.deepEqual(await again.json(), { t: token });
  } finally {
    await svc.stop();
  }
});
