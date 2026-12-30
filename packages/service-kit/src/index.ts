/**
 * @tp/service-kit — the one implementation of a platform service's shell (P7).
 *
 * Both services use it: REST on loopback, WSS channels with sequence numbers and resume (P2),
 * bearer-token auth, single-instance lock, discovery record, structured log, clean shutdown.
 * TLS on loopback arrives in a later rev (ADR-0004); until then the services bind to 127.0.0.1 only.
 */
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';

/** Re-exported for tests and tools that need a WebSocket server (the workspace root does not depend on ws). */
export { WebSocketServer };
import {
  CONTRACTS_VERSION,
  Health,
  InstanceInfo,
  type Mode,
  type ServiceName,
  type StreamEvent,
  type StreamReset,
} from '@tp/contracts';
import {
  acquireLock,
  cellUser,
  clearServiceRecord,
  ensureLayout,
  ensureServiceToken,
  instanceRoot,
  openSecretStore,
  scopedStore,
  resolveMode,
  resolvePort,
  writeServiceRecord,
  type SecretStore,
} from '@tp/instance';

export const LOOPBACK = '127.0.0.1';

/**
 * The platform version: the root package.json is the single source. Every service reports it in
 * /health, and `pnpm rev` checks that what runs is what was revved.
 */
export const PLATFORM_VERSION: string = (
  JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as { version: string }
).version;
const BUFFER_SIZE = 1000;

export interface ServiceContext {
  service: ServiceName;
  mode: Mode;
  root: string;
  version: string;
  bootId: string;
  startedAt: string;
  token: string;
  store: SecretStore;
  log: (event: string, fields?: Record<string, unknown>) => void;
  /** Publish an event on one of this service's stream channels (set once the channels exist). */
  publish: (channel: string, data: unknown) => StreamEvent;
}

export interface Reply {
  status: number;
  body: unknown;
  contentType?: string;
  /** Extra response headers (0.18.5: the master's sign-in cookie). */
  headers?: Record<string, string>;
}

export interface Route {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path: string;
  /**
   * false only for /health, /, and published specs. Everything else needs the bearer token. `{ or: name }`
   * also accepts the token stored under that name, for a route an outside app may call with a narrower token
   * (the record, R1).
   */
  auth: boolean | { or: string };
  handler: (req: IncomingMessage, ctx: ServiceContext) => Reply | Promise<Reply>;
}

/** Query parameters of a request. */
export function queryOf(req: IncomingMessage): URLSearchParams {
  return new URL(req.url ?? '/', `http://${LOOPBACK}`).searchParams;
}

/** JSON body of a request (up to 1 MB). */
export async function readJson<T = unknown>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 1_000_000) throw new HttpError(413, 'body too large');
    chunks.push(c as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as T;
  } catch {
    throw new HttpError(400, 'body is not JSON');
  }
}

/** Throw from a handler to answer with this status and message. */
export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export interface ServiceOptions {
  service: ServiceName;
  version: string;
  /**
   * Browser origins, besides this service's own, that may call it (CORS) and open its WebSocket. The
   * order engine allows the master's origin so the desk page can reach it directly (ADR-0001: the master
   * never relays orders). The token is still required.
   */
  allowOrigin?: (origin: string, ctx: ServiceContext) => boolean;
  /**
   * Start the service's components once it is listening. Return a function that stops them; it runs
   * before the server closes on a clean stop.
   */
  onStart?: (ctx: ServiceContext) => void | (() => void | Promise<void>) | Promise<void | (() => void | Promise<void>)>;
  env?: NodeJS.ProcessEnv;
  /** Channels clients may subscribe to besides `health`. */
  channels?: string[];
  routes?: (ctx: ServiceContext) => Route[];
  /**
   * Requests this service answers outside its routes and channels, in another protocol (0.16.0: the master's
   * broker simulator speaks Alpaca's API under /sim/). Each returns true when it took the request; it does its
   * own authentication.
   */
  raw?: (ctx: ServiceContext) => {
    http?: (req: IncomingMessage, res: ServerResponse) => Promise<boolean>;
    upgrade?: (req: IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) => boolean;
  };
}

