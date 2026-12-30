/**
 * The community app's client (0.18.0): JSON over the community service's /api, with the session cookie the
 * browser keeps, and one WebSocket for live updates that reconnects by itself.
 */

export interface Member {
  id: string;
  name: string;
  role: 'owner' | 'member';
  color: string;
  createdAt: string;
}
export interface AiAccess {
  own: boolean;
  community: boolean;
  trendstat: boolean;
  news: boolean;
  chats?: boolean;
}
export interface Step {
  id: string;
  title: string;
  why: string;
  go: Page;
  done: boolean;
}
export interface TradeCard {
  sessionId: string;
  sessionName: string;
  symbol: string;
  side: 'long' | 'short';
  entry: number;
  exit: number;
  resultPct: number;
  heldMin: number;
  keptRules: boolean;
  /** 0.18.3: shares, how many entries built the position, and the result in dollars. */
  qty?: number;
  entries?: number;
  pnl?: number;
}
export interface Room {
  id: string;
  name: string;
  topic: string;
  unread: number;
}
export interface Message {
  id: string;
  roomId: string;
  memberId: string;
  ts: string;
  text: string;
  card?: TradeCard;
  celebrate?: { milestoneId: string; title: string };
  reactions: string[];
}
export interface Comment {
  id: string;
  memberId: string;
  ts: string;
  text: string;
}
export interface Post {
  id: string;
  memberId: string;
  ts: string;
  kind: 'text' | 'trade' | 'milestone' | 'result';
  text: string;
  card?: TradeCard;
  milestone?: { id: string; title: string };
  reactions: string[];
  comments: Comment[];
}
export interface Milestone {
  id: string;
  memberId: string;
  title: string;
  why: string;
  metric: string;
  target: number;
  createdAt: string;
  reachedAt?: string;
  sharedAt?: string;
  progress: number;
  unit: string;
  reached: boolean;
}
export interface Suggestion {
  id: string;
  group: string;
  title: string;
  why: string;
  metric: string;
  target: number;
  unit: string;
  taken: boolean;
  now: number;
}
export interface Invite {
  code: string;
  forName?: string;
  resetFor?: string;
  createdAt: string;
  expiresAt: string;
}

export type Page = 'home' | 'chat' | 'feed' | 'milestones' | 'practice' | 'coach' | 'strategies' | 'tools' | 'family' | 'admin' | 'settings';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly data: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: { ...(method !== 'GET' ? { 'x-tpc': '1' } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await r.text();
  const data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  if (!r.ok) throw new ApiError(r.status, String(data.error ?? `${r.status}`), data);
  return data as T;
}

export const get = <T>(p: string) => call<T>('GET', p);
export const post = <T>(p: string, b: unknown = {}) => call<T>('POST', p, b);
export const put = <T>(p: string, b: unknown = {}) => call<T>('PUT', p, b);
export const del = <T>(p: string) => call<T>('DELETE', p);

/** Live updates. `onEvent` gets every event; reconnects with a growing pause, up to 10 s. */
export function live(onEvent: (e: { type: string; [k: string]: unknown }) => void, onState: (up: boolean) => void): () => void {
  let ws: WebSocket | undefined;
  let stopped = false;
  let wait = 500;
  const open = () => {
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/ws`);
    ws.onopen = () => {
      wait = 500;
      onState(true);
    };
    ws.onmessage = (m) => {
      try {
        onEvent(JSON.parse(String(m.data)) as { type: string });
      } catch {
        /* not ours */
      }
    };
    ws.onclose = () => {
      onState(false);
      if (stopped) return;
      setTimeout(open, wait);
      wait = Math.min(10_000, wait * 2);
    };
  };
  open();
  return () => {
    stopped = true;
    ws?.close();
  };
}

const TIME = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const DAY = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
export function when(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return TIME.format(d);
  return `${DAY.format(d)}, ${TIME.format(d)}`;
}
export const initials = (name: string) => {
  const words = name.split(/[\s._-]+/).filter(Boolean);
  return (words.length > 1 ? words.slice(0, 2).map((w) => w[0]!) : [...(words[0] ?? name).slice(0, 2)]).join('').toUpperCase();
};
/** Dollars with a sign: +$1,234 / −$56. */
export const money = (x: number) => `${x > 0 ? '+' : x < 0 ? '−' : ''}$${Math.abs(Math.round(x)).toLocaleString('en-US')}`;
export const pct = (x: number) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x).toFixed(2)}%`;
