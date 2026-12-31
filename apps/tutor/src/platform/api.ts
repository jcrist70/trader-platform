/**
 * tradeTutor's `window.tt`, on the platform (0.16.1, ADR-0021, ADR-0023). In tradeTutor v01 these calls went to
 * its Electron main process, which replayed bars with modelled ticks and filled orders itself. Here:
 *  - The session is the master's replay of the recorded day (trades, quotes and bars as they arrived), at
 *    1×, 2×, 5×, 10×, 30×, with pause. A day not in the store is offered for fetching from Alpaca history (a
 *    popup), stored permanently as a history fill, then loaded. Load starts it paused at 09:30 ET; Reset, Select Bar and Reveal All
 *    start it again, paused, at the chosen time.
 *  - Candles are built from the replayed trades as they arrive: the forming one updates on every trade and is
 *    finished when the next minute's first trade arrives. The recorded bars seed the indicators at Load.
 *  - Orders go to the order engine's built-in `sim` account, which fills against the replay (the master's
 *    simulator): Long / Short as a limit at the replayed touch at the click (the ask, the bid); Flatten closes
 *    the symbol at market. Stop loss / take profit, Arm and fill delay are not on the platform yet (REVIEW.md).
 *  - The ledger is the sim account's lots and pairs; row tags go to the platform's record.
 */
import { createClient } from '@tp/client';
import type { HistoryJob, LotsView, MarketEvent, Order, OrdersEvent, ReplayStatus, StreamEvent } from '@tp/contracts';
import type {
  ChartBar,
  CsipOpenFileResult,
  CsipSaveFileResult,
  FootprintBar,
  LedgerRow,
  Notification,
  OrderRequest,
  OrderStateEvent,
  PlaceOrderResult,
  Quote,
  ReplayLoadResult,
  ReplayStatePayload,
  Side,
  TradeTutorApi,
} from '../../packages/shared/src/index.ts';
import { domFetchDialog, type FetchDialog } from './fetchDialog.ts';
import * as map from './mapping.ts';

export interface Wiring {
  master: { base: string; token: string };
  engine?: { base: string; token: string };
  version?: string;
  /** The fetch-and-load popup (tests pass their own); default: the page's dialog. */
  fetchDialog?: FetchDialog;
  /** The screen named on its orders and record lines (0.25.0): Trade Agent runs on this same replay and sim account. */
  screen?: 'tutor' | 'agent';
}

const SIM = 'sim';
const NOT_YET = (what: string): PlaceOrderResult => ({ ok: false, error: `${what} is not on the platform yet (apps/tutor/REVIEW.md). Nothing was sent.` });

/** Orders sent for a strategy (0.28.0): the record names it (id@version). Trade Agent's; the Tutor's are the person's. */
export interface StrategyOrders {
  ordersBy(strategy: string): Pick<TradeTutorApi['orders'], 'placeLong' | 'placeShort' | 'flatten'>;
}

