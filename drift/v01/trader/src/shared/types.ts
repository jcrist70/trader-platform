import type { DualVolBar, DualVolPack } from './dualVolume';
export type { DualVolBar, DualVolPack };

export type Side = 'long' | 'short';
export type OrderState = 'requested' | 'submitted' | 'filled' | 'canceled' | 'failed';
export type RowStatus = 'open' | 'closed';
export type NotifyKind = 'fill' | 'requested' | 'fill_failed' | 'error' | 'info';

export interface Quote {
  symbol: string;
  bid: number;
  ask: number;
  ts: number;
}

export interface LedgerRow {
  id: string;
  symbol: string;
  side: Side;
  qty: number;
  clickPrice: number;
  fillPrice: number | null;
  exitPrice: number | null;
  status: RowStatus;
  pl: number | null;
  brokerOrderId: string | null;
  createdAt: number;
  updatedAt: number;
  manual: boolean;
}

export interface Account {
  buyingPower: number;
  cash: number;
  equity: number;
  lastEquity: number;
  accountNumber: string;
  friendlyName: string | null;
  isPaper: boolean;
}

export interface SessionInfo {
  isOpen: boolean;
  nextOpen: string | null;
  nextClose: string | null;
}

export interface TraderDefaults {
  symbol: string;
  qty: number;
  tol: number;
  allowPartialFill: boolean;
  inflightLock: boolean;
  /** Post-click sample + favorable cherry-pick (A/B for verification). */
  smartEntryPricing: boolean;
  /** ms to watch quotes after click before submitting (e.g. 250). */
  entrySampleMs: number;
  /** Rest one tick for price improvement; fall back to touch after timeout. */
  advantageEntry: boolean;
  /** ms to wait on improved limit before cancel + re-submit at touch (e.g. 250). */
  advantageTimeoutMs: number;
  /** Active credential profile (TRADER_ACCOUNT_PROFILE). */
  accountProfile: number;
  /** Accent color for header and account badge. */
  accountAccentColor: string;
  /** Header bar background color for this profile. */
  accountHeaderBgColor: string;
  /** Friendly account label from env (before Alpaca fetch). */
  accountLabel: string | null;
  /** UI control profile (may switch in dual-account window). */
  controlProfile: number;
  /** Profiles loaded in this window (Account 1 + 2 when configured). */
  availableProfiles: ControlProfileInfo[];
}

export type ControlProfileInfo = {
  id: number;
  label: string | null;
  accentColor: string;
  headerBgColor: string;
};

export type ControlProfileSwitchPayload = {
  profileId: number;
  ledger: LedgerRow[];
  account: Account;
  totals: Totals;
  accentColor: string;
  headerBgColor: string;
  label: string | null;
};

export interface Totals {
  dailyP: number;
  dailyL: number;
  /** Daily P ÷ Daily L when L > 0; null when there are no losses today. */
  plRatio?: number | null;
  dailyChange: number;
  openDollarTotal: number;
  openPl: number;
  winCount: number;
  lossCount: number;
}

export interface Notification {
  id: string;
  kind: NotifyKind;
  message: string;
  ts: number;
  /**
   * Latch this into the acknowledgement dock until the operator dismisses it.
   *
   * Set it only where missing the event costs money or leaves unintended
   * exposure: a partial fill (you now hold a position you did not ask for), a
   * broker rejection, a ledger write that failed after real shares executed.
   *
   * The scrolling Notifications panel is not sufficient for these. On 2026-09-02
   * a 595/1000 partial fill was announced correctly and then buried by ~20
   * subsequent rejection notices, and the operator did not learn about the
   * resulting long position until it blocked every later order.
   */
  requiresAck?: boolean;
  /**
   * Eviction protection for `requiresAck` alerts. Defaults to `refusal`, so a
   * site that changes the account must say `position` explicitly.
   */
  ackPriority?: AckPriority;
  /** Turns the latched alert into a decision prompt. See AckAlertAction. */
  ackAction?: AckAlertAction;
}

