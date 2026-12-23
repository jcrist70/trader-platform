/**
 * One replay of a recorded session through tradeTutor v01's or tradeAgent v01's own practice stack, at one
 * speed, on the virtual clock (0.11.2, ADR-0017). The stack is wired the way each app's deskRuntime wires it:
 * BarReplayer → HistoricQuoteSource → FillEngineCore → HistoricOrderAdapter, with the replayer's tick feeding
 * the session clock. A fixed list of clicks at session times (the same at every speed) drives the engine.
 *
 * What is recorded: each fill (side, quantity, price, the session time it happened), each cancel, and the two
 * clocks the apps stamp records with: the replayed session time, and this machine's time (what each app's own
 * ledger writes for openedAt/closedAt). The bars and ticks the replayer emitted are counted and hashed too.
 */
import { createHash } from 'node:crypto';
import { VirtualClock } from './clock.ts';

export interface TapeTrade {
  tMs: number;
  p: number;
  s: number;
}
export interface TapeBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}
export interface Session {
  symbol: string;
  day: string;
  bars: TapeBar[];
  trades: TapeTrade[];
}
export interface Click {
  /** Session time, HH:MM:SS ET. */
  at: string;
  do: 'long' | 'short' | 'flatten';
  qty?: number;
  tol?: number;
}
export interface SpeedRun {
  app: 'tutor' | 'agent';
  speed: number;
  fillDelaySec: number;
  /** Wall time the replay took on the virtual clock. */
  wallMs: number;
  ticks: number;
  bars: number;
  /** Hash of every bar and tick the replayer emitted (what the chart was shown). */
  tapeHash: string;
  /** `stamped`: the time the app's ledger writes on the row: the session time when the engine passes one, else this machine's clock (seconds into the replay). */
  events: { what: string; side?: string; qty?: number; price?: number; session: string; stamped?: string }[];
  /** Hash of the trading decisions and their session times. */
  decisionHash: string;
  /** Hash of the record as the app's ledger would stamp it (with this machine's clock). */
  recordHash: string;
}

const v01 = (rel: string) => import(new URL(`../v01/${rel}`, import.meta.url).href);
const sha = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0, 16);
const WALL_START = Date.parse('2026-12-22T20:00:00Z');

/** The New York offset on that day ('-04:00' or '-05:00'). */
export function etOffset(day: string): string {
  const noon = new Date(`${day}T12:00:00Z`);
  const ny = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'shortOffset' }).formatToParts(noon).find((p) => p.type === 'timeZoneName')!.value;
  return ny === 'GMT-4' ? '-04:00' : '-05:00';
}
const etMs = (day: string, hms: string) => Date.parse(`${day}T${hms}${etOffset(day)}`);
const etClock = (ms: number) => new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(ms) + '.' + String(ms % 1000).padStart(3, '0');

