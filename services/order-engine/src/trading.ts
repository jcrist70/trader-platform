/**
 * Trading in the order engine (ADR-0001, the money path).
 *
 * Picks the broker profile, applies the mode guard and the rules and risk gate, sends orders, follows the
 * account's trade updates, keeps the lot book (lots.ts, ADR-0012), reconciles it with the broker
 * continuously, and writes the execution journal — append-only, one file per New York trading date,
 * written only here (P4). Every order is journaled with the client's click time, when it was sent, when
 * the broker acknowledged it, and each fill.
 *
 * Reconciliation (owner, 2026-12-21: "all discrepancies must auto-reconcile"): every 2 s in the first
 * 15 minutes of the session, while any order is working, or while a discrepancy is open; every 5 s
 * otherwise. Each pass reads today's orders and positions from the broker, applies any fill the stream
 * did not report (priced from the broker's own averages), takes in fills made by other programs on the
 * account, and compares the lots with the broker's positions. Any difference is announced at once on the
 * `orders` channel and clears by itself when the broker's reports catch up.
 */
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type Account,
  type BrokerProfile,
  type DayPnl,
  type LotsView,
  type Order,
  OrderRequest,
  type OrdersEvent,
  type Position,
  type ReconcileState,
} from '@tp/contracts';
import { cellUser, readServiceRecord, replaceFile } from '@tp/instance';
import { RecordWriter, type RecordKind } from '@tp/client/record';
import { HttpError, queryOf, readJson, type Route, type ServiceContext } from '@tp/service-kit';
import { AlpacaTrading, BrokerError, type BrokerKeys, type FillActivity, normOrder, type TradeUpdate, TradeUpdatesStream, tradingStreamUrl } from './broker/alpaca.ts';
import { type BookState, type Change, LotBook } from './lots.ts';
import { AsyncLocalStorage } from 'node:async_hooks';

type ScreenName = 'desk' | 'trader' | 'tutor' | 'agent';
/** The screen behind the request being handled (0.16.7): the x-tp-screen header, desk when absent. */
const screenNow = new AsyncLocalStorage<ScreenName>();
const screenOf = (req: { headers: Record<string, string | string[] | undefined> }): ScreenName => {
  const h = String(req.headers['x-tp-screen'] ?? '').toLowerCase();
  return h === 'trader' || h === 'tutor' || h === 'agent' ? h : 'desk';
};
/** The strategy behind the request (0.28.0): the x-tp-strategy header, id@version; none when a person sent it. */
const strategyNow = new AsyncLocalStorage<string | undefined>();
const strategyOf = (req: { headers: Record<string, string | string[] | undefined> }): string | undefined => {
  const h = String(req.headers['x-tp-strategy'] ?? '');
  return /^[A-Za-z0-9][\w.-]{0,79}@[\w.]{1,16}$/.test(h) ? h : undefined;
};
import { guardProfiles, loadPolicy, loadProfiles, withSim } from './profiles.ts';

/** What to do when no account is usable: on the Mac for the owner; in Settings for a family member (ADR-0027). */
const noProfile = (mode: string) =>
  cellUser()
    ? 'No Alpaca account yet. Add your own paper key in the community: Settings → Your Alpaca account.'
    : `No usable broker profile in ${mode.toUpperCase()}. Run: pnpm profiles add paper-1 --account paper, with keys from pnpm secrets import <.env> --broker paper-1`;

interface Risk {
  maxQty: number;
  maxNotional: number;
}
const DEFAULT_RISK: Risk = { maxQty: 1000, maxNotional: 50_000 };
const TERMINAL = new Set(['filled', 'canceled', 'expired', 'rejected', 'done_for_day', 'replaced']);

const etFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
export const etDate = (d = new Date()) => etFmt.format(d);
const dayOf = (iso: string) => etFmt.format(new Date(iso.replace(/(\.\d{3})\d+/, '$1')));

/** Midnight New York time today, as RFC 3339 UTC (for "today's orders"). */
function etMidnightIso(): string {
  const day = etDate();
  const noon = new Date(`${day}T12:00:00Z`);
  const off = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'shortOffset' }).formatToParts(noon).find((p) => p.type === 'timeZoneName')?.value ?? 'GMT-5';
  const hours = Number(off.replace('GMT', '') || '0');
  return new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)), -hours)).toISOString();
}

/** 09:30–09:45 New York time on a weekday: the opening minutes, when reports lag most. */
function inOpeningMinutes(now = new Date()): boolean {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour12: false, hour: '2-digit', minute: '2-digit', weekday: 'short' }).formatToParts(now).map((x) => [x.type, x.value]),
  );
  const mins = (Number(p.hour) % 24) * 60 + Number(p.minute);
  return p.weekday !== 'Sat' && p.weekday !== 'Sun' && mins >= 570 && mins < 585;
}

interface Active {
  profile: BrokerProfile;
  broker: AlpacaTrading;
  stream: TradeUpdatesStream;
}

/** Which part of the record each journal line belongs to (ADR-0020). */
const RECORD_KIND: Record<string, RecordKind> = {
  request: 'decision',
  flatten_request: 'decision',
  flatten_all_request: 'decision',
  cancel_request: 'decision',
  sent: 'order-state',
  accepted: 'order-state',
  refused: 'order-state',
  broker_error: 'order-state',
  update: 'order-state',
  flatten_all_sent: 'order-state',
  lot_opened: 'journal',
  lot_filled: 'journal',
  pair_closed: 'journal',
  unmatched_exit: 'journal',
};

export class Trading {
  private active: Active | undefined;
  private state: { state: 'idle' | 'connecting' | 'live' | 'error'; message?: string } = { state: 'idle' };
  private refreshTimer: NodeJS.Timeout | undefined;
  private pickTimer: NodeJS.Timeout | undefined;
  private reconcileTimer: NodeJS.Timeout | undefined;
  private saveTimer: NodeJS.Timeout | undefined;
  private stopped = false;
  private readonly sentAt = new Map<string, { clientTs?: string; sentTs: string }>();
  private readonly book: LotBook;
  /** The simulator account's rewind points (0.16.7): the lot book just before each order's first fill. */
  private marks: { orderId: string; state: BookState }[] = [];
  private readonly stateFile: string;
  private reconcile: ReconcileState = { state: 'in-sync', checkedAt: new Date().toISOString(), symbols: [] };
  private bootstrapped: boolean;
  /** The record (R1, ADR-0020): every journal line also goes to the master's record, in the background. */
  private readonly record: RecordWriter;

  /**
   * Accounts (0.15.4): one Trading per broker profile. The first takes the first usable profile and keeps the
   * files it always had (state/lots.json, record/); each further account is pinned to its profile, with its
   * own lots (state/lots.<id>.json) and record spool (record/<id>/). See Accounts below.
   */
  private readonly pin: string | undefined;

