/**
 * A person's own strategies (0.28.0, ADR-0029), in their own cell: one file each under <instance>/strategies. Every
 * save is a new version and no version ever changes, because the record names the version that traded. Archiving
 * hides one; its versions stay. Also: testing a strategy on the days this cell has stored.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type StoredStrategy, type StrategyResult, StrategySpec, specProblems } from '@tp/contracts';
import { replaceFile } from '@tp/instance';
import { HttpError, queryOf, readJson, type Route } from '@tp/service-kit';
import type { ChartBar } from '../../../../apps/agent/packages/shared/src/index.ts';
import { opensOf, withOpens } from './opens.ts';
import { DEFAULT_COST, type TestDay, testSpec } from '../../../../apps/agent/packages/strategies/src/daytest.ts';
import { getStrategyBundle } from '../../../../apps/agent/packages/strategies/src/index.ts';
import { copyOf } from '../../../../apps/agent/packages/strategies/src/templates.ts';
import { findSpec } from '../../../../apps/agent/packages/strategies/src/playbook/find.ts';
import { parsePlaybook } from '../../../../apps/agent/packages/strategies/src/playbook/lang.ts';
import { dayBars } from '../market/daybars.ts';
import { etToEpoch, replayDays } from '../market/replay.ts';

const ID = /^my-[0-9a-f]{10}$/;
interface File {
  id: string;
  createdAt: string;
  archivedAt?: string;
  from?: StoredStrategy['from'];
  versions: { version: number; savedAt: string; spec: StrategySpec; last?: StrategyResult }[];
}

/** What is wrong with a spec, in words, or the spec. */
export function parseSpec(x: unknown): { spec: StrategySpec } | { error: string } {
  const r = StrategySpec.safeParse(x);
  if (!r.success) return { error: specProblems(r.error).slice(0, 6).map((i) => `${i.path.length ? `${i.path.join('.')}: ` : ''}${i.message}`).join('; ') };
  if (r.data.body.kind === 'playbook') {
    const { problems } = parsePlaybook(r.data.body.text);
    if (problems.length) return { error: problems.slice(0, 6).map((p) => `line ${p.line}: ${p.message}`).join('; ') };
  }
  if (r.data.body.kind === 'builtin' && !getStrategyBundle(r.data.body.base)) return { error: `there is no built-in strategy "${r.data.body.base}"` };
  return { spec: r.data };
}

export class StrategyStore {
  constructor(private readonly dir: string) {}

  private path(id: string): string {
    if (!ID.test(id)) throw new HttpError(400, 'that is not one of your strategies');
    return join(this.dir, `${id}.json`);
  }
  private read(id: string): File {
    const p = this.path(id);
    if (!existsSync(p)) throw new HttpError(404, 'no such strategy');
    return JSON.parse(readFileSync(p, 'utf8')) as File;
  }
  private write(f: File): void {
    mkdirSync(this.dir, { recursive: true });
    const p = this.path(f.id);
    writeFileSync(`${p}.tmp`, JSON.stringify(f, null, 1));
    replaceFile(`${p}.tmp`, p);
  }
  private view(f: File, version?: number): StoredStrategy {
    const v = version === undefined ? f.versions.at(-1)! : f.versions.find((x) => x.version === version);
    if (!v) throw new HttpError(404, `there is no version ${version}`);
    return { id: f.id, version: v.version, savedAt: v.savedAt, spec: v.spec, ...(f.from ? { from: f.from } : {}), versions: f.versions.map((x) => ({ version: x.version, savedAt: x.savedAt })), ...(v.last ? { last: v.last } : {}) };
  }

  list(): StoredStrategy[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir)
      .filter((n) => n.endsWith('.json') && ID.test(n.slice(0, -5)))
      .map((n) => this.read(n.slice(0, -5)))
      .filter((f) => !f.archivedAt)
      .map((f) => this.view(f))
      .sort((a, b) => a.spec.name.localeCompare(b.spec.name));
  }
  get(id: string, version?: number): StoredStrategy {
    return this.view(this.read(id), version);
  }
  /** A new strategy, or with an id its next version. Saving what is already the latest version changes nothing. */
  save(spec: StrategySpec, id?: string, from?: StoredStrategy['from']): StoredStrategy {
    const now = new Date().toISOString();
    if (!id) {
      const f: File = { id: `my-${randomUUID().replaceAll('-', '').slice(0, 10)}`, createdAt: now, ...(from ? { from } : {}), versions: [{ version: 1, savedAt: now, spec }] };
      this.write(f);
      return this.view(f);
    }
    const f = this.read(id);
    const last = f.versions.at(-1)!;
    if (JSON.stringify(last.spec) !== JSON.stringify(spec)) f.versions.push({ version: last.version + 1, savedAt: now, spec });
    delete f.archivedAt;
    this.write(f);
    return this.view(f);
  }
  archive(id: string): void {
    const f = this.read(id);
    f.archivedAt = new Date().toISOString();
    this.write(f);
  }
  keepResult(id: string, version: number, r: StrategyResult): void {
    const f = this.read(id);
    const v = f.versions.find((x) => x.version === version);
    if (!v) return;
    const { trades: _t, ...last } = r;
    v.last = last;
    this.write(f);
  }
}

