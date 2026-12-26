/**
 * The front door (0.20.0, ADR-0027): the only listener on the home network.
 *
 * - Who is asking comes from the community's own session check (`/api/me`, with the person's own cookie). The
 *   gateway keeps no accounts; on AWS this is the identity service.
 * - A signed-in person reaches **their own cell** only. The cell comes from the session, never from the request:
 *   no path, header or parameter names a user. The owner may open a member's cell as support (§3b): the choice
 *   is kept here, by session, and every page shows a banner.
 * - The gateway puts the cell's service token on each request and drops anything the browser sent in its place
 *   (authorization, cookies, a token in the query). Browsers never hold a service token.
 * - Everything that is not a tool goes to the community, as before.
 */
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { join } from 'node:path';
import type { Cells, CellService } from './cells.ts';

export interface Who {
  id: string;
  name: string;
  role: 'owner' | 'member';
}

interface Support {
  user: string;
  name: string;
  /** Changes (orders, settings) are allowed until then, after a second confirmation (§3b). */
  changesUntil?: number;
}

/** Paths served by a person's own master: the tools' pages, their API and their stream. */
const MASTER_PATHS = /^\/(trader|tutor|stat)(\/.*)?$|^\/desk$|^\/v1\/|^\/ws$/;
const CELL_PREFIX = /^\/c\/(order-engine|stats)(\/.*)$/;

export class Front {
  readonly server: Server;
  private who = new Map<string, { who: Who | null; at: number }>();
  private support = new Map<string, Support>();

  constructor(
    private readonly cells: Cells,
    /** Where the community answers on loopback (it moved behind the gateway). */
    private readonly community: () => string | undefined,
    private readonly api: (req: IncomingMessage, res: ServerResponse, ctx: { who: Who; session: string; cell: string | null; support?: Support }) => Promise<boolean>,
    private readonly log: (event: string, fields?: Record<string, unknown>) => void,
  ) {
    this.server = createServer((req, res) => {
      this.handle(req, res).catch((err: Error) => {
        this.log('front_error', { path: req.url, message: err.message });
        if (!res.headersSent) sendJson(res, 502, { error: 'gateway', detail: err.message });
        else res.destroy();
      });
    });
    this.server.on('upgrade', (req, socket, head) => {
      this.upgrade(req, socket as Duplex, head).catch(() => socket.destroy());
    });
  }

