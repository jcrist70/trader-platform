/**
 * The gateway's own API on the home network (0.20.0, ADR-0027), under /c/:
 *
 * - GET /c/me: who is signed in, and whose cell this session reaches (the tools' pages ask, to run behind the gateway).
 * - GET /c/account: the person's own account: Alpaca keys stored or not (never the keys), paper or live, their
 *   cell, and the owner's support visits.
 * - PUT /c/account/keys: a person's own Alpaca **paper** key, from their own device. Checked once against Alpaca's
 *   paper API, so a live key is refused at the door, then written into their own cell, which the gateway can
 *   never read back. DELETE removes it.
 * - Owner: GET /c/cells, POST /c/cells/<id>/(restart|stop), POST /c/support {user}, POST /c/support/allow,
 *   DELETE /c/support.
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { cellUsers } from '@tp/instance';
import type { Cells } from './cells.ts';
import { sendJson, type Front, type Who } from './front.ts';

const KEY_ID = /^[A-Z0-9]{16,40}$/;
const SECRET = /^[A-Za-z0-9/+=]{20,100}$/;

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  let raw = '';
  for await (const c of req) {
    raw += c;
    if (raw.length > 10_000) throw new Error('too large');
  }
  try {
    const v = JSON.parse(raw || '{}') as unknown;
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

interface KeysMark {
  paper?: { setAt: string; keyEnd: string };
}

/**
 * Share the owner's market data with a member, or stop (0.20.2, ADR-0027 §3a). A new token each time: its hash
 * goes into the owner's shares.json (the owner's master checks it), the token into the member's own cell as
 * `data.share`. Off: the hash goes, so the owner's master refuses that member at once.
 */
export function setShare(cells: Cells, user: string, on: boolean): void {
  const file = join(cells.root(null), 'config', 'shares.json');
  let list: { user: string; hash: string; since: string }[] = [];
  try {
    list = JSON.parse(readFileSync(file, 'utf8')) as typeof list;
  } catch {
    list = [];
  }
  list = list.filter((x) => x.user !== user);
  const store = cells.store(user);
  if (on) {
    const token = randomBytes(32).toString('base64url');
    list.push({ user, hash: createHash('sha256').update(token).digest('hex'), since: new Date().toISOString() });
    store.set('data.share', JSON.stringify({ keyId: 'share', secret: token }));
  } else store.delete('data.share');
  writeFileSync(file, JSON.stringify(list, null, 2) + '\n');
  writeFileSync(join(cells.root(user), 'config', 'share.json'), JSON.stringify({ on, since: new Date().toISOString() }, null, 2) + '\n');
}

