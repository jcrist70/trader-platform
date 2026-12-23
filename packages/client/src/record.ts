/**
 * Writes an app's events to the record (R1, ADR-0020) through the master, without ever getting in the way.
 *
 * - `send()` appends one line to a local spool file and returns; nothing on the caller's path waits.
 * - A timer posts what is spooled to the master's POST /v1/record; the spool is rewritten only after the master
 *   acknowledged, and the master ignores ids it already holds, so a resend after a restart is harmless.
 * - Failures are logged once per kind of failure, never thrown.
 *
 * The platform's order engine uses it for the desk; the tutor and the agent will use it the same way.
 */
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RecordEvent } from '@tp/contracts';
import { replaceFile } from '@tp/instance';

export type RecordKind = RecordEvent['kind'];
export interface RecordWriterOptions {
  app: RecordEvent['app'];
  appVersion: string;
  /** Which account or profile the events belong to (an id, never a key). */
  account: () => string;
  spoolDir: string;
  /** The master's base URL and a token that may append (token.record or the master's), or null if not running. */
  locate: () => { base: string; token: string } | null;
  log: (event: string, fields: Record<string, unknown>) => void;
  flushMs?: number;
}

const BATCH = 500;

export class RecordWriter {
  private readonly spool: string;
  private queue: RecordEvent[] = [];
  private timer: NodeJS.Timeout | undefined;
  private flushing = false;
  private lastProblem = '';
  readonly stats = { queued: 0, sent: 0, duplicates: 0, failures: 0 };

  constructor(private readonly opts: RecordWriterOptions) {
    mkdirSync(opts.spoolDir, { recursive: true });
    this.spool = join(opts.spoolDir, 'record-spool.jsonl');
    if (existsSync(this.spool))
      for (const line of readFileSync(this.spool, 'utf8').split('\n')) {
        if (!line) continue;
        try {
          this.queue.push(JSON.parse(line) as RecordEvent);
        } catch {
          /* a line cut short */
        }
      }
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.flush(), this.opts.flushMs ?? 1000);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  get waiting(): number {
    return this.queue.length;
  }

  /** `app` names the screen for this one line when it differs from the writer's (0.16.7: the order engine's lines). */
  send(kind: RecordKind, symbol: string | undefined, payload: Record<string, unknown>, id?: string, app: RecordEvent['app'] = this.opts.app): void {
    try {
      const event: RecordEvent = {
        id: id ?? `${app}-${randomUUID()}`,
        app,
        appVersion: this.opts.appVersion,
        account: this.opts.account(),
        kind,
        ts: new Date().toISOString(),
        ...(symbol ? { symbol: symbol.toUpperCase() } : {}),
        payload: JSON.parse(JSON.stringify(payload)) as Record<string, unknown>,
      };
      appendFileSync(this.spool, JSON.stringify(event) + '\n');
      this.queue.push(event);
      this.stats.queued++;
    } catch (err) {
      this.problem('record_queue_failed', (err as Error).message);
    }
  }

  async flush(): Promise<void> {
    if (this.flushing || !this.queue.length) return;
    this.flushing = true;
    try {
      const where = this.opts.locate();
      if (!where) return this.problem('record_master_away', 'the master is not running; events wait in the spool');
      while (this.queue.length) {
        const batch = this.queue.slice(0, BATCH);
        const res = await fetch(`${where.base}/v1/record`, { method: 'POST', headers: { authorization: `Bearer ${where.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ events: batch }), signal: AbortSignal.timeout(5000) });
        if (!res.ok) {
          this.stats.failures++;
          return this.problem('record_refused', `${res.status} ${(await res.text()).slice(0, 200)}`);
        }
        const r = (await res.json()) as { accepted: number; duplicates: number };
        this.stats.sent += r.accepted;
        this.stats.duplicates += r.duplicates;
        this.queue = this.queue.slice(batch.length);
        const tmp = `${this.spool}.${process.pid}.tmp`;
        writeFileSync(tmp, this.queue.map((e) => JSON.stringify(e)).join('\n') + (this.queue.length ? '\n' : ''));
        replaceFile(tmp, this.spool);
        this.lastProblem = '';
      }
    } catch (err) {
      this.stats.failures++;
      this.problem('record_unreachable', (err as Error).message);
    } finally {
      this.flushing = false;
    }
  }

  private problem(event: string, detail: string): void {
    if (event === this.lastProblem) return;
    this.lastProblem = event;
    this.opts.log(event, { detail, waiting: this.queue.length });
  }
}