  listen(port: number, host: string): Promise<number> {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(port, host, () => resolve((this.server.address() as { port: number }).port));
    });
  }

  close(): Promise<void> {
    return new Promise((r) => {
      this.server.closeAllConnections?.();
      this.server.close(() => r());
    });
  }

  // ------------------------------------------------------------ identity

  /** The person behind this request's community session, asked of the community (cached 10 s). */
  async whoIs(req: IncomingMessage): Promise<{ who: Who; session: string } | undefined> {
    const token = /(?:^|;\s*)tpc=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
    if (!token) return undefined;
    const session = createHash('sha256').update(token).digest('hex');
    const hit = this.who.get(session);
    if (hit && Date.now() - hit.at < 10_000) return hit.who ? { who: hit.who, session } : undefined;
    const base = this.community();
    if (!base) return undefined;
    const r = await fetch(`${base}/api/me`, { headers: { cookie: `tpc=${token}` }, signal: AbortSignal.timeout(3000) }).catch(() => undefined);
    const body = r?.ok ? ((await r.json()) as { member?: Who }) : undefined;
    const who = body?.member && typeof body.member.id === 'string' ? { id: body.member.id, name: body.member.name, role: body.member.role } : null;
    this.who.set(session, { who, at: Date.now() });
    if (this.who.size > 500) for (const [k, v] of this.who) if (Date.now() - v.at > 60_000) this.who.delete(k);
    return who ? { who, session } : undefined;
  }

  /** The cell a session reaches: its own (null for the owner), or the member the owner is supporting. */
  cellOf(who: Who, session: string): { cell: string | null; support?: Support } {
    const s = who.role === 'owner' ? this.support.get(session) : undefined;
    if (s) return { cell: s.user, support: s };
    return { cell: who.role === 'owner' ? null : who.id };
  }

  setSupport(session: string, s: Support | undefined): void {
    if (s) this.support.set(session, s);
    else this.support.delete(session);
  }

  supportOf(session: string): Support | undefined {
    return this.support.get(session);
  }

  // ------------------------------------------------------------ http

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://x');
    const path = url.pathname;
    const toCell = MASTER_PATHS.test(path) ? 'master' : CELL_PREFIX.exec(path)?.[1];
    const ownApi = path === '/c' || path.startsWith('/c/');

    if (!toCell && !ownApi) return this.toCommunity(req, res);

    // Changes must come from a page of this very address (the community's rule, kept for the tools).
    if (!['GET', 'HEAD'].includes(req.method ?? 'GET') && !this.sameOrigin(req)) return sendJson(res, 403, { error: 'origin', detail: 'cross-site request refused' });

    const id = await this.whoIs(req);
    if (!id) {
      if (req.method === 'GET' && (req.headers.accept ?? '').includes('text/html')) {
        res.writeHead(302, { location: '/', 'cache-control': 'no-store' });
        return void res.end();
      }
      return sendJson(res, 401, { error: 'unauthorized', detail: 'Sign in to the community first.' });
    }
    const { cell, support } = this.cellOf(id.who, id.session);

    if (!toCell) {
      if (await this.api(req, res, { who: id.who, session: id.session, cell, ...(support ? { support } : {}) })) return;
      return sendJson(res, 404, { error: 'not_found', detail: `${req.method} ${path}` });
    }

    // Support (§3b): looking is open; a change needs the owner's second confirmation, and is recorded.
    if (support && !['GET', 'HEAD'].includes(req.method ?? 'GET')) {
      if (!support.changesUntil || support.changesUntil < Date.now()) return sendJson(res, 403, { error: 'support_read_only', detail: `You are looking at ${support.name}'s account. To change anything, confirm "Allow changes" on the banner first.` });
      this.audit(support.user, { by: id.who.name, event: 'change', method: req.method, path });
    }

    const service = toCell as CellService;
    if (cell) {
      this.cells.touch(cell);
      if (!this.cells.running(cell)) {
        void this.cells.ensure(cell).catch((e: Error) => this.log('cell_start_failed', { user: cell, message: e.message }));
        if (req.method === 'GET' && (req.headers.accept ?? '').includes('text/html')) return sendHtml(res, 200, STARTING);
        await this.cells.ensure(cell);
      }
    }
    const target = this.cells.target(cell, service);
    if (!target) return sendJson(res, 503, { error: 'not_running', detail: cell ? 'Your services are starting; try again in a moment.' : 'Your services are not running on the Mac. Start them with pnpm dev.' });
    const rest = service === 'master' ? `${path}${url.search}` : `${CELL_PREFIX.exec(path)![2]}${url.search}`;
    return this.proxy(req, res, target, rest, support ? { name: support.name, changes: !!support.changesUntil && support.changesUntil > Date.now() } : undefined);
  }

  private sameOrigin(req: IncomingMessage): boolean {
    const origin = req.headers.origin;
    return !!origin && (origin === `http://${req.headers.host}` || origin === `https://${req.headers.host}`);
  }

  /** A request to a cell: its token in, the browser's credentials out; the support banner on pages. */
  private proxy(req: IncomingMessage, res: ServerResponse, target: { base: string; token: string }, rest: string, banner?: { name: string; changes: boolean }): Promise<void> {
    return new Promise((resolve, reject) => {
      const u = new URL(rest, target.base);
      if (u.searchParams.has('token')) u.searchParams.set('token', target.token);
      const headers = { ...req.headers };
      for (const h of ['cookie', 'authorization', 'origin', 'referer', 'host', 'x-forwarded-for']) delete headers[h];
      headers.authorization = `Bearer ${target.token}`;
      headers.host = u.host;
      if (banner) delete headers['accept-encoding'];
      const up = request(u, { method: req.method, headers }, (r) => {
        const out = { ...r.headers };
        delete out['access-control-allow-origin'];
        const html = (r.headers['content-type'] ?? '').startsWith('text/html');
        if (banner && html) {
          const chunks: Buffer[] = [];
          r.on('data', (c: Buffer) => chunks.push(c));
          r.on('end', () => {
            const page = Buffer.concat(chunks).toString('utf8');
            const body = page.includes('</body>') ? page.replace('</body>', `${supportBanner(banner)}</body>`) : page + supportBanner(banner);
            delete out['content-length'];
            res.writeHead(r.statusCode ?? 502, out);
            res.end(body);
            resolve();
          });
          r.on('error', reject);
          return;
        }
        res.writeHead(r.statusCode ?? 502, out);
        r.pipe(res);
        r.on('end', resolve);
        r.on('error', reject);
      });
      up.on('error', reject);
      req.pipe(up);
    });
  }

  /** Everything else is the community's: passed through as it came (its cookie, its host, its own guards). */
  private toCommunity(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const base = this.community();
    if (!base) {
      sendHtml(res, 503, '<p style="font:15px system-ui;padding:24px">The community is not running on the Mac yet. Try again in a moment.</p>');
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const u = new URL(req.url ?? '/', base);
      const headers = { ...req.headers, 'x-forwarded-for': req.socket.remoteAddress ?? '' };
      const up = request(u, { method: req.method, headers }, (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers);
        r.pipe(res);
        r.on('end', resolve);
        r.on('error', reject);
      });
      up.on('error', reject);
      req.pipe(up);
    });
  }

  // ------------------------------------------------------------ websockets

  private async upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://x');
    if (!this.sameOrigin(req)) return refuse(socket, 403);
    if (url.pathname === '/api/ws') {
      const base = this.community();
      if (!base) return refuse(socket, 503);
      return pipeUpgrade(req, socket, head, new URL(req.url ?? '/', base), { ...req.headers });
    }
    const service: CellService | undefined = url.pathname === '/ws' ? 'master' : (/^\/c\/(order-engine|stats)\/ws$/.exec(url.pathname)?.[1] as CellService | undefined);
    if (!service) return refuse(socket, 404);
    const id = await this.whoIs(req);
    if (!id) return refuse(socket, 401);
    const { cell } = this.cellOf(id.who, id.session);
    if (cell) {
      this.cells.touch(cell);
      await this.cells.ensure(cell);
    }
    const target = this.cells.target(cell, service);
    if (!target) return refuse(socket, 503);
    const u = new URL(`/ws${url.search}`, target.base);
    u.searchParams.set('token', target.token);
    const headers = { ...req.headers };
    for (const h of ['cookie', 'authorization', 'origin', 'referer']) delete headers[h];
    headers.host = u.host;
    return pipeUpgrade(req, socket, head, u, headers);
  }

  // ------------------------------------------------------------ audit

  /** A support visit's events, in the member's own cell (§3b); the member sees them in Settings. */
  audit(user: string, line: Record<string, unknown>): void {
    const dir = join(this.cells.root(user), 'audit');
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, 'support.jsonl'), JSON.stringify({ ts: new Date().toISOString(), ...line }) + '\n');
  }

  auditOf(user: string, n = 20): Record<string, unknown>[] {
    try {
      return readFileSync(join(this.cells.root(user), 'audit', 'support.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .slice(-n)
        .map((l) => JSON.parse(l) as Record<string, unknown>)
        .reverse();
    } catch {
      return [];
    }
  }
}

function pipeUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, u: URL, headers: IncomingMessage['headers']): Promise<void> {
  return new Promise((resolve) => {
    const up = request(u, { method: 'GET', headers });
    up.on('upgrade', (r, upSocket, upHead) => {
      const lines = [`HTTP/1.1 ${r.statusCode} ${r.statusMessage}`];
      for (let i = 0; i < r.rawHeaders.length; i += 2) lines.push(`${r.rawHeaders[i]}: ${r.rawHeaders[i + 1]}`);
      socket.write(lines.join('\r\n') + '\r\n\r\n');
      if (upHead.length) socket.write(upHead);
      if (head.length) upSocket.write(head);
      upSocket.pipe(socket).pipe(upSocket);
      upSocket.on('error', () => socket.destroy());
      socket.on('error', () => upSocket.destroy());
      resolve();
    });
    up.on('response', (r) => {
      refuse(socket, r.statusCode ?? 502);
      resolve();
    });
    up.on('error', () => {
      refuse(socket, 502);
      resolve();
    });
    up.end();
  });
}

