/** @tt/shared — modes, quotes, bars, IPC contracts, feed labels */

export type {
  LedgerAgainst,
  LedgerLockoutChoice,
  LedgerTagFields,
  LedgerTagPatch,
  LedgerUrgency,
} from "./ledgerTags.js";
export {
  LEDGER_AGAINST_VALUES,
  LEDGER_LOCKOUT_CHOICES,
  LEDGER_URGENCY_VALUES,
  againstFromSelectValue,
  againstSelectValue,
  isLedgerUrgency,
  lockoutChoiceFromFields,
  lockoutFieldsFromChoice,
} from "./ledgerTags.js";
import type { LedgerTagFields, LedgerTagPatch } from "./ledgerTags.js";

export type Mode = "historic" | "paper" | "live";
export type Side = "long" | "short";

export type FeedLabel =
  | "SIP"
  | "IEX (degraded)"
  | "hist-nbbo"
  | "hist-trade+model"
  | "hist-model";

export type QuoteSourceLabel = "hist-nbbo" | "hist-trade+model" | "hist-model";

export type Timeframe = "1Min" | "5Min" | "10Min" | "15Min" | "1Hour";

export const TIMEFRAMES: Timeframe[] = ["1Min", "5Min", "10Min", "15Min", "1Hour"];

export const TIMEFRAME_LABEL: Record<Timeframe, string> = {
  "1Min": "1m",
  "5Min": "5m",
  "10Min": "10m",
  "15Min": "15m",
  "1Hour": "1H",
};

export const TIMEFRAME_MS: Record<Timeframe, number> = {
  "1Min": 60_000,
  "5Min": 300_000,
  "10Min": 600_000,
  "15Min": 900_000,
  "1Hour": 3_600_000,
};

export const INTRA_TICK_OPTIONS = [1, 5, 10, 20, 40, 60, 120, 200, 400] as const;

export const FILL_DELAY_MAX_OPTIONS = [0, 0.5, 1, 1.5, 2, 3, 5] as const;

export interface Quote {
  symbol: string;
  bid: number;
  ask: number;
  last?: number;
  atMs: number;
  feedLabel: FeedLabel;
  spread?: number;
  quoteSource?: QuoteSourceLabel;
}

export interface ChartBar {
  symbol: string;
  /** Unix seconds (LWC time) */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  partial?: boolean;
}

/**
 * Per-bar footprint from SIP prints (tick-rule buy/sell — Alpaca has no aggressor side).
 * Empty when bar has no usable trades.
 */
export interface FootprintBar {
  time: number;
  buyVol: number;
  sellVol: number;
  delta: number;
  totVol: number;
  /** |delta|/totVol * 100 */
  deltaPct: number;
  /** Green candle with sell-dominated delta (effort≠result) */
  absorbLong: boolean;
  /** Red candle with buy-dominated delta */
  absorbShort: boolean;
  /** Classification method — never pretend exchange aggressor */
  sideMethod: "tick-rule";
  tradeCount: number;
}

/**
 * Per-minute DualVol from Lee–Ready vs SIP NBBO.
 * Unclassified prints are skipped, never guessed. Empty when quotes are missing.
 */
export interface LrMinuteBar {
  time: number;
  buyVol: number;
  sellVol: number;
  delta: number;
  classified: number;
  unclassified: number;
  sideMethod: "lee-ready";
}

export interface LrLoadMeta {
  quotes: number;
  truncated: boolean;
  classified: number;
  unclassified: number;
  /** Set when the quotes request failed — minutes will be empty. */
  error?: string;
}

export interface OrderRequest {
  symbol: string;
  qty: number;
  tol: number;
  allowPartialFill: boolean;
}

/** Absolute = full dollar price; delta = offset from entry limit at submit. */
export type ProtectivePriceMode = "delta" | "absolute";

export interface ProtectiveLegRequest {
  enabled: boolean;
  /** unchecked UI → delta; checked "absolute $" → absolute. */
  mode: ProtectivePriceMode;
  value: number;
}

/**
 * Elective historic bracket/OTO entry — used ONLY by the parallel protective
 * order path. The plain OrderRequest path never reads these fields.
 */
export interface BracketOrderRequest extends OrderRequest {
  stopLoss: ProtectiveLegRequest;
  takeProfit: ProtectiveLegRequest;
}

/**
 * Arm one absolute exit on an already-filled open row. Crossed → auto flatten.
 * Kind (stop vs target) is inferred from the live quote, not fill±delta.
 */
export interface AttachProtectiveRequest {
  rowId?: string;
  price: number;
}

export type OrderLifecycleState =
  | "requested"
  | "submitted"
  | "filled"
  | "partial"
  | "canceled"
  | "rejected"
  | "fill_failed";

export interface OrderStateEvent {
  orderId: string;
  state: OrderLifecycleState;
  symbol: string;
  side: Side;
  message?: string;
  filledQty?: number;
  filledAvgPrice?: number | null;
  ts: number;
  /** Set on parallel-path protective exit fills so the UI can chime on SL. */
  protectiveKind?: "stop" | "takeProfit";
}