export async function runAtSpeed(app: 'tutor' | 'agent', session: Session, clicks: Click[], speed: number, fillDelaySec: number): Promise<SpeedRun> {
  const replay = await v01(`${app}/packages/market-replay/src/index.ts`);
  const hist = await v01(`${app}/packages/adapter-historic/src/index.ts`);
  const fe = await v01(`${app}/packages/fill-engine/src/FillEngineCore.ts`);

  const clock = new VirtualClock(WALL_START);
  clock.install();
  const events: SpeedRun['events'] = [];
  const shown: unknown[] = [];
  let ticks = 0;
  let bars = 0;
  let simNowMs = session.bars[0]!.time * 1000;
  const stamp = (given?: number) => (given != null ? `session ${etClock(given)}` : `machine +${((Date.now() - WALL_START) / 1000).toFixed(2)} s`);
  const px = (n: number) => Number(n.toFixed(4));
  try {
    const quotes = new hist.HistoricQuoteSource();
    const orders = new hist.HistoricOrderAdapter(() => simNowMs, { event: () => {} }, 0);
    orders.setFillDelaySimMs(fillDelaySec * 1000);
    type Row = { id: string; symbol: string; side: 'long' | 'short'; qty: number; entryAvg: number; status: 'open' | 'closed' };
    const rows: Row[] = [];
    const ledger = {
      createFromFill: (i: { symbol: string; side: 'long' | 'short'; qty: number; entryAvg: number; openedAtMs?: number }) => {
        const row: Row = { id: `r${rows.length + 1}`, symbol: i.symbol, side: i.side, qty: i.qty, entryAvg: i.entryAvg, status: 'open' };
        rows.push(row);
        events.push({ what: 'open', side: i.side, qty: i.qty, price: px(i.entryAvg), session: etClock(simNowMs), stamped: stamp(i.openedAtMs) });
        return { id: row.id };
      },
      closeFromFill: (i: { rowId: string; qty: number; exitAvg: number; closedAtMs?: number }) => {
        const row = rows.find((r) => r.id === i.rowId)!;
        row.status = 'closed';
        events.push({ what: 'close', side: row.side, qty: i.qty, price: px(i.exitAvg), session: etClock(simNowMs), stamped: stamp(i.closedAtMs) });
      },
      listOpen: () => rows.filter((r) => r.status === 'open'),
      get: (id: string) => rows.find((r) => r.id === id) ?? null,
    };
    const core = new fe.FillEngineCore(quotes, orders, new hist.HistoricSessionClock(), ledger, { event: () => {} }, {
      notify: () => {},
      orderState: (e: { state: string; message?: string }) => {
        if (e.state === 'canceled') events.push({ what: `cancel (${e.message ?? ''})`, session: etClock(simNowMs) });
      },
      ledgerChanged: () => {},
    });
    core.start();
    const pending = clicks.map((c) => ({ ...c, ms: etMs(session.day, c.at), done: false }));
    const click = (c: (typeof pending)[number]) => {
      c.done = true;
      const req = { symbol: session.symbol, qty: c.qty ?? 100, tol: c.tol ?? 0.02, allowPartialFill: true };
      const p = c.do === 'long' ? core.placeLong(req) : c.do === 'short' ? core.placeShort(req) : core.flatten();
      void p.then((r: { ok: boolean; error?: string }) => {
        if (!r.ok) events.push({ what: `${c.do} refused (${r.error})`, session: etClock(simNowMs) });
      });
    };
    let finished = false;
    const replayer = new replay.BarReplayer({
      onBar: (bar: TapeBar, partial: boolean) => {
        if (!partial) bars++;
        shown.push([bar.time, bar.open, bar.high, bar.low, bar.close, bar.volume, partial]);
      },
      onTickPrice: (symbol: string, refPrice: number, atMs: number) => {
        simNowMs = atMs;
        ticks++;
        shown.push([atMs, refPrice]);
        quotes.updateFromTick(symbol, refPrice, atMs);
        for (const c of pending) if (!c.done && atMs >= c.ms) click(c);
      },
      onSimNow: (ms: number) => {
        simNowMs = ms;
      },
      onState: (st: { playing: boolean; index: number }) => {
        if (!st.playing && st.index >= session.bars.length) finished = true;
      },
      onRevealReset: () => {},
      log: () => {},
    });
    const byBar = replay.attachSipTradesToBars(session.bars.map((b) => ({ ...b, symbol: session.symbol })), session.trades, '1Min');
    replayer.load(session.symbol, session.day, session.bars.map((b) => ({ ...b, symbol: session.symbol })), byBar, '1Min');
    quotes.updateFromTick(session.symbol, session.bars[0]!.open, session.bars[0]!.time * 1000);
    replayer.setSpeed(speed);
    replayer.play();
    await clock.run({ done: () => finished });
    // Let a delayed fill drain (the adapter checks every 50 ms of wall time).
    await clock.run({ untilMs: Date.now() + 1000 });
    replayer.dispose();
    orders.dispose();
    core.stop();
    const decisions = events.map(({ stamped: _s, ...e }) => e);
    return {
      app,
      speed: Math.max(0.25, Math.min(speed, 100)),
      fillDelaySec,
      wallMs: Date.now() - WALL_START,
      ticks,
      bars,
      tapeHash: sha(shown),
      events,
      decisionHash: sha(decisions),
      recordHash: sha(events),
    };
  } finally {
    clock.uninstall();
  }
}