/** A stored day's candles from the pre-market (04:00) to the close, as the strategies take them; with `cache`, with the bid and ask each opened at. */
export async function sessionBars(store: string, symbol: string, d: TestDay, cache?: string): Promise<ChartBar[] | undefined> {
  const got = await dayBars(store, d.day, symbol, d.feed);
  if (!got) return undefined;
  const [from, to] = [etToEpoch(d.day, '04:00'), etToEpoch(d.day, '16:00')];
  const bars = got.bars
    .map((b) => ({ symbol, time: Math.floor(Date.parse(b.t) / 1000), open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v }) as ChartBar)
    .filter((b) => b.time * 1000 >= from && b.time * 1000 < to)
    .sort((a, b) => a.time - b.time);
  return cache ? withOpens(bars, await opensOf(store, cache, got.feed, d.day, symbol)) : bars;
}

const nyDay = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));

/**
 * The days to test a symbol on: finished ones only, one feed a day (SIP when both were stored). Without a symbol,
 * the one with the most days.
 */
export function testDays(store: string, symbol?: string, from?: string, to?: string): { symbol: string; days: TestDay[] } {
  const today = nyDay(new Date().toISOString());
  const all = replayDays(store).filter((d) => d.day < today && (!from || d.day >= from) && (!to || d.day <= to));
  const count = new Map<string, number>();
  for (const d of all) for (const s of d.symbols) count.set(s, (count.get(s) ?? 0) + 1);
  const sym = symbol ?? [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? '';
  const byDay = new Map<string, TestDay>();
  for (const d of all) if (d.symbols.includes(sym) && (d.feed === 'sip' || !byDay.has(d.day))) byDay.set(d.day, { day: d.day, feed: d.feed });
  return { symbol: sym, days: [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day)) };
}

/** Tests a spec on the stored days of a symbol. `savedAt`: when this version was saved. */
export async function testOnStore(store: string, spec: StrategySpec, o: { symbol?: string; from?: string; to?: string; cost?: number; savedAt?: string; trades?: boolean; cache?: string } = {}): Promise<StrategyResult> {
  const { symbol, days } = testDays(store, o.symbol, o.from, o.to);
  if (!days.length) throw new HttpError(409, symbol ? `No finished day of ${symbol} is stored yet. Load a day of it in the Tutor or Trade Agent first.` : 'No finished day is stored yet. Load one in the Tutor or Trade Agent first.');
  return testSpec(spec, { symbol, days, load: (d) => sessionBars(store, symbol, d, o.cache), cost: o.cost ?? DEFAULT_COST, savedOn: o.savedAt ? nyDay(o.savedAt) : null, trades: o.trades ?? false });
}