  constructor(
    private readonly ctx: ServiceContext,
    private readonly env: NodeJS.ProcessEnv = process.env,
    opts: { profileId?: string } = {},
  ) {
    this.pin = opts.profileId;
    this.stateFile = join(ctx.root, 'state', this.pin ? `lots.${this.pin}.json` : 'lots.json');
    const saved = this.loadState();
    this.book = new LotBook(saved);
    this.bootstrapped = saved !== undefined;
    this.book.rollDay(etDate(), dayOf);
    this.record = new RecordWriter({
      app: 'desk',
      appVersion: ctx.version,
      account: () => this.active?.profile.id ?? 'none',
      spoolDir: this.pin ? join(ctx.root, 'record', this.pin) : join(ctx.root, 'record'),
      locate: () => {
        const master = readServiceRecord(ctx.root, 'master');
        const token = ctx.store.get('token.record');
        return master && token ? { base: `http://127.0.0.1:${master.port}`, token } : null;
      },
      log: (event, fields) => ctx.log(event, fields),
      flushMs: Number(env.TP_RECORD_FLUSH_MS ?? 1000),
    });
  }

  start(): () => void {
    this.record.start();
    this.pick();
    // Profiles and keys can change while the engine runs; look again while nothing is usable.
    this.pickTimer = setInterval(() => {
      if (!this.active) this.pick();
    }, Number(this.env.TP_PROFILE_POLL_MS ?? 10_000));
    this.scheduleReconcile(500);
    return () => {
      this.stopped = true;
      this.record.stop();
      clearInterval(this.pickTimer);
      clearTimeout(this.refreshTimer);
      clearTimeout(this.reconcileTimer);
      this.active?.stream.stop();
      this.saveNow();
    };
  }

  // ------------------------------------------------------------ state

  private loadState(): BookState | undefined {
    if (!existsSync(this.stateFile)) return undefined;
    try {
      return JSON.parse(readFileSync(this.stateFile, 'utf8')) as BookState;
    } catch (err) {
      this.ctx.log('lots_state_unreadable', { message: (err as Error).message });
      return undefined;
    }
  }

