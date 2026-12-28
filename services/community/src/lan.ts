/**
 * The community's home-network side (0.18.0, ADR-0026): the one listener in the platform that answers on the
 * local network. It serves the community app and its API to signed-in members, with live updates over a
 * WebSocket. It never reaches the order engine, the broker, the market-data keys or the master: a member's
 * device can only see what the community holds.
 *
 * Guards: session cookie (HttpOnly, SameSite=Strict); every state-changing request carries the x-tpc header
 * and, when the browser sends one, an Origin equal to this host (so another site cannot post on a member's
 * behalf); the WebSocket checks the Origin the same way; a strict Content-Security-Policy; no CORS at all.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { bonjourName, homeIPv4s } from '@tp/instance';
import { randomUUID } from 'node:crypto';
import { WebSocketServer, type WebSocket } from 'ws';
import { checkPasscode, clearCookie, cookieOf, hashPasscode, newCode, newToken, sessionCookie, sha256, Throttle, validName, validPasscode, SESSION_DAYS } from './auth.ts';
import { checkReached, METRICS, SUGGESTIONS, view } from './milestones.ts';
import type { Member, Message, Milestone, Post, State, Store, TradeCard } from './store.ts';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface Req {
  req: IncomingMessage;
  url: URL;
  params: string[];
  body: Record<string, unknown>;
  me?: Member;
}
export interface Answer {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
}
export interface ApiRoute {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path: RegExp;
  who: 'public' | 'member' | 'owner';
  handler: (r: Req) => Answer | Promise<Answer>;
}

export interface App {
  html: () => string;
  asset: (name: string) => Promise<{ body: string; type: string } | undefined>;
}

const COLORS = ['#2d5487', '#4a2a5f', '#1d4a3c', '#5f3a1d', '#5b1d3a', '#3a4a1d', '#1d3f5f', '#5f1d1d'];
const now = () => new Date().toISOString();
const str = (v: unknown, max: number, what: string): string => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) throw new ApiError(400, `${what} is empty`);
  if (s.length > max) throw new ApiError(400, `${what} is over ${max} characters`);
  return s;
};

/**
 * The addresses family devices can open, best first (0.19.4). A Mac has addresses no phone can reach: the bridge
 * a virtual machine makes (bridge100, 192.168.64.1 for the Claude app's workspace, Docker, UTM), VPN tunnels
 * (utun), AirDrop's (awdl, llw) and self-assigned 169.254 ones. Those are left out; the Wi-Fi or Ethernet address
 * (en0, en1…) on a home range is kept, after the Mac's Bonjour name (name.local, 0.19.5), which stays the same when
 * the router gives the Mac a new number. The addresses are read fresh each time they are shown. TP_COMMUNITY_ADDRESS, if set, comes first of all.
 */
export { bonjourName };

/**
 * The addresses family devices open, best first. Always http: with TLS on (0.20.1) the gateway answers a plain
 * request with the page that installs the home certificate, then forwards to https by itself, so an invitation
 * works on a device that has never seen the platform.
 */
export function lanAddresses(port: number, scheme: 'http' | 'https' = 'http'): string[] {
  // The hosted platform (0.21.1): one address, from anywhere (TP_PUBLIC_URL, e.g. https://trader.coindrivendev.com).
  const hosted = process.env.TP_PUBLIC_URL?.trim().replace(/\/$/, '');
  if (hosted) return [hosted];
  const out = homeIPv4s().map((ip) => `${scheme}://${ip}:${port}`);
  // The Bonjour name first: it stays the same when the router hands the Mac a new number.
  const name = bonjourName();
  if (out.length && name) out.unshift(`${scheme}://${name}.local:${port}`);
  const fixed = process.env.TP_COMMUNITY_ADDRESS?.trim().replace(/\/$/, '');
  if (fixed) out.unshift(/:\d+$/.test(fixed) ? fixed : `${fixed}:${port}`);
  return [...new Set(out)];
}

export const publicMember = (m: Member) => ({ id: m.id, name: m.name, role: m.role, color: m.color, createdAt: m.createdAt });