export function platformTutor(w: Wiring): TradeTutorApi & StrategyOrders & { close(): void } {
  const screen = w.screen ?? 'tutor';
  const master = createClient({ baseUrl: w.master.base, token: w.master.token });
  const engine = w.engine ? createClient({ baseUrl: w.engine.base, token: w.engine.token }) : undefined;
  const call = async <T>(base: { base: string; token: string }, method: string, path: string, body?: unknown, by?: string): Promise<T> => {
    const r = await fetch(base.base + path, { method, headers: { authorization: `Bearer ${base.token}`, 'x-tp-screen': screen, ...(by ? { 'x-tp-strategy': by } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const out = (await r.json().catch(() => ({}))) as T & { detail?: string; error?: string };
    if (!r.ok) throw new Error(out.detail ?? out.error ?? `HTTP ${r.status}`);
    return out;
  };
  const sim = (path: string) => `${path}${path.includes('?') ? '&' : '?'}profile=${SIM}`;

  // ------------------------------------------------------------ session state
  let symbol = '';
  let date = '';
  let feed: 'sip' | 'iex' | undefined;
  let sessionBars: ChartBar[] = [];
  let rth: ChartBar[] = [];
  let status: ReplayStatus = { type: 'replay', state: 'off' };
  let forming: ChartBar | null = null;
  const tick = new map.TickRule();
  let holdUntil = 0;
  let held: { bar: ChartBar; footprint: FootprintBar } | null = null;
  let holdTimer: ReturnType<typeof setTimeout> | undefined;
  // The screen is drawn at most once a frame (0.22.3): at 5× or 30× a busy day sends hundreds of trades and quotes
  // a second, and drawing each one made a slower computer fall behind the replay, so Pause, the clock and the
  // candles lagged. Every trade still counts (candles, footprint, tick rule); only the drawing is coalesced. Finished
  // candles and the replay's state go out at once.
  /** When Pause was pressed, until the master's paused status arrives (0.22.3). */
  let pausing = 0;
  let frame: { bar?: { bar: ChartBar; footprint: FootprintBar }; simNow?: { simNowMs: number; countdownSec: number }; quote?: Quote } = {};
  let frameAsked = false;
  const nextFrame = (f: () => void) => (typeof requestAnimationFrame === 'function' && typeof document !== 'undefined' && !document.hidden ? requestAnimationFrame(() => f()) : setTimeout(f, 50));
  const flush = () => {
    frameAsked = false;
    const f = frame;
    frame = {};
    if (f.bar) emit(subs.bar, { bar: f.bar.bar, partial: true, footprint: f.bar.footprint });
    if (f.simNow) emit(subs.simNow, f.simNow);
    if (f.quote) emit(subs.quote, f.quote);
  };
  const soon = () => {
    if (frameAsked) return;
    frameAsked = true;
    nextFrame(flush);
  };
  const livePartial = (bar: ChartBar, footprint: FootprintBar) => {
    const wait = holdUntil - Date.now();
    if (wait <= 0) {
      frame.bar = { bar, footprint };
      return soon();
    }
    held = { bar, footprint };
    if (!holdTimer)
      holdTimer = setTimeout(() => {
        holdTimer = undefined;
        if (held) frame.bar = held;
        held = null;
        soon();
      }, wait);
  };
  let lastTrade: number | undefined;
  let lastQuote: Quote | null = null;
  let speed = 1;

  // ------------------------------------------------------------ ledger state
  let lots: Pick<LotsView, 'lots' | 'pairs'> = { lots: [], pairs: [] };
  const ctx: map.RowContext = { fillSession: new Map(), tags: new Map() };
  const mine = new Map<string, { side: Side; label: string }>();
  let recordingOn: boolean | undefined;
  /** Events for an order whose send has not returned yet: passed on once it has. */
  const waiting = new Map<string, { event: string; order: Order }[]>();

  const subs = {
    bar: new Set<(p: { bar: ChartBar; partial: boolean }) => void>(),
    quote: new Set<(q: Quote) => void>(),
    order: new Set<(e: OrderStateEvent) => void>(),
    ledger: new Set<(rows: LedgerRow[]) => void>(),
    notify: new Set<(n: Notification) => void>(),
    replay: new Set<(s: ReplayStatePayload) => void>(),
    simNow: new Set<(p: { simNowMs: number; countdownSec: number }) => void>(),
    reveal: new Set<(p: { bars: ChartBar[] }) => void>(),
  };
  const on = <T>(set: Set<(v: T) => void>, cb: (v: T) => void) => (set.add(cb), () => void set.delete(cb));
  const emit = <T>(set: Set<(v: T) => void>, v: T) => set.forEach((cb) => cb(v));
  const notice = (kind: Notification['kind'], message: string) => emit(subs.notify, { id: crypto.randomUUID(), kind, message, ts: Date.now() });
  const rows = () => map.ledger(lots, { ...ctx, sessionDate: date || undefined, speed });
  const pushReplay = () => {
    if (!symbol) return;
    const p = map.replayState(status, rth, symbol, date);
    emit(subs.replay, p);
    if (status.clock) emit(subs.simNow, { simNowMs: Date.parse(status.clock), countdownSec: p.countdownSec });
  };

  // ------------------------------------------------------------ the replay, from the master's market channel
  const marketSub = master.subscribe('market', {
    onEvent: (e: StreamEvent) => {
      const m = e.data as MarketEvent | ReplayStatus;
      if (m.type === 'replay') {
        // Status sent before a Pause can still be on its way: it does not undo the pause on the screen.
        if (pausing && m.state === 'playing' && Date.now() - pausing < 3000) status = { ...m, state: 'paused' };
        else {
          if (m.state !== 'playing') pausing = 0;
          status = m;
        }
        if (m.speed) speed = m.speed;
        pushReplay();
        return;
      }
      if (!symbol || status.state === 'off' || !('symbol' in m) || m.symbol !== symbol) return;
      // The Tutor shows the recorded session only (0.24.1): an event the replay did not play (the live market,
      // after a restart of the master ended the replay) or of another day is never taken.
      if (!('replay' in m) || m.replay !== true) return;
      if (m.type === 'trade') {
        const ts = Date.parse(m.ts);
        if (map.etDay(ts) !== date) return;
        lastTrade = m.price;
        const next = map.formBar(forming, symbol, m.price, m.size, ts);
        // A new minute: the previous candle is finished, from the trades it was built from, with its tick-rule
        // buy/sell split. (The recorded bar for it arrives later on the replay, after newer candles are drawn.)
        if (forming && next.time !== forming.time) {
          const done = { ...forming, partial: false };
          // The finished candle replaces whatever partial of it was waiting for the next frame.
          if (frame.bar && frame.bar.bar.time === done.time) delete frame.bar;
          emit(subs.bar, { bar: done, partial: false, footprint: map.footprint(done, tick.buy, tick.sell, tick.count) });
          // The screen keeps one live bar: if the new minute's first tick came in the same instant, it would
          // replace the finished candle before the indicators commit it, and every EMA would restart from the
          // price. Hold the new minute's ticks back for a moment (0.16.6).
          holdUntil = Date.now() + 60;
        }
        tick.trade(m.price, m.size, ts);
        forming = next;
        livePartial(forming, map.footprint(forming, tick.buy, tick.sell, tick.count));
        frame.simNow = { simNowMs: ts, countdownSec: 60 - Math.floor((ts / 1000) % 60) };
        soon();
      } else if (m.type === 'quote') {
        if (map.etDay(Date.parse(m.ts)) !== date) return;
        lastQuote = map.quote(m, feed, lastTrade);
        frame.quote = lastQuote;
        soon();
      }
    },
    // The master started again: its replay is gone (0.24.1). The session stops here instead of going on with
    // whatever the master sends next.
    onReset: (r) => {
      if (r.reason !== 'new-boot' || !symbol || status.state === 'off') return;
      status = { type: 'replay', state: 'off' };
      pausing = 0;
      pushReplay();
      notice('error', 'The services restarted, so the replay stopped. Press Load to start the session again.');
    },
  });

  // ------------------------------------------------------------ the sim account, from the order engine
  const refreshLots = async () => {
    if (!w.engine) return;
    try {
      lots = await call<LotsView>(w.engine, 'GET', sim('/v1/lots'));
      emit(subs.ledger, rows());
    } catch {
      /* the sim account is not live yet */
    }
  };
  const stateOf = (event: string): OrderStateEvent['state'] | null =>
    event === 'new' || event === 'accepted' ? 'submitted' : event === 'fill' ? 'filled' : event === 'partial_fill' ? 'partial' : event === 'rejected' ? 'rejected' : event === 'canceled' || event === 'expired' ? 'canceled' : null;
  const ordersSub = engine?.subscribe('orders', {
    onEvent: (e: StreamEvent) => {
      const o = e.data as OrdersEvent;
      if (o.profileId !== SIM) return;
      if (o.type === 'lots') {
        lots = o.view;
        emit(subs.ledger, rows());
      } else if (o.type === 'notice') notice(o.level === 'error' ? 'error' : 'info', o.text);
      else if (o.type === 'order') {
        if ((o.event === 'fill' || o.event === 'partial_fill') && status.clock) ctx.fillSession.set(o.order.id, Date.parse(status.clock));
        if (mine.has(o.order.id)) passOn(o.event, o.order);
        else {
          const list = waiting.get(o.order.id) ?? [];
          list.push({ event: o.event, order: o.order });
          waiting.set(o.order.id, list);
          setTimeout(() => waiting.delete(o.order.id), 10_000);
        }
      }
    },
  });
  function passOn(event: string, order: Order): void {
    const state = stateOf(event);
    const m = mine.get(order.id);
    if (!state || !m) return;
    const o = { order };
    {
        emit(subs.order, {
          orderId: o.order.id,
          state,
          symbol: o.order.symbol,
          side: m.side,
          message: state === 'filled' ? `${m.label} filled ${o.order.filledQty} @ ${o.order.filledAvgPrice?.toFixed(2)}` : `${m.label}`,
          filledQty: o.order.filledQty,
          filledAvgPrice: o.order.filledAvgPrice ?? null,
          ts: Date.now(),
        });
        if (state === 'filled') notice('filled', `${m.label} filled ${o.order.filledQty} @ ${o.order.filledAvgPrice?.toFixed(2)}`);
    }
  }
  const sent = (orderId: string, side: Side, label: string) => {
    mine.set(orderId, { side, label });
    for (const e of waiting.get(orderId) ?? []) passOn(e.event, e.order);
    waiting.delete(orderId);
  };
  void refreshLots();

  // Row tags live in the platform's record (app tutor, kind note); today's are read back at start.
  const tagsFromRecord = async () => {
    try {
      const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
      const rec = await call<{ events: { payload: { rowId?: string; tags?: Partial<LedgerRow> } }[] }>(w.master, 'GET', `/v1/record?day=${day}&app=tutor&kind=note`);
      for (const ev of rec.events) if (ev.payload.rowId && ev.payload.tags) ctx.tags.set(ev.payload.rowId, { ...(ctx.tags.get(ev.payload.rowId) ?? {}), ...ev.payload.tags });
      emit(subs.ledger, rows());
    } catch {
      /* no record yet */
    }
  };
  void tagsFromRecord();

  // ------------------------------------------------------------ replay control
  const start = async (fromMs: number | null, revealed: ChartBar[]) => {
    forming = null;
    tick.reset();
    held = null;
    frame = {};
    pausing = 0;
    clearTimeout(holdTimer);
    holdTimer = undefined;
    await call(w.master, 'POST', '/v1/replay/start', { day: date, ...(feed ? { feed } : {}), symbols: [symbol], speed, paused: true, ...(fromMs != null ? { from: map.etHms(fromMs) } : {}) });
    // Bars revealed by Select Bar or Reveal All get their buy/sell split from the master (tick rule, the day's
    // recorded trades, up to the replay clock).
    let footprints: FootprintBar[] | undefined;
    if (revealed.length) {
      try {
        const dv = await call<{ tick: { time: number; buyVol: number; sellVol: number; tradeCount: number }[] }>(w.master, 'GET', `/v1/market/dualvol?symbol=${encodeURIComponent(symbol)}&replay=1`);
        const byTime = new Map(dv.tick.map((t) => [t.time, t]));
        footprints = revealed.flatMap((b) => {
          const t = byTime.get(b.time);
          return t ? [map.footprint(b, t.buyVol, t.sellVol, t.tradeCount)] : [];
        });
      } catch {
        /* the panes stay empty for these bars */
      }
    }
    emit(subs.reveal, { bars: revealed, ...(footprints ? { footprints } : {}) });
  };
  // Select Bar and Reset rewind the practice account too (0.16.7, owner): fills made since this Load whose
  // replay time is after the new position are undone, and orders still working are canceled.
  let loadedAt = new Date().toISOString();
  const rewind = async (toMs: number) => {
    if (!w.engine) return;
    const r = await call<{ undone: string[]; canceled: string[]; view: LotsView }>(w.engine, 'POST', sim('/v1/lots/rewind'), { to: new Date(toMs).toISOString(), since: loadedAt });
    lots = r.view;
    emit(subs.ledger, rows());
    if (r.undone.length) notice('info', `Rewound: ${r.undone.length} trade${r.undone.length === 1 ? '' : 's'} after this bar undone${r.canceled.length ? `, ${r.canceled.length} working order${r.canceled.length === 1 ? '' : 's'} canceled` : ''}.`);
  };
  const ok = async (f: () => Promise<unknown>) => {
    try {
      await f();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  };

  const entry = async (side: Side, req: OrderRequest, by?: string): Promise<PlaceOrderResult> => {
    if (!w.engine) return { ok: false, error: 'No order engine is connected to this page. Open it with pnpm tutor.' };
    const q = lastQuote;
    if (!q || q.symbol !== req.symbol.toUpperCase()) return { ok: false, error: 'No replayed quote yet: Load and Play first. Nothing was sent.' };
    // A strategy's entry (0.28.0) may pay up to Tol past the touch, so it fills when the price has moved a little; the
    // simulator still fills it at the touch it finds. A person's click is at the touch, as before (Tol is shelved there).
    const past = by ? Math.max(0, req.tol || 0) : 0;
    const limitPrice = Math.round((side === 'long' ? q.ask + past : q.bid - past) * 100) / 100;
    try {
      const { order } = await call<{ order: Order }>(w.engine, 'POST', sim('/v1/orders'), { symbol: q.symbol, side: side === 'long' ? 'buy' : 'sell', qty: req.qty, type: 'limit', limitPrice, intent: 'entry', allowPartialFill: req.allowPartialFill, clientTs: new Date().toISOString() }, by);
      sent(order.id, side, `${side.toUpperCase()} ${req.qty} ${q.symbol} @ ${limitPrice.toFixed(2)}`);
      return { ok: true, orderId: order.id };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  };

  const flatten = async (by?: string): Promise<PlaceOrderResult> => {
    if (!w.engine) return { ok: false, error: 'No order engine is connected.' };
    try {
      const r = await call<{ order: Order }>(w.engine, 'POST', sim('/v1/lots/flatten'), { symbol, clientTs: new Date().toISOString() }, by);
      sent(r.order.id, r.order.side === 'sell' ? 'long' : 'short', `FLATTEN ${symbol}`);
      return { ok: true, orderId: r.order.id };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  };

  /** A Load that failed, with the days that can be loaded for the symbol (0.16.3: a date with no recording). */
  const withRecordedDays = async (message: string, want: string): Promise<string> => {
    try {
      const r = await call<{ days: { feed: string; day: string; symbols: string[] }[] }>(w.master, 'GET', '/v1/replay');
      const days = r.days.filter((d) => d.symbols.includes(want)).sort((a, b) => b.day.localeCompare(a.day));
      if (!days.length) return `${message}. Nothing is recorded for ${want} yet.`;
      return `${message}. Recorded days for ${want}: ${days.slice(0, 12).map((d) => `${d.day} (${d.feed.toUpperCase()})`).join(', ')}${days.length > 12 ? ', …' : ''}.`;
    } catch {
      return message;
    }
  };

  /**
   * A loaded day with no pre-market bars (0.16.6): fetch that day's 04:00–09:30 ET 1-minute bars from history
   * (a few hundred bars, stored for good like any fill) so the indicators start warmed up, then load again.
   * Undefined when they cannot be had (no key, none traded): the day loads without them.
   */
  const warmup = async (req: { symbol: string; date: string }): Promise<ReplayLoadResult | undefined> => {
    const want = req.symbol.trim().toUpperCase();
    try {
      const plan = await call<{ gaps: { kinds?: string[] }[] }>(w.master, 'GET', `/v1/history?feed=${feed}&day=${req.date}&symbols=${want}&warmup=1`);
      if (!plan.gaps.some((g) => g.kinds?.length === 1 && g.kinds[0] === 'bars')) return undefined;
      notice('info', `Fetching ${want}'s pre-market bars for ${req.date} so the indicators start warmed up…`);
      let job = await call<HistoryJob>(w.master, 'POST', '/v1/history/fill', { feed, day: req.date, symbols: [want], warmup: true });
      const until = Date.now() + 60_000;
      while ((job.state === 'queued' || job.state === 'running') && Date.now() < until) {
        await new Promise((r) => setTimeout(r, 500));
        job = await call<HistoryJob>(w.master, 'GET', `/v1/history?id=${encodeURIComponent(job.id)}`);
      }
      if (job.state !== 'done') return undefined;
      const again = await loadDay(req);
      return again.ok ? again : undefined;
    } catch {
      return undefined;
    }
  };

  /** Load a stored day: the master's day bars, then its replay, paused at 09:30 ET. */
  const loadDay = async (req: { symbol: string; date: string }): Promise<ReplayLoadResult> => {
    try {
      const want = req.symbol.trim().toUpperCase();
      const day = await call<{ feed: 'sip' | 'iex'; bars: { t: string; o: number; h: number; l: number; c: number; v: number }[] }>(w.master, 'GET', `/v1/replay/bars?day=${req.date}&symbol=${want}`);
      symbol = want;
      date = req.date;
      feed = day.feed;
      sessionBars = day.bars.map((b) => map.chartBar(want, b));
      const open = sessionBars.length ? map.rthOpenSec(sessionBars[0]!.time) : 0;
      rth = sessionBars.filter((b) => b.time >= open);
      lastQuote = null;
      lastTrade = undefined;
      await start(open * 1000, []);
      loadedAt = new Date().toISOString();
      return {
        ok: true,
        symbol,
        date,
        barCount: rth.length,
        bars: [],
        sessionBars,
        warmupCount: sessionBars.length - rth.length,
        feedLabel: feed === 'iex' ? 'IEX (degraded)' : 'SIP',
        timeframe: '1Min',
        lrMinutes: [],
        lrMeta: { quotes: 0, truncated: false, classified: 0, unclassified: 0, error: 'Lee–Ready by minute is not on the platform tutor yet' },
      };
    } catch (err) {
      return { ok: false, error: await withRecordedDays((err as Error).message, req.symbol.trim().toUpperCase()) };
    }
  };

  const download = (name: string, text: string) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  return {
    ordersBy: (strategy) => ({ placeLong: (req) => entry('long', req, strategy), placeShort: (req) => entry('short', req, strategy), flatten: () => flatten(strategy) }),
    close: () => {
      marketSub.close();
      ordersSub?.close();
    },
    getMode: async () => 'historic',
    replay: {
      load: async (req): Promise<ReplayLoadResult> => {
        const first = await loadDay(req);
        if (first.ok && first.warmupCount === 0) return (await warmup(req)) ?? first;
        if (first.ok || !/nothing recorded/.test(first.error ?? '')) return first;
        // Not in the store: offer to fetch it from history, store it for good, and load it (0.16.4).
        const want = req.symbol.trim().toUpperCase();
        const dialog = w.fetchDialog ?? domFetchDialog();
        let feedNow: 'iex' | 'sip' = 'sip';
        let recorded: string[] = [];
        try {
          feedNow = (await call<{ feed: 'iex' | 'sip' }>(w.master, 'GET', '/v1/recorder')).feed;
          // A past day is SIP for everyone (platform 0.20.2): Alpaca refuses only the last 15 minutes of SIP to a
          // plan without it, so a whole earlier day comes in full SIP, whatever the live feed is.
          const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
          if (req.date < today) feedNow = 'sip';
          const r = await call<{ days: { feed: string; day: string; symbols: string[] }[] }>(w.master, 'GET', '/v1/replay');
          recorded = r.days.filter((d) => d.symbols.includes(want)).sort((a, b) => b.day.localeCompare(a.day)).map((d) => `${d.day} (${d.feed.toUpperCase()})`);
        } catch {
          /* offer anyway */
        }
        if (!(await dialog.ask({ symbol: want, day: req.date, feed: feedNow, recorded }))) return first;
        try {
          dialog.progress(`Asking Alpaca for ${want} on ${req.date}…`);
          let job = await call<HistoryJob>(w.master, 'POST', '/v1/history/fill', { feed: feedNow, day: req.date, symbols: [want], warmup: true });
          while (job.state === 'queued' || job.state === 'running') {
            dialog.progress(`${want} ${req.date} (${feedNow.toUpperCase()}): ${job.counts.trades.toLocaleString('en-US')} trades, ${job.counts.quotes.toLocaleString('en-US')} quotes, ${job.counts.bars} bars so far, stored as they arrive.`);
            await new Promise((r) => setTimeout(r, 700));
            job = await call<HistoryJob>(w.master, 'GET', `/v1/history?id=${encodeURIComponent(job.id)}`);
          }
          if (job.state === 'failed') throw new Error(job.error ?? 'the fetch failed');
          if (!job.counts.trades) throw new Error(`Alpaca has no ${want} trades on ${req.date} (${feedNow.toUpperCase()}): a weekend, a market holiday, or a day ${want} did not trade.`);
          dialog.progress(`Stored ${job.counts.trades.toLocaleString('en-US')} trades, ${job.counts.quotes.toLocaleString('en-US')} quotes and ${job.counts.bars} bars. Loading…`);
          const second = await loadDay(req);
          dialog.done();
          return second;
        } catch (err) {
          const message = (err as Error).message;
          await dialog.fail(message);
          return { ok: false, error: message };
        }
      },
      // The buttons answer at once (0.22.3); the master's own status follows on the market channel.
      play: () => ok(async () => {
        await call(w.master, 'POST', '/v1/replay/control', { action: 'resume' });
        pausing = 0;
        if (status.state === 'paused') ((status = { ...status, state: 'playing' }), pushReplay());
      }),
      // Pause says why when it cannot (0.22.2): it used to fail silently.
      pause: () =>
        ok(async () => {
          const before = status;
          if (status.state === 'playing') ((pausing = Date.now()), (status = { ...status, state: 'paused' }), pushReplay());
          try {
            await call(w.master, 'POST', '/v1/replay/control', { action: 'pause' });
          } catch (err) {
            pausing = 0;
            status = before;
            pushReplay();
            throw err;
          }
        }),
      reset: () =>
        ok(async () => {
          const at = rth.length ? rth[0]!.time * 1000 : null;
          await start(at, []);
          if (at != null) await rewind(at - 1);
        }),
      seek: (barIndex: number) =>
        ok(async () => {
          const i = Math.max(0, Math.min(barIndex, rth.length));
          const at = i < rth.length ? rth[i]!.time * 1000 : rth[rth.length - 1]!.time * 1000 + 59_000;
          await start(at, rth.slice(0, i));
          await rewind(at);
        }),
      revealAll: () =>
        ok(async () => {
          const last = rth[rth.length - 1];
          if (!last) throw new Error('No session loaded');
          // The end of the last minute, or the tape's last event when it ends inside that minute (0.24.1).
          const end = status.end ? Date.parse(status.end) : NaN;
          await start(Math.min(last.time * 1000 + 59_000, Number.isFinite(end) ? end : Infinity), rth.slice());
        }),
      setSpeed: async (n: number) => {
        const allowed = [1, 2, 5, 10, 30];
        speed = allowed.includes(n) ? n : 1;
        await call(w.master, 'POST', '/v1/replay/control', { action: 'speed', speed }).catch(() => undefined);
        return { ok: true };
      },
      // The platform replays the recorded ticks themselves; there are no modelled intra-bar ticks to set.
      setIntraBarTicks: async () => ({ ok: true }),
    },
    orders: {
      placeLong: (req) => entry('long', req),
      placeShort: (req) => entry('short', req),
      placeBracketLong: async () => NOT_YET('Stop loss / take profit'),
      placeBracketShort: async () => NOT_YET('Stop loss / take profit'),
      attachProtective: async () => NOT_YET('Arming an exit'),
      flatten: () => flatten(),
      cancel: async (orderId: string) => {
        if (!w.engine) return { ok: false, error: 'No order engine is connected.' };
        try {
          await call(w.engine, 'POST', sim('/v1/orders/cancel'), { id: orderId });
          return { ok: true, orderId };
        } catch (err) {
          return { ok: false, error: (err as Error).message };
        }
      },
      // The simulator fills on arrival (ADR-0023); a fill delay is under review (REVIEW.md).
      setFillDelayMaxSec: async () => ({ ok: true }),
    },
    ledger: {
      list: async () => (await refreshLots(), rows()),
      // Clear (0.16.6): the sim account's closed pairs go; open lots stay. The record is not touched.
      clear: async () => {
        if (!w.engine) return { ok: false, error: 'No order engine is connected.' };
        try {
          const r = await call<{ cleared: number; view: LotsView }>(w.engine, 'POST', sim('/v1/lots/clear'));
          lots = r.view;
          emit(subs.ledger, rows());
          return { ok: true, cleared: r.cleared };
        } catch (err) {
          return { ok: false, error: (err as Error).message };
        }
      },
      patchTags: async (rowId, patch) => {
        const tags = { ...(ctx.tags.get(rowId) ?? {}), ...(patch as Partial<LedgerRow>) };
        ctx.tags.set(rowId, tags);
        emit(subs.ledger, rows());
        if (recordingOn === false) return { ok: true }; // not recording: kept on screen only
        try {
          await call(w.master, 'POST', '/v1/record', {
            events: [{ id: `${screen}-${crypto.randomUUID()}`, app: screen, appVersion: w.version ?? '', account: SIM, kind: 'note', ts: new Date().toISOString(), ...(symbol ? { symbol } : {}), payload: { rowId, tags: patch } }],
          });
          return { ok: true };
        } catch (err) {
          return { ok: false, error: `Tag kept on screen but not recorded: ${(err as Error).message}` };
        }
      },
    },
    strategies: async () => (await call<{ strategies: { id: string; spec: { name: string } }[] }>(w.master, 'GET', '/v1/strategies')).strategies.map((s) => ({ id: s.id, name: s.spec.name })),
    // Recording on or off for the sim account (0.16.6); a broker account is always recorded.
    recording: {
      get: async () => {
        if (!w.engine) return true;
        const r = await call<{ recording: boolean }>(w.engine, 'GET', sim('/v1/record-mode'));
        recordingOn = r.recording;
        return r.recording;
      },
      set: async (on: boolean) => {
        if (!w.engine) return { ok: false, error: 'No order engine is connected.' };
        try {
          const r = await call<{ recording: boolean }>(w.engine, 'POST', sim('/v1/record-mode'), { recording: on });
          recordingOn = r.recording;
          return { ok: true, recording: r.recording };
        } catch (err) {
          return { ok: false, error: (err as Error).message };
        }
      },
    },
    onBar: (cb) => on(subs.bar, cb),
    onQuote: (cb) => on(subs.quote, cb),
    onOrderState: (cb) => on(subs.order, cb),
    onLedger: (cb) => on(subs.ledger, cb),
    onNotify: (cb) => on(subs.notify, cb),
    onReplayState: (cb) => on(subs.replay, cb),
    onSimNow: (cb) => on(subs.simNow, cb),
    onRevealReset: (cb) => on(subs.reveal, cb),
    onProtectiveLevels: () => () => undefined,
    csip: {
      saveFile: async (req): Promise<CsipSaveFileResult> => {
        download(req.defaultName, req.content);
        return { ok: true, path: req.defaultName };
      },
      openFile: (req) =>
        new Promise<CsipOpenFileResult>((resolve) => {
          const input = document.createElement('input');
          input.type = 'file';
          input.accept = req.filters.flatMap((f) => f.extensions.map((e) => `.${e}`)).join(',');
          input.onchange = async () => {
            const f = input.files?.[0];
            resolve(f ? { ok: true, fileName: f.name, content: await f.text() } : { ok: false, canceled: true });
          };
          input.oncancel = () => resolve({ ok: false, canceled: true });
          input.click();
        }),
    },
  };
}
