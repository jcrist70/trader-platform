/**
 * @tp/client — typed client for both services: REST calls, WSS channels as callbacks, URL builders.
 *
 * Uses the platform's global fetch and WebSocket (Node ≥ 22.4, browsers, Electron), so it has no
 * runtime dependencies. Subscriptions reconnect on their own and resume from the last sequence number
 * they saw (P2); if the service restarted, the handler gets a reset first.
 */
import { Health, InstanceInfo, StreamMessage, type StreamEvent, type StreamReset } from '@tp/contracts';

export interface ClientOptions {
  /** e.g. http://127.0.0.1:47510 */
  baseUrl: string;
  token: string;
}

export type ConnectionState = 'connecting' | 'open' | 'closed' | 'reconnecting';

export interface Handlers {
  onEvent: (e: StreamEvent) => void;
  onReset?: (r: StreamReset) => void;
  onState?: (s: ConnectionState) => void;
}

export interface SubscribeOptions {
  /** Resume from this seq (replays newer buffered events). Omit for live-only until the first event. */
  from?: number;
  /** Boot the `from` refers to; a different current boot yields a reset. */
  boot?: string;
  reconnect?: boolean;
  backoffMs?: number;
  maxBackoffMs?: number;
}

export interface Subscription {
  close: () => void;
  lastSeq: () => number | undefined;
  bootId: () => string | undefined;
}

export class ApiError extends Error {
  constructor(readonly status: number, readonly body: unknown) {
    super(`HTTP ${status}: ${JSON.stringify(body)}`);
  }
}

export function createClient(opts: ClientOptions) {
  const base = opts.baseUrl.replace(/\/$/, '');

  async function get<T>(path: string, auth = true, parse?: (v: unknown) => T): Promise<T> {
    const res = await fetch(base + path, { headers: auth ? { authorization: `Bearer ${opts.token}` } : {} });
    const body: unknown = await res.json();
    if (!res.ok) throw new ApiError(res.status, body);
    return parse ? parse(body) : (body as T);
  }

  function subscribe(channel: string, handlers: Handlers, so: SubscribeOptions = {}): Subscription {
    let lastSeq = so.from;
    let bootId = so.boot;
    let ws: WebSocket | undefined;
    let closedByUser = false;
    let backoff = so.backoffMs ?? 200;
    const maxBackoff = so.maxBackoffMs ?? 5000;

    const wsBase = base.replace(/^http/, 'ws');
    const connect = (state: ConnectionState) => {
      handlers.onState?.(state);
      const q = new URLSearchParams({ channel, token: opts.token });
      if (lastSeq !== undefined) q.set('from', String(lastSeq));
      if (bootId) q.set('boot', bootId);
      ws = new WebSocket(`${wsBase}/ws?${q.toString()}`);
      ws.onopen = () => {
        backoff = so.backoffMs ?? 200;
        handlers.onState?.('open');
      };
      ws.onmessage = (m) => {
        const msg = StreamMessage.parse(JSON.parse(String(m.data)));
        if (msg.kind === 'reset') {
          bootId = msg.bootId;
          lastSeq = msg.firstSeq > 0 ? msg.firstSeq - 1 : 0;
          handlers.onReset?.(msg);
          return;
        }
        bootId = msg.bootId; // a live event always carries the producer's current boot
        lastSeq = msg.seq;
        handlers.onEvent(msg);
      };
      // Node 22's WebSocket fires only `error` (no `close`) when a connection is refused, so either
      // event ends this attempt; `ended` makes sure an attempt schedules at most one reconnect.
      let ended = false;
      const end = () => {
        if (ended) return;
        ended = true;
        if (closedByUser || so.reconnect === false) {
          handlers.onState?.('closed');
          return;
        }
        setTimeout(() => {
          if (!closedByUser) connect('reconnecting');
        }, backoff);
        backoff = Math.min(backoff * 2, maxBackoff);
      };
      ws.onclose = end;
      ws.onerror = end;
    };
    connect('connecting');

    return {
      close: () => {
        closedByUser = true;
        ws?.close();
      },
      lastSeq: () => lastSeq,
      bootId: () => bootId,
    };
  }

  return {
    baseUrl: base,
    health: () => get('/health', false, (v) => Health.parse(v)),
    instance: () => get('/v1/instance', true, (v) => InstanceInfo.parse(v)),
    get,
    subscribe,
    /** Stable web URL for an object view (ADR-0004). Views are served from a later rev. */
    viewUrl: (kind: 'trade' | 'finding' | 'segment' | 'run' | 'order' | 'anchor', id: string) => `${base}/v/${kind}/${encodeURIComponent(id)}`,
  };
}

export type Client = ReturnType<typeof createClient>;
