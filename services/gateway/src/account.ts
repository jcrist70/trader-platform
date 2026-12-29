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
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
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

/** keys.json: what the person's keys are called, never the keys. `paper` is 0.20.0's single key. */
interface Acct {
  id: string;
  label: string;
  keyEnd?: string;
  /** The key's first four characters, to spot the same key added twice (still not the key). */
  keyId4?: string;
  setAt?: string;
  accountEnd?: string;
  /** The owner's accounts set up on the Mac (pnpm secrets, pnpm profiles): listed, not changed here. */
  fromMac?: boolean;
}
interface KeysMark {
  paper?: { setAt: string; keyEnd: string };
  accounts?: Acct[];
  /** Which account's key is also the member's market-data key. */
  dataFrom?: string;
}
const publicAccount = (a: Acct) => ({ id: a.id, label: a.label, ...(a.keyEnd ? { keyEnd: a.keyEnd } : {}), ...(a.setAt ? { setAt: a.setAt } : {}), ...(a.accountEnd ? { accountEnd: a.accountEnd } : {}), ...(a.fromMac ? { fromMac: true } : {}) });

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
  const marks = (user: string | null): KeysMark => {
    const mk = cells.readConfig<KeysMark>(user, 'keys.json') ?? {};
    // 0.20.0's single key was also the market-data key.
    return mk.dataFrom || !mk.paper ? mk : { ...mk, dataFrom: 'paper' };
  };
  const policy = (user: string | null) => cells.readConfig<{ live: boolean }>(user, 'policy.json') ?? { live: !user };
  /** The person's paper accounts: keys.json's list (or 0.20.0's single key), and for the owner the Mac's profiles too. */
  const accounts = (user: string | null): Acct[] => {
    const mk = marks(user);
    const list: Acct[] = mk.accounts ?? (mk.paper ? [{ id: 'paper', label: 'Paper', ...mk.paper }] : []);
    if (user) return list;
    const mac = readProfiles(cells.root(null)).filter((p) => p.broker === 'alpaca' && !list.some((a) => a.id === p.id));
    return [...list, ...mac.map((p) => ({ id: p.id, label: p.id, fromMac: true, ...(p.account === 'live' ? { label: `${p.id} (live)` } : {}) }))];
  };
  const saveMarks = (user: string | null, list: Acct[], dataFrom: string | undefined) => {
    const own = list.filter((a) => !a.fromMac);
    writeFileSync(join(cells.root(user), 'config', 'keys.json'), JSON.stringify({ accounts: own, ...(dataFrom ? { dataFrom } : {}) }, null, 2) + '\n');
  };
  /** 0.20.0's view: the first account, for screens that know one key. */
  const legacy = (user: string | null) => {
    const a = accounts(user).find((x) => !x.fromMac);
    return a?.keyEnd && a.setAt ? { setAt: a.setAt, keyEnd: a.keyEnd } : null;
  };

  return async (req: IncomingMessage, res: ServerResponse, ctx: { who: Who; session: string; cell: string | null; secure?: boolean; support?: { user: string; name: string; changesUntil?: number } }): Promise<boolean> => {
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
        data: own ? (cells.usesShare(own) ? 'shared' : marks(own).dataFrom ? 'own' : 'none') : 'own',
        keys: owner ? { onMac: true, paper: legacy(null) } : { paper: legacy(own) },
        accounts: accounts(own).map(publicAccount),
        // The owner adds keys here only over https (the hosted platform); a support visit never.
        canAddKeys: !ctx.support && (!owner || ctx.secure === true),
        live: policy(own).live,
        cell: view,
        supportVisits: own ? front().auditOf(own) : [],
      });
      return true;
    }

    // ---------------------------------------------------------- Alpaca paper accounts (0.22.0)
    // Each person keeps a list of their own paper accounts: broker.<id> in their own cell's store (the gateway can
    // write, never read), a profile per account, and in keys.json only a label and the key's last four characters.
    // The owner too, over https (the hosted platform); on the Mac the owner keeps pnpm secrets.
    const keysPath = /^\/c\/account\/keys(?:\/([a-z0-9-]+))?$/.exec(path);
    if (keysPath && (m === 'PUT' || m === 'POST' || m === 'DELETE')) {
      if (ctx.support) {
        sendJson(res, 400, { error: 'request', detail: 'Only the person themselves can add or remove their keys.' });
        return true;
      }
      if (owner && !ctx.secure) {
        sendJson(res, 400, { error: 'request', detail: "Your own keys go in over https (the hosted platform), or on the Mac with pnpm secrets. This page is plain http here." });
        return true;
      }
      const user = own;
      const store = cells.store(user);
      const root = cells.root(user);
      const list = accounts(user);
      if (m === 'DELETE') {
        const ids = keysPath[1] ? [keysPath[1]] : list.filter((a) => !a.fromMac).map((a) => a.id);
        const gone = list.filter((a) => ids.includes(a.id) && !a.fromMac);
        if (keysPath[1] && !gone.length) {
          sendJson(res, 404, { error: 'not_found', detail: list.some((a) => a.id === keysPath[1]) ? 'That account was set up on the Mac (pnpm secrets); remove it there.' : 'no such account' });
          return true;
        }
        const mark = marks(user);
        let dataGone = false;
        for (const a of gone) {
          store.delete(`broker.${a.id}`);
          removeProfile(root, a.id);
          if (mark.dataFrom === a.id) dataGone = true;
        }
        if (dataGone) store.delete('data.alpaca');
        saveMarks(user, list.filter((a) => !gone.some((g) => g.id === a.id)), dataGone ? undefined : mark.dataFrom);
        log('keys_removed', { user, accounts: gone.map((a) => a.id) });
        // Their services read keys afresh on start (keys are kept 5 minutes otherwise, 0.22.5): the change counts at once.
        if (user && cells.running(user)) await cells.restart(user);
        sendJson(res, 200, { accounts: accounts(user).map(publicAccount), keys: { paper: legacy(user) } });
        return true;
      }
      const b = await body(req);
      const keyId = typeof b.keyId === 'string' ? b.keyId.trim() : '';
      const secret = typeof b.secret === 'string' ? b.secret.trim() : '';
      const label = typeof b.label === 'string' ? b.label.trim().slice(0, 40) : '';
      if (!KEY_ID.test(keyId) || !SECRET.test(secret)) {
        sendJson(res, 400, { error: 'request', detail: "That does not look like an Alpaca key: the key id is 16–40 capital letters and digits, the secret 20–100 characters. Copy both from your Alpaca paper account's API keys." });
        return true;
      }
      if (list.some((a) => a.keyEnd === keyId.slice(-4) && a.keyId4 === keyId.slice(0, 4) && (m === 'POST' || a.id !== 'paper'))) {
        sendJson(res, 409, { error: 'request', detail: 'That key is already in your list.' });
        return true;
      }
      // Paper only (paper first, live later): Alpaca's paper API accepts only paper keys.
      const paper = process.env.TP_ALPACA_PAPER_URL ?? 'https://paper-api.alpaca.markets';
      const r = await fetch(`${paper}/v2/account`, { headers: { 'APCA-API-KEY-ID': keyId, 'APCA-API-SECRET-KEY': secret }, signal: AbortSignal.timeout(10_000) }).catch(() => undefined);
      if (!r) {
        sendJson(res, 502, { error: 'alpaca', detail: 'Could not reach Alpaca to check the key. Try again in a moment.' });
        return true;
      }
      if (!r.ok) {
        log('keys_refused', { user, status: r.status });
        sendJson(res, 400, { error: 'request', detail: r.status === 401 || r.status === 403 ? "Alpaca's paper API did not accept this key. Use the key of a paper account (live keys are not taken yet: paper first)." : `Alpaca answered ${r.status}. Try again in a moment.` });
        return true;
      }
      const acctNo = await r.json().then((j: { account_number?: unknown }) => (typeof j.account_number === 'string' ? j.account_number : undefined), () => undefined);
      // PUT: the first account (the one key of 0.20.0); POST: one more.
      const id = m === 'PUT' && !owner ? 'paper' : nextId(root, list);
      const k = JSON.stringify({ keyId, secret });
      store.set(`broker.${id}`, k);
      addProfile(root, id);
      const mark = marks(user);
      // A member's market data comes through their first key (or the owner's share); the owner's data key is never touched.
      let dataFrom = mark.dataFrom;
      if (user && (!dataFrom || dataFrom === id)) {
        store.set('data.alpaca', k);
        dataFrom = id;
      }
      const entry: Acct = { id, label: label || (acctNo ? `Paper ${acctNo.slice(-4)}` : id === 'paper' ? 'Paper' : `Paper ${id.split('-')[1] ?? ''}`.trim()), keyEnd: keyId.slice(-4), keyId4: keyId.slice(0, 4), setAt: new Date().toISOString(), ...(acctNo ? { accountEnd: acctNo.slice(-4) } : {}) };
      saveMarks(user, [...list.filter((a) => a.id !== id && !a.fromMac), entry], dataFrom);
      log('keys_set', { user, account: id });
      if (user && cells.running(user)) await cells.restart(user);
      sendJson(res, 200, { account: publicAccount(entry), accounts: accounts(user).map(publicAccount), keys: { paper: legacy(user) } });
      return true;
    }

    // ---------------------------------------------------------- the owner's
    if (!owner) return false;

    if (m === 'GET' && path === '/c/cells') {
      const n = await names(req);
      const list = await cells.list();
      sendJson(res, 200, {
        cells: list.map((c) => ({ ...c, name: c.user ? (n.get(c.user) ?? c.user) : ctx.who.name, keys: c.user ? accounts(c.user).length > 0 : true, live: policy(c.user).live, share: c.user ? cells.readConfig<{ on: boolean }>(c.user, 'share.json')?.on === true : false, data: c.user ? (cells.usesShare(c.user) ? 'shared' : marks(c.user).dataFrom ? 'own' : 'none') : 'own' })),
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
      sendJson(res, 200, { share: on, data: cells.usesShare(user) ? 'shared' : marks(user).dataFrom ? 'own' : 'none' });
      return true;
    }
    // Paper or live, per person (0.23.0): the order engine refuses live accounts unless this says live. Live keys
    // are not taken yet (paper first): the switch is the owner's decision, kept for when they are.
    const pol = /^\/c\/cells\/([^/]+)\/policy$/.exec(path);
    if (m === 'PUT' && pol) {
      const user = pol[1]!;
      if (!(await names(req)).has(user) || user === ctx.who.id) {
        sendJson(res, 404, { error: 'not_found', detail: 'no such member' });
        return true;
      }
      const live = (await body(req)).live === true;
      cells.ensureFolder(user);
      writeFileSync(join(cells.root(user), 'config', 'policy.json'), JSON.stringify({ live }, null, 2) + '\n');
      log('policy_set', { user, live });
      if (cells.running(user)) await cells.restart(user);
      sendJson(res, 200, { live });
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
      log(act[2] === 'stop' ? 'cell_stop' : 'cell_restart', { user });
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

/** The broker profiles in a root's config/profiles.json. */
function readProfiles(root: string): { id: string; broker?: string; account?: string; credentialRef?: string }[] {
  const file = join(root, 'config', 'profiles.json');
  try {
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { id: string }[]) : [];
  } catch {
    return [];
  }
}

/** An Alpaca paper profile for a stored key (the simulator is built in). */
function addProfile(root: string, id: string): void {
  const list = readProfiles(root).filter((p) => p.id !== id);
  const entry = { id, broker: 'alpaca', account: 'paper', credentialRef: `broker.${id}` };
  // The first account stays first: the screens open on it.
  if (id === 'paper') list.unshift(entry);
  else list.push(entry);
  writeFileSync(join(root, 'config', 'profiles.json'), JSON.stringify(list, null, 2) + '\n');
}

function removeProfile(root: string, id: string): void {
  writeFileSync(join(root, 'config', 'profiles.json'), JSON.stringify(readProfiles(root).filter((p) => p.id !== id), null, 2) + '\n');
}

/** The next free account id: paper, then paper-2, paper-3, … (never one the Mac's profiles already use). */
function nextId(root: string, list: { id: string }[]): string {
  const used = new Set([...readProfiles(root).map((p) => p.id), ...list.map((a) => a.id)]);
  if (!used.has('paper')) return 'paper';
  for (let n = 2; ; n++) if (!used.has(`paper-${n}`)) return `paper-${n}`;
}
