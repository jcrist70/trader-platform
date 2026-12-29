/**
 * Trader's `window.api`, on the platform (0.15.0, ADR-0021). In Trader v01 these calls went to its Electron
 * main process, which talked to Alpaca itself; here market data comes from the master (fetched once for the
 * whole platform) and the account, lots and P/L from the order engine. The screens are unchanged.
 *
 * Orders (0.15.1) go through the order engine's own order path, as the desk's do, with none of Trader v01's
 * order rules yet: each of those is reviewed on its own before it is adopted (ADR-0021).
 *  - Long / Short: a limit order at the price on the button (the ask for Long, the bid for Short at the click),
 *    day order when partial fills are allowed, fill-or-kill when Full only. Tol, smart entry and advantage
 *    pricing are not applied.
 *  - Sell / Cover / Flatten: the order engine closes the lot, whole, at market.
 *  - Stop loss / take profit: not in the order engine yet; refused, nothing sent.
 */
import { createClient } from '@tp/client';
import type { DayPnl, LotsView, MarketBar, MarketEvent, OrdersEvent, StreamEvent } from '@tp/contracts';
import type { DualVolPack } from '../shared/dualVolume';
import type { Order } from '@tp/contracts';
import type { Account, ControlProfileSwitchPayload, LedgerRow, Notification, OrderRequest as TraderOrder, OrderResult, OrderStateEvent, Quote, SessionInfo, Side, TapePrint, Totals, TraderApi, TraderDefaults } from '../shared/types';
import * as map from './mapping';
import { buildLedgerExportPayload } from '../shared/ledgerExport';
import { buildFillJournalCsv } from '../shared/fillJournalCsv';

export interface Wiring {
  master: { base: string; token: string };
  engine?: { base: string; token: string };
}

const NO_PROTECTIVE: OrderResult = { ok: false, error: 'Stop loss and take profit are not in the platform’s order engine yet. Nothing was sent. Turn SL/TP off to send a plain order.' };
/** Today's date in New York (YYYY-MM-DD), the platform's trading day. */
const etToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const NO_ENGINE: OrderResult = { ok: false, error: 'No order engine is connected to this page. Nothing was sent. Open it with pnpm trader.' };
const NOT_HERE = (what: string) => ({ ok: false as const, error: `${what} is not part of the platform yet: the ledger is the order engine’s lots and pairs.` });