/**
 * A latched notification awaiting acknowledgement.
 *
 * Near-identical messages collapse into one row with a count, so a burst of
 * rejections cannot push a partial fill out of view.
 */
/**
 * How badly a latched alert needs to survive.
 *
 * `NotifyKind` cannot answer this: kind `error` covers both a refused click
 * (nothing happened, safe to lose) and a ledger write failure (real shares moved
 * and the ledger does not know, must never be lost). So the emitter states it
 * rather than the alert list guessing from the kind.
 *
 * - `position` — the account changed, or may have, without a good record.
 * - `refusal`  — the click was declined and nothing executed.
 */
export type AckPriority = 'position' | 'refusal';

/**
 * A decision the operator has to make, carried on a latched alert.
 *
 * Only `manualRows` for now: a sync preserved hand-entered closed rows rather
 * than destroying them, and the double-count it leaves in Daily P/L is resolved
 * by either keeping them or deleting them. Dismissing the alert is *not* a
 * resolution, so the alert offers both verbs explicitly instead of a single
 * acknowledge.
 */
export type AckAlertAction = {
  kind: 'manualRows';
  rowIds: string[];
};

export interface AckAlert {
  key: string;
  kind: NotifyKind;
  priority: AckPriority;
  action?: AckAlertAction;
  /** Most recent message for this key — retains its real numbers. */
  message: string;
  count: number;
  firstTs: number;
  lastTs: number;
}

/** Whether the journalled execution opened exposure or closed it. */
export type FillJournalKind = 'entry' | 'exit';

/**
 * Did the ledger actually take the write?
 *
 * `write_failed` is the row that matters most: real shares executed at the
 * broker and the ledger refused them, so the journal is the only place that
 * knows the trade happened at all.
 */
export type FillJournalOutcome = 'recorded' | 'write_failed';

/**
 * One real broker execution, recorded the moment it is known and never touched
 * again.
 *
 * Why this exists separately from `LedgerRow`: the ledger is a *current-state*
 * view and is rewritten on purpose. `syncLedgerWithAlpaca` deletes every closed
 * row dated today and rebuilds one aggregated row per symbol+side from Alpaca
 * FIFO, which is correct for making Daily P/L match the broker but destroys the
 * per-execution history — including `clickPrice`, which the rebuild overwrites
 * with the fill price because Alpaca's fill activities have no notion of where
 * you clicked. So after a sync there is no longer any record of what you asked
 * for versus what you got.
 *
 * This table is the opposite: append-only, never aggregated, never rewritten.
 * It is the answer to "did my 595 shares actually happen, at what price, and how
 * far from where I clicked."
 */
export interface FillJournalEntry {
  id: string;
  /** When this process recorded the execution (not the exchange timestamp). */
  ts: number;
  kind: FillJournalKind;
  outcome: FillJournalOutcome;
  symbol: string;
  side: Side;
  /** Quantity requested on the order. */
  orderQty: number;
  /** Quantity the broker actually executed. */
  filledQty: number;
  partial: boolean;
  /** Reference price at request time — the click for entries, the mark for exits. */
  clickPrice: number;
  fillPrice: number | null;
  /**
   * Signed cents of advantage versus the click. Positive means you filled
   * BETTER than where you clicked.
   *
   * Entries only. For an exit, `clickPrice` is the live mark rather than a
   * chosen price, so an "advantage" against it would not mean anything — left
   * null rather than computed from a premise that does not hold.
   */
  edgeCents: number | null;
  exitPrice: number | null;
  pl: number | null;
  brokerOrderId: string;
  clientOrderId: string;
  /** Ledger row this execution created or closed. Null when the write failed. */
  ledgerRowId: string | null;
  allowPartialFill: boolean;
  /** Ledger error text when `outcome` is `write_failed`. */
  error: string | null;
}

/** `id` and `ts` are assigned by the store unless a caller pins them (tests). */
export type FillJournalAppendInput = Omit<FillJournalEntry, 'id' | 'ts'> & {
  id?: string;
  ts?: number;
};

