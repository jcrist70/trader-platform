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

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const m = url.pathname.match(/^\/v2\/stocks\/([A-Z.]+)\/(bars|snapshot)$/);
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (!m) return reply(404, { message: 'not found' });
    if (!authOk(req)) return reply(403, { message: 'forbidden' });
    if (!feeds.includes(url.searchParams.get('feed') ?? '')) return reply(403, { message: 'subscription does not permit querying recent SIP data' });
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
      ws.on('close', () => authed.delete(ws));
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
