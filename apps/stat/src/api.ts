/**
 * tradeStat's client (0.17.0): REST to the master (catalog, record, candles) and to the stats service
 * (trendstat's modules, runs, reports, documents). Types mirror the services' replies.
 */

export interface Base {
  base: string;
  token: string;
}

export interface KindStats {
  records: number;
  bytes: number;
  first?: string;
  last?: string;
  rthMinutes: number;
  fromHistory: number;
  compacted: boolean;
  /** 0.24.0: false until every tape of this kind is counted. */
  counted?: boolean;
}
export interface CatalogRow {
  feed: 'iex' | 'sip';
  day: string;
  symbol: string;
  trades?: KindStats;
  quotes?: KindStats;
  bars?: KindStats;
  gapSeconds: Partial<Record<'trades' | 'quotes' | 'bars', number>>;
  tradeCoverage: number;
  complete: boolean;
  golden: string[];
  bytes: number;
  /** 0.24.0: all its tapes counted. */
  counted?: boolean;
}
export interface Bar {
  t: string;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
  [line: string]: number | string | null | undefined;
}
export interface Leg {
  orderId?: string;
  what?: string;
  clientTs?: string;
  clickToFillMs?: number;
  clickToSentMs?: number;
  ackMs?: number;
  fillPrice: number;
  quote?: { bid: number; ask: number; ts: string; source: 'tape' | 'replay' | 'button' };
  slippageCents?: number;
  vsLimitCents?: number;
}
export interface Trade {
  id: string;
  symbol: string;
  side: 'long' | 'short';
  qty: number;
  entryPrice: number;
  exitPrice: number;
  pl: number;
  plPerShare: number;
  screen: string;
  account: string;
  practice: boolean;
  rewound: boolean;
  marketDay?: string;
  entryTime?: string;
  exitTime?: string;
  clock: 'market' | 'replay' | 'wall';
  openedAt: string;
  closedAt: string;
  holdSec: number;
  entry: Leg;
  exit: Leg;
  bestPerShare?: number;
  worstPerShare?: number;
  notes: string[];
}
export interface Order {
  clientOrderId: string;
  orderId?: string;
  symbol?: string;
  side?: 'buy' | 'sell';
  qty?: number;
  type?: string;
  limitPrice?: number;
  what?: string;
  clientTs?: string;
  status?: string;
  refused?: string;
  fills: { ts: string; price: number; qty: number; sessionTime?: string }[];
  screen: string;
  account: string;
}
export interface StatDay {
  day: string;
  trades: Trade[];
  orders: Order[];
  summary: { trades: number; wins: number; pl: number; byScreen: Record<string, { trades: number; pl: number }>; medianClickToFillMs?: number; meanSlippageCents?: number };
}
export interface ModuleOption {
  names: string[];
  positional: boolean;
  type?: string;
  default?: unknown;
  choices?: unknown[];
  help?: string;
  action?: string;
  required?: boolean;
  nargs?: string | number;
}
export interface StudyModule {
  module: string;
  summary: string;
  doc: string;
  options: ModuleOption[];
  reads: string[];
  runnable: boolean;
  refused?: string;
}
export interface Job {
  id: string;
  kind: 'smoke' | 'tapes' | 'module';
  module?: string;
  args?: string[];
  feed?: 'iex' | 'sip';
  golden?: string;
  state: 'queued' | 'running' | 'done' | 'failed';
  step?: string;
  createdAt: string;
  startedAt?: string;
  endedAt?: string;
  error?: string;
  smoke?: { passed: boolean; signal: Verdict; null: Verdict };
  result?: Record<string, unknown>;
  reports?: string[];
  tail: string[];
}
export interface Verdict {
  excessBps?: number;
  foldsPositive?: string;
  auc?: number;
  verdict?: string;
  passed: boolean;
  noFolds?: boolean;
}
export interface StatsStatus {
  python: { ok: boolean; version?: string; message?: string; missing?: string[] };
  source: { repo: string; commit: string };
  dataDir: string;
  store: string;
  jobs: { running: number; queued: number; total: number };
}
export type BuiltBars = Record<string, Record<string, { day: string; bars?: number; complete?: boolean; coverage?: string; gapSeconds?: number; fromStore: boolean }[]>>;