export function strategyRoutes(root: string, store: () => string, log: (event: string, fields?: Record<string, unknown>) => void): Route[] {
  const mine = new StrategyStore(join(root, 'strategies'));
  const cache = join(root, 'cache', 'opening-quotes');
  let testing = false;
  return [
    {
      method: 'GET',
      path: '/v1/strategies',
      auth: true,
      handler: (req) => {
        const q = queryOf(req);
        const id = q.get('id');
        if (id) return { status: 200, body: mine.get(id, q.get('version') ? Number(q.get('version')) : undefined) };
        // ?copy=<built-in>: that built-in as a strategy of one's own, not saved yet.
        const copy = q.get('copy');
        if (copy) {
          const spec = copyOf(copy);
          if (!spec) throw new HttpError(404, 'no such built-in strategy');
          return { status: 200, body: { spec } };
        }
        return { status: 200, body: { strategies: mine.list() } };
      },
    },
    {
      method: 'POST',
      path: '/v1/strategies',
      auth: true,
      handler: async (req) => {
        const b = await readJson<{ id?: string; spec?: unknown; from?: StoredStrategy['from'] }>(req);
        const p = parseSpec(b.spec);
        if ('error' in p) throw new HttpError(400, p.error);
        const from = b.from && typeof b.from.share === 'string' && typeof b.from.name === 'string' && Number.isInteger(b.from.version) ? { share: b.from.share.slice(0, 80), name: b.from.name.slice(0, 60), version: b.from.version } : undefined;
        const s = mine.save(p.spec, b.id, from);
        log('strategy_saved', { id: s.id, version: s.version });
        return { status: b.id ? 200 : 201, body: s };
      },
    },
    {
      method: 'POST',
      path: '/v1/strategies/archive',
      auth: true,
      handler: async (req) => {
        const { id } = await readJson<{ id?: string }>(req);
        mine.archive(String(id));
        log('strategy_archived', { id });
        return { status: 200, body: { ok: true } };
      },
    },
    {
      // One stored day's candles, to draw on; and which days there are.
      method: 'GET',
      path: '/v1/strategies/day',
      auth: true,
      handler: async (req) => {
        const q = queryOf(req);
        const symbol = q.get('symbol') ?? '';
        if (!/^[A-Z][A-Z0-9.]{0,9}$/.test(symbol)) throw new HttpError(400, 'symbol is not valid');
        const days = testDays(store(), symbol).days;
        if (!days.length) throw new HttpError(409, `No finished day of ${symbol} is stored yet. Load a day of it in the Tutor or Trade Agent first.`);
        const day = q.get('day') ?? days.at(-1)!.day;
        const d = days.find((x) => x.day === day);
        if (!d) throw new HttpError(404, `${day} of ${symbol} is not stored, or not over yet`);
        const bars = (await sessionBars(store(), symbol, d, cache)) ?? [];
        return { status: 200, body: { symbol, day, feed: d.feed, days: days.map((x) => x.day), bars: bars.map((b) => [b.time, b.open, b.high, b.low, b.close, b.volume, b.bid ?? null, b.ask ?? null, b.hole ? 1 : 0]) } };
      },
    },
    {
      // Every time a playbook's setups were complete on the stored days, and what followed (0.33.0, ADR-0030).
      method: 'POST',
      path: '/v1/strategies/find',
      auth: true,
      handler: async (req) => {
        const b = await readJson<{ text?: string; symbol?: string }>(req);
        if (typeof b.text !== 'string' || b.text.length > 20_000) throw new HttpError(400, 'text is the playbook, up to 20,000 characters');
        if (b.symbol !== undefined && !/^[A-Z][A-Z0-9.]{0,9}$/.test(b.symbol)) throw new HttpError(400, 'symbol is not valid');
        const { book, problems } = parsePlaybook(b.text);
        if (problems.length) throw new HttpError(400, `line ${problems[0]!.line}: ${problems[0]!.message}`);
        const { symbol, days } = testDays(store(), b.symbol);
        if (!days.length) throw new HttpError(409, symbol ? `No finished day of ${symbol} is stored yet. Load a day of it in the Tutor or Trade Agent first.` : 'No finished day is stored yet. Load one in the Tutor or Trade Agent first.');
        if (testing) throw new HttpError(409, 'A test is already running: wait for it to finish.');
        testing = true;
        const t0 = Date.now();
        try {
          const r = await findSpec(book, { symbol, days, load: (d) => sessionBars(store(), symbol, d) });
          log('playbook_found', { symbol, days: r.days, found: r.setups.map((s) => s.found), ms: Date.now() - t0 });
          return { status: 200, body: r };
        } finally {
          testing = false;
        }
      },
    },
    {
      method: 'POST',
      path: '/v1/strategies/test',
      auth: true,
      handler: async (req) => {
        const b = await readJson<{ id?: string; version?: number; spec?: unknown; symbol?: string; from?: string; to?: string; cost?: number }>(req);
        const own = b.id ? mine.get(b.id, b.version) : undefined;
        const p = own ? { spec: own.spec } : parseSpec(b.spec);
        if ('error' in p) throw new HttpError(400, p.error);
        if (b.symbol !== undefined && !/^[A-Z][A-Z0-9.]{0,9}$/.test(b.symbol)) throw new HttpError(400, 'symbol is not valid');
        for (const k of ['from', 'to'] as const) if (b[k] && !/^\d{4}-\d{2}-\d{2}$/.test(b[k]!)) throw new HttpError(400, `${k} is YYYY-MM-DD`);
        if (b.cost !== undefined && !(b.cost >= 0 && b.cost <= 10)) throw new HttpError(400, 'cost is dollars a share, 0 to 10');
        // One at a time: the live market and the recorder share this process.
        if (testing) throw new HttpError(409, 'A test is already running: wait for it to finish.');
        testing = true;
        const t0 = Date.now();
        try {
          const r = await testOnStore(store(), p.spec, { ...(b.symbol ? { symbol: b.symbol } : {}), ...(b.from ? { from: b.from } : {}), ...(b.to ? { to: b.to } : {}), ...(b.cost !== undefined ? { cost: b.cost } : {}), ...(own ? { savedAt: own.savedAt } : {}), trades: true, cache });
          if (own) mine.keepResult(own.id, own.version, r);
          log('strategy_tested', { id: own?.id ?? 'draft', version: own?.version, symbol: r.symbol, days: r.all.days, trades: r.all.trades, ms: Date.now() - t0 });
          return { status: 200, body: r };
        } finally {
          testing = false;
        }
      },
    },
  ];
}