export interface Notification {
  id: string;
  kind: "info" | "error" | "requested" | "filled" | "canceled";
  message: string;
  ts: number;
}

/**
 * Analysis fields stamped on **new** ledger rows at fill time.
 * Absent on pre-schema rows — readers must tolerate missing keys (never invent).
 *
 * `entryBarTimeMs` / `exitBarTimeMs` are the replay/sim clock at fill (unix ms),
 * not wall `Date.now()`. Join to `ChartBar.time * 1000` by flooring to the
 * session timeframe; hold-in-bars = (exit − entry) / timeframeMs.
 */
export interface LedgerAnalysisFields {
  entryBarTimeMs?: number;
  exitBarTimeMs?: number;
  /** Replayed YYYY-MM-DD (America/New_York session day), explicit. */
  sessionDate?: string;
  /** Replay speed at entry (1, 5, 10, …). */
  speed?: number;
  /** Intra-bar visual tick cap at entry (e.g. 60). */
  intraTicks?: number;
}

/** Optional overrides on create — fill engines may omit; MemoryLedger stamps from replay. */
export interface LedgerCreateFromFillInput {
  symbol: string;
  side: Side;
  qty: number;
  entryAvg: number;
  quoteSource?: QuoteSourceLabel;
  spread?: number;
  /** Parent order id — optional; used by the parallel protective path. */
  brokerOrderId?: string;
  mode?: Mode;
  entryBarTimeMs?: number;
  sessionDate?: string;
  speed?: number;
  intraTicks?: number;
}

export interface LedgerCloseFromFillInput {
  rowId: string;
  qty: number;
  exitAvg: number;
  exitBarTimeMs?: number;
}

export interface LedgerRow extends LedgerAnalysisFields, LedgerTagFields {
  id: string;
  symbol: string;
  side: Side;
  qty: number;
  entryAvg: number;
  status: "open" | "closed";
  /** Wall clock when the row was recorded (not sim/bar time). */
  openedAtMs: number;
  closedAtMs?: number;
  exitAvg?: number;
  realizedPl?: number;
  quoteSource?: QuoteSourceLabel;
  spread?: number;
  mode: Mode;
  /** Parent broker id — set by the parallel protective path for leg→row bind. */
  brokerOrderId?: string;
}

export interface ReplayLoadRequest {
  symbol: string;
  /** YYYY-MM-DD (America/New_York session day) */
  date: string;
  timeframe?: Timeframe;
}

export interface ReplayLoadResult {
  ok: boolean;
  error?: string;
  symbol?: string;
  date?: string;
  barCount?: number;
  bars?: ChartBar[];
  /** Warmup + RTH — indicator seed so EMA is valid on first RTH candle */
  sessionBars?: ChartBar[];
  warmupCount?: number;
  feedLabel?: FeedLabel;
  timeframe?: Timeframe;
  /** Lee–Ready DualVol by 1m bar — empty if SIP quotes unavailable. */
  lrMinutes?: LrMinuteBar[];
  lrMeta?: LrLoadMeta;
}

export interface PlaceOrderResult {
  ok: boolean;
  orderId?: string;
  error?: string;
}

/** Paper host allowlist — N0 */
export const PAPER_HOST_ALLOWLIST = [
  "paper-api.alpaca.markets",
  "https://paper-api.alpaca.markets",
] as const;

export const SPREAD_DEFAULTS = {
  SPREAD_BPS: 3,
  TICK_MIN_SPREAD: 0.01,
  SPREAD_MAX: 0.25,
  TICK_SIZE: 0.01,
} as const;

export const MAX_HOLD_MS = 2000;

/** Armed historic bracket/OTO legs — chart lines use these resolved prices, not UI deltas. */
export interface ProtectiveLevels {
  symbol: string;
  side: Side;
  stopPrice: number | null;
  takeProfitLimit: number | null;
}

export const IPC = {
  modeGet: "tt:mode:get",
  replayLoad: "tt:replay:load",
  replayPlay: "tt:replay:play",
  replayPause: "tt:replay:pause",
  replayReset: "tt:replay:reset",
  replaySeek: "tt:replay:seek",
  replayRevealAll: "tt:replay:revealAll",
  replaySetSpeed: "tt:replay:setSpeed",
  replaySetIntraTicks: "tt:replay:setIntraTicks",
  ordersPlaceLong: "tt:orders:placeLong",
  ordersPlaceShort: "tt:orders:placeShort",
  /** Parallel protective entry path (historic bracket/OTO) — separate from placeLong/Short. */
  ordersPlaceBracketLong: "tt:orders:placeBracketLong",
  ordersPlaceBracketShort: "tt:orders:placeBracketShort",
  /** Arm SL/TP on an already-open row — not a new FIRE. */
  ordersAttachProtective: "tt:orders:attachProtective",
  ordersFlatten: "tt:orders:flatten",
  ordersCancel: "tt:orders:cancel",
  ordersSetFillDelay: "tt:orders:setFillDelay",
  ledgerList: "tt:ledger:list",
  ledgerClear: "tt:ledger:clear",
  ledgerPatchTags: "tt:ledger:patchTags",
  eventBar: "tt:event:bar",
  eventQuote: "tt:event:quote",
  eventOrderState: "tt:event:orderState",
  eventLedger: "tt:event:ledger",
  eventNotify: "tt:event:notify",
  eventReplayState: "tt:event:replayState",
  eventSimNow: "tt:event:simNow",
  eventRevealReset: "tt:event:revealReset",
  eventProtectiveLevels: "tt:event:protectiveLevels",
  csipSaveFile: "tt:csip:saveFile",
  csipOpenFile: "tt:csip:openFile",
} as const;

