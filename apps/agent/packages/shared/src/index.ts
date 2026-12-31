/** VENDORED_FROM tradeTutor-v01@a48ac0a — copied at kickoff; historical pin only thereafter (D1). */

/** @ta/shared — modes, quotes, bars, IPC contracts, feed labels */

import type { StoredStrategy, PlaybookFindings, StrategyResult, StrategySpec } from "@tp/contracts";

export type Mode = "historic" | "backtest" | "paper" | "live";
export type Side = "long" | "short";

export type OrderAction = "enter" | "add" | "reduce" | "exit" | "flatten";

export interface RiskMandate {
  /** Empty allowlist = any symbol permitted (desk loads one symbol). */
  instruments: string[];
  maxPositionShares: number;
  maxOrderQty: number;
  maxDailyLossUsd: number;
}

export interface OrderIntent {
  symbol: string;
  side: Side;
  action: OrderAction;
  qty: number;
  type: "market" | "limit";
  limitPrice?: number;
  tolUsd?: number;
  reason: string;
  declaredStop?: number;
  declaredTarget?: number;
}

export interface RiskDecision {
  ok: boolean;
  intent: OrderIntent;
  signed: boolean;
  reason: string;
  atMs: number;
}

export type StrategyParams = Record<string, number | string | boolean>;

/** Coarse risk posture for UI grouping (1 = most aggressive). */
export type StrategyAggressiveness = "aggressive" | "balanced" | "conservative";

/** Catalog row for strategy selector (no executable logic). */
export interface StrategyCatalogItem {
  /** One of the person's own (platform 0.28.0). */
  own?: boolean;
  id: string;
  version: string;
  label: string;
  description: string;
  /** Longer rules / when-to-use text for the Strategy help panel */
  help: string;
  aggressiveness: StrategyAggressiveness;
  /** Ascending: 1 most aggressive → higher more conservative */
  rank: number;
  /** Bars required before first live decision (user-overridable Warmup input) */
  defaultWarmupBars: number;
  defaultParams: StrategyParams;
  mandate: RiskMandate;
}

export interface StrategyContext {
  /** Average entry of the open position; null when flat or not known (platform 0.28.0). */
  avgEntry?: number | null;
  /** Entries made since the session was loaded, and when the last losing trade closed, in replay time (platform 0.28.0). */
  entries?: number;
  lastLossMs?: number | null;
  /** Which way the last entry went, the open one included; null before the first (platform 0.30.0). */
  lastSide?: "long" | "short" | null;
  nowMs: number;
  /** Reveal series only (look-ahead guarded). */
  bars: ChartBar[];
  positionQty: number;
  cash: number;
  params: StrategyParams;
  log: (msg: string, extra?: Record<string, unknown>) => void;
}

export type StrategyVerdict =
  | "warmup"
  | "hold"
  | "enter_long"
  | "flatten_long"
  | "enter_short"
  | "flatten_short"
  | "disabled"
  | "error";

/** Rich explainability for every finalized-bar trigger (even holds). */
export interface StrategyBarFeedback {
  verdict: StrategyVerdict;
  /** One-line headline for the trigger */
  summary: string;
  /** Multi-line strategic rationale (why act / why hold) */
  detailLines: string[];
  /** Named indicator / state snapshot for the bar */
  indicators: Record<string, number | string | boolean | null>;
}

export interface StrategyBarResult {
  intents: OrderIntent[];
  feedback: StrategyBarFeedback;
}

export interface Strategy {
  id: string;
  version: string;
  mandate: RiskMandate;
  onBar(ctx: StrategyContext): StrategyBarResult | null;
}

export interface AgentDecisionEvent {
  strategyId: string;
  symbol: string;
  barTime: number;
  /** Bar OHLC at decision */
  bar: { open: number; high: number; low: number; close: number; volume: number };
  positionQty: number;
  intents: OrderIntent[];
  decisions: RiskDecision[];
  feedback: StrategyBarFeedback;
  agentEnabled: boolean;
  atMs: number;
}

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
  /** Of a stored day (0.42.0): the bid and ask that stood when it opened. */
  bid?: number;
  ask?: number;
  /** The recording has a hole before it. */
  hole?: boolean;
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

export interface OrderRequest {
  symbol: string;
  qty: number;
  tol: number;
  allowPartialFill: boolean;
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
}

export interface Notification {
  id: string;
  kind: "info" | "error" | "requested" | "filled" | "canceled";
  message: string;
  ts: number;
}