export class Lan {
  readonly server: Server;
  private wss = new WebSocketServer({ noServer: true });
  private sockets = new Map<WebSocket, string>();
  private throttle = new Throttle();
  private routes: ApiRoute[];
  port = 0;
  /** Origins allowed to frame /embed/ pages (0.19.0): the master's own, on this Mac. */
  framers: () => string[] = () => [];
  /** The port family devices use (0.20.0): the gateway's, which fronts this listener; this one's own without it. */
  publicPort: () => number = () => this.port;
  /** Set by the practice engine (0.18.1): turns {sessionId, n} into a card from the member's own trade. */
  cardFor: (memberId: string, ref: unknown) => TradeCard | undefined = () => {
    throw new ApiError(400, 'no practice trades to share yet');
  };

  constructor(
    private readonly store: Store,
    private readonly app: App,
    private readonly log: (event: string, fields?: Record<string, unknown>) => void,
    extra: (lan: Lan) => ApiRoute[] = () => [],
  ) {
    this.routes = [...this.coreRoutes(), ...extra(this)];
    this.server = createServer((req, res) => void this.handle(req, res));
    this.server.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url ?? '/', 'http://x');
      const me = this.memberOf(req);
      const origin = req.headers.origin;
      if (url.pathname !== '/api/ws' || !me || (origin && origin !== `http://${req.headers.host}` && origin !== `https://${req.headers.host}`)) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => {
        this.sockets.set(ws, me.id);
        ws.on('close', () => {
          this.sockets.delete(ws);
          this.presence();
        });
        ws.on('error', () => ws.close());
        this.presence();
      });
    });
  }

  get s(): State {
    return this.store.state;
  }

  listen(port: number, host: string): Promise<number> {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(port, host, () => {
        this.port = (this.server.address() as { port: number }).port;
        resolve(this.port);
      });
    });
  }

  close(): Promise<void> {
    for (const ws of this.sockets.keys()) ws.terminate();
    return new Promise((r) => this.server.close(() => r()));
  }

  // ------------------------------------------------------------ push

  online(): string[] {
    return [...new Set(this.sockets.values())];
  }

  push(event: Record<string, unknown>, only?: (memberId: string) => boolean): void {
    const data = JSON.stringify(event);
    for (const [ws, id] of this.sockets) if (!only || only(id)) ws.send(data);
  }

  private presence(): void {
    this.push({ type: 'presence', online: this.online() });
  }

  /** After anything that can move a milestone: tell each member whose milestone was just reached. */
  milestonesMoved(): void {
    for (const ms of checkReached(this.s)) {
      this.push({ type: 'milestone-reached', milestone: view(this.s, ms) }, (id) => id === ms.memberId);
      this.log('milestone_reached', { member: ms.memberId, milestone: ms.id });
    }
    this.store.changed();
  }

  // ------------------------------------------------------------ http

  /** Someone was removed (0.22.1): the coach drops their keys. */
  onLeave?: (m: Member) => void;

  memberOf(req: IncomingMessage): Member | undefined {
    const token = cookieOf(req);
    if (!token) return undefined;
    const hash = sha256(token);
    const sess = this.s.sessions.find((x) => x.hash === hash);
    if (!sess || Date.parse(sess.createdAt) + SESSION_DAYS * 86400_000 < Date.now()) return undefined;
    sess.lastSeen = now();
    return this.s.members.find((m) => m.id === sess.memberId);
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://x');
    const send = (status: number, body: string | Buffer, type: string, headers: Record<string, string> = {}) => {
      const all: Record<string, string> = {
        'content-type': type,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'x-frame-options': 'DENY',
        'referrer-policy': 'no-referrer',
        'content-security-policy': "default-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
        ...headers,
      };
      // An empty value drops the header (the /embed/ pages drop x-frame-options and use frame-ancestors).
      for (const k of Object.keys(all)) if (all[k] === '') delete all[k];
      res.writeHead(status, all);
      res.end(body);
    };
    try {
      if (!url.pathname.startsWith('/api/')) {
        if (req.method !== 'GET') return send(405, 'method not allowed', 'text/plain');
        const asset = /^\/(app\.js|app\.css)$/.exec(url.pathname);
        if (asset) {
          const a = await this.app.asset(asset[1]!);
          return a ? send(200, a.body, a.type) : send(404, 'not found', 'text/plain');
        }
        if (url.pathname === '/favicon.ico') return send(204, '', 'text/plain');
        // The coach may be shown inside the Tutor (0.19.0): only /embed/ pages, and only framed by the master's
        // own pages on this Mac.
        if (url.pathname.startsWith('/embed/')) {
          const framers = this.framers();
          return send(200, this.app.html(), 'text/html; charset=utf-8', {
            'x-frame-options': '',
            'content-security-policy': `default-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; frame-ancestors 'self'${framers.length ? ' ' + framers.join(' ') : ''}; base-uri 'none'; form-action 'self'`,
          });
        }
        return send(200, this.app.html(), 'text/html; charset=utf-8');
      }
      const method = (req.method ?? 'GET') as ApiRoute['method'];
      if (method !== 'GET') {
        if (req.headers['x-tpc'] !== '1') throw new ApiError(403, 'missing x-tpc header');
        const origin = req.headers.origin;
        if (origin && origin !== `http://${req.headers.host}` && origin !== `https://${req.headers.host}`) throw new ApiError(403, 'cross-site request refused');
      }
      let params: string[] = [];
      const route = this.routes.find((r) => {
        if (r.method !== method) return false;
        const m = r.path.exec(url.pathname);
        if (m) params = m.slice(1).map((x) => decodeURIComponent(x));
        return !!m;
      });
      if (!route) throw new ApiError(404, 'not found');
      const me = this.memberOf(req);
      if (route.who !== 'public' && !me) throw new ApiError(401, 'sign in first');
      if (route.who === 'owner' && me?.role !== 'owner') throw new ApiError(403, 'only the owner can do that');
      const body = method === 'GET' ? {} : await readBody(req);
      const a = await route.handler({ req, url, params, body, ...(me ? { me } : {}) });
      send(a.status ?? 200, JSON.stringify(a.body ?? { ok: true }), 'application/json', a.headers);
    } catch (err) {
      const status = err instanceof ApiError ? err.status : ((err as { status?: number }).status ?? 500);
      if (status === 500) this.log('lan_error', { path: url.pathname, error: (err as Error).message });
      send(status, JSON.stringify({ error: status === 500 ? 'Something went wrong on the server.' : (err as Error).message }), 'application/json');
    }
  }

  // ------------------------------------------------------------ routes

  private signIn(member: Member): Answer {
    const token = newToken();
    this.s.sessions.push({ hash: sha256(token), memberId: member.id, createdAt: now(), lastSeen: now() });
    this.store.changed();
    return { body: { member: publicMember(member) }, headers: { 'set-cookie': sessionCookie(token) } };
  }

  private addMember(name: string, passcode: string, role: Member['role']): Member {
    if (this.s.members.some((m) => m.name.toLowerCase() === name.toLowerCase())) throw new ApiError(409, `${name} is taken: pick another name`);
    const { salt, hash } = hashPasscode(passcode);
    const m: Member = { id: randomUUID(), name, role, color: COLORS[this.s.members.length % COLORS.length]!, passHash: hash, salt, createdAt: now(), ai: { own: true, community: true, trendstat: true, news: false } };
    this.s.members.push(m);
    this.push({ type: 'members' });
    return m;
  }

  startHere(me: Member): { id: string; title: string; why: string; go: string; done: boolean; soon?: boolean }[] {
    const has = (metric: string, n = 1) => (METRICS[metric]?.count(this.s, me.id) ?? 0) >= n;
    const steps = [
      { id: 'hello', title: 'Say hello in #family', why: 'Chat is where everyone meets. One line is enough.', go: 'chat', done: has('messages-sent') },
      { id: 'milestone', title: 'Pick your first milestone', why: 'Choose a goal from the suggestions; the platform tracks it for you.', go: 'milestones', done: this.s.milestones.some((m) => m.memberId === me.id) },
      { id: 'practice', title: 'Join a practice session', why: 'Play a made-up or recorded day, when you have time, with nothing at stake.', go: 'practice', done: has('sessions-finished') || ((this.s.practice as { entries?: { memberId: string }[] } | undefined)?.entries ?? []).some((e) => e.memberId === me.id) },
      { id: 'coach', title: 'Ask the coach something', why: 'How did my session go? What should I work on?', go: 'coach', done: ((this.s.coach as { asked?: string[] } | undefined)?.asked ?? []).includes(me.id) },
      { id: 'share', title: 'Share a lesson or a win', why: 'Post on the feed so others can learn from it and cheer.', go: 'feed', done: has('posts-shared') },
    ];
    if (me.role === 'owner') steps.unshift({ id: 'invite', title: 'Invite your family', why: 'Create an invitation for each person; they join from their own device.', go: 'family', done: this.s.invites.length > 0 || this.s.members.length > 1 });
    return steps;
  }

  private coreRoutes(): ApiRoute[] {
    const s = () => this.s;
    const roomOf = (id: string) => {
      const r = s().rooms.find((x) => x.id === id);
      if (!r) throw new ApiError(404, 'no such room');
      return r;
    };
    const postOf = (id: string) => {
      const p = s().posts.find((x) => x.id === id);
      if (!p) throw new ApiError(404, 'no such post');
      return p;
    };
    // A card is built by the server from one of the member's own practice trades; the client names it only.
    const card = (me: Member, v: unknown): TradeCard | undefined => (v && typeof v === 'object' ? this.cardFor(me.id, v) : undefined);
    const unread = (me: Member) => {
      const reads = s().reads[me.id] ?? {};
      const out: Record<string, number> = {};
      for (const r of s().rooms) out[r.id] = s().messages.filter((m) => m.roomId === r.id && m.memberId !== me.id && m.ts > (reads[r.id] ?? '')).length;
      return out;
    };
    const postView = (p: Post) => ({ ...p });
    return [
      {
        method: 'GET',
        path: /^\/api\/hello$/,
        who: 'public',
        handler: ({ req }) => {
          const me = this.memberOf(req);
          return { body: { signedIn: !!me, setupNeeded: !s().members.some((m) => m.role === 'owner'), ...(me ? { member: publicMember(me) } : {}) } };
        },
      },
      {
        method: 'POST',
        path: /^\/api\/setup$/,
        who: 'public',
        handler: ({ body }) => {
          const setup = s().setup;
          const code = typeof body.code === 'string' ? body.code.trim().toUpperCase() : '';
          if (!setup || Date.parse(setup.expiresAt) < Date.now() || sha256(code) !== setup.hash) throw new ApiError(403, 'That setup code is not valid. Run pnpm community on the Mac for a new one.');
          const name = validName(body.name);
          const passcode = validPasscode(body.passcode);
          let owner = s().members.find((m) => m.role === 'owner');
          if (owner) {
            if (owner.name.toLowerCase() !== name.toLowerCase()) throw new ApiError(400, `The owner is ${owner.name}: use that name to set a new passcode.`);
            Object.assign(owner, (({ salt, hash }) => ({ salt, passHash: hash }))(hashPasscode(passcode)));
            s().sessions = s().sessions.filter((x) => x.memberId !== owner!.id);
          } else owner = this.addMember(name, passcode, 'owner');
          delete s().setup;
          this.log('owner_setup', { member: owner.id });
          return this.signIn(owner);
        },
      },
      {
        method: 'GET',
        path: /^\/api\/invite$/,
        who: 'public',
        handler: ({ url }) => {
          const code = (url.searchParams.get('code') ?? '').trim().toUpperCase();
          const inv = s().invites.find((i) => i.code === code && !i.usedBy && Date.parse(i.expiresAt) > Date.now());
          return { body: { valid: !!inv, ...(inv?.forName ? { forName: inv.forName } : {}), ...(inv?.resetFor ? { reset: true } : {}) } };
        },
      },
      {
        method: 'POST',
        path: /^\/api\/join$/,
        who: 'public',
        handler: ({ body }) => {
          const code = typeof body.code === 'string' ? body.code.trim().toUpperCase() : '';
          const inv = s().invites.find((i) => i.code === code && !i.usedBy && Date.parse(i.expiresAt) > Date.now());
          if (!inv) throw new ApiError(403, 'That invitation is not valid any more. Ask for a new one.');
          // A new passcode for someone already in (0.21.1): the owner's one-time link; their name stays, their other
          // sign-ins end.
          if (inv.resetFor) {
            const who = s().members.find((x) => x.id === inv.resetFor);
            if (!who) throw new ApiError(403, 'That link is not valid any more. Ask for a new one.');
            Object.assign(who, (({ salt, hash }) => ({ salt, passHash: hash }))(hashPasscode(validPasscode(body.passcode))));
            s().sessions = s().sessions.filter((x) => x.memberId !== who.id);
            inv.usedBy = who.id;
            this.log('passcode_reset', { member: who.id });
            return this.signIn(who);
          }
          const m = this.addMember(validName(body.name), validPasscode(body.passcode), 'member');
          inv.usedBy = m.id;
          this.log('member_joined', { member: m.id });
          const welcome: Message = { id: randomUUID(), roomId: 'family', memberId: m.id, ts: now(), text: '', celebrate: { milestoneId: '', title: `${m.name} joined the community. Say hello!` }, reactions: [] };
          s().messages.push(welcome);
          this.push({ type: 'message', message: welcome });
          return this.signIn(m);
        },
      },
      {
        method: 'POST',
        path: /^\/api\/signin$/,
        who: 'public',
        handler: ({ body }) => {
          const name = validName(body.name);
          const key = name.toLowerCase();
          const wait = this.throttle.check(key);
          if (wait) throw new ApiError(429, `Too many tries. Wait ${wait} seconds.`);
          const m = s().members.find((x) => x.name.toLowerCase() === key);
          if (!m || typeof body.passcode !== 'string' || !checkPasscode(body.passcode, m.salt, m.passHash)) {
            this.throttle.fail(key);
            throw new ApiError(401, 'That name and passcode do not match.');
          }
          this.throttle.ok(key);
          return this.signIn(m);
        },
      },
      {
        method: 'POST',
        path: /^\/api\/signout$/,
        who: 'public',
        handler: ({ req }) => {
          const token = cookieOf(req);
          if (token) s().sessions = s().sessions.filter((x) => x.hash !== sha256(token));
          this.store.changed();
          return { headers: { 'set-cookie': clearCookie() } };
        },
      },
      {
        method: 'GET',
        path: /^\/api\/me$/,
        who: 'member',
        handler: ({ me }) => ({ body: { member: publicMember(me!), ai: me!.ai, startHere: this.startHere(me!), unread: unread(me!) } }),
      },
      {
        method: 'PUT',
        path: /^\/api\/me\/ai$/,
        who: 'member',
        handler: ({ me, body }) => {
          for (const k of ['own', 'community', 'trendstat', 'news'] as const) if (typeof body[k] === 'boolean') me!.ai[k] = body[k] as boolean;
          this.store.changed();
          return { body: { ai: me!.ai } };
        },
      },
      {
        // My account (0.22.0): the person's own sign-ins, without their tokens.
        method: 'GET',
        path: /^\/api\/me\/sessions$/,
        who: 'member',
        handler: ({ me, req }) => {
          const mine = sha256(cookieOf(req) ?? '');
          return { body: { sessions: s().sessions.filter((x) => x.memberId === me!.id).map((x) => ({ current: x.hash === mine, createdAt: x.createdAt, lastSeen: x.lastSeen })) } };
        },
      },
      {
        method: 'POST',
        path: /^\/api\/me\/signout-others$/,
        who: 'member',
        handler: ({ me, req }) => {
          const mine = sha256(cookieOf(req) ?? '');
          const before = s().sessions.length;
          s().sessions = s().sessions.filter((x) => x.memberId !== me!.id || x.hash === mine);
          this.store.changed();
          this.log('signout_others', { member: me!.id, ended: before - s().sessions.length });
          return { body: { ended: before - s().sessions.length } };
        },
      },
      {
        // A new passcode, knowing the current one; the person's other sign-ins end, this one stays.
        method: 'PUT',
        path: /^\/api\/me\/passcode$/,
        who: 'member',
        handler: ({ me, req, body }) => {
          const key = me!.name.toLowerCase();
          const wait = this.throttle.check(key);
          if (wait) throw new ApiError(429, `Too many tries. Wait ${wait} seconds.`);
          if (typeof body.current !== 'string' || !checkPasscode(body.current, me!.salt, me!.passHash)) {
            this.throttle.fail(key);
            throw new ApiError(403, 'Your current passcode is not right.');
          }
          this.throttle.ok(key);
          Object.assign(me!, (({ salt, hash }) => ({ salt, passHash: hash }))(hashPasscode(validPasscode(body.next))));
          const mine = sha256(cookieOf(req) ?? '');
          s().sessions = s().sessions.filter((x) => x.memberId !== me!.id || x.hash === mine);
          this.store.changed();
          this.log('passcode_changed', { member: me!.id });
          return { body: { ok: true } };
        },
      },
      {
        method: 'GET',
        path: /^\/api\/members$/,
        who: 'member',
        handler: () => ({ body: { members: s().members.map(publicMember), online: this.online() } }),
      },
      {
        // The owner gives someone a new passcode (0.21.1): a one-time link, valid a day; it replaces any earlier one.
        method: 'POST',
        path: /^\/api\/members\/([^/]+)\/reset$/,
        who: 'owner',
        handler: ({ params, me }) => {
          const m = s().members.find((x) => x.id === params[0]);
          if (!m) throw new ApiError(404, 'no such member');
          if (m.role === 'owner') throw new ApiError(400, 'The owner sets a new passcode with: pnpm core1 community reset --mode prod --print (or pnpm community reset on the Mac).');
          s().invites = s().invites.filter((i) => i.resetFor !== m.id);
          const inv = { code: newCode(), forName: m.name, resetFor: m.id, createdBy: me!.id, createdAt: now(), expiresAt: new Date(Date.now() + 86400_000).toISOString() };
          s().invites.push(inv);
          this.store.changed();
          this.log('passcode_reset_link', { member: m.id });
          return { status: 201, body: { invite: inv, links: lanAddresses(this.publicPort()).map((a) => `${a}/join?code=${inv.code}`) } };
        },
      },
      {
        method: 'DELETE',
        path: /^\/api\/members\/([^/]+)$/,
        who: 'owner',
        handler: ({ params, me }) => {
          if (params[0] === me!.id) throw new ApiError(400, 'The owner cannot remove themselves.');
          const leaving = s().members.find((m) => m.id === params[0]);
          if (leaving) this.onLeave?.(leaving);
          const before = s().members.length;
          s().members = s().members.filter((m) => m.id !== params[0]);
          if (s().members.length === before) throw new ApiError(404, 'no such member');
          s().sessions = s().sessions.filter((x) => x.memberId !== params[0]);
          for (const [ws, id] of this.sockets) if (id === params[0]) ws.close();
          this.store.changed();
          this.push({ type: 'members' });
          return {};
        },
      },
      {
        method: 'GET',
        path: /^\/api\/invites$/,
        who: 'owner',
        handler: () => ({ body: { invites: s().invites.filter((i) => !i.usedBy && Date.parse(i.expiresAt) > Date.now()), addresses: lanAddresses(this.publicPort()), hosted: Boolean(process.env.TP_PUBLIC_URL) } }),
      },
      {
        method: 'POST',
        path: /^\/api\/invites$/,
        who: 'owner',
        handler: ({ me, body }) => {
          const forName = typeof body.forName === 'string' && body.forName.trim() ? validName(body.forName) : undefined;
          const inv = { code: newCode(), ...(forName ? { forName } : {}), createdBy: me!.id, createdAt: now(), expiresAt: new Date(Date.now() + 7 * 86400_000).toISOString() };
          s().invites.push(inv);
          this.store.changed();
          return { status: 201, body: { invite: inv, links: lanAddresses(this.publicPort()).map((a) => `${a}/join?code=${inv.code}`) } };
        },
      },
      {
        method: 'DELETE',
        path: /^\/api\/invites\/([A-Z0-9]+)$/,
        who: 'owner',
        handler: ({ params }) => {
          s().invites = s().invites.filter((i) => i.code !== params[0]);
          this.store.changed();
          return {};
        },
      },
      {
        method: 'GET',
        path: /^\/api\/rooms$/,
        who: 'member',
        handler: ({ me }) => {
          const u = unread(me!);
          return { body: { rooms: s().rooms.map((r) => ({ ...r, unread: u[r.id] ?? 0 })) } };
        },
      },
      {
        method: 'GET',
        path: /^\/api\/rooms\/([a-z0-9-]+)\/messages$/,
        who: 'member',
        handler: ({ params }) => {
          roomOf(params[0]!);
          return { body: { messages: s().messages.filter((m) => m.roomId === params[0]).slice(-300) } };
        },
      },
      {
        method: 'POST',
        path: /^\/api\/rooms\/([a-z0-9-]+)\/messages$/,
        who: 'member',
        handler: ({ params, me, body }) => {
          roomOf(params[0]!);
          const c = body.card ? card(me!, body.card) : undefined;
          const text = c ? (typeof body.text === 'string' ? body.text.trim().slice(0, 4000) : '') : str(body.text, 4000, 'The message');
          const m: Message = { id: randomUUID(), roomId: params[0]!, memberId: me!.id, ts: now(), text, ...(c ? { card: c } : {}), reactions: [] };
          s().messages.push(m);
          (s().reads[me!.id] ??= {})[m.roomId] = m.ts;
          this.push({ type: 'message', message: m });
          this.milestonesMoved();
          return { status: 201, body: { message: m } };
        },
      },
      {
        method: 'POST',
        path: /^\/api\/rooms\/([a-z0-9-]+)\/read$/,
        who: 'member',
        handler: ({ params, me }) => {
          roomOf(params[0]!);
          (s().reads[me!.id] ??= {})[params[0]!] = now();
          this.store.changed();
          return {};
        },
      },
      {
        method: 'POST',
        path: /^\/api\/messages\/([^/]+)\/react$/,
        who: 'member',
        handler: ({ params, me }) => {
          const m = s().messages.find((x) => x.id === params[0]);
          if (!m) throw new ApiError(404, 'no such message');
          m.reactions = m.reactions.includes(me!.id) ? m.reactions.filter((x) => x !== me!.id) : [...m.reactions, me!.id];
          this.push({ type: 'message-update', message: m });
          this.milestonesMoved();
          return { body: { message: m } };
        },
      },
      {
        method: 'GET',
        path: /^\/api\/posts$/,
        who: 'member',
        handler: () => ({ body: { posts: [...s().posts].reverse().slice(0, 200).map(postView) } }),
      },
      {
        method: 'POST',
        path: /^\/api\/posts$/,
        who: 'member',
        handler: ({ me, body }) => {
          const c = body.card ? card(me!, body.card) : undefined;
          const text = c ? (typeof body.text === 'string' ? body.text.trim().slice(0, 8000) : '') : str(body.text, 8000, 'The post');
          const p: Post = { id: randomUUID(), memberId: me!.id, ts: now(), kind: c ? 'trade' : 'text', text, ...(c ? { card: c } : {}), reactions: [], comments: [] };
          s().posts.push(p);
          this.push({ type: 'post', post: p });
          this.milestonesMoved();
          return { status: 201, body: { post: p } };
        },
      },
      {
        method: 'POST',
        path: /^\/api\/posts\/([^/]+)\/react$/,
        who: 'member',
        handler: ({ params, me }) => {
          const p = postOf(params[0]!);
          p.reactions = p.reactions.includes(me!.id) ? p.reactions.filter((x) => x !== me!.id) : [...p.reactions, me!.id];
          this.push({ type: 'post-update', post: p });
          this.milestonesMoved();
          return { body: { post: p } };
        },
      },
      {
        method: 'POST',
        path: /^\/api\/posts\/([^/]+)\/comments$/,
        who: 'member',
        handler: ({ params, me, body }) => {
          const p = postOf(params[0]!);
          p.comments.push({ id: randomUUID(), memberId: me!.id, ts: now(), text: str(body.text, 2000, 'The reply') });
          this.push({ type: 'post-update', post: p });
          this.milestonesMoved();
          return { status: 201, body: { post: p } };
        },
      },
      {
        method: 'DELETE',
        path: /^\/api\/posts\/([^/]+)$/,
        who: 'member',
        handler: ({ params, me }) => {
          const p = postOf(params[0]!);
          if (p.memberId !== me!.id && me!.role !== 'owner') throw new ApiError(403, 'Only the author or the owner can remove a post.');
          s().posts = s().posts.filter((x) => x.id !== p.id);
          this.push({ type: 'post-removed', id: p.id });
          this.store.changed();
          return {};
        },
      },
      {
        method: 'GET',
        path: /^\/api\/milestones$/,
        who: 'member',
        handler: ({ me }) => {
          const mine = s().milestones.filter((m) => m.memberId === me!.id);
          return {
            body: {
              mine: mine.map((m) => view(s(), m)),
              suggestions: SUGGESTIONS.map((x) => ({ ...x, unit: METRICS[x.metric]?.unit ?? '', taken: mine.some((m) => m.id.endsWith(`:${x.id}`) && !m.reachedAt), now: METRICS[x.metric]?.count(s(), me!.id) ?? 0 })),
              metrics: Object.values(METRICS).map((m) => ({ id: m.id, unit: m.unit })),
              reachedByOthers: s()
                .milestones.filter((m) => m.memberId !== me!.id && m.sharedAt)
                .map((m) => ({ ...view(s(), m), who: s().members.find((x) => x.id === m.memberId)?.name ?? 'a former member' })),
            },
          };
        },
      },
      {
        method: 'POST',
        path: /^\/api\/milestones$/,
        who: 'member',
        handler: ({ me, body }) => {
          let ms: Milestone;
          if (typeof body.suggestion === 'string') {
            const sug = SUGGESTIONS.find((x) => x.id === body.suggestion);
            if (!sug) throw new ApiError(400, 'no such suggestion');
            ms = { id: `${randomUUID()}:${sug.id}`, memberId: me!.id, title: sug.title, why: sug.why, metric: sug.metric, target: sug.target, createdAt: now() };
          } else {
            const metric = typeof body.metric === 'string' ? body.metric : '';
            if (!METRICS[metric]) throw new ApiError(400, 'Pick what to count from the list.');
            const target = Number(body.target);
            if (!Number.isInteger(target) || target < 1 || target > 1000) throw new ApiError(400, 'The target is a whole number from 1 to 1000.');
            ms = { id: randomUUID(), memberId: me!.id, title: str(body.title, 120, 'The name'), why: typeof body.why === 'string' ? body.why.trim().slice(0, 300) : '', metric, target, createdAt: now() };
          }
          s().milestones.push(ms);
          this.milestonesMoved();
          return { status: 201, body: { milestone: view(s(), ms) } };
        },
      },
      {
        method: 'DELETE',
        path: /^\/api\/milestones\/([^/]+)$/,
        who: 'member',
        handler: ({ params, me }) => {
          const before = s().milestones.length;
          s().milestones = s().milestones.filter((m) => !(m.id === params[0] && m.memberId === me!.id));
          if (s().milestones.length === before) throw new ApiError(404, 'no such milestone');
          this.store.changed();
          return {};
        },
      },
      {
        method: 'POST',
        path: /^\/api\/milestones\/([^/]+)\/share$/,
        who: 'member',
        handler: ({ params, me, body }) => {
          const ms = s().milestones.find((m) => m.id === params[0] && m.memberId === me!.id);
          if (!ms) throw new ApiError(404, 'no such milestone');
          if (!ms.reachedAt) throw new ApiError(409, 'Not reached yet: share it once it is.');
          if (ms.sharedAt) throw new ApiError(409, 'Already shared.');
          ms.sharedAt = now();
          const p: Post = { id: randomUUID(), memberId: me!.id, ts: now(), kind: 'milestone', text: ms.why, milestone: { id: ms.id, title: ms.title }, reactions: [], comments: [] };
          s().posts.push(p);
          this.push({ type: 'post', post: p });
          if (body.alsoWins !== false) {
            const m: Message = { id: randomUUID(), roomId: 'wins', memberId: me!.id, ts: now(), text: '', celebrate: { milestoneId: ms.id, title: `${me!.name} reached a milestone: ${ms.title}` }, reactions: [] };
            s().messages.push(m);
            this.push({ type: 'message', message: m });
          }
          this.store.changed();
          return { body: { post: p } };
        },
      },
    ];
  }
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 64 * 1024) throw new ApiError(413, 'too large');
    chunks.push(c as Buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return {};
  try {
    const v = JSON.parse(text) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    throw new ApiError(400, 'body is not JSON');
  }
}
