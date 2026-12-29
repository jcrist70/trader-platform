/**
 * A simulated Alpaca market-data service for tests: the v2 stream (connect, auth, subscribe, trades,
 * quotes, bars, errors 402/406/409) and the REST bars and snapshot endpoints. Same wire format as Alpaca.
 */
import { createServer } from 'node:http';
import { WebSocketServer } from '@tp/service-kit';

export const MOCK_KEYS = { keyId: 'PKMOCKKEY', secret: 'mock-secret-value' };

export interface MockAlpaca {
  /** wss base without the feed, as the master's TP_ALPACA_STREAM_BASE. */
  streamBase: string;
  /** The SIP stream URL, for tests that connect directly. */
  streamUrl: string;
  /** Feeds of each stream connection that authenticated or was refused, in order. */
  feedsSeen: string[];
  /** Change which feeds the key's plan includes. */
  allowFeeds: (feeds: string[]) => void;
  dataUrl: string;
  subscribed: Set<string>;
  connections: () => number;
  /** Historical calls received (trades, quotes, bars with start/end), in order. */
  historyCalls: { kind: string; symbol: string; feed: string; start: string; end: string }[];
  /** Answer 500 to every history call of this kind after the first `after` of them (null: stop failing). */
  failHistory: (kind: string | null, after?: number) => void;
  send: (msgs: Record<string, unknown>[]) => void;
  stop: () => Promise<void>;
}

type Sock = { send(s: string): void; close(): void; on(e: string, f: (...a: never[]) => void): void; readyState: number };