export interface OrderRequest {
  symbol: string;
  qty: number;
  tol: number;
  allowPartialFill: boolean;
  /** NBBO at click (UI). Required for smart entry pricing. */
  clickBid: number;
  clickAsk: number;
  /** Exchange timestamp (ms) of clickBid/clickAsk — required when immediateEntry. */
  clickTs?: number;
  /**
   * Submit at the exact click touch with no sample window and no REST re-price.
   * Skips pre-submit tol rejection; the resting-order watch still enforces tol.
   */
  immediateEntry?: boolean;
  smartEntryPricing: boolean;
  entrySampleMs: number;
  /** Rest one tick for price improvement; fall back to touch after timeout. */
  advantageEntry?: boolean;
  /** ms on improved limit before cancel + re-submit at touch (default 250). */
  advantageTimeoutMs?: number;
}

/** Optional exit path — Sell/Cover/Flatten read from Controls store. */
export interface ExitOrderOptions {
  advantageEntry?: boolean;
  advantageTimeoutMs?: number;
}

/** Absolute = full dollar price; delta = offset from entry limit at submit. */
export type ProtectivePriceMode = 'delta' | 'absolute';

export interface ProtectiveLegRequest {
  enabled: boolean;
  /** unchecked UI → delta; checked "absolute $" → absolute. */
  mode: ProtectivePriceMode;
  value: number;
}

/**
 * Elective Alpaca bracket/OTO entry — used ONLY by the parallel protective
 * order path. The plain OrderRequest path never reads these fields.
 */
export interface BracketOrderRequest extends OrderRequest {
  stopLoss: ProtectiveLegRequest;
  takeProfit: ProtectiveLegRequest;
}

/** Armed Alpaca bracket/OTO legs — chart lines use these resolved prices, not UI deltas. */
export interface ProtectiveLevels {
  symbol: string;
  side: Side;
  stopPrice: number | null;
  takeProfitLimit: number | null;
}

/** Alpaca 1-minute bars for the TRADER candle pane. */
export interface ChartBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  /** Alpaca bar volume when the feed sent it. Omitted/0 is not invented. */
  volume?: number;
  /** Closed-bar contract. TRADER drops the forming minute instead of setting this. */
  partial?: boolean;
}

export interface OrderStateEvent {
  orderId: string;
  state: OrderState;
  symbol: string;
  side: Side;
  message?: string;
}

export type PendingOrderPhase =
  | 'submitting'
  | 'submitted'
  | 'filled'
  | 'partial'
  | 'rejected';

export type OrderIntent = 'long' | 'short' | 'cover' | 'sell';

export interface PendingOrder {
  id: string;
  intent: OrderIntent;
  side: Side;
  symbol: string;
  qty: number;
  tol: number;
  limitPrice: number | null;
  phase: PendingOrderPhase;
  orderId?: string;
  /** Ledger row being exited (cover/sell only) — drives the per-row exit lock. */
  rowId?: string;
  detail: string;
  updatedAt: number;
}

export const TERMINAL_PENDING_PHASES: PendingOrderPhase[] = [
  'filled',
  'partial',
  'rejected',
];

export function isPendingOrderInFlight(pending: PendingOrder | null): boolean {
  if (!pending) return false;
  return !TERMINAL_PENDING_PHASES.includes(pending.phase);
}

export interface OrderResult {
  ok: boolean;
  orderId?: string;
  error?: string;
}

export interface LedgerCreateInput {
  symbol: string;
  side: Side;
  qty: number;
  clickPrice: number;
  fillPrice?: number | null;
  exitPrice?: number | null;
  status: RowStatus;
  pl?: number | null;
  brokerOrderId?: string | null;
}

export type LedgerUpdateInput = Partial<
  Pick<
    LedgerRow,
    | 'symbol'
    | 'side'
    | 'qty'
    | 'clickPrice'
    | 'fillPrice'
    | 'exitPrice'
    | 'status'
    | 'pl'
    | 'brokerOrderId'
  >
>;

export type LedgerFileResult =
  | { ok: true; count?: number }
  | { ok: false; canceled: true }
  | { ok: false; error: string };