export interface Api {
  hasStats: boolean;
  /** The list at once; `count`: count the chosen rows' tapes not counted yet (read once, kept). */
  catalog(q?: { count?: boolean; feed?: string; symbol?: string; day?: string }): Promise<{ engine: string; store: string; rows: CatalogRow[] }>;
  replayInfo(): Promise<{ golden: { id: string; feed: string; day: string; symbols: string[]; createdAt: string; note?: string }[] }>;
  bars(day: string, symbol: string, feed?: string): Promise<{ feed: string; source: string; bars: Bar[] }>;
  recordDays(): Promise<{ day: string; events: number }[]>;
  trades(day: string): Promise<StatDay>;
  stats(): Promise<StatsStatus>;
  modules(): Promise<{ commit: string; modules: StudyModule[] }>;
  builtBars(): Promise<BuiltBars>;
  jobs(): Promise<Job[]>;
  job(id: string): Promise<Job>;
  run(req: { kind: Job['kind']; module?: string; args?: string[]; feed?: 'iex' | 'sip'; golden?: string; days?: string[]; symbols?: string[]; partial?: boolean; force?: boolean }): Promise<Job>;
  output(id: string): Promise<string>;
  reports(): Promise<{ dir: string; files: { path: string; mtimeMs: number; bytes: number }[] }>;
  reportUrl(path: string): Promise<string>;
  reportText(path: string): Promise<string>;
  docs(): Promise<{ name: string; title: string; bytes: number }[]>;
  doc(name: string): Promise<string>;
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function client(o: { master: Base; stats?: Base }): Api {
  const call = async <T>(b: Base | undefined, method: string, path: string, body?: unknown, as: 'json' | 'text' | 'blob' = 'json'): Promise<T> => {
    if (!b) throw new HttpError(0, 'The stats service is not running: start it (pnpm dev starts it), then open this page again with pnpm stat.');
    const r = await fetch(b.base + path, { method, headers: { authorization: `Bearer ${b.token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    if (!r.ok) {
      let msg = `${r.status}`;
      try {
        const j = (await r.json()) as { error?: string; detail?: string; message?: string };
        msg = j.detail ?? j.message ?? j.error ?? msg;
      } catch {
        /* not JSON */
      }
      throw new HttpError(r.status, msg);
    }
    return (as === 'json' ? await r.json() : as === 'text' ? await r.text() : await r.blob()) as T;
  };
  const m = o.master;
  const s = o.stats;
  const urls = new Map<string, string>();
  return {
    hasStats: !!s,
    catalog: (q = {}) => {
      const p = new URLSearchParams();
      if (q.count) p.set('count', '1');
      for (const k of ['feed', 'symbol', 'day'] as const) if (q[k]) p.set(k, q[k]!);
      const s = p.toString();
      return call(m, 'GET', `/v1/catalog${s ? `?${s}` : ''}`);
    },
    replayInfo: () => call(m, 'GET', '/v1/replay'),
    bars: (day, symbol, feed) => call(m, 'GET', `/v1/replay/bars?day=${day}&symbol=${encodeURIComponent(symbol)}${feed ? `&feed=${feed}` : ''}`),
    recordDays: async () => (await call<{ days: { day: string; events: number }[] }>(m, 'GET', '/v1/stat/days')).days,
    trades: (day) => call(m, 'GET', `/v1/stat/trades?day=${day}`),
    stats: () => call(s, 'GET', '/v1/stats'),
    modules: () => call(s, 'GET', '/v1/stats/modules'),
    builtBars: async () => (await call<{ feeds: BuiltBars }>(s, 'GET', '/v1/stats/bars')).feeds,
    jobs: async () => (await call<{ jobs: Job[] }>(s, 'GET', '/v1/stats/jobs')).jobs,
    job: (id) => call(s, 'GET', `/v1/stats/jobs?id=${encodeURIComponent(id)}`),
    run: (req) => call(s, 'POST', '/v1/stats/jobs', req),
    output: (id) => call(s, 'GET', `/v1/stats/output?id=${encodeURIComponent(id)}`, undefined, 'text'),
    reports: () => call(s, 'GET', '/v1/stats/reports'),
    reportUrl: async (path) => {
      let u = urls.get(path);
      if (!u) {
        u = URL.createObjectURL(await call<Blob>(s, 'GET', `/v1/stats/report?path=${encodeURIComponent(path)}`, undefined, 'blob'));
        urls.set(path, u);
      }
      return u;
    },
    reportText: (path) => call(s, 'GET', `/v1/stats/report?path=${encodeURIComponent(path)}`, undefined, 'text'),
    docs: async () => (await call<{ docs: { name: string; title: string; bytes: number }[] }>(s, 'GET', '/v1/stats/docs')).docs,
    doc: (name) => call(s, 'GET', `/v1/stats/docs?name=${encodeURIComponent(name)}`, undefined, 'text'),
  };
}

// ---------------------------------------------------------------- formatting

const ET = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
export const etTime = (iso?: string) => (iso ? ET.format(new Date(iso.replace(/(\.\d{3})\d+/, '$1'))) : '—');
/** Chart time: New York wall time as if it were UTC, so the axis reads in New York time. */
export function chartTime(iso: string): number {
  const d = new Date(iso.replace(/(\.\d{3})\d+/, '$1'));
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).formatToParts(d).map((p) => [p.type, p.value]));
  return Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour! % 24, +parts.minute!, +parts.second!) / 1000;
}
export const money = (n?: number) => (n == null || !Number.isFinite(n) ? '—' : `${n < 0 ? '−' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
export const signed = (n?: number, d = 2) => (n == null || !Number.isFinite(n) ? '—' : `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toFixed(d)}`);
export const bytes = (n: number) => (n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n > 1e3 ? `${(n / 1e3).toFixed(0)} kB` : `${n} B`);
export const dur = (sec?: number) => (sec == null || !Number.isFinite(sec) ? '—' : sec < 60 ? `${sec.toFixed(sec < 10 ? 1 : 0)} s` : sec < 3600 ? `${Math.floor(sec / 60)}m ${Math.round(sec % 60)}s` : `${Math.floor(sec / 3600)}h ${Math.round((sec % 3600) / 60)}m`);
export const msText = (ms?: number) => (ms == null || !Number.isFinite(ms) ? '—' : ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`);
