/**
 * The owner's market data, shared with the family members the owner chooses (0.20.2, ADR-0027 §3a).
 *
 * A member's cell has no key of the owner's and never gets one. Its master uses the owner's master as its data
 * provider instead, in Alpaca's own format, so nothing in the member's cell changes:
 *
 * - REST: `/share/v2/stocks/…` (bars, trades, quotes, snapshots: reading only) is passed to Alpaca with the
 *   owner's key, and the answer passed back as it came.
 * - Stream: `/share/stream/<feed>` speaks Alpaca's stream protocol. Alpaca allows one stream per key, so the
 *   owner's one stream carries the members' symbols too; the owner's hub subscribes them upstream and hands every
 *   trade, quote and bar of those symbols to the members who asked. Symbols only members watch are not recorded
 *   in the owner's store and not shown on the owner's screens.
 *
 * Each member authenticates with their own share token (key id "share"). The gateway makes it when the owner
 * turns sharing on, keeps only its hash in `<owner root>/config/shares.json`, and puts the token in the member's
 * own cell. Turning sharing off removes the hash, which ends that member's streams at once.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import type { MarketBar, MarketQuote, MarketTrade } from '@tp/contracts';
import { WebSocketServer } from '@tp/service-kit';

type WebSocket = { send(data: string): void; close(code?: number, reason?: string): void; readyState: number; OPEN: number; on(event: string, fn: (...a: unknown[]) => void): void };
import type { DataKeys, Feed } from './alpaca.ts';

interface ShareEntry {
  user: string;
  hash: string;
}

interface Client {
  user: string;
  ws: WebSocket;
  symbols: Set<string>;
}

export class Share {
  private readonly wss = new WebSocketServer({ noServer: true });
  private clients = new Set<Client>();
  private cache: { mtime: number; list: ShareEntry[] } = { mtime: -1, list: [] };

  constructor(
    private readonly root: string,
    private readonly dataUrl: string,
    private readonly keys: () => DataKeys | undefined,
    private readonly feed: () => Feed,
    /** Called when the members' symbols change, so the owner's stream subscribes them. */
    private readonly onSymbols: (symbols: Set<string>) => void,
    private readonly log: (event: string, fields?: Record<string, unknown>) => void,
  ) {
    // Sharing turned off: that member's streams end within seconds.
    setInterval(() => {
      for (const c of this.clients) if (!this.shares().some((s) => s.user === c.user)) c.ws.close(4401, 'sharing ended');
    }, 5000).unref();
  }

  private shares(): ShareEntry[] {
    const file = join(this.root, 'config', 'shares.json');
    try {
      const m = statSync(file).mtimeMs;
      if (m !== this.cache.mtime) this.cache = { mtime: m, list: JSON.parse(readFileSync(file, 'utf8')) as ShareEntry[] };
    } catch {
      this.cache = { mtime: -1, list: [] };
    }
    return this.cache.list;
  }

  /** Which member a share token belongs to, if sharing is on for them. */
  private who(token: string | undefined): string | undefined {
    if (!token) return undefined;
    const h = createHash('sha256').update(token).digest();
    for (const s of this.shares()) {
      const want = Buffer.from(s.hash, 'hex');
      if (want.length === h.length && timingSafeEqual(want, h)) return s.user;
    }
    return undefined;
  }

  /** `/share/v2/stocks/…`, reading only, with the owner's key; false for any other path. */
  async http(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const url = new URL(req.url ?? '/', 'http://x');
    if (!url.pathname.startsWith('/share/')) return false;
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const user = this.who(String(req.headers['apca-api-secret-key'] ?? ''));
    if (!user) return send(403, { message: 'forbidden: sharing is off for this account' }), true;
    if (req.method !== 'GET' || !/^\/share\/v2\/stocks\/[A-Za-z.]{1,10}\/(bars|trades|quotes|snapshot)$|^\/share\/v2\/stocks\/(bars|trades|quotes|snapshots)$|^\/share\/v1beta1\/news$/.test(url.pathname)) return send(404, { message: 'not shared' }), true;
    const keys = this.keys();
    if (!keys) return send(503, { message: "The owner's market-data key is not set up." }), true;
    try {
      const r = await fetch(`${this.dataUrl}${url.pathname.slice('/share'.length)}${url.search}`, { headers: { 'APCA-API-KEY-ID': keys.keyId, 'APCA-API-SECRET-KEY': keys.secret }, signal: AbortSignal.timeout(30_000) });
      res.writeHead(r.status, { 'content-type': r.headers.get('content-type') ?? 'application/json' });
      res.end(Buffer.from(await r.arrayBuffer()));
      this.log('share_rest', { user, path: url.pathname, status: r.status });
    } catch (e) {
      send(502, { message: `Alpaca did not answer: ${(e as Error).message}` });
    }
    return true;
  }

  /** `/share/stream/<feed>`: Alpaca's stream protocol, fed by the owner's one stream. */
  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    const m = /^\/share\/stream\/(sip|iex)$/.exec(new URL(req.url ?? '/', 'http://x').pathname);
    if (!m) return false;
    const feed = m[1] as Feed;
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      let client: Client | undefined;
      ws.send(JSON.stringify([{ T: 'success', msg: 'connected' }]));
      ws.on('message', (data) => {
        let msg: { action?: string; key?: string; secret?: string; trades?: string[] };
        try {
          msg = JSON.parse(String(data)) as typeof msg;
        } catch {
          return;
        }
        if (msg.action === 'auth') {
          const user = this.who(msg.secret);
          if (!user) {
            ws.send(JSON.stringify([{ T: 'error', code: 402, msg: 'auth failed' }]));
            return ws.close();
          }
          // The member asked for SIP and the owner's own plan has none: Alpaca's answer, so they fall back.
          if (feed !== this.feed()) {
            ws.send(JSON.stringify([{ T: 'error', code: 409, msg: 'insufficient subscription' }]));
            return ws.close();
          }
          client = { user, ws, symbols: new Set() };
          this.clients.add(client);
          this.log('share_stream_open', { user, feed });
          ws.send(JSON.stringify([{ T: 'success', msg: 'authenticated' }]));
          return;
        }
        if (!client) return;
        const list = (msg.trades ?? []).map((s) => String(s).toUpperCase()).filter((s) => /^[A-Z.]{1,10}$/.test(s));
        if (msg.action === 'subscribe') for (const s of list) client.symbols.add(s);
        else if (msg.action === 'unsubscribe') for (const s of list) client.symbols.delete(s);
        else return;
        ws.send(JSON.stringify([{ T: 'subscription', trades: [...client.symbols], quotes: [...client.symbols], bars: [...client.symbols] }]));
        this.onSymbols(this.symbols());
      });
      ws.on('close', () => {
        if (client) {
          this.clients.delete(client);
          this.onSymbols(this.symbols());
        }
      });
      ws.on('error', () => ws.close());
    });
    return true;
  }

  symbols(): Set<string> {
    const all = new Set<string>();
    for (const c of this.clients) for (const s of c.symbols) all.add(s);
    return all;
  }

  private send(symbol: string, raw: Record<string, unknown>): void {
    if (!this.clients.size) return;
    const text = JSON.stringify([raw]);
    for (const c of this.clients) if (c.symbols.has(symbol) && c.ws.readyState === c.ws.OPEN) c.ws.send(text);
  }

  // Back into Alpaca's own fields, as a member's stream client reads them.
  trade(t: MarketTrade): void {
    this.send(t.symbol, { T: 't', S: t.symbol, p: t.price, s: t.size, t: t.ts, ...(t.exchange ? { x: t.exchange } : {}), ...(t.conditions ? { c: t.conditions } : {}), ...(t.id ? { i: t.id } : {}) });
  }

  quote(q: MarketQuote): void {
    this.send(q.symbol, { T: 'q', S: q.symbol, bp: q.bid, bs: q.bidSize, ap: q.ask, as: q.askSize, t: q.ts });
  }

  bar(b: MarketBar): void {
    this.send(b.symbol, { T: b.corrected ? 'u' : 'b', S: b.symbol, t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v, ...(b.vw != null ? { vw: b.vw } : {}), ...(b.n != null ? { n: b.n } : {}) });
  }
}