  private save(): void {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.saveNow(), 100);
  }

  private saveNow(): void {
    clearTimeout(this.saveTimer);
    mkdirSync(join(this.ctx.root, 'state'), { recursive: true });
    const tmp = `${this.stateFile}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.book.snapshot()));
    replaceFile(tmp, this.stateFile);
  }

  private allowPartialDefault(): boolean {
    const file = join(this.ctx.root, 'config', 'trading.json');
    if (!existsSync(file)) return true;
    try {
      const v = (JSON.parse(readFileSync(file, 'utf8')) as { defaultAllowPartialFill?: boolean }).defaultAllowPartialFill;
      return v !== false;
    } catch {
      return true;
    }
  }

  lotsView(): LotsView {
    return {
      lots: this.book.openLots(),
      pairs: this.book.pairsOn(etDate(), dayOf),
      reconcile: this.reconcile,
      allowPartialFillDefault: this.allowPartialDefault(),
    };
  }

  // ------------------------------------------------------------ profile

  private keysFor(p: BrokerProfile): BrokerKeys | undefined {
    if (p.broker === 'sim') {
      const token = this.ctx.store.get('token.record');
      return token ? { keyId: 'sim', secret: token } : undefined;
    }
    const raw = this.ctx.store.get(p.credentialRef);
    if (!raw) return undefined;
    try {
      const k = JSON.parse(raw) as BrokerKeys;
      return k.keyId && k.secret ? k : undefined;
    } catch {
      return undefined;
    }
  }

  /** The profile this account trades, once connected. */
  get activeId(): string | undefined {
    return this.active?.profile.id;
  }

  /** Ids of the profiles this mode accepts and has keys for, in profiles.json order (the simulator last). */
  usableIds(): string[] {
    return this.usable().map((u) => u.profile.id);
  }

  /** The profile an unpinned account takes: the first usable one that is not the simulator. */
  firstCandidate(): string | undefined {
    return this.usable().find((u) => u.profile.broker !== 'sim')?.profile.id;
  }

  private usable(): { profile: BrokerProfile; keys: BrokerKeys }[] {
    const profiles = withSim(this.ctx.mode, loadProfiles(this.ctx.root));
    const status = guardProfiles(this.ctx.mode, profiles, (ref) => this.ctx.store.get(ref) !== undefined, loadPolicy(this.ctx.root));
    return profiles
      .filter((p, i) => status[i]!.accepted)
      .map((p) => ({ profile: p, keys: this.keysFor(p) }))
      .filter((x): x is { profile: BrokerProfile; keys: BrokerKeys } => x.keys !== undefined);
  }

  private pick(): void {
    // The first account never takes the simulator: it is the desk's, and the desk trades a real account.
    const first = this.usable().find((u) => (this.pin ? u.profile.id === this.pin : u.profile.broker !== 'sim'));
    if (!first && this.pin) {
      this.setState('idle', `Profile ${this.pin} is not usable in ${this.ctx.mode.toUpperCase()} (pnpm profiles list).`);
      return;
    }
    if (!first) {
      this.setState('idle', noProfile(this.ctx.mode));
      return;
    }
    if (this.active?.profile.id === first.profile.id) return;
    // The simulator (0.16.0) is the master's, at its port, in Alpaca's own format.
    let env = this.env;
    if (first.profile.broker === 'sim') {
      const master = readServiceRecord(this.ctx.root, 'master');
      if (!master) {
        this.setState('idle', 'The simulator runs in the master; it is not running.');
        return;
      }
      const base = `http://127.0.0.1:${master.port}/sim`;
      env = { ...this.env, TP_ALPACA_TRADING_URL: base, TP_ALPACA_DATA_URL: base, TP_ALPACA_TRADING_STREAM_URL: `ws://127.0.0.1:${master.port}/sim/stream` };
    }
    this.active?.stream.stop();
    const broker = new AlpacaTrading(first.profile.id, first.profile.account, first.keys, env);
    const stream = new TradeUpdatesStream(
      tradingStreamUrl(first.profile.account, env),
      first.keys,
      (u) => this.onUpdate(u),
      (state, message) => {
        this.setState(state, message);
        if (state === 'live') this.scheduleReconcile(0); // catch up on anything missed while disconnected
      },
      this.ctx.log,
    );
    this.active = { profile: first.profile, broker, stream };
    stream.start();
    this.scheduleRefresh(0);
    this.scheduleReconcile(0);
  }

  private setState(state: 'idle' | 'connecting' | 'live' | 'error', message?: string): void {
    this.state = { state, ...(message ? { message } : {}) };
    this.publish({ type: 'broker', state, ...(message ? { message } : {}), ...(this.active ? { profileId: this.active.profile.id } : {}) });
  }

  /** Every event on the orders channel says which account it is about (0.15.4). */
  private publish(e: OrdersEvent): void {
    const id = this.active?.profile.id ?? this.pin;
    this.ctx.publish('orders', id && !('profileId' in e && e.profileId) ? { ...e, profileId: id } : e);
  }

  private notice(level: 'info' | 'warn' | 'error', text: string): void {
    this.journal('notice', { level, text });
    this.publish({ type: 'notice', level, text, ts: new Date().toISOString() });
  }

  private mark(orderId: string): void {
    if (this.active?.profile.broker !== 'sim' || this.marks.some((m) => m.orderId === orderId)) return;
    this.marks.push({ orderId, state: structuredClone(this.book.snapshot()) });
    if (this.marks.length > 2000) this.marks.shift();
  }

  /**
   * Rewind the simulator account to the replay time `to` (0.16.7): the simulator undoes its fills after `to`
   * (since `since`, the tutor's Load), and the lot book goes back to just before the earliest of them. The
   * record keeps every line (it is permanent); a `rewind` note names the undone orders so studies can leave
   * them out.
   */
  private async rewind(to: string, since: string): Promise<{ undone: string[]; canceled: string[]; view: LotsView }> {
    const a = this.active;
    if (a?.profile.broker !== 'sim') throw new HttpError(409, 'Only the simulator account can be rewound.');
    const r = await a.broker.simRewind(to, since);
    if (r.undone.length) {
      const i = this.marks.findIndex((m) => r.undone.includes(m.orderId));
      if (i >= 0) {
        this.book.restore(this.marks[i]!.state);
        this.marks = this.marks.slice(0, i);
      }
    }
    for (const id of [...r.undone, ...r.canceled]) {
      const l = this.book.linkByOrderId(id);
      if (l && !l.done) this.book.finish(l.clientOrderId);
    }
    this.journal('note', { note: `rewound to ${to}: ${r.undone.length} order${r.undone.length === 1 ? '' : 's'} undone, ${r.canceled.length} canceled`, rewind: { to, undone: r.undone, canceled: r.canceled } });
    this.lotsChanged();
    return { ...r, view: this.lotsView() };
  }

  private lotsChanged(): void {
    this.save();
    this.publish({ type: 'lots', view: this.lotsView() });
  }

  // ------------------------------------------------------------ journal

  private journal(kind: string, fields: Record<string, unknown>): void {
    const dir = join(this.ctx.root, 'journal');
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    // Which strategy, by the order (its later fills too), else by the request (0.28.0).
    const link = (fields.clientOrderId ? this.book.link(fields.clientOrderId as string) : undefined) ?? (fields.orderId ? this.book.linkByOrderId(fields.orderId as string) : undefined);
    const strategy = link ? link.strategy : strategyNow.getStore();
    if (strategy) fields = { ...fields, strategy };
    appendFileSync(join(dir, `${etDate()}.jsonl`), JSON.stringify({ ts: new Date().toISOString(), kind, account: this.active?.profile.id, ...(this.recording() ? {} : { unrecorded: true }), ...fields }) + '\n');
    if (!this.recording()) return;
    const request = fields.request as { symbol?: string } | undefined;
    // Which screen: the order's (its link keeps it for fills that come later), else the request's, else desk.
    const cid = fields.clientOrderId as string | undefined;
    const oid = fields.orderId as string | undefined;
    const screen = (cid ? this.book.link(cid)?.screen : undefined) ?? (oid ? this.book.linkByOrderId(oid)?.screen : undefined) ?? screenNow.getStore() ?? 'desk';
    this.record.send(RECORD_KIND[kind] ?? 'note', (fields.symbol as string | undefined) ?? request?.symbol, { kind, ...fields }, undefined, screen);
  }

  // ------------------------------------------------------------ recording switch (0.16.6)

  /**
   * Whether this account's orders and fills go to the platform's record. Always on for a broker account; the
   * simulator's account can turn it off for experiments (owner: "i dont always want to record my
   * experimentations"). Kept in state/record.<id>.json. The order engine's own journal (its operating log,
   * in the instance's journal folder) still gets every line, marked unrecorded.
   */
  private recordingOn: boolean | undefined;

  private recordingFile(): string {
    return join(this.ctx.root, 'state', `record.${this.active?.profile.id ?? this.pin ?? 'first'}.json`);
  }

  recording(): boolean {
    if (this.active?.profile.broker !== 'sim') return true;
    if (this.recordingOn === undefined) {
      try {
        this.recordingOn = (JSON.parse(readFileSync(this.recordingFile(), 'utf8')) as { on?: boolean }).on !== false;
      } catch {
        this.recordingOn = true;
      }
    }
    return this.recordingOn;
  }

  private setRecording(on: boolean): void {
    this.recordingOn = on;
    mkdirSync(join(this.ctx.root, 'state'), { recursive: true });
    const tmp = `${this.recordingFile()}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ on, at: new Date().toISOString() }));
    replaceFile(tmp, this.recordingFile());
  }

  private journalChange(cause: string, ch: Change, extra: Record<string, unknown> = {}): void {
    for (const l of ch.opened) this.journal('lot_opened', { cause, lotId: l.id, symbol: l.symbol, side: l.side, source: l.source, ...extra });
    for (const a of ch.added) this.journal('lot_filled', { cause, lotId: a.lot.id, qty: a.qty, price: a.price, lotQty: a.lot.qty, entryPrice: a.lot.entryPrice, ...extra });
    for (const p of ch.pairs) this.journal('pair_closed', { cause, ...p, ...extra });
    if (ch.unmatched > 0) this.journal('unmatched_exit', { cause, qty: ch.unmatched, ...extra });
  }

  // ------------------------------------------------------------ stream updates

  private onUpdate(u: TradeUpdate): void {
    const a = this.active;
    if (!a) return;
    const order = normOrder(u.order, a.profile.id);
    const sent = this.sentAt.get(order.clientOrderId);
    this.journal('update', {
      profileId: a.profile.id,
      event: u.event,
      orderId: order.id,
      clientOrderId: order.clientOrderId,
      symbol: order.symbol,
      side: order.side,
      status: order.status,
      brokerTs: u.timestamp,
      ...(u.qty != null ? { qty: u.qty } : {}),
      ...(u.price != null ? { price: u.price } : {}),
      ...(u.positionQty != null ? { positionQty: u.positionQty } : {}),
      ...(u.sessionTime ? { sessionTime: u.sessionTime } : {}),
      ...(sent ? { clientTs: sent.clientTs, sentTs: sent.sentTs } : {}),
    });
    this.publish({ type: 'order', event: u.event, order, ts: u.timestamp });

    let changed = false;
    if ((u.event === 'fill' || u.event === 'partial_fill') && u.qty != null && u.price != null) {
      this.mark(order.id);
      const ch = this.book.applyFill({
        clientOrderId: order.clientOrderId,
        orderId: order.id,
        symbol: order.symbol,
        side: order.side,
        qty: u.qty,
        price: u.price,
        ts: u.timestamp,
        cumQty: order.filledQty,
      });
      if (ch) {
        changed = true;
        this.journalChange('stream', ch, { orderId: order.id });
        if (this.book.link(order.clientOrderId)?.kind === 'external' && (ch.opened.length || ch.pairs.length)) {
          this.notice('warn', `${order.symbol}: ${order.side} ${u.qty} @ ${u.price} was filled by another program on this account; ${ch.pairs.length ? 'it closed lots oldest first' : 'it opened an external lot'}.`);
        }
        if (ch.unmatched > 0) this.notice('warn', `${order.symbol}: ${ch.unmatched} shares of ${order.side} @ ${u.price} found no lot yet; they will pair with the fill the broker has not reported.`);
        if (ch.lateMatched) this.notice('info', `${order.symbol}: ${ch.lateMatched} late-reported shares paired with an exit that was waiting for them.`);
      }
      this.publish({
        type: 'fill',
        orderId: order.id,
        symbol: order.symbol,
        side: order.side,
        qty: u.qty,
        price: u.price,
        ts: u.timestamp,
        ...(u.positionQty != null ? { positionQty: u.positionQty } : {}),
      });
      this.scheduleRefresh(250);
    }
    if (TERMINAL.has(order.status) || ['fill', 'canceled', 'expired', 'rejected', 'done_for_day'].includes(u.event)) {
      this.book.finish(order.clientOrderId);
      changed = true;
      if (u.event === 'rejected') this.notice('error', `${order.symbol} ${order.side} ${order.qty} was rejected by the broker.`);
    }
    if (changed) this.lotsChanged();
    this.scheduleReconcile(this.fastMs());
  }

  private scheduleRefresh(ms: number): void {
    clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => void this.refresh(), ms);
  }

  private async refresh(): Promise<void> {
    const a = this.active;
    if (!a) return;
    try {
      const [positions, account] = await Promise.all([a.broker.getPositions(), a.broker.getAccount()]);
      this.publish({ type: 'positions', positions });
      this.publish({ type: 'account', account });
      this.publish({ type: 'pnl', pnl: this.dayPnl(positions) });
    } catch (err) {
      this.ctx.log('broker_refresh_error', { message: (err as Error).message });
    }
  }

  // ------------------------------------------------------------ reconciliation

  private fastMs(): number {
    return Number(this.env.TP_RECONCILE_FAST_MS ?? 2000);
  }

  private scheduleReconcile(ms: number): void {
    if (this.stopped) return;
    clearTimeout(this.reconcileTimer);
    this.reconcileTimer = setTimeout(() => void this.reconcilePass(), ms);
  }

  private async reconcilePass(): Promise<void> {
    try {
      await this.reconcileOnce();
    } catch (err) {
      this.ctx.log('reconcile_error', { message: (err as Error).message });
    } finally {
      const fast = inOpeningMinutes() || this.book.workingLinks().length > 0 || this.reconcile.state !== 'in-sync' || this.book.unmatched.length > 0;
      this.scheduleReconcile(fast ? this.fastMs() : Number(this.env.TP_RECONCILE_SLOW_MS ?? 5_000));
    }
  }

  /** One pass: orders, then positions. Exposed for tests through POST /v1/lots/reconcile. */
  async reconcileOnce(): Promise<ReconcileState> {
    const a = this.active;
    if (!a) return this.reconcile;
    const [orders, positions] = await Promise.all([a.broker.getOrders('all', etMidnightIso()), a.broker.getPositions()]);
    const chronological = [...orders].sort((x, y) => (x.filledAt ?? x.createdAt).localeCompare(y.filledAt ?? y.createdAt) || x.createdAt.localeCompare(y.createdAt));

    // Executions the lots have not seen yet (a missed stream event, another program's fill, or the first
    // start of the day) are read from the account's fill history, so each piece keeps its own price and
    // time. Only fetched when something is missing.
    const missing = chronological.filter((o) => o.filledQty > ((this.book.link(o.clientOrderId) ?? this.book.linkByOrderId(o.id))?.appliedQty ?? 0));
    const pieces = missing.length || !this.bootstrapped ? await this.fillHistory(a) : new Map<string, FillActivity[]>();

    if (!this.bootstrapped) this.bootstrap(chronological, pieces);

    let changed = false;
    for (const o of chronological) {
      const link = this.book.link(o.clientOrderId) ?? this.book.linkByOrderId(o.id);
      if (!link && o.filledQty === 0) continue; // another program's order with nothing filled yet
      if (link?.done && link.appliedQty >= o.filledQty) continue;
      const fromHistory = this.applyHistory(link?.clientOrderId ?? o.clientOrderId, o, pieces.get(o.id));
      if (fromHistory) {
        changed = true;
        this.journalChange('reconcile', fromHistory.change, { orderId: o.id, recoveredQty: fromHistory.qty, source: 'fill_history' });
        this.noticeRecovered(o, fromHistory.qty, fromHistory.prices, fromHistory.change);
      }
      const r = this.book.applyOrderTotals({
        clientOrderId: link?.clientOrderId ?? o.clientOrderId,
        orderId: o.id,
        symbol: o.symbol,
        side: o.side,
        filledQty: o.filledQty,
        ...(o.filledAvgPrice != null ? { filledAvgPrice: o.filledAvgPrice } : {}),
        ts: o.filledAt ?? o.updatedAt ?? new Date().toISOString(),
        terminal: TERMINAL.has(o.status),
      });
      if (TERMINAL.has(o.status)) changed = true;
      if (!r) continue;
      changed = true;
      this.journalChange('reconcile', r, { orderId: o.id, recoveredQty: r.recoveredQty, price: r.price, source: 'order_totals' });
      this.noticeRecovered(o, r.recoveredQty, [r.price], r, ' (from the order total; the fill history did not have it yet)');
    }
    if (changed) this.lotsChanged();
    this.compare(positions, chronological);
    return this.reconcile;
  }

  /** Today's fill history grouped by order, oldest first; empty if the broker would not give it. */
  private async fillHistory(a: Active): Promise<Map<string, FillActivity[]>> {
    const by = new Map<string, FillActivity[]>();
    try {
      for (const f of await a.broker.getFills(etMidnightIso())) {
        const list = by.get(f.orderId) ?? [];
        list.push(f);
        by.set(f.orderId, list);
      }
    } catch (err) {
      this.ctx.log('fill_history_error', { message: (err as Error).message });
    }
    for (const list of by.values()) list.sort((x, y) => x.ts.localeCompare(y.ts) || (x.cumQty ?? 0) - (y.cumQty ?? 0));
    return by;
  }

  /**
   * Apply an order's executions from the fill history that the lots have not seen. Each piece carries its
   * position in the order (the running total), so pieces already applied from the stream are skipped.
   */
  private applyHistory(clientOrderId: string, o: Order, list: FillActivity[] | undefined): { qty: number; prices: number[]; change: Change } | undefined {
    if (!list?.length) return undefined;
    const before = (this.book.link(clientOrderId) ?? this.book.linkByOrderId(o.id))?.appliedQty ?? 0;
    const change: Change = { opened: [], added: [], pairs: [], unmatched: 0 };
    const prices: number[] = [];
    let cum = 0;
    for (const f of list) {
      cum += f.qty;
      this.mark(o.id);
      const ch = this.book.applyFill({ clientOrderId, orderId: o.id, symbol: o.symbol, side: o.side, qty: f.qty, price: f.price, ts: f.ts, cumQty: cum });
      if (!ch) continue;
      prices.push(f.price);
      change.opened.push(...ch.opened);
      change.added.push(...ch.added);
      for (const p of ch.pairs) if (!change.pairs.includes(p)) change.pairs.push(p);
      change.unmatched += ch.unmatched;
      if (ch.lateMatched) change.lateMatched = (change.lateMatched ?? 0) + ch.lateMatched;
    }
    const after = this.book.link(clientOrderId)?.appliedQty ?? 0;
    return after > before ? { qty: after - before, prices, change } : undefined;
  }

  private noticeRecovered(o: Order, qty: number, prices: number[], ch: Change, how = ''): void {
    if (!this.bootstrapped) return; // the first start says so once, in bootstrap
    const kind = (this.book.link(o.clientOrderId) ?? this.book.linkByOrderId(o.id))?.kind;
    const at = prices.length === 1 ? `@ ${prices[0]}` : `in ${prices.length} pieces @ ${prices.join(', ')}`;
    const what = ch.lateMatched
      ? `${ch.lateMatched} paired with the exit that was waiting for them`
      : ch.pairs.length
        ? 'it closed lots oldest first'
        : 'it opened a lot';
    this.notice(
      kind === 'external' ? 'warn' : 'info',
      kind === 'external'
        ? `${o.symbol}: ${o.side} ${qty} ${at} was filled by another program on this account and reported late; ${what}${how}.`
        : `${o.symbol}: recovered ${qty} shares the update stream missed (${o.side} ${at}, order ${o.id.slice(0, 8)}); ${what}${how}.`,
    );
  }

  /** First run with no lot state: import today's fills, piece by piece from the fill history, marked imported. */
  private bootstrap(orders: Order[], pieces: Map<string, FillActivity[]>): void {
    let n = 0;
    for (const o of orders) {
      if (o.filledQty <= 0 || o.filledAvgPrice == null) continue;
      this.book.registerEntry(o.clientOrderId, o.symbol, o.side); // replaced below by an imported link
      const link = this.book.link(o.clientOrderId)!;
      link.kind = 'imported';
      const h = this.applyHistory(o.clientOrderId, o, pieces.get(o.id));
      if (h) this.journalChange('import', h.change, { orderId: o.id, source: 'fill_history' });
      const ch = this.book.applyOrderTotals({
        clientOrderId: o.clientOrderId,
        orderId: o.id,
        symbol: o.symbol,
        side: o.side,
        filledQty: o.filledQty,
        filledAvgPrice: o.filledAvgPrice,
        ts: o.filledAt ?? o.createdAt,
        terminal: TERMINAL.has(o.status),
      });
      if (ch) this.journalChange('import', ch, { orderId: o.id });
      n++;
    }
    // Positions carried in from before today are not guessed: the lots only follow the broker's reports.
    this.bootstrapped = true;
    this.journal('lots_bootstrap', { orders: n });
    if (n) this.notice('info', `Lots started from today's ${n} earlier fills, marked imported.`);
    this.lotsChanged();
  }

  /**
   * Compare the lots with the broker's positions and say so at once when they differ. Nothing is
   * corrected here: corrections come only from the broker's own order reports (reconcileOnce), so the
   * lots change when a report explains a difference, and never from a guess.
   */
  private compare(positions: Position[], orders: Order[]): void {
    const now = Date.now();
    const symbols = new Set([...this.book.symbols(), ...positions.map((p) => p.symbol)]);
    const diffs = [...symbols]
      .map((symbol) => ({ symbol, broker: positions.find((p) => p.symbol === symbol)?.qty ?? 0, platform: this.book.netQty(symbol) }))
      .filter((d) => d.broker !== d.platform);
    const nowIso = new Date(now).toISOString();
    const working = diffs.some((d) => this.book.workingLinks(d.symbol).length > 0);
    const state: ReconcileState['state'] = !diffs.length ? 'in-sync' : working ? 'pending' : 'discrepancy';
    const prev = this.reconcile;
    const explained = new Set(orders.map((o) => o.symbol));
    const text = diffs
      .map((d) => (explained.has(d.symbol) ? `${d.symbol} broker ${d.broker} vs lots ${d.platform}` : `${d.symbol} broker ${d.broker} vs lots ${d.platform}, with no order today (held from before?); Flatten closes it`))
      .join('; ');
    this.reconcile = {
      state,
      checkedAt: nowIso,
      symbols: diffs,
      ...(state === 'discrepancy' ? { since: prev.state === 'discrepancy' && prev.since ? prev.since : nowIso } : {}),
      ...(state === 'discrepancy'
        ? { message: `Broker and lots disagree: ${text}. Waiting for the broker's reports; checking every ${this.fastMs() / 1000} s.` }
        : state === 'pending'
          ? { message: `Orders working: ${text}.` }
          : {}),
    };
    if (prev.state !== state || JSON.stringify(prev.symbols) !== JSON.stringify(diffs)) {
      this.journal('reconcile_state', { state, symbols: diffs });
      if (state === 'discrepancy') this.notice('error', this.reconcile.message!);
      if (prev.state === 'discrepancy' && state === 'in-sync') this.notice('info', 'Broker and lots agree again.');
      this.publish({ type: 'lots', view: this.lotsView() });
    }
  }

  // ------------------------------------------------------------ day P/L

  private dayPnl(positions: Position[]): DayPnl {
    const day = etDate();
    const pairs = this.book.pairsOn(day, dayOf);
    const lots = this.book.openLots();
    const symbols = [...new Set([...pairs.map((p) => p.symbol), ...lots.map((l) => l.symbol)])].sort();
    const perSymbol = symbols.map((symbol) => {
      const ps = pairs.filter((p) => p.symbol === symbol);
      const ls = lots.filter((l) => l.symbol === symbol);
      const price = positions.find((p) => p.symbol === symbol)?.currentPrice;
      const unrealized = price == null ? 0 : ls.reduce((a, l) => a + (l.side === 'long' ? price - l.entryPrice : l.entryPrice - price) * l.qty, 0);
      const closed = ps.reduce((a, p) => a + p.qty, 0);
      const openedToday = this.book.lots.filter((l) => l.symbol === symbol && dayOf(l.openedAt) === day).reduce((a, l) => a + l.entryQty, 0);
      return {
        symbol,
        realized: r2(ps.reduce((a, p) => a + p.pl, 0)),
        unrealized: r2(unrealized),
        closed,
        traded: closed + openedToday,
        openQty: ls.reduce((a, l) => a + (l.side === 'long' ? l.qty : -l.qty), 0),
      };
    });
    const realized = r2(perSymbol.reduce((a, s) => a + s.realized, 0));
    const unrealized = r2(perSymbol.reduce((a, s) => a + s.unrealized, 0));
    return { day, realized, unrealized, total: r2(realized + unrealized), perSymbol };
  }

  // ------------------------------------------------------------ rules and risk gate

  private risk(): Risk {
    const file = join(this.ctx.root, 'config', 'risk.json');
    if (!existsSync(file)) return DEFAULT_RISK;
    try {
      return { ...DEFAULT_RISK, ...(JSON.parse(readFileSync(file, 'utf8')) as Partial<Risk>) };
    } catch {
      return DEFAULT_RISK;
    }
  }

  private async gate(req: OrderRequest): Promise<{ active: Active } | { refuse: string; status: number }> {
    const a = this.active;
    if (!a) return { refuse: this.state.message ?? 'No usable broker profile.', status: 409 };
    if (req.profileId && req.profileId !== a.profile.id) {
      const ok = this.usable().some((u) => u.profile.id === req.profileId);
      return { refuse: ok ? `profile ${req.profileId} is usable but not active; only ${a.profile.id} trades in this rev` : `profile ${req.profileId} is not usable in ${this.ctx.mode.toUpperCase()}`, status: 409 };
    }
    if (req.type === 'limit' && req.limitPrice == null) return { refuse: 'a limit order needs a limit price', status: 422 };
    if (req.type === 'market' && req.limitPrice != null) return { refuse: 'a market order takes no limit price', status: 422 };
    if (req.extendedHours && !(req.type === 'limit' && req.timeInForce === 'day')) {
      return { refuse: 'extended hours needs a limit order with time in force day', status: 422 };
    }
    const allowPartial = req.allowPartialFill ?? this.allowPartialDefault();
    if (!allowPartial && req.extendedHours) return { refuse: 'Full only (fill-or-kill) cannot be used in extended hours; allow partial fills', status: 422 };
    if (req.intent === 'exit') return { active: a }; // closing a lot reduces risk; its size is the lot's
    const dir = this.book.refuseEntry(req.symbol, req.side);
    if (dir) return { refuse: dir, status: 422 };
    const r = this.risk();
    if (req.qty > r.maxQty) return { refuse: `quantity ${req.qty} is over this instance's limit of ${r.maxQty} shares per order (config/risk.json)`, status: 422 };
    const price = req.type === 'limit' ? req.limitPrice : await a.broker.latestPrice(req.symbol);
    if (price == null) return { refuse: `no current price for ${req.symbol} to check the order's value; use a limit order`, status: 422 };
    const notional = price * req.qty;
    if (notional > r.maxNotional) {
      return { refuse: `order value $${notional.toFixed(0)} is over this instance's limit of $${r.maxNotional} per order (config/risk.json)`, status: 422 };
    }
    return { active: a };
  }

  // ------------------------------------------------------------ sending

  private async send(
    a: Active,
    o: { symbol: string; side: 'buy' | 'sell'; qty: number; type: 'market' | 'limit'; limitPrice?: number; timeInForce: string; extendedHours: boolean; clientTs?: string },
    register: (clientOrderId: string) => void,
    what: string,
    clientOrderId = newClientOrderId(),
  ): Promise<Order> {
    register(clientOrderId); // before sending: a fill can arrive on the stream before the HTTP reply
    this.book.setScreen(clientOrderId, screenNow.getStore() ?? 'desk', strategyNow.getStore());
    const sentTs = new Date().toISOString();
    this.sentAt.set(clientOrderId, { ...(o.clientTs ? { clientTs: o.clientTs } : {}), sentTs });
    if (this.sentAt.size > 5000) this.sentAt.delete(this.sentAt.keys().next().value as string);
    this.journal('sent', { what, clientOrderId, clientTs: o.clientTs, sentTs, profileId: a.profile.id, account: a.profile.account, symbol: o.symbol, side: o.side, qty: o.qty, type: o.type, limitPrice: o.limitPrice, timeInForce: o.timeInForce });
    try {
      const order = await a.broker.placeOrder({ ...o, clientOrderId });
      this.book.setOrderId(clientOrderId, order.id);
      this.journal('accepted', { clientOrderId, orderId: order.id, status: order.status, ackTs: new Date().toISOString(), ackMs: Date.now() - Date.parse(sentTs) });
      this.lotsChanged();
      this.scheduleReconcile(this.fastMs());
      return order;
    } catch (err) {
      this.book.finish(clientOrderId);
      this.lotsChanged();
      this.journal('broker_error', { clientOrderId, what, message: (err as Error).message });
      if (err instanceof BrokerError) throw new HttpError(err.status === 403 || err.status === 422 ? 422 : 502, err.message);
      throw err;
    }
  }

  private async cancelWorking(a: Active, symbol?: string): Promise<void> {
    const open = (await a.broker.getOrders('open', etMidnightIso())).filter((o) => !symbol || o.symbol === symbol);
    if (!open.length) return;
    if (symbol) for (const o of open) await a.broker.cancelOrder(o.id).catch(() => undefined);
    else await a.broker.cancelAllOrders();
    const end = Date.now() + 3000;
    while (Date.now() < end) {
      const still = (await a.broker.getOrders('open', etMidnightIso())).filter((o) => !symbol || o.symbol === symbol);
      if (!still.length) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    await this.reconcileOnce(); // apply any fills that landed before the cancels, release lot locks
  }

  /** Close everything on one symbol at market: cancel its working orders, then the broker's whole position. */
  private async flattenSymbol(a: Active, symbol: string, clientTs?: string): Promise<Order | undefined> {
    await this.cancelWorking(a, symbol);
    const pos = (await a.broker.getPositions()).find((p) => p.symbol === symbol);
    if (!pos || pos.qty === 0) return undefined;
    const side = pos.qty > 0 ? 'sell' : 'buy';
    return this.send(
      a,
      { symbol, side, qty: Math.abs(pos.qty), type: 'market', timeInForce: 'day', extendedHours: false, ...(clientTs ? { clientTs } : {}) },
      (coid) => this.book.registerFlatten(coid, symbol, side, clientTs, Math.abs(pos.qty)),
      'flatten',
    );
  }

  // ------------------------------------------------------------ routes

  routes(): Route[] {
    const broker = () => {
      if (!this.active) throw new HttpError(409, this.state.message ?? 'No usable broker profile.');
      return this.active.broker;
    };
    const activeOr409 = () => {
      if (!this.active) throw new HttpError(409, this.state.message ?? 'No usable broker profile.');
      return this.active;
    };
    const wrap = async <T>(fn: () => Promise<T>) => {
      try {
        return await fn();
      } catch (err) {
        if (err instanceof BrokerError) throw new HttpError(502, err.message);
        throw err;
      }
    };
    const flattenOne = async (symbol: string, clientTs?: string) => {
      const a = activeOr409();
      this.journal('flatten_request', { symbol, clientTs, profileId: a.profile.id });
      const order = await wrap(() => this.flattenSymbol(a, symbol, clientTs));
      if (!order) throw new HttpError(404, `no open ${symbol} position`);
      return { status: 201, body: { order } };
    };
    const flattenAll = async (clientTs?: string) => {
      const a = activeOr409();
      this.journal('flatten_all_request', { clientTs, profileId: a.profile.id });
      await wrap(() => this.cancelWorking(a));
      const positions = await wrap(() => a.broker.getPositions());
      const results: { symbol: string; status: number; order?: Order; message?: string }[] = [];
      for (const p of positions) {
        try {
          const order = await this.flattenSymbol(a, p.symbol, clientTs);
          results.push({ symbol: p.symbol, status: 200, ...(order ? { order } : {}) });
        } catch (err) {
          results.push({ symbol: p.symbol, status: (err as HttpError).status ?? 500, message: (err as Error).message });
        }
      }
      this.journal('flatten_all_sent', { clientTs, results: results.map((r) => ({ symbol: r.symbol, status: r.status, orderId: r.order?.id, message: r.message })) });
      return { status: 201, body: { results } };
    };

    return [
      {
        method: 'GET',
        path: '/v1/broker',
        auth: true,
        handler: async () => {
          let account: Account | undefined;
          let accountError: string | undefined;
          if (this.active) {
            try {
              account = await this.active.broker.getAccount();
            } catch (err) {
              accountError = (err as Error).message;
            }
          }
          return {
            status: 200,
            body: {
              ...this.state,
              ...(this.active ? { profile: this.active.profile } : {}),
              ...(account ? { account } : {}),
              ...(accountError ? { accountError } : {}),
              risk: this.risk(),
              allowPartialFillDefault: this.allowPartialDefault(),
            },
          };
        },
      },
      { method: 'GET', path: '/v1/lots', auth: true, handler: () => ({ status: 200, body: this.lotsView() }) },
      // The broker's market clock, for the screens' session state (0.15.0).
      { method: 'GET', path: '/v1/clock', auth: true, handler: async () => ({ status: 200, body: await wrap(() => broker().getClock()) }) },
      {
        method: 'POST',
        path: '/v1/lots/reconcile',
        auth: true,
        handler: async () => ({ status: 200, body: await wrap(() => this.reconcileOnce()) }),
      },
      {
        method: 'GET',
        path: '/v1/pnl',
        auth: true,
        handler: async () => ({ status: 200, body: this.dayPnl(await wrap(() => broker().getPositions())) }),
      },
      { method: 'GET', path: '/v1/positions', auth: true, handler: async () => ({ status: 200, body: { positions: await wrap<Position[]>(() => broker().getPositions()) } }) },
      {
        method: 'GET',
        path: '/v1/orders',
        auth: true,
        handler: async (req) => {
          const status = queryOf(req).get('status') === 'all' ? 'all' : 'open';
          return { status: 200, body: { orders: await wrap<Order[]>(() => broker().getOrders(status, etMidnightIso())) } };
        },
      },
      {
        method: 'POST',
        path: '/v1/orders',
        auth: true,
        handler: async (req) => {
          const parsed = OrderRequest.safeParse(await readJson(req));
          if (!parsed.success) throw new HttpError(422, parsed.error.issues.map((i) => `${i.path.join('.') || 'order'}: ${i.message}`).join('; '));
          const o = parsed.data;
          const clientOrderId = newClientOrderId();
          this.journal('request', { clientOrderId, clientTs: o.clientTs, request: o });
          // An exit closes its lot, whole: the lot decides the side and quantity.
          let exitLot: ReturnType<LotBook['planExit']> | undefined;
          if (o.intent === 'exit') {
            if (!o.lotId) throw new HttpError(422, 'an exit names the lot to close (lotId)');
            exitLot = this.book.planExit(o.lotId);
            if ('refuse' in exitLot) {
              this.journal('refused', { clientOrderId, clientTs: o.clientTs, reason: exitLot.refuse });
              throw new HttpError(422, exitLot.refuse);
            }
            o.symbol = exitLot.lot.symbol;
            o.side = exitLot.side;
            o.qty = exitLot.qty;
          }
          const g = await this.gate(o);
          if ('refuse' in g) {
            this.journal('refused', { clientOrderId, clientTs: o.clientTs, reason: g.refuse });
            throw new HttpError(g.status, g.refuse);
          }
          const allowPartial = o.allowPartialFill ?? this.allowPartialDefault();
          const order = await this.send(
            g.active,
            {
              symbol: o.symbol,
              side: o.side,
              qty: o.qty,
              type: o.type,
              ...(o.limitPrice != null ? { limitPrice: o.limitPrice } : {}),
              timeInForce: allowPartial ? o.timeInForce : 'fok',
              extendedHours: o.extendedHours,
              ...(o.clientTs ? { clientTs: o.clientTs } : {}),
            },
            (coid) =>
              exitLot && !('refuse' in exitLot)
                ? this.book.registerExit(coid, exitLot.lot, o.type, o.limitPrice, o.clientTs)
                : this.book.registerEntry(coid, o.symbol, o.side, o.clientTs, o.qty),
            o.intent,
            clientOrderId,
          );
          return { status: 201, body: { order } };
        },
      },
      {
        method: 'POST',
        path: '/v1/orders/cancel',
        auth: true,
        handler: async (req) => {
          const { id } = await readJson<{ id?: string }>(req);
          if (!id) throw new HttpError(400, 'id is required');
          this.journal('cancel_request', { orderId: id });
          await wrap(() => broker().cancelOrder(id));
          this.scheduleReconcile(300);
          return { status: 202, body: { id } };
        },
      },
      // Flatten: closing reduces risk, so it is not limited by the risk gate, only journaled.
      {
        // Recording on or off (0.16.6): the simulator's account only; a broker account is always recorded.
        method: 'GET',
        path: '/v1/record-mode',
        auth: true,
        handler: () => ({ status: 200, body: { account: this.active?.profile.id ?? null, recording: this.recording(), switchable: this.active?.profile.broker === 'sim' } }),
      },
      {
        method: 'POST',
        path: '/v1/record-mode',
        auth: true,
        handler: async (req) => {
          const body = await readJson<{ recording?: unknown }>(req);
          if (typeof body.recording !== 'boolean') throw new HttpError(400, 'recording is true or false');
          if (this.active?.profile.broker !== 'sim') throw new HttpError(409, 'Only the simulator account can stop recording; a broker account is always recorded.');
          if (body.recording !== this.recording()) {
            // The switch itself is recorded either way, so the record says when a gap in it began and ended.
            this.recordingOn = true;
            this.journal('note', { note: body.recording ? 'recording on' : 'recording off' });
            this.setRecording(body.recording);
          }
          return { status: 200, body: { account: this.active.profile.id, recording: this.recording(), switchable: true } };
        },
      },
      {
        // Clear the ledger (0.16.6): the simulator's account only. Its closed pairs go; open lots stay. The
        // record is not touched (it is permanent); with recording off, the cleared trades were never in it.
        method: 'POST',
        path: '/v1/lots/clear',
        auth: true,
        handler: () => {
          if (this.active?.profile.broker !== 'sim') throw new HttpError(409, 'Only the simulator account’s ledger can be cleared; a broker account’s lots and pairs follow its fills.');
          const n = this.book.clearClosed();
          this.marks = []; // a rewind never brings cleared trades back
          this.journal('note', { note: `ledger cleared: ${n} closed pair${n === 1 ? '' : 's'}` });
          this.lotsChanged();
          return { status: 200, body: { cleared: n, view: this.lotsView() } };
        },
      },
      {
        // Rewind the simulator account to a replay time (0.16.7): the tutor's Select Bar and Reset.
        method: 'POST',
        path: '/v1/lots/rewind',
        auth: true,
        handler: async (req) => {
          const { to, since } = await readJson<{ to?: string; since?: string }>(req);
          if (!to || Number.isNaN(Date.parse(to))) throw new HttpError(400, 'to is the replay time to rewind to (ISO)');
          return { status: 200, body: await this.rewind(new Date(to).toISOString(), since && !Number.isNaN(Date.parse(since)) ? new Date(since).toISOString() : new Date(0).toISOString()) };
        },
      },
      {
        method: 'POST',
        path: '/v1/lots/flatten',
        auth: true,
        handler: async (req) => {
          const { symbol, clientTs } = await readJson<{ symbol?: string; clientTs?: string }>(req);
          if (!symbol || !/^[A-Z][A-Z0-9.-]{0,9}$/.test(symbol)) throw new HttpError(400, 'symbol is required');
          return flattenOne(symbol, clientTs);
        },
      },
      {
        method: 'POST',
        path: '/v1/lots/flatten-all',
        auth: true,
        handler: async (req) => flattenAll((await readJson<{ clientTs?: string }>(req)).clientTs),
      },
      // 0.6.1 names, kept for clients written against them.
      {
        method: 'POST',
        path: '/v1/positions/close',
        auth: true,
        handler: async (req) => {
          const { symbol, clientTs } = await readJson<{ symbol?: string; clientTs?: string }>(req);
          if (!symbol || !/^[A-Z][A-Z0-9.-]{0,9}$/.test(symbol)) throw new HttpError(400, 'symbol is required');
          return flattenOne(symbol, clientTs);
        },
      },
      {
        method: 'POST',
        path: '/v1/positions/close-all',
        auth: true,
        handler: async (req) => flattenAll((await readJson<{ clientTs?: string }>(req)).clientTs),
      },
    ];
  }
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const newClientOrderId = () => `tp-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;

/**
 * The order engine's accounts (0.15.4, owner: "one Trader window with a switch between them"). Each usable
 * broker profile gets its own Trading: its own broker connection, trade-updates stream, lots, P/L, reconcile
 * and record. A request picks the account with `?profile=<id>`; without it, the first account answers, as
 * before, so the desk and older clients are unchanged. Every event on the orders channel carries profileId.
 * A profile added while the engine runs is picked up within TP_PROFILE_POLL_MS.
 */
export class Accounts {
  private readonly first: Trading;
  private readonly more = new Map<string, Trading>();
  private readonly routeCache = new Map<Trading, Route[]>();
  private readonly stops: (() => void)[] = [];
  private timer: NodeJS.Timeout | undefined;
  private started = false;

  constructor(
    private readonly ctx: ServiceContext,
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {
    this.first = new Trading(ctx, env);
  }

  /** Accounts that are connected or connecting, first account first. */
  list(): Trading[] {
    return [this.first, ...this.more.values()];
  }

  private ensure(): void {
    const firstId = this.first.activeId ?? this.first.firstCandidate();
    for (const id of this.first.usableIds()) {
      if (id === firstId || this.more.has(id)) continue;
      const t = new Trading(this.ctx, this.env, { profileId: id });
      this.more.set(id, t);
      if (this.started) this.stops.push(t.start());
    }
  }

  private routesOf(t: Trading): Route[] {
    let r = this.routeCache.get(t);
    if (!r) this.routeCache.set(t, (r = t.routes()));
    return r;
  }

  private choose(req: Parameters<Route['handler']>[0]): Trading {
    const id = queryOf(req).get('profile');
    if (!id) return this.first;
    const find = () => this.list().find((t) => t.activeId === id) ?? this.more.get(id);
    let t = find();
    if (!t) {
      this.ensure();
      t = find();
    }
    if (!t) throw new HttpError(404, `no usable account ${id} in ${this.ctx.mode.toUpperCase()} (pnpm profiles list)`);
    return t;
  }

  routes(): Route[] {
    return this.routesOf(this.first).map((r, i) => ({
      ...r,
      handler: (req, ctx) => {
        const screen = screenOf(req);
        const t = this.choose(req);
        // Trade Agent trades the simulator account only (0.25.0): a strategy never reaches a broker account from
        // here, whatever the page asks. Reading is allowed; every change is refused.
        if (screen === 'agent' && req.method !== 'GET' && t.activeId !== 'sim') throw new HttpError(403, 'Trade Agent trades only on the simulator account (sim). Nothing was sent.');
        return screenNow.run(screen, () => strategyNow.run(screen === 'agent' ? strategyOf(req) : undefined, () => this.routesOf(t)[i]!.handler(req, ctx)));
      },
    }));
  }

  start(): () => void {
    this.started = true;
    this.stops.push(this.first.start());
    for (const t of this.more.values()) this.stops.push(t.start());
    this.ensure();
    this.timer = setInterval(() => this.ensure(), Number(this.env.TP_PROFILE_POLL_MS ?? 10_000));
    // The first account connects in the background; look for the others as soon as it has.
    const early = setInterval(() => {
      if (this.first.activeId) {
        clearInterval(early);
        this.ensure();
      }
    }, 100);
    return () => {
      clearInterval(this.timer);
      clearInterval(early);
      for (const stop of this.stops) stop();
    };
  }
}