export interface RunningService {
  ctx: ServiceContext;
  port: number;
  publish: (channel: string, data: unknown) => StreamEvent;
  stop: () => Promise<void>;
}

interface ChannelState {
  seq: number;
  buffer: StreamEvent[];
  clients: Set<WebSocket>;
}

function json(res: ServerResponse, status: number, body: unknown, contentType = 'application/json', headers: Record<string, string> = {}): void {
  // A Buffer goes out as bytes (0.17.0: report images); anything else as JSON or text.
  const payload = Buffer.isBuffer(body) ? body : contentType === 'application/json' ? JSON.stringify(body) : String(body);
  res.writeHead(status, { 'content-type': contentType, 'cache-control': 'no-store', ...headers });
  res.end(payload);
}

function tokenMatches(expected: string, presented: string | undefined | null): boolean {
  if (!presented) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(presented);
  return a.length === b.length && timingSafeEqual(a, b);
}

function bearer(req: IncomingMessage): string | undefined {
  const h = req.headers.authorization;
  return h?.startsWith('Bearer ') ? h.slice(7) : undefined;
}

export async function startService(opts: ServiceOptions): Promise<RunningService> {
  const env = opts.env ?? process.env;
  const mode = resolveMode(env);
  const root = instanceRoot(mode, env);
  ensureLayout(root);
  const releaseLock = acquireLock(root, opts.service);
  let store: SecretStore;
  try {
    store = scopedStore(openSecretStore(mode, root, env), opts.service); // ADR-0010: each service sees only its own items
  } catch (err) {
    releaseLock();
    throw err;
  }
  const token = ensureServiceToken(store, opts.service);
  const bootId = randomUUID();
  const startedAt = new Date().toISOString();
  const started = Date.now();
  const logFile = join(root, 'logs', `${opts.service}.log`);
  const log = (event: string, fields: Record<string, unknown> = {}) => {
    appendFileSync(logFile, JSON.stringify({ ts: new Date().toISOString(), service: opts.service, mode, ...(cellUser() ? { user: cellUser() } : {}), bootId, event, ...fields }) + '\n');
  };
  const ctx: ServiceContext = {
    service: opts.service,
    mode,
    root,
    version: opts.version,
    bootId,
    startedAt,
    token,
    store,
    log,
    publish: () => {
      throw new Error('publish before channels exist');
    },
  };

  // ------------------------------------------------------------ channels
  const channels = new Map<string, ChannelState>();
  for (const name of ['health', ...(opts.channels ?? [])]) channels.set(name, { seq: 0, buffer: [], clients: new Set() });
  const source = { service: opts.service, mode };

  const publish = (channel: string, data: unknown): StreamEvent => {
    const st = channels.get(channel);
    if (!st) throw new Error(`unknown channel ${channel}`);
    const event: StreamEvent = { kind: 'event', channel, seq: ++st.seq, bootId, ts: new Date().toISOString(), source, data };
    st.buffer.push(event);
    if (st.buffer.length > BUFFER_SIZE) st.buffer.shift();
    const text = JSON.stringify(event);
    for (const c of st.clients) if (c.readyState === c.OPEN) c.send(text);
    return event;
  };
  ctx.publish = publish;

  // ------------------------------------------------------------ routes
  const health = (): Health =>
    Health.parse({
      ok: true,
      service: opts.service,
      mode,
      version: opts.version,
      contracts: CONTRACTS_VERSION,
      bootId,
      startedAt,
      uptimeMs: Date.now() - started,
      pid: process.pid,
      ...(cellUser() ? { user: cellUser() } : {}),
    });

  let port = 0;
  const builtins: Route[] = [
    { method: 'GET', path: '/health', auth: false, handler: () => ({ status: 200, body: health() }) },
    {
      method: 'GET',
      path: '/v1/instance',
      auth: true,
      handler: () => ({
        status: 200,
        body: InstanceInfo.parse({ service: opts.service, mode, root, port, credentials: { backend: store.backend, store: store.description, namespace: store.namespace }, bootId, version: opts.version }),
      }),
    },
  ];
  const routes = [...builtins, ...(opts.routes?.(ctx) ?? [])];
  const raw = opts.raw?.(ctx);

  const ownOrigin = (origin: string) => origin === `http://${LOOPBACK}:${port}` || origin === `http://localhost:${port}`;
  const originAllowed = (origin: string | undefined) => !origin || ownOrigin(origin) || (opts.allowOrigin?.(origin, ctx) ?? false);

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://${LOOPBACK}`);
    const origin = req.headers.origin;
    if (origin && !ownOrigin(origin) && originAllowed(origin)) {
      res.setHeader('access-control-allow-origin', origin);
      res.setHeader('vary', 'origin');
    }
    if (req.method === 'OPTIONS') {
      if (!origin || !originAllowed(origin)) return json(res, 403, { error: 'origin_not_allowed' });
      res.writeHead(204, {
        'access-control-allow-headers': 'authorization, content-type, x-tp-screen, x-tp-strategy',
        'access-control-allow-methods': 'GET, POST, DELETE',
        'access-control-max-age': '600',
      });
      return res.end();
    }
    if (raw?.http) {
      try {
        if (await raw.http(req, res)) return;
      } catch (err) {
        log('raw_error', { path: url.pathname, message: (err as Error).message });
        if (!res.headersSent) return json(res, 500, { error: 'internal', detail: (err as Error).message });
        return;
      }
    }
    const route = routes.find((r) => r.method === req.method && r.path === url.pathname);
    if (!route) return json(res, 404, { error: 'not_found', detail: `${req.method} ${url.pathname}` });
    if (route.auth) {
      const presented = bearer(req);
      const alt = typeof route.auth === 'object' ? ctx.store.get(route.auth.or) : undefined;
      if (!tokenMatches(token, presented) && !(alt && tokenMatches(alt, presented))) return json(res, 401, { error: 'unauthorized' });
    }
    try {
      const reply = await route.handler(req, ctx);
      json(res, reply.status, reply.body, reply.contentType, reply.headers);
    } catch (err) {
      if (err instanceof HttpError) return json(res, err.status, { error: 'request', detail: err.message });
      log('route_error', { path: url.pathname, message: (err as Error).message });
      json(res, 500, { error: 'internal', detail: (err as Error).message });
    }
  });

  // ------------------------------------------------------------ WSS
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    if (raw?.upgrade?.(req, socket, head)) return;
    const url = new URL(req.url ?? '/', `http://${LOOPBACK}`);
    const presented = bearer(req) ?? url.searchParams.get('token');
    const channel = url.searchParams.get('channel') ?? '';
    const st = channels.get(channel);
    if (!originAllowed(req.headers.origin)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    if (url.pathname !== '/ws' || !tokenMatches(token, presented) || !st) {
      socket.write(`HTTP/1.1 ${st ? 401 : 404} ${st ? 'Unauthorized' : 'Not Found'}\r\n\r\n`);
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const fromRaw = url.searchParams.get('from');
      const boot = url.searchParams.get('boot');
      if (fromRaw !== null) {
        const from = Number(fromRaw);
        const firstSeq = st.buffer[0]?.seq ?? 0;
        let replay: StreamEvent[] = [];
        if (boot && boot !== bootId) {
          const reset: StreamReset = { kind: 'reset', channel, bootId, reason: 'new-boot', firstSeq, source };
          ws.send(JSON.stringify(reset));
          replay = st.buffer.slice();
        } else if (firstSeq > 0 && from + 1 < firstSeq) {
          const reset: StreamReset = { kind: 'reset', channel, bootId, reason: 'gap', firstSeq, source };
          ws.send(JSON.stringify(reset));
          replay = st.buffer.slice();
        } else {
          replay = st.buffer.filter((e) => e.seq > from);
        }
        for (const e of replay) ws.send(JSON.stringify(e));
      }
      st.clients.add(ws);
      ws.on('close', () => st.clients.delete(ws));
      log('ws_open', { channel, from: fromRaw, boot });
    });
  });

  const wantedPort = resolvePort(mode, opts.service, env);
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(wantedPort, LOOPBACK, () => resolve());
    });
  } catch (err) {
    releaseLock();
    throw new Error(portErrorMessage(err as NodeJS.ErrnoException, opts.service, mode, wantedPort));
  }
  const addr = server.address();
  port = typeof addr === 'object' && addr ? addr.port : 0;
  writeServiceRecord(root, { service: opts.service, mode, pid: process.pid, port, bootId, startedAt, version: opts.version });
  log('started', { port, root });

  const heartbeatMs = Number(env.TP_HEARTBEAT_MS ?? 1000);
  const timer = setInterval(() => publish('health', { uptimeMs: Date.now() - started }), heartbeatMs);
  const stopComponents = (await opts.onStart?.(ctx)) ?? undefined;

  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    try {
      await stopComponents?.();
    } catch (err) {
      log('component_stop_error', { message: (err as Error).message });
    }
    for (const st of channels.values()) for (const c of st.clients) c.close(1001, 'service stopping');
    await new Promise<void>((r) => wss.close(() => r()));
    const closed = new Promise<void>((r) => server.close(() => r()));
    server.closeAllConnections(); // keep-alive connections (browsers, fetch) would otherwise hold the close open
    await closed;
    clearServiceRecord(root, opts.service, process.pid);
    releaseLock();
    log('stopped');
  };

  return { ctx, port, publish, stop };
}