function refuse(socket: Duplex, status: number): void {
  socket.write(`HTTP/1.1 ${status} ${status === 401 ? 'Unauthorized' : status === 403 ? 'Forbidden' : status === 404 ? 'Not Found' : 'Unavailable'}\r\n\r\n`);
  socket.destroy();
}

const SECURITY = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...SECURITY });
  res.end(JSON.stringify(body));
}

function sendHtml(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...SECURITY });
  res.end(body);
}

const STARTING = `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="2"><title>Starting…</title>
<body style="font:16px system-ui;background:#0b0f17;color:#e2e8f0;display:grid;place-items:center;height:100vh;margin:0">
<div style="text-align:center"><div style="font-size:20px;margin-bottom:8px">Starting your own services…</div><div style="color:#94a3b8">This takes a few seconds the first time. The page opens by itself.</div></div></body>`;

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);

/** The banner on every page of a member's tools opened by the owner as support (§3b). */
function supportBanner(b: { name: string; changes: boolean }): string {
  return `<div id="tp-support" style="position:fixed;left:50%;transform:translateX(-50%);bottom:12px;z-index:2147483647;font:13px system-ui;background:#7c2d12;color:#fff;padding:8px 14px;border-radius:999px;box-shadow:0 4px 18px #0008;display:flex;gap:12px;align-items:center">
<span>Support: <b>${esc(b.name)}</b>'s account · ${b.changes ? 'changes allowed' : 'looking only'}</span>
${b.changes ? '' : `<button style="font:inherit;background:#fff;color:#7c2d12;border:0;border-radius:999px;padding:3px 10px;cursor:pointer" onclick="if(confirm('Allow changes in ${esc(b.name).replace(/'/g, '')}\\'s account for 5 minutes? Each change is recorded and ${esc(b.name).replace(/'/g, '')} sees it.'))fetch('/c/support/allow',{method:'POST'}).then(()=>location.reload())">Allow changes…</button>`}
<button style="font:inherit;background:transparent;color:#fff;border:1px solid #fff8;border-radius:999px;padding:3px 10px;cursor:pointer" onclick="fetch('/c/support',{method:'DELETE'}).then(()=>location.href='/')">End support</button></div>`;
}