export interface LedgerRow {
  id: string;
  symbol: string;
  side: Side;
  qty: number;
  entryAvg: number;
  status: "open" | "closed";
  openedAtMs: number;
  closedAtMs?: number;
  exitAvg?: number;
  realizedPl?: number;
  quoteSource?: QuoteSourceLabel;
  spread?: number;
  mode: Mode;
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

export const IPC = {
  modeGet: "ta:mode:get",
  replayLoad: "ta:replay:load",
  replayPlay: "ta:replay:play",
  replayPause: "ta:replay:pause",
  replayReset: "ta:replay:reset",
  replaySeek: "ta:replay:seek",
  replaySetSpeed: "ta:replay:setSpeed",
  replaySetIntraTicks: "ta:replay:setIntraTicks",
  ordersPlaceLong: "ta:orders:placeLong",
  ordersPlaceShort: "ta:orders:placeShort",
  ordersFlatten: "ta:orders:flatten",
  ordersCancel: "ta:orders:cancel",
  ordersSetFillDelay: "ta:orders:setFillDelay",
  ledgerList: "ta:ledger:list",
  ledgerClear: "ta:ledger:clear",
  agentSetEnabled: "ta:agent:setEnabled",
  agentGetState: "ta:agent:getState",
  agentListStrategies: "ta:agent:listStrategies",
  agentSetStrategy: "ta:agent:setStrategy",
  agentSetParams: "ta:agent:setParams",
  agentSetTradeControls: "ta:agent:setTradeControls",
  eventBar: "ta:event:bar",
  eventQuote: "ta:event:quote",
  eventOrderState: "ta:event:orderState",
  eventLedger: "ta:event:ledger",
  eventNotify: "ta:event:notify",
  eventReplayState: "ta:event:replayState",
  eventSimNow: "ta:event:simNow",
  eventRevealReset: "ta:event:revealReset",
  eventAgentDecision: "ta:event:agentDecision",
} as const;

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

export interface AgentTradeControls {
  qty: number;
  tolUsd: number;
  warmupBars: number;
  /** Absolute max |position| after an order — must be ≥ qty or entries REJ */
  maxPositionShares: number;
}

export interface AgentState {
  enabled: boolean;
  /** Bare catalog id (e.g. ema-cross-9-21) */
  catalogId: string;
  /** id@version */
  strategyId: string;
  label: string;
  description: string;
  help: string;
  aggressiveness: StrategyAggressiveness;
  rank: number;
  /** As data (platform 0.28.0): the person's own strategy, or a built-in as the copy it would become. */
  spec?: StrategySpec;
  /** Its last test on stored days, when it is one's own (platform 0.28.0). */
  last?: StrategyResult;
  params: StrategyParams;
  mandate: RiskMandate;
  tradeControls: AgentTradeControls;
  defaultWarmupBars: number;
}

export interface TradeAgentApi {
  getMode: () => Promise<Mode>;
  replay: {
    load: (req: ReplayLoadRequest) => Promise<ReplayLoadResult>;
    play: () => Promise<{ ok: boolean; error?: string }>;
    pause: () => Promise<{ ok: boolean }>;
    reset: () => Promise<{ ok: boolean; error?: string }>;
    seek: (barIndex: number) => Promise<{ ok: boolean; error?: string }>;
    setSpeed: (speed: number) => Promise<{ ok: boolean }>;
    setIntraBarTicks: (n: number) => Promise<{ ok: boolean }>;
  };
  orders: {
    placeLong: (req: OrderRequest) => Promise<PlaceOrderResult>;
    placeShort: (req: OrderRequest) => Promise<PlaceOrderResult>;
    flatten: () => Promise<PlaceOrderResult>;
    cancel: (orderId: string) => Promise<PlaceOrderResult>;
    setFillDelayMaxSec: (sec: number) => Promise<{ ok: boolean }>;
  };
  /** The person's own strategies, in their own cell (platform 0.28.0). */
  strategies: {
    get: (id: string, version?: number) => Promise<StoredStrategy>;
    /** A built-in with its settings as they are now, as a strategy of one's own (not saved). */
    copy: (catalogId: string) => StrategySpec | undefined;
    save: (spec: StrategySpec, id?: string) => Promise<StoredStrategy>;
    archive: (id: string) => Promise<void>;
    test: (what: { id: string; version: number } | { spec: StrategySpec }, o: { symbol: string; cost: number; from?: string; to?: string }) => Promise<StrategyResult>;
    /** A stored day's candles from the pre-market on, and which days there are; the latest without a day (0.33.0). */
    day: (symbol: string, day?: string) => Promise<{ symbol: string; day: string; days: string[]; bars: ChartBar[] }>;
    find: (text: string, symbol: string) => Promise<PlaybookFindings>;
  };
  agent: {
    setEnabled: (on: boolean) => Promise<{ ok: boolean; state: AgentState }>;
    getState: () => Promise<AgentState>;
    listStrategies: () => Promise<StrategyCatalogItem[]>;
    setStrategy: (catalogId: string) => Promise<{ ok: boolean; error?: string; state?: AgentState }>;
    setParams: (params: StrategyParams) => Promise<{ ok: boolean; state: AgentState }>;
    setTradeControls: (c: {
      qty: number;
      tolUsd: number;
      warmupBars: number;
      maxPositionShares?: number;
    }) => Promise<{ ok: boolean; state: AgentState }>;
  };
  ledger: {
    list: () => Promise<LedgerRow[]>;
    clear: () => Promise<{ ok: boolean }>;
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
  onAgentDecision: (cb: (e: AgentDecisionEvent) => void) => () => void;
}

/** @deprecated alias — use TradeAgentApi */
export type TradeTutorApi = TradeAgentApi;

declare global {
  interface Window {
    ta: TradeAgentApi;
  }
}