function portErrorMessage(err: NodeJS.ErrnoException, service: ServiceName, mode: Mode, port: number): string {
  const envVar = service === 'master' ? 'TP_PORT_MASTER' : 'TP_PORT_ORDER_ENGINE';
  if (err.code === 'EADDRINUSE') {
    return `${service} (${mode}) cannot use port ${port}: another program is already listening on it. Stop that program or set ${envVar} to a free port.`;
  }
  if (err.code === 'EACCES') {
    return (
      `${service} (${mode}) is not allowed to use port ${port}. On Windows this usually means the port is in a range reserved by ` +
      `Hyper-V, WSL, or Docker (see: netsh interface ipv4 show excludedportrange protocol=tcp). Set ${envVar} to a port outside those ranges.`
    );
  }
  return `${service} (${mode}) could not listen on port ${port}: ${err.message}`;
}

/** Standard process entry: start, print one ready line for supervisors and tests, stop cleanly on signals. */
export async function runAsMain(opts: ServiceOptions, onStarted?: (svc: RunningService) => void): Promise<void> {
  try {
    const svc = await startService(opts);
    onStarted?.(svc);
    process.stdout.write(
      JSON.stringify({ ready: true, service: svc.ctx.service, mode: svc.ctx.mode, port: svc.port, root: svc.ctx.root, bootId: svc.ctx.bootId }) + '\n',
    );
    let stopping = false;
    const shutdown = async (reason: string) => {
      if (stopping) return;
      stopping = true;
      svc.ctx.log('stopping', { reason });
      await svc.stop();
      process.exit(0);
    };
    // Ctrl-C works everywhere; SIGTERM exists only on macOS and Linux; Ctrl-Break is Windows' console stop.
    process.on('SIGINT', () => void shutdown('SIGINT'));
    process.on('SIGTERM', () => void shutdown('SIGTERM'));
    process.on('SIGBREAK', () => void shutdown('SIGBREAK'));
    // Windows has no catchable termination signal for a child process, so launchers that own a service
    // (tests, the rev smoke run, `pnpm dev`) stop it by closing its stdin. Opt-in, so a service started
    // with an empty or closed stdin (a background launcher) does not stop at once (ADR-0009).
    if ((opts.env ?? process.env).TP_STOP_ON_STDIN_CLOSE === '1') {
      process.stdin.on('end', () => void shutdown('stdin closed'));
      process.stdin.on('error', () => void shutdown('stdin error'));
      process.stdin.resume();
    }
  } catch (err) {
    process.stdout.write(JSON.stringify({ ready: false, error: (err as Error).message }) + '\n');
    process.exit(1);
  }
}
