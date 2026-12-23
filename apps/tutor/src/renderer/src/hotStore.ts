import type { ChartBar, Quote } from "@tt/shared";

type Listener = () => void;

/** Mutable hot store — last-write-wins; React via useSyncExternalStore snapshots. */
class HotStore {
  liveBar: ChartBar | null = null;
  quote: Quote | null = null;
  private version = 0;
  private listeners = new Set<Listener>();

  writeLiveBar(bar: ChartBar | null): void {
    this.liveBar = bar;
    this.bump();
  }

  writeQuote(q: Quote): void {
    this.quote = q;
    this.bump();
  }

  subscribe = (cb: Listener): (() => void) => {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  };

  getSnapshot = (): number => this.version;

  private bump(): void {
    this.version += 1;
    for (const cb of this.listeners) cb();
  }
}

export const hotStore = new HotStore();

/** Direct quote ref for TradeRail — never gated by React render. */
export const quoteRef: { current: Quote | null } = { current: null };