/**
 * Indicator preset file I/O.
 *
 * Unlike the ledger, the data lives in the renderer (localStorage), so main
 * only does the file dialog and the read/write. Import therefore hands the raw
 * text back rather than a parsed set — validation belongs next to the
 * `IndicatorVisibility` type, which main has no business knowing about.
 */
export type IndicatorFileResult =
  | { ok: true; json: string; fileName: string }
  | { ok: false; canceled: true }
  | { ok: false; error: string };

export type IndicatorSaveResult =
  | { ok: true }
  | { ok: false; canceled: true }
  | { ok: false; error: string };

export type LedgerSyncResult =
  | {
      ok: true;
      closedRows: number;
      partialClosedRows: number;
      importedRows: number;
      rebuiltClosedRows: number;
      removedClosedRows: number;
      dayPl: number;
      brokerDayPl: number | null;
      skipped: string[];
      message: string;
      /**
       * Hand-entered closed rows from today that the rebuild refused to delete.
       *
       * They are still in the ledger and may double-count in Daily P/L, because
       * the rebuild also added broker-derived aggregates covering the same
       * fills. The operator resolves it with Keep or Delete.
       */
      preservedManualRows: LedgerRow[];
    }
  | { ok: false; error: string };

export interface AttachProtectiveRequest {
  rowId?: string;
  price: number;
}

export interface TapePrint {
  symbol: string;
  tMs: number;
  p: number;
  s: number;
  /** Feed taker/aggressor only. Omitted on SIP stocks. */
  aggressor?: 'buy' | 'sell';
}

export const IPC = {
  ORDER_LONG: 'order:long',
  ORDER_SHORT: 'order:short',
  /** Parallel protective entry path (Alpaca bracket/OTO) — separate from ORDER_*. */
  ORDER_BRACKET_LONG: 'order:bracket:long',
  ORDER_BRACKET_SHORT: 'order:bracket:short',
  /** Post-fill single Exit $ — parallel path, not ORDER_LONG/SHORT. */
  ORDER_ATTACH_PROTECTIVE: 'order:attachProtective',
  ORDER_COVER: 'order:cover',
  ORDER_SELL: 'order:sell',
  ORDER_CANCEL: 'order:cancel',
  LEDGER_CREATE: 'ledger:create',
  LEDGER_UPDATE: 'ledger:update',
  LEDGER_DELETE: 'ledger:delete',
  LEDGER_CLEAR: 'ledger:clear',
  LEDGER_EXPORT: 'ledger:export',
  JOURNAL_EXPORT: 'journal:export',
  LEDGER_IMPORT: 'ledger:import',
  INDICATORS_EXPORT: 'indicators:export',
  INDICATORS_IMPORT: 'indicators:import',
  LEDGER_SYNC: 'ledger:sync',
  LEDGER_LIST: 'ledger:list',
  ACCOUNT_GET: 'account:get',
  SESSION_GET: 'session:get',
  DEFAULTS_GET: 'defaults:get',
  SYMBOL_SET: 'symbol:set',
  QUOTE_UPDATE: 'quote:update',
  ACCOUNT_UPDATE: 'account:update',
  ORDER_STATE: 'order:state',
  LEDGER_CHANGED: 'ledger:changed',
  SESSION_UPDATE: 'session:update',
  TOTALS_UPDATE: 'totals:update',
  NOTIFY: 'notify',
  PROTECTIVE_LEVELS: 'protective:levels',
  CHART_BARS: 'chart:bars',
  CHART_DUAL_VOL: 'chart:dualVol',
  CHART_DUAL_VOL_PACK: 'chart:dualVolPack',
  TAPE_PRINT: 'chart:tapePrint',
  CONTROL_PROFILE_LIST: 'control:profileList',
  CONTROL_PROFILE_SET: 'control:profileSet',
  CONTROL_PROFILE_SWITCHED: 'control:profileSwitched',
} as const;