export async function startMockAlpaca(opts: { limit?: number; feeds?: string[] } = {}): Promise<MockAlpaca> {
  const limit = opts.limit ?? 1;
  let feeds = opts.feeds ?? ['sip', 'iex'];
  const feedsSeen: string[] = [];
  const authed = new Set<Sock>();
  const subscribed = new Set<string>();
  const authOk = (req: { headers: Record<string, string | string[] | undefined> }) =>
    req.headers['apca-api-key-id'] === MOCK_KEYS.keyId && req.headers['apca-api-secret-key'] === MOCK_KEYS.secret;

  const historyCalls: MockAlpaca['historyCalls'] = [];
  let fail: { kind: string; after: number } | null = null;
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    // Alpaca News: three headlines across the asked window, and one after it (which must not be passed on).
    if (url.pathname === '/v1beta1/news') {
      res.writeHead(authOk(req) ? 200 : 403, { 'content-type': 'application/json' });
      if (!authOk(req)) return res.end(JSON.stringify({ message: 'forbidden' }));
      const s = Date.parse(url.searchParams.get('start') ?? ''), e = Date.parse(url.searchParams.get('end') ?? '');
      const at = (t: number) => new Date(t).toISOString();
      return res.end(JSON.stringify({ news: [1, 2, 3].map((i) => ({ id: i, headline: `${url.searchParams.get('symbols')} headline ${i}`, summary: '', source: 'benzinga', created_at: at(s + ((e - s) * i) / 4), url: '', symbols: [url.searchParams.get('symbols')] })).concat([{ id: 9, headline: 'from the future', summary: '', source: 'benzinga', created_at: at(e + 60_000), url: '', symbols: [] }]) }));
    }
    const m = url.pathname.match(/^\/v2\/stocks\/([A-Z.]+)\/(bars|snapshot|trades|quotes)$/);
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (!m) return reply(404, { message: 'not found' });
    if (!authOk(req)) return reply(403, { message: 'forbidden' });
    const feed = url.searchParams.get('feed') ?? '';
    const start = url.searchParams.get('start');
    const end = url.searchParams.get('end');
    // History with start and end: one trade and one quote a second, one bar a minute, paged like Alpaca.
    // Without SIP on the plan, SIP history is allowed only when it is at least 15 minutes old.
    if (start && end && m[2] !== 'snapshot') {
      historyCalls.push({ kind: m[2]!, symbol: m[1]!, feed, start, end });
      if (fail && fail.kind === m[2] && historyCalls.filter((c) => c.kind === fail!.kind).length > fail.after) return reply(500, { message: 'internal error' });
      const recent = Date.parse(end) > Date.now() - 15 * 60_000;
      if (!feeds.includes(feed) && !(feed === 'sip' && !recent)) return reply(403, { message: 'subscription does not permit querying recent SIP data' });
      const step = m[2] === 'bars' ? 60_000 : 1000;
      const offset = m[2] === 'trades' ? 500 : m[2] === 'quotes' ? 250 : 0;
      const limit = Number(url.searchParams.get('limit') ?? 1000);
      const from = Number(url.searchParams.get('page_token') ?? Math.ceil((Date.parse(start) - offset) / step) * step + offset);
      const rows: Record<string, unknown>[] = [];
      let t = from;
      for (; t < Date.parse(end) && rows.length < limit; t += step) {
        const px = 10 + Math.floor(t / 1000) % 100 / 100;
        const iso = new Date(t).toISOString().replace('Z', '000Z');
        if (m[2] === 'trades') rows.push({ t: iso, x: 'V', p: px, s: 100, c: ['@'], i: t, z: 'C' });
        else if (m[2] === 'quotes') rows.push({ t: iso, ax: 'V', ap: px + 0.01, as: 3, bx: 'V', bp: px - 0.01, bs: 4, c: ['R'], z: 'C' });
        else rows.push({ t: new Date(t).toISOString(), o: px, h: px + 0.02, l: px - 0.02, c: px + 0.01, v: 6000, n: 60, vw: px });
      }
      return reply(200, { [m[2]!]: rows, symbol: m[1], next_page_token: t < Date.parse(end) ? String(t) : null });
    }
    if (!feeds.includes(feed)) return reply(403, { message: 'subscription does not permit querying recent SIP data' });
    if (m[2] === 'bars') {
      return reply(200, {
        bars: [
          { t: '2026-12-21T14:30:00Z', o: 10, h: 10.5, l: 9.9, c: 10.4, v: 12000, n: 80, vw: 10.2 },
          { t: '2026-12-21T14:31:00Z', o: 10.4, h: 10.6, l: 10.3, c: 10.55, v: 8000, n: 60, vw: 10.5 },
        ],
        symbol: m[1],
        next_page_token: null,
      });
    }
    return reply(200, {
      symbol: m[1],
      latestTrade: { t: '2026-12-21T14:31:59.123456789Z', x: 'V', p: 10.55, s: 100, c: ['@'], i: 1, z: 'C' },
      latestQuote: { t: '2026-12-21T14:31:59.2Z', ax: 'V', ap: 10.56, as: 3, bx: 'V', bp: 10.54, bs: 5, c: ['R'], z: 'C' },
      dailyBar: { t: '2026-12-21T05:00:00Z', o: 10, h: 10.6, l: 9.9, c: 10.55, v: 20000 },
      prevDailyBar: { t: '2026-12-18T05:00:00Z', o: 9.5, h: 10.1, l: 9.4, c: 10, v: 900000 },
    });
  });

  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    const feed = (req.url ?? '').match(/^\/v2\/(\w+)/)?.[1] ?? '';
    wss.handleUpgrade(req, socket, head, (raw) => {
      const ws = raw as unknown as Sock;
      ws.send(JSON.stringify([{ T: 'success', msg: 'connected' }]));
      // Alpaca lets go of a closed connection a moment later; the hub must cope (0.24.3).
      ws.on('close', () => setTimeout(() => authed.delete(ws), 150));
      ws.on('message', (data: Buffer) => {
        const m = JSON.parse(String(data)) as { action: string; key?: string; secret?: string; trades?: string[]; quotes?: string[]; bars?: string[] };
        if (m.action === 'auth') {
          feedsSeen.push(feed);
          if (m.key !== MOCK_KEYS.keyId || m.secret !== MOCK_KEYS.secret) {
            ws.send(JSON.stringify([{ T: 'error', code: 402, msg: 'auth failed' }]));
            return ws.close();
          }
          if (authed.size >= limit) {
            ws.send(JSON.stringify([{ T: 'error', code: 406, msg: 'connection limit exceeded' }]));
            return ws.close();
          }
          if (!feeds.includes(feed)) {
            ws.send(JSON.stringify([{ T: 'error', code: 409, msg: 'insufficient subscription' }]));
            return ws.close();
          }
          authed.add(ws);
          ws.send(JSON.stringify([{ T: 'success', msg: 'authenticated' }]));
        } else if (m.action === 'subscribe' || m.action === 'unsubscribe') {
          for (const s of m.trades ?? []) (m.action === 'subscribe' ? subscribed.add(s) : subscribed.delete(s));
          const list = [...subscribed];
          ws.send(JSON.stringify([{ T: 'subscription', trades: list, quotes: list, bars: list, updatedBars: list }]));
        }
      });
    });
  });

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;
  return {
    streamBase: `ws://127.0.0.1:${port}/v2`,
    streamUrl: `ws://127.0.0.1:${port}/v2/sip`,
    feedsSeen,
    allowFeeds: (f) => {
      feeds = f;
    },
    dataUrl: `http://127.0.0.1:${port}`,
    subscribed,
    historyCalls,
    failHistory: (kind, after = 0) => {
      fail = kind ? { kind, after } : null;
    },
    connections: () => authed.size,
    send: (msgs) => {
      for (const ws of authed) if (ws.readyState === 1) ws.send(JSON.stringify(msgs));
    },
    stop: () =>
      new Promise((r) => {
        for (const ws of authed) ws.close();
        wss.close(() => server.close(() => r()));
        server.closeAllConnections();
      }),
  };
}
