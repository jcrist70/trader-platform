/**
 * The record (R1, ADR-0020): every decision, order state and execution the trading apps make, appended as they
 * happen, through the master. Trader v01 writes it beside its own ledger and fill journal (comparison mode);
 * the tutor, the agent and the desk will write it too.
 *
 *   <record root>/<ET day>/events.jsonl     one line per event, as the app sent it, plus `rx` (when the master took it)
 *
 * Appending is idempotent: an event whose id is already in that day's file is counted as a duplicate and not
 * written again, so an app can resend everything it is not sure arrived. Lines are only ever added.
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { IncomingMessage } from 'node:http';
import { RecordAppend, type RecordEvent } from '@tp/contracts';
import { HttpError, queryOf, readJson, type Route, type ServiceContext } from '@tp/service-kit';

export type Stored = RecordEvent & { rx: string };

const etDay = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.parse(iso)));
const isoUtc = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/;

export class RecordStore {
  private ids = new Map<string, Set<string>>();

  constructor(readonly root: string) {}

  private file(day: string): string {
    return join(this.root, day, 'events.jsonl');
  }

  private idsOf(day: string): Set<string> {
    let s = this.ids.get(day);
    if (!s) {
      s = new Set(this.read(day).map((e) => e.id));
      this.ids.set(day, s);
    }
    return s;
  }

  append(events: RecordEvent[], now = () => new Date().toISOString()): { accepted: Stored[]; duplicates: number } {
    const accepted: Stored[] = [];
    let duplicates = 0;
    for (const e of events) {
      if (!isoUtc.test(e.ts)) throw new HttpError(400, `event ${e.id}: ts must be RFC 3339 UTC (got ${e.ts})`);
      const day = etDay(e.ts);
      const ids = this.idsOf(day);
      if (ids.has(e.id)) {
        duplicates++;
        continue;
      }
      const stored: Stored = { ...e, rx: now() };
      mkdirSync(join(this.root, day), { recursive: true });
      appendFileSync(this.file(day), JSON.stringify(stored) + '\n');
      ids.add(e.id);
      accepted.push(stored);
    }
    return { accepted, duplicates };
  }

  read(day: string): Stored[] {
    const f = this.file(day);
    if (!existsSync(f)) return [];
    const out: Stored[] = [];
    for (const line of readFileSync(f, 'utf8').split('\n')) {
      if (!line) continue;
      try {
        out.push(JSON.parse(line) as Stored);
      } catch {
        /* a line cut short */
      }
    }
    return out;
  }

  days(): { day: string; events: number }[] {
    if (!existsSync(this.root)) return [];
    return readdirSync(this.root)
      .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
      .sort()
      .map((day) => ({ day, events: this.read(day).length }));
  }
}

/** Credentials never belong in the record; a payload that carries something shaped like one is refused. */
const SECRETISH = /\b(secret|password|api[_-]?key|token)\b/i;
function refuseSecrets(e: RecordEvent): void {
  for (const k of Object.keys(e.payload)) if (SECRETISH.test(k)) throw new HttpError(400, `event ${e.id}: the record never holds credentials (payload field "${k}")`);
}

export function recordRoutes(ctx: ServiceContext, store: RecordStore): Route[] {
  return [
    {
      method: 'POST',
      path: '/v1/record',
      // Apps append with token.record, which opens nothing else; the master's own token works too.
      auth: { or: 'token.record' },
      handler: async (req: IncomingMessage) => {
        const parsed = RecordAppend.safeParse(await readJson(req));
        if (!parsed.success) throw new HttpError(400, parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
        for (const e of parsed.data.events) refuseSecrets(e);
        const { accepted, duplicates } = store.append(parsed.data.events);
        for (const event of accepted) ctx.publish('record', { type: 'record', event });
        if (accepted.length) ctx.log('record_append', { accepted: accepted.length, duplicates, apps: [...new Set(accepted.map((e) => e.app))] });
        return { status: 200, body: { accepted: accepted.length, duplicates } };
      },
    },
    {
      method: 'GET',
      path: '/v1/record',
      auth: true,
      handler: (req: IncomingMessage) => {
        const q = queryOf(req);
        const day = q.get('day');
        if (!day) return { status: 200, body: { root: store.root, days: store.days() } };
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new HttpError(400, 'day is YYYY-MM-DD (New York)');
        let events = store.read(day);
        for (const k of ['app', 'kind', 'symbol', 'account'] as const) {
          const v = q.get(k);
          if (v) events = events.filter((e) => String(e[k] ?? '') === v);
        }
        return { status: 200, body: { day, events } };
      },
    },
  ];
}