/** Trader's api, plus `close()` to stop its timers and streams (the page never calls it; tests do). */
export function platformApi(w: Wiring): TraderApi & { close(): void } {
  const master = createClient({ baseUrl: w.master.base, token: w.master.token });
  const engine = w.engine ? createClient({ baseUrl: w.engine.base, token: w.engine.token }) : undefined;
  const get = async <T>(base: { base: string; token: string }, path: string): Promise<T> => {
    const r = await fetch(base.base + path, { headers: { authorization: `Bearer ${base.token}`, 'x-tp-screen': 'trader' } });
    const body = (await r.json()) as T & { detail?: string; error?: string };
    if (!r.ok) throw new Error(body.detail ?? body.error ?? `HTTP ${r.status}`);
    return body;
  };
  const post = async <T>(base: { base: string; token: string }, path: string, body: unknown): Promise<T> => {
    const r = await fetch(base.base + path, { method: 'POST', headers: { authorization: `Bearer ${base.token}`, 'x-tp-screen': 'trader', 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const out = (await r.json()) as T & { detail?: string; error?: string };
    if (!r.ok) throw new Error(out.detail ?? out.error ?? `HTTP ${r.status}`);
    return out;
  };

  // ------------------------------------------------------------ state shared by the subscriptions
  let symbol = '';
  let lastQuote: Quote | null = null;
  let lots: Pick<LotsView, 'lots' | 'pairs'> = { lots: [], pairs: [] };
  let acct: Account | null = null;
  let pnl: DayPnl | null = null;
  const subs = {
    quote: new Set<(q: Quote | null) => void>(),
    tape: new Set<(p: TapePrint) => void>(),
    account: new Set<(a: Account) => void>(),
    ledger: new Set<(rows: LedgerRow[]) => void>(),
    session: new Set<(s: SessionInfo) => void>(),
    totals: new Set<(t: Totals) => void>(),
    notify: new Set<(n: Notification) => void>(),
    orderState: new Set<(e: OrderStateEvent) => void>(),
  };
  const on = <T>(set: Set<(v: T) => void>, cb: (v: T) => void) => (set.add(cb), () => void set.delete(cb));
  const emit = <T>(set: Set<(v: T) => void>, v: T) => set.forEach((cb) => cb(v));
  const pushTotals = () => emit(subs.totals, map.totals(lots, lastQuote, acct, pnl));
  const notice = (kind: Notification['kind'], message: string) => emit(subs.notify, { id: crypto.randomUUID(), kind, message, ts: Date.now() });

  // While the master replays a recorded day (the tutor, the desk), its market channel carries the replay, not the
  // live market (ADR-0013): the prices on this screen are then the replay's, so entries are refused (0.16.2).
  let replaying = false;
  const REPLAYING = 'A recorded session is replaying on this instance (the tutor or the desk), so the prices on this screen are the replay’s, not the market’s. Nothing was sent. Stop the replay to trade.';

  // Market data: the master's market channel, filtered to the symbol on screen.
  const marketSub = master.subscribe('market', {
    onEvent: (e: StreamEvent) => {
      const m = e.data as MarketEvent | { type: 'replay'; state: string };
      if (m.type === 'replay') {
        const was = replaying;
        replaying = m.state !== 'off';
        if (replaying && !was) notice('error', REPLAYING);
        return;
      }
      if (m.type === 'quote' && m.symbol === symbol) {
        lastQuote = map.quote(m);
        emit(subs.quote, lastQuote);
        pushTotals();
      } else if (m.type === 'trade' && m.symbol === symbol) emit(subs.tape, map.tapePrint(m));
    },
  });

  // Accounts (0.15.4): the order engine holds one account per broker profile; this page trades one at a time,
  // chosen with the switch in the Account card. `cur` is the profile id every engine call names (?profile=).
  let ids: string[] = [];
  let cur: string | undefined;
  const ep = (path: string) => (cur ? `${path}${path.includes('?') ? '&' : '?'}profile=${encodeURIComponent(cur)}` : path);
  const loadIds = async () => {
    if (!w.engine) return;
    try {
      const st = await get<{ profiles: { id: string; broker?: string; accepted: boolean; keys: string }[] }>(w.engine, '/v1/status');
      // Live Trader trades broker accounts; the simulator's account is the tutor's (0.16.0).
      ids = st.profiles.filter((p) => p.accepted && p.keys === 'present' && p.broker !== 'sim').map((p) => p.id);
      if (!cur || !ids.includes(cur)) cur = ids[0];
    } catch {
      /* no profiles yet */
    }
  };
  const ready = loadIds();

  // Account, lots, P/L and notices: the order engine's orders channel, and a first read of each.
  const refreshAccount = async () => {
    if (!w.engine) return;
    try {
      await ready;
      const b = await get<{ account?: Parameters<typeof map.account>[0] }>(w.engine, ep('/v1/broker'));
      if (b.account) emit(subs.account, (acct = map.account(b.account)));
    } catch {
      /* the broker is not connected yet; the header keeps its last values */
    }
  };
  const refreshLots = async () => {
    if (!w.engine) return;
    try {
      await ready;
      lots = await get<LotsView>(w.engine, ep('/v1/lots'));
      emit(subs.ledger, map.ledger(lots));
      pushTotals();
    } catch {
      /* not connected yet */
    }
  };
  const ordersSub = engine?.subscribe('orders', {
    onEvent: (e: StreamEvent) => {
      const o = e.data as OrdersEvent;
      if (o.profileId && o.profileId !== cur) return; // another account's event
      if (o.type === 'account') emit(subs.account, (acct = map.account(o.account)));
      else if (o.type === 'lots') {
        lots = o.view;
        emit(subs.ledger, map.ledger(lots));
        pushTotals();
      } else if (o.type === 'pnl') {
        pnl = o.pnl;
        pushTotals();
      } else if (o.type === 'notice') notice(o.level === 'error' ? 'error' : 'info', o.text);
      else if (o.type === 'order') orderEvent(o.event, o.order);
    },
  });
  // Order states for the screen's pending order. Only orders sent from this page are passed on, with the side of
  // the position they act on (a sell is a short entry or a long exit); an event that arrives before the send
  // returns waits for it, and events for orders sent elsewhere (the desk) are left to the lots.
  const mine = new Map<string, { side: Side; label: string }>();
  const waiting = new Map<string, { event: string; order: Order }[]>();
  const stateOf = (event: string): OrderStateEvent['state'] | null =>
    event === 'new' || event === 'accepted' || event === 'pending_new' ? 'submitted'
      : event === 'fill' ? 'filled'
      : event === 'canceled' || event === 'expired' || event === 'rejected' || event === 'done_for_day' ? 'canceled'
      : null;
  const passOn = (event: string, order: Order) => {
    const m = mine.get(order.id)!;
    if (event === 'partial_fill')
      return emit(subs.notify, { id: crypto.randomUUID(), kind: 'fill', message: `PARTIAL ${m.label}: ${order.filledQty} of ${order.qty} filled${order.filledAvgPrice ? ` @ ${order.filledAvgPrice.toFixed(2)}` : ''}`, ts: Date.now(), requiresAck: true, ackPriority: 'position' });
    const state = stateOf(event);
    if (!state) return;
    const message =
      state === 'filled' ? `Filled · ${m.label} ${order.filledQty}${order.filledAvgPrice ? ` @ ${order.filledAvgPrice.toFixed(2)}` : ''}`
        : state === 'canceled' ? `${event === 'rejected' ? 'Rejected by the broker' : event === 'expired' ? 'Expired' : 'Canceled'} · ${m.label}${order.filledQty ? ` (${order.filledQty} of ${order.qty} filled)` : ''}`
        : undefined;
    emit(subs.orderState, { orderId: order.id, state, symbol: order.symbol, side: m.side, ...(message ? { message } : {}) });
  };
  const orderEvent = (event: string, order: Order) => {
    if (mine.has(order.id)) return passOn(event, order);
    const list = waiting.get(order.id) ?? [];
    list.push({ event, order });
    waiting.set(order.id, list);
    setTimeout(() => waiting.delete(order.id), 10_000).unref?.();
  };
  const sent = (order: Order, side: Side, label: string): OrderResult => {
    mine.set(order.id, { side, label });
    for (const e of waiting.get(order.id) ?? []) passOn(e.event, e.order);
    waiting.delete(order.id);
    return { ok: true, orderId: order.id };
  };
  const send = async (body: Record<string, unknown>): Promise<Order> => (await post<{ order: Order }>(w.engine!, ep('/v1/orders'), { ...body, clientTs: new Date().toISOString() })).order;
  const entry = async (side: Side, req: TraderOrder): Promise<OrderResult> => {
    if (!w.engine) return NO_ENGINE;
    if (replaying) return { ok: false, error: REPLAYING };
    const limitPrice = side === 'long' ? req.clickAsk : req.clickBid;
    if (!(limitPrice > 0)) return { ok: false, error: 'No quote at the click. Nothing was sent.' };
    try {
      const order = await send({ symbol: req.symbol.toUpperCase().trim(), side: side === 'long' ? 'buy' : 'sell', qty: req.qty, type: 'limit', limitPrice, intent: 'entry', allowPartialFill: req.allowPartialFill });
      return sent(order, side, `${side.toUpperCase()} ${req.qty} ${order.symbol} @ ${limitPrice.toFixed(2)}`);
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  };
  const exit = async (rowId: string): Promise<OrderResult> => {
    if (!w.engine) return NO_ENGINE;
    const lot = lots.lots.find((l) => l.id === rowId);
    if (!lot) return { ok: false, error: 'That row is not an open lot. Nothing was sent.' };
    try {
      const order = await send({ symbol: lot.symbol, side: lot.side === 'long' ? 'sell' : 'buy', qty: lot.qty, type: 'market', intent: 'exit', lotId: lot.id });
      return sent(order, lot.side, `${lot.side === 'long' ? 'SELL' : 'COVER'} ${lot.qty} ${lot.symbol} at market`);
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  };

  void refreshAccount();
  void refreshLots();
  const timers = [setInterval(() => void refreshAccount(), 15_000)];

  // The market clock, from the order engine (the broker's), checked every minute.
  const readSession = async (): Promise<SessionInfo> => {
    if (!w.engine) return { isOpen: false, nextOpen: null, nextClose: null };
    return map.session(await get<{ isOpen: boolean; nextOpen: string | null; nextClose: string | null }>(w.engine, ep('/v1/clock')));
  };
  timers.push(setInterval(() => void readSession().then((s) => emit(subs.session, s)).catch(() => undefined), 60_000));

  const defaults = async (): Promise<TraderDefaults> => {
    await loadIds();
    const partial = lots && 'allowPartialFillDefault' in lots ? Boolean((lots as LotsView).allowPartialFillDefault) : true;
    const profiles = map.profiles(ids.length ? ids : ['none']);
    const n = Math.max(1, ids.indexOf(cur ?? '') + 1);
    const p = profiles[n - 1]!;
    return {
      symbol: 'RGTI',
      qty: 1000,
      tol: 0.01,
      allowPartialFill: partial,
      inflightLock: true,
      smartEntryPricing: false,
      entrySampleMs: 0,
      advantageEntry: false,
      advantageTimeoutMs: 250,
      accountProfile: n,
      accountAccentColor: p.accentColor,
      accountHeaderBgColor: p.headerBgColor,
      accountLabel: p.label,
      controlProfile: n,
      availableProfiles: profiles,
    };
  };

  const fileDownload = (name: string, text: string, type = 'application/json') => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const filePick = () =>
    new Promise<File | null>((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.json,application/json';
      input.onchange = () => resolve(input.files?.[0] ?? null);
      input.oncancel = () => resolve(null);
      input.click();
    });

  return {
    close: () => {
      timers.forEach(clearInterval);
      marketSub.close();
      ordersSub?.close();
    },
    orderLong: (req) => entry('long', req),
    orderShort: (req) => entry('short', req),
    orderBracketLong: async () => NO_PROTECTIVE,
    orderBracketShort: async () => NO_PROTECTIVE,
    attachProtective: async () => NO_PROTECTIVE,
    orderCover: (rowId) => exit(rowId),
    orderSell: (rowId) => exit(rowId),
    orderCancel: async (orderId) => {
      if (!w.engine) return NO_ENGINE;
      try {
        await post(w.engine, ep('/v1/orders/cancel'), { id: orderId });
        return { ok: true, orderId };
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
    },
    ledgerCreate: async () => Promise.reject(new Error(NOT_HERE('Editing ledger rows').error)),
    ledgerUpdate: async () => Promise.reject(new Error(NOT_HERE('Editing ledger rows').error)),
    ledgerDelete: async () => Promise.reject(new Error(NOT_HERE('Deleting ledger rows').error)),
    ledgerClear: async () => Promise.reject(new Error(NOT_HERE('Clearing the ledger').error)),
    // Exports (0.15.3): the ledger in Trader v01's export format, and today's executions from the record as CSV.
    ledgerExport: async () => {
      await refreshLots();
      const rows = map.ledger(lots);
      fileDownload(`trader-ledger-${etToday()}.json`, JSON.stringify(buildLedgerExportPayload(rows), null, 2));
      return { ok: true, count: rows.length };
    },
    journalExport: async () => {
      try {
        const day = etToday();
        // This account's events only: the record holds every account's, the simulator's included (0.16.5).
        const rec = await get<{ events: map.RecordLine[] }>(w.master, `/v1/record?day=${day}${cur ? `&account=${encodeURIComponent(cur)}` : ''}`);
        await refreshLots();
        const entries = map.fillJournal(rec.events, lots.pairs);
        fileDownload(`trader-fills-${day}.csv`, buildFillJournalCsv(entries), 'text/csv');
        return { ok: true, count: entries.length };
      } catch (err) {
        return { ok: false, error: `Could not read today's record: ${(err as Error).message}` };
      }
    },
    ledgerImport: async () => NOT_HERE('Importing a ledger'),
    ledgerSync: async () => ({ ok: false, error: NOT_HERE('Sync with Alpaca').error }) as never,
    indicatorsExport: async (suggestedName, json) => (fileDownload(suggestedName.endsWith('.json') ? suggestedName : `${suggestedName}.json`, json), { ok: true }),
    indicatorsImport: async () => {
      const f = await filePick();
      return f ? { ok: true, json: await f.text(), fileName: f.name } : { ok: false, canceled: true };
    },
    ledgerList: async () => (await refreshLots(), map.ledger(lots)),
    accountGet: async () => {
      await refreshAccount();
      if (!acct) throw new Error('The order engine has no connected broker profile yet.');
      return acct;
    },
    sessionGet: readSession,
    defaultsGet: defaults,
    controlProfileList: async () => (await defaults()).availableProfiles,
    // The switch in the Account card: Trader's profile n is the n-th usable broker profile.
    controlProfileSet: async (n: number): Promise<ControlProfileSwitchPayload> => {
      await loadIds();
      const next = ids[n - 1];
      if (next && next !== cur) {
        cur = next;
        acct = null;
        pnl = null;
        lots = { lots: [], pairs: [] };
        mine.clear();
        await Promise.all([refreshAccount(), refreshLots(), get<DayPnl>(w.engine!, ep('/v1/pnl')).then((x) => (pnl = x)).catch(() => undefined)]);
        pushTotals();
      }
      const d = await defaults();
      return { profileId: d.controlProfile, ledger: map.ledger(lots), account: acct ?? map.account({ profileId: cur ?? 'none', account: 'paper', status: '', equity: 0, cash: 0, buyingPower: 0 }), totals: map.totals(lots, lastQuote, acct, pnl), accentColor: d.accountAccentColor, headerBgColor: d.accountHeaderBgColor, label: d.accountLabel };
    },
    symbolSet: async (next: string) => {
      symbol = next.toUpperCase().trim();
      lastQuote = null;
      emit(subs.quote, null);
      // The master records and streams what is watched; the symbol on screen is always watched.
      await post(w.master, '/v1/market/watch', { symbol, watch: true }).catch((err: Error) => notice('error', `Could not watch ${symbol}: ${err.message}`));
      const m = await get<{ latest: Record<string, { quote?: Parameters<typeof map.quote>[0] }>; replay?: { state: string } }>(w.master, '/v1/market').catch(() => undefined);
      if (m?.replay) replaying = m.replay.state !== 'off';
      const q = m?.latest[symbol]?.quote;
      if (q && symbol === next.toUpperCase().trim()) {
        lastQuote = map.quote(q);
        emit(subs.quote, lastQuote);
      }
    },
    chartBars: async (s: string) => (await get<{ bars: MarketBar[] }>(w.master, `/v1/market/bars?symbol=${encodeURIComponent(s)}`)).bars.map(map.chartBar),
    chartDualVol: async (s: string) => (await get<DualVolPack>(w.master, `/v1/market/dualvol?symbol=${encodeURIComponent(s)}`)).tick,
    chartDualVolPack: async (s: string) => get<DualVolPack>(w.master, `/v1/market/dualvol?symbol=${encodeURIComponent(s)}`),
    onQuote: (cb) => on(subs.quote, cb),
    onTapePrint: (cb) => on(subs.tape, cb),
    onAccount: (cb) => on(subs.account, cb),
    onOrderState: (cb) => on(subs.orderState, cb),
    onLedgerChanged: (cb) => on(subs.ledger, cb),
    onSession: (cb) => on(subs.session, cb),
    onTotals: (cb) => on(subs.totals, cb),
    onNotify: (cb) => on(subs.notify, cb),
    onProtectiveLevels: () => () => undefined,
    onControlProfileSwitched: () => () => undefined,
  };
}