export interface TraderApi {
  orderLong(req: OrderRequest): Promise<OrderResult>;
  orderShort(req: OrderRequest): Promise<OrderResult>;
  /** Elective SL/TP path — Alpaca-native bracket/OTO; independent of orderLong/Short. */
  orderBracketLong(req: BracketOrderRequest): Promise<OrderResult>;
  orderBracketShort(req: BracketOrderRequest): Promise<OrderResult>;
  /** Arm one absolute exit on an open row. Does not Long/Short. */
  attachProtective(req: AttachProtectiveRequest): Promise<OrderResult>;
  orderCover(rowId: string, opts?: ExitOrderOptions): Promise<OrderResult>;
  orderSell(rowId: string, opts?: ExitOrderOptions): Promise<OrderResult>;
  orderCancel(orderId: string): Promise<OrderResult>;
  ledgerCreate(input: LedgerCreateInput): Promise<LedgerRow>;
  ledgerUpdate(id: string, input: LedgerUpdateInput): Promise<LedgerRow>;
  ledgerDelete(id: string): Promise<void>;
  /** Append-only fill journal → CSV. Survives the ledger rebuild that sync performs. */
  journalExport(): Promise<LedgerFileResult>;
  ledgerClear(): Promise<void>;
  ledgerExport(): Promise<LedgerFileResult>;
  ledgerImport(): Promise<LedgerFileResult>;
  /** Write a shareable indicator set. `json` is already serialized by the renderer. */
  indicatorsExport(suggestedName: string, json: string): Promise<IndicatorSaveResult>;
  /** Read a shared indicator set back as raw text; the renderer validates it. */
  indicatorsImport(): Promise<IndicatorFileResult>;
  ledgerSync(): Promise<LedgerSyncResult>;
  ledgerList(): Promise<LedgerRow[]>;
  accountGet(): Promise<Account>;
  sessionGet(): Promise<SessionInfo>;
  defaultsGet(): Promise<TraderDefaults>;
  controlProfileList(): Promise<ControlProfileInfo[]>;
  controlProfileSet(profileId: number): Promise<ControlProfileSwitchPayload>;
  symbolSet(symbol: string): Promise<void>;
  chartBars(symbol: string): Promise<ChartBar[]>;
  chartDualVol(symbol: string): Promise<DualVolBar[]>;
  chartDualVolPack(symbol: string): Promise<DualVolPack>;
  onQuote(cb: (q: Quote | null) => void): () => void;
  onTapePrint(cb: (p: TapePrint) => void): () => void;
  onAccount(cb: (a: Account) => void): () => void;
  onOrderState(cb: (e: OrderStateEvent) => void): () => void;
  onLedgerChanged(cb: (rows: LedgerRow[]) => void): () => void;
  onSession(cb: (s: SessionInfo) => void): () => void;
  onTotals(cb: (t: Totals) => void): () => void;
  onNotify(cb: (n: Notification) => void): () => void;
  onProtectiveLevels(cb: (levels: ProtectiveLevels | null) => void): () => void;
  onControlProfileSwitched(
    cb: (payload: ControlProfileSwitchPayload) => void,
  ): () => void;
}

declare global {
  interface Window {
    api: TraderApi;
  }
}

export function computePl(
  side: Side,
  fillPrice: number,
  exitPrice: number,
  qty: number,
): number {
  return side === 'long'
    ? (exitPrice - fillPrice) * qty
    : (fillPrice - exitPrice) * qty;
}

/**
 * Signed cents of advantage versus the click, for an ENTRY.
 *
 * Positive = you filled better than where you clicked. A long that fills below
 * the click and a short that fills above it are both wins, so the sign flips
 * with side. This is the number that makes smart-entry and tol arguable from
 * data instead of memory.
 *
 * Lives here rather than beside the journal store so nothing in the engine has
 * to import a module that loads a native SQLite binding.
 */
export function entryEdgeCents(
  side: Side,
  clickPrice: number,
  fillPrice: number,
): number {
  const raw = side === 'long' ? clickPrice - fillPrice : fillPrice - clickPrice;
  return Math.round(raw * 10000) / 100;
}

export function computeOpenPl(
  side: Side,
  fillPrice: number,
  markPrice: number,
  qty: number,
): number {
  return side === 'long'
    ? (markPrice - fillPrice) * qty
    : (fillPrice - markPrice) * qty;
}