export type CsipSaveFileRequest = {
  defaultName: string;
  content: string;
  filters: { name: string; extensions: string[] }[];
};

export type CsipSaveFileResult =
  | { ok: true; path: string }
  | { ok: false; canceled?: boolean; error?: string };

export type CsipOpenFileRequest = {
  filters: { name: string; extensions: string[] }[];
};

export type CsipOpenFileResult =
  | { ok: true; fileName: string; content: string }
  | { ok: false; canceled?: boolean; error?: string };

export interface ReplayStatePayload {
  playing: boolean;
  speed: number;
  index: number;
  total: number;
  symbol: string;
  date: string;
  timeframe: Timeframe;
  intraBarTicks: number;
  /** Seconds remaining until current bar close (sim time) */
  countdownSec: number;
}

export interface TradeTutorApi {
  getMode: () => Promise<Mode>;
  replay: {
    load: (req: ReplayLoadRequest) => Promise<ReplayLoadResult>;
    play: () => Promise<{ ok: boolean; error?: string }>;
    pause: () => Promise<{ ok: boolean }>;
    reset: () => Promise<{ ok: boolean; error?: string }>;
    seek: (barIndex: number) => Promise<{ ok: boolean; error?: string }>;
    revealAll: () => Promise<{ ok: boolean; error?: string }>;
    setSpeed: (speed: number) => Promise<{ ok: boolean }>;
    setIntraBarTicks: (n: number) => Promise<{ ok: boolean }>;
  };
  orders: {
    placeLong: (req: OrderRequest) => Promise<PlaceOrderResult>;
    placeShort: (req: OrderRequest) => Promise<PlaceOrderResult>;
    /** Elective SL/TP path — historic bracket/OTO; independent of placeLong/Short. */
    placeBracketLong: (req: BracketOrderRequest) => Promise<PlaceOrderResult>;
    placeBracketShort: (req: BracketOrderRequest) => Promise<PlaceOrderResult>;
    /** Arm SL/TP after fill — independent of placeLong/Short. */
    attachProtective: (req: AttachProtectiveRequest) => Promise<PlaceOrderResult>;
    flatten: () => Promise<PlaceOrderResult>;
    cancel: (orderId: string) => Promise<PlaceOrderResult>;
    setFillDelayMaxSec: (sec: number) => Promise<{ ok: boolean }>;
  };
  ledger: {
    list: () => Promise<LedgerRow[]>;
    clear: () => Promise<{ ok: boolean; error?: string; cleared?: number }>;
    patchTags: (rowId: string, patch: LedgerTagPatch) => Promise<{ ok: boolean; error?: string }>;
  };
  /** Platform (0.39.0): the person's own strategies, by name. */
  strategies?: () => Promise<{ id: string; name: string }[]>;
  /** Platform (0.16.6): whether practice trades go to the platform's record; off for experiments. */
  recording?: {
    get: () => Promise<boolean>;
    set: (on: boolean) => Promise<{ ok: boolean; recording?: boolean; error?: string }>;
  };
  onBar: (cb: (payload: {
    bar: ChartBar;
    partial: boolean;
    footprint?: FootprintBar | null;
  }) => void) => () => void;
  onQuote: (cb: (q: Quote) => void) => () => void;
  onOrderState: (cb: (e: OrderStateEvent) => void) => () => void;
  onLedger: (cb: (rows: LedgerRow[]) => void) => () => void;
  onNotify: (cb: (n: Notification) => void) => () => void;
  onReplayState: (cb: (s: ReplayStatePayload) => void) => () => void;
  onSimNow: (cb: (payload: { simNowMs: number; countdownSec: number }) => void) => () => void;
  onRevealReset: (cb: (payload: {
    bars: ChartBar[];
    footprints?: FootprintBar[];
  }) => void) => () => void;
  onProtectiveLevels: (cb: (levels: ProtectiveLevels | null) => void) => () => void;
  csip: {
    saveFile: (req: CsipSaveFileRequest) => Promise<CsipSaveFileResult>;
    openFile: (req: CsipOpenFileRequest) => Promise<CsipOpenFileResult>;
  };
}

declare global {
  interface Window {
    tt: TradeTutorApi;
  }
}

export {
  LEDGER_CSV_ANALYSIS_COLUMNS,
  LEDGER_CSV_BASE_COLUMNS,
  LEDGER_CSV_COLUMNS,
  LEDGER_CSV_TAG_COLUMNS,
  formatLedgerCsv,
} from "./ledgerCsv.js";
export type { LedgerCsvColumn, LedgerCsvRow } from "./ledgerCsv.js";
