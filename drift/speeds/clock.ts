/**
 * A virtual clock for running a replay at any speed without waiting for it (0.11.2, ADR-0017).
 *
 * While installed, setTimeout, setInterval, their clears, Date.now() and new Date() read this clock. run()
 * jumps to each timer's due time in order, fires it, and lets every promise it settles run before the next
 * timer, so code that waits on timers behaves exactly as it would in real time, only without the waiting.
 * setImmediate and I/O are left alone (the clock uses the real setImmediate to drain promises).
 */
type Timer = { id: number; due: number; seq: number; fn: () => void; every?: number };

export class VirtualClock {
  now: number;
  private timers = new Map<number, Timer>();
  private nextId = 1;
  private seq = 0;
  private saved: Record<string, unknown> | null = null;
  fired = 0;

  constructor(startMs: number) {
    this.now = startMs;
  }

  install(): void {
    if (this.saved) return;
    const g = globalThis as Record<string, unknown>;
    this.saved = { setTimeout: g.setTimeout, clearTimeout: g.clearTimeout, setInterval: g.setInterval, clearInterval: g.clearInterval, Date: g.Date };
    const clock = this;
    const RealDate = Date;
    const delay = (ms: unknown) => {
      const n = Math.trunc(Number(ms));
      return Number.isFinite(n) && n >= 1 ? n : 1;
    };
    const handle = (id: number) => ({ id, unref: () => handle(id), ref: () => handle(id), hasRef: () => false, [Symbol.toPrimitive]: () => id });
    g.setTimeout = (fn: (...a: unknown[]) => void, ms?: number, ...args: unknown[]) => {
      const id = clock.nextId++;
      clock.timers.set(id, { id, due: clock.now + delay(ms), seq: clock.seq++, fn: () => fn(...args) });
      return handle(id);
    };
    g.setInterval = (fn: (...a: unknown[]) => void, ms?: number, ...args: unknown[]) => {
      const id = clock.nextId++;
      const every = delay(ms);
      clock.timers.set(id, { id, due: clock.now + every, seq: clock.seq++, fn: () => fn(...args), every });
      return handle(id);
    };
    const clear = (h: unknown) => {
      if (h == null) return;
      clock.timers.delete(typeof h === 'number' ? h : Number((h as { id: number }).id));
    };
    g.clearTimeout = clear;
    g.clearInterval = clear;
    class VDate extends RealDate {
      constructor(...a: unknown[]) {
        if (a.length === 0) super(clock.now);
        else super(...(a as [string]));
      }
      static override now(): number {
        return clock.now;
      }
    }
    g.Date = VDate;
  }

  uninstall(): void {
    if (!this.saved) return;
    Object.assign(globalThis, this.saved);
    this.saved = null;
    this.timers.clear();
  }

  private settle(): Promise<void> {
    return new Promise((r) => setImmediate(r));
  }

  /** Fires timers in time order until `done()` is true, nothing is left, or `untilMs` is passed. */
  async run(opts: { done?: () => boolean; untilMs?: number; maxEvents?: number } = {}): Promise<void> {
    const max = opts.maxEvents ?? 50_000_000;
    await this.settle();
    while (!opts.done?.()) {
      let next: Timer | undefined;
      for (const t of this.timers.values()) if (!next || t.due < next.due || (t.due === next.due && t.seq < next.seq)) next = t;
      if (!next) return;
      if (opts.untilMs != null && next.due > opts.untilMs) {
        this.now = opts.untilMs;
        return;
      }
      if (++this.fired > max) throw new Error(`virtual clock: more than ${max} timer events`);
      this.now = Math.max(this.now, next.due);
      if (next.every) Object.assign(next, { due: this.now + next.every, seq: this.seq++ });
      else this.timers.delete(next.id);
      next.fn();
      await this.settle();
    }
  }
}