export function accountApi(cells: Cells, front: () => Front, names: (req: IncomingMessage) => Promise<Map<string, string>>, log: (e: string, f?: Record<string, unknown>) => void) {
  const marks = (user: string | null): KeysMark => cells.readConfig<KeysMark>(user, 'keys.json') ?? {};
  const policy = (user: string | null) => cells.readConfig<{ live: boolean }>(user, 'policy.json') ?? { live: !user };

  return async (req: IncomingMessage, res: ServerResponse, ctx: { who: Who; session: string; cell: string | null; support?: { user: string; name: string; changesUntil?: number } }): Promise<boolean> => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    const m = req.method;
    const owner = ctx.who.role === 'owner';
    const own: string | null = owner ? null : ctx.who.id;

    if (m === 'GET' && path === '/c/me') {
      sendJson(res, 200, { member: ctx.who, cell: ctx.cell, ...(ctx.support ? { support: { user: ctx.support.user, name: ctx.support.name, changes: !!ctx.support.changesUntil && ctx.support.changesUntil > Date.now() } } : {}) });
      return true;
    }

    if (m === 'GET' && path === '/c/account') {
      const view = await cells.view(own);
      sendJson(res, 200, {
        owner,
        data: own ? (cells.usesShare(own) ? 'shared' : marks(own).paper ? 'own' : 'none') : 'own',
        keys: owner ? { onMac: true } : { paper: marks(own).paper ?? null },
        live: policy(own).live,
        cell: view,
        supportVisits: own ? front().auditOf(own) : [],
      });
      return true;
    }

    if (path === '/c/account/keys' && (m === 'PUT' || m === 'DELETE')) {
      if (owner || ctx.support) {
        sendJson(res, 400, { error: 'request', detail: owner ? "Your own keys stay on the Mac: pnpm secrets (they may be live). This is for each person's own paper account." : 'Only the person themselves can add or remove their keys.' });
        return true;
      }
      const user = ctx.who.id;
      const store = cells.store(user);
      const root = cells.root(user);
      if (m === 'DELETE') {
        store.delete('broker.paper');
        store.delete('data.alpaca');
        rmSync(join(root, 'config', 'keys.json'), { force: true });
        writeProfiles(root, false);
        log('keys_removed', { user });
        if (cells.running(user)) await cells.restart(user);
        sendJson(res, 200, { keys: { paper: null } });
        return true;
      }
      const b = await body(req);
      const keyId = typeof b.keyId === 'string' ? b.keyId.trim() : '';
      const secret = typeof b.secret === 'string' ? b.secret.trim() : '';
      if (!KEY_ID.test(keyId) || !SECRET.test(secret)) {
        sendJson(res, 400, { error: 'request', detail: "That does not look like an Alpaca key: the key id is 16–40 capital letters and digits, the secret 20–100 characters. Copy both from your Alpaca paper account's API keys." });
        return true;
      }
      // Paper only (paper first, live later): Alpaca's paper API accepts only paper keys.
      const paper = process.env.TP_ALPACA_PAPER_URL ?? 'https://paper-api.alpaca.markets';
      const r = await fetch(`${paper}/v2/account`, { headers: { 'APCA-API-KEY-ID': keyId, 'APCA-API-SECRET-KEY': secret }, signal: AbortSignal.timeout(10_000) }).catch(() => undefined);
      if (!r) {
        sendJson(res, 502, { error: 'alpaca', detail: 'Could not reach Alpaca to check the key. Check the Mac is online and try again.' });
        return true;
      }
      if (!r.ok) {
        log('keys_refused', { user, status: r.status });
        sendJson(res, 400, { error: 'request', detail: r.status === 401 || r.status === 403 ? "Alpaca's paper API did not accept this key. Use the key of a paper account (live keys are not taken yet: paper first)." : `Alpaca answered ${r.status}. Try again in a moment.` });
        return true;
      }
      const k = JSON.stringify({ keyId, secret });
      store.set('broker.paper', k);
      store.set('data.alpaca', k);
      writeFileSync(join(root, 'config', 'keys.json'), JSON.stringify({ paper: { setAt: new Date().toISOString(), keyEnd: keyId.slice(-4) } }, null, 2) + '\n');
      writeProfiles(root, true);
      log('keys_set', { user });
      await cells.restart(user);
      sendJson(res, 200, { keys: { paper: marks(user).paper } });
      return true;
    }

    // ---------------------------------------------------------- the owner's
    if (!owner) return false;

    if (m === 'GET' && path === '/c/cells') {
      const n = await names(req);
      const list = await cells.list();
      sendJson(res, 200, {
        cells: list.map((c) => ({ ...c, name: c.user ? (n.get(c.user) ?? c.user) : ctx.who.name, keys: c.user ? !!marks(c.user).paper : true, live: policy(c.user).live, share: c.user ? cells.readConfig<{ on: boolean }>(c.user, 'share.json')?.on === true : false, data: c.user ? (cells.usesShare(c.user) ? 'shared' : marks(c.user).paper ? 'own' : 'none') : 'own' })),
        // Members without a cell yet (they have not opened a tool).
        members: [...n.entries()].filter(([id]) => id !== ctx.who.id && !cellUsers(cells.root(null)).includes(id)).map(([id, name]) => ({ user: id, name })),
      });
      return true;
    }
    const sh = /^\/c\/cells\/([^/]+)\/share$/.exec(path);
    if (m === 'POST' && sh) {
      const user = sh[1]!;
      if (!(await names(req)).has(user) || user === ctx.who.id) {
        sendJson(res, 404, { error: 'not_found', detail: 'no such member' });
        return true;
      }
      const on = (await body(req)).on === true;
      cells.ensureFolder(user);
      setShare(cells, user, on);
      log(on ? 'share_on' : 'share_off', { user });
      if (cells.running(user)) await cells.restart(user);
      sendJson(res, 200, { share: on, data: cells.usesShare(user) ? 'shared' : marks(user).paper ? 'own' : 'none' });
      return true;
    }
    const act = /^\/c\/cells\/([^/]+)\/(restart|stop)$/.exec(path);
    if (m === 'POST' && act) {
      const user = act[1]!;
      if (!(await names(req)).has(user) || user === ctx.who.id) {
        sendJson(res, 404, { error: 'not_found', detail: 'no such member' });
        return true;
      }
      if (act[2] === 'stop') cells.stop(user);
      else await cells.restart(user);
      sendJson(res, 200, { cell: await cells.view(user) });
      return true;
    }
    if (path === '/c/support') {
      if (m === 'DELETE') {
        if (ctx.support) front().audit(ctx.support.user, { by: ctx.who.name, event: 'support_end' });
        front().setSupport(ctx.session, undefined);
        sendJson(res, 200, { support: null });
        return true;
      }
      if (m === 'POST') {
        const b = await body(req);
        const user = typeof b.user === 'string' ? b.user : '';
        const n = await names(req);
        if (!n.has(user) || user === ctx.who.id) {
          sendJson(res, 404, { error: 'not_found', detail: 'no such member' });
          return true;
        }
        front().setSupport(ctx.session, { user, name: n.get(user)! });
        front().audit(user, { by: ctx.who.name, event: 'support_start' });
        log('support_start', { user });
        sendJson(res, 200, { support: { user, name: n.get(user) } });
        return true;
      }
    }
    if (m === 'POST' && path === '/c/support/allow' && ctx.support) {
      front().setSupport(ctx.session, { ...ctx.support, changesUntil: Date.now() + 5 * 60_000 });
      front().audit(ctx.support.user, { by: ctx.who.name, event: 'changes_allowed', minutes: 5 });
      sendJson(res, 200, { changesUntil: new Date(Date.now() + 5 * 60_000).toISOString() });
      return true;
    }
    return false;
  };
}

/** The cell's broker profiles: its own Alpaca paper account when keys are stored (the simulator is built in). */
function writeProfiles(root: string, paper: boolean): void {
  const file = join(root, 'config', 'profiles.json');
  let list: { id: string }[] = [];
  try {
    if (existsSync(file)) list = JSON.parse(readFileSync(file, 'utf8')) as { id: string }[];
  } catch {
    list = [];
  }
  list = list.filter((p) => p.id !== 'paper');
  if (paper) list.unshift({ id: 'paper', broker: 'alpaca', account: 'paper', credentialRef: 'broker.paper' } as { id: string });
  writeFileSync(file, JSON.stringify(list, null, 2) + '\n');
}
