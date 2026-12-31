/**
 * Strategies people share (0.28.0, ADR-0029). A strategy is data, so what is shared is the rules themselves, a
 * version of them, with how they did: measured here by the platform on the owner's stored days, the same days for
 * everyone, never typed in or taken from a browser. Someone who likes one takes a copy into their own cell and it is
 * theirs from then on; their browser carries it, the community still reaches no cell.
 *
 * What is shown is chosen by rule (every day, the worst, the middle and the best trade), with the days after that
 * version was shared counted on their own: nobody had seen those when the rules were written.
 */
import { randomUUID } from 'node:crypto';
import type { StrategyResult, StrategySpec } from '@tp/contracts';
import { storeRoot } from '@tp/instance';
import { parseSpec, testDays, testOnStore } from '../../master/src/strategy/strategies.ts';
import { ApiError, type ApiRoute, type Lan } from './lan.ts';
import type { Member, Store } from './store.ts';

interface SharedVersion {
  version: number;
  sharedAt: string;
  spec: StrategySpec;
  result?: StrategyResult;
}
interface Shared {
  id: string;
  memberId: string;
  /** The strategy in its author's own cell, so sharing it again adds a version. */
  sourceId: string;
  note: string;
  /** What someone may do with it. Only copies for now; a price and other terms are planned (ADR-0029). */
  terms: { kind: 'copy' };
  versions: SharedVersion[];
  copies: { memberId: string; at: string; version: number }[];
}

export class Strategies {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly lan: Lan,
    private readonly store: Store,
    private readonly log: (event: string, fields?: Record<string, unknown>) => void,
  ) {}

  private get all(): Shared[] {
    return (this.store.state.strategies ??= []) as Shared[];
  }
  private one(id: string): Shared {
    const s = this.all.find((x) => x.id === id);
    if (!s) throw new ApiError(404, 'That strategy is not shared any more.');
    return s;
  }
  private view(s: Shared) {
    return { id: s.id, memberId: s.memberId, sourceId: s.sourceId, note: s.note, terms: s.terms, copies: s.copies.length, versions: s.versions.map((v) => ({ version: v.version, sharedAt: v.sharedAt })), latest: s.versions.at(-1)! };
  }
  /** Measured one after the other: the community and the owner's services share a small machine. */
  private measure(v: SharedVersion, symbol?: string): Promise<StrategyResult> {
    const run = this.queue.then(() => testOnStore(storeRoot(), v.spec, { ...(symbol ? { symbol } : {}), savedAt: v.sharedAt }));
    this.queue = run.catch(() => undefined);
    return run;
  }
  private told(s: Shared): void {
    this.store.changed();
    this.lan.push({ type: 'strategy', id: s.id });
  }

  routes(): ApiRoute[] {
    return [
      {
        method: 'GET',
        path: /^\/api\/strategies$/,
        who: 'member',
        handler: () => ({ body: { strategies: this.all.map((s) => this.view(s)).sort((a, b) => b.latest.sharedAt.localeCompare(a.latest.sharedAt)) } }),
      },
      {
        // Share one, or its next version. The rules come from the person's browser and are checked; the numbers are ours.
        method: 'POST',
        path: /^\/api\/strategies$/,
        who: 'member',
        handler: async ({ me, body }) => {
          const p = parseSpec(body.spec);
          if ('error' in p) throw new ApiError(400, `That strategy does not check out: ${p.error}`);
          const sourceId = typeof body.sourceId === 'string' && /^my-[0-9a-f]{10}$/.test(body.sourceId) ? body.sourceId : undefined;
          if (!sourceId) throw new ApiError(400, 'Save the strategy first.');
          const version = Number(body.version);
          if (!Number.isInteger(version) || version < 1) throw new ApiError(400, 'Which version?');
          const symbol = typeof body.symbol === 'string' && /^[A-Z][A-Z0-9.]{0,9}$/.test(body.symbol) ? body.symbol : undefined;
          let s = this.all.find((x) => x.memberId === me!.id && x.sourceId === sourceId);
          const last = s?.versions.at(-1);
          if (last && last.version >= version) throw new ApiError(409, `Version ${last.version} is already shared. Save a change first.`);
          const v: SharedVersion = { version, sharedAt: new Date().toISOString(), spec: { ...p.spec, kept: undefined, examples: undefined } };
          try {
            v.result = await this.measure(v, symbol);
          } catch (e) {
            // Shared all the same; the page says that there is nothing to measure it on yet.
            this.log('strategy_not_measured', { why: (e as Error).message });
          }
          const note = typeof body.note === 'string' ? body.note.trim().slice(0, 1000) : '';
          const first = !s;
          if (!s) {
            s = { id: randomUUID(), memberId: me!.id, sourceId, note, terms: { kind: 'copy' }, versions: [], copies: [] };
            this.all.push(s);
          } else if (note) s.note = note;
          s.versions.push(v);
          this.told(s);
          this.log('strategy_shared', { member: me!.id, strategy: s.id, version });
          return { status: first ? 201 : 200, body: { strategy: this.view(s) } };
        },
      },
      {
        // Measured again, on every day there is by now.
        method: 'POST',
        path: /^\/api\/strategies\/([^/]+)\/measure$/,
        who: 'member',
        handler: async ({ params, body }) => {
          const s = this.one(params[0]!);
          const v = s.versions.at(-1)!;
          const symbol = typeof body.symbol === 'string' && /^[A-Z][A-Z0-9.]{0,9}$/.test(body.symbol) ? body.symbol : v.result?.symbol;
          try {
            v.result = await this.measure(v, symbol);
          } catch (e) {
            throw new ApiError(409, (e as Error).message);
          }
          this.told(s);
          return { body: { strategy: this.view(s) } };
        },
      },
      {
        // Someone's browser put a copy into their own cell.
        method: 'POST',
        path: /^\/api\/strategies\/([^/]+)\/copied$/,
        who: 'member',
        handler: ({ me, params }) => {
          const s = this.one(params[0]!);
          const version = s.versions.at(-1)!.version;
          if (s.memberId !== me!.id && !s.copies.some((c) => c.memberId === me!.id && c.version === version)) {
            s.copies.push({ memberId: me!.id, at: new Date().toISOString(), version });
            this.told(s);
          }
          return { body: { strategy: this.view(s) } };
        },
      },
      {
        // Taken back by whoever shared it, or removed by the owner. Copies people made stay theirs.
        method: 'DELETE',
        path: /^\/api\/strategies\/([^/]+)$/,
        who: 'member',
        handler: ({ me, params }) => {
          const s = this.one(params[0]!);
          if (s.memberId !== me!.id && me!.role !== 'owner') throw new ApiError(403, 'Only the person who shared it, or the owner, can take it back.');
          this.all.splice(this.all.indexOf(s), 1);
          this.store.changed();
          this.lan.push({ type: 'strategy', id: s.id });
          this.log('strategy_unshared', { member: me!.id, strategy: s.id });
          return { body: { ok: true } };
        },
      },
      {
        // Which symbols the platform can measure on.
        method: 'GET',
        path: /^\/api\/strategies\/days$/,
        who: 'member',
        handler: () => {
          const { symbol, days } = testDays(storeRoot());
          return { body: { symbol, days: days.length } };
        },
      },
    ];
  }

  /** When someone leaves, what they shared goes with them. */
  forget(m: Member): void {
    this.store.state.strategies = this.all.filter((s) => s.memberId !== m.id);
  }
}
