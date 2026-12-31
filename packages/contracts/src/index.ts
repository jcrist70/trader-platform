/**
 * @tp/contracts — every boundary in the platform, defined once.
 *
 * Services and apps depend on these schemas, never on each other's code (ADR-0005, P5).
 * The same schemas generate OpenAPI, AsyncAPI, and JSON Schema (tools/gen-specs.ts).
 */
import { PlaybookFindings, StoredStrategy, StrategyCondition, StrategyExample, StrategyIndicator, StrategyKept, StrategyMark, StrategyOperand, StrategyResult, StrategyRules, StrategySketch, StrategySpec, StrategyStep, StrategyTrade, StrategyWhen } from './strategy.ts';
import { z } from 'zod/v4';

/** Version of the contract set. Bumped when any schema changes shape. */
export const CONTRACTS_VERSION = '0.21.0';

// ---------------------------------------------------------------- identity

export const Mode = z.enum(['prod', 'dev', 'test']).meta({
  id: 'Mode',
  description: 'Instance mode. PROD, DEV, and TEST run side by side without sharing ports, credentials, journals, records, or configuration (ADR-0002).',
});
export type Mode = z.infer<typeof Mode>;

export const ServiceName = z.enum(['master', 'order-engine', 'stats', 'community', 'gateway']).meta({
  id: 'ServiceName',
  description: 'The services (ADR-0001, ADR-0008, ADR-0026, ADR-0027). The order engine alone touches money; the gateway alone answers on the home network and routes each signed-in person to their own cell; the community never touches money or market-data keys.',
});
export type ServiceName = z.infer<typeof ServiceName>;

export const Source = z
  .object({ service: ServiceName, mode: Mode })
  .meta({ id: 'Source', description: 'Who produced an event. Every event carries its source (P6).' });
export type Source = z.infer<typeof Source>;

// ---------------------------------------------------------------- health and instance

export const Health = z
  .object({
    ok: z.boolean(),
    service: ServiceName,
    mode: Mode,
    version: z.string(),
    contracts: z.string(),
    bootId: z.string().describe('Changes on every start; clients use it to detect a restart.'),
    startedAt: z.string().describe('ISO time of this boot.'),
    uptimeMs: z.number().int().nonnegative(),
    pid: z.number().int().positive(),
    user: z.string().optional().describe('The user whose cell this service belongs to (ADR-0027); absent for the owner\'s cell.'),
  })
  .meta({ id: 'Health', description: 'Liveness of one service instance. Open on loopback without a token.' });
export type Health = z.infer<typeof Health>;

export const InstanceInfo = z
  .object({
    service: ServiceName,
    mode: Mode,
    root: z.string().describe('Instance root folder.'),
    port: z.number().int().nonnegative(),
    credentials: z
      .object({
        backend: z.enum(['os', 'file']).describe('os = the OS credential store; file = a file in the instance folder (TEST).'),
        store: z.string().describe('Human name of the store, e.g. "macOS Keychain" or "Windows Credential Manager".'),
        namespace: z.string().describe('Service name the items are stored under; unique per instance (ADR-0010).'),
      })
      .describe('Where this service keeps its credentials. Never the credentials themselves.'),
    bootId: z.string(),
    version: z.string(),
  })
  .meta({ id: 'InstanceInfo', description: 'Where this instance lives. Requires a token.' });
export type InstanceInfo = z.infer<typeof InstanceInfo>;

/** Written to `<root>/run/<service>.json` after listen, so clients and the status page can find a service. */
export const ServiceRecord = z
  .object({
    service: ServiceName,
    mode: Mode,
    pid: z.number().int().positive(),
    port: z.number().int().positive(),
    bootId: z.string(),
    startedAt: z.string(),
    version: z.string(),
  })
  .meta({ id: 'ServiceRecord', description: 'Discovery record for a running service.' });
export type ServiceRecord = z.infer<typeof ServiceRecord>;

export const ServicesView = z
  .object({
    mode: Mode,
    services: z.array(
      z.object({
        service: ServiceName,
        running: z.boolean(),
        health: Health.optional(),
        error: z.string().optional(),
      }),
    ),
  })
  .meta({ id: 'ServicesView', description: 'The master’s view of every service in its instance.' });
export type ServicesView = z.infer<typeof ServicesView>;

// ---------------------------------------------------------------- broker profiles (order engine)

export const AccountKind = z.enum(['paper', 'live']).meta({ id: 'AccountKind' });
export type AccountKind = z.infer<typeof AccountKind>;

export const BrokerProfile = z
  .strictObject({
    id: z.string().min(1),
    broker: z.enum(['alpaca', 'sim']).describe('alpaca: a real Alpaca account. sim (0.16.0): the master\'s simulator, filling against the replay; DEV and TEST only, built in, never configured.'),
    account: AccountKind,
    credentialRef: z
      .string()
      .regex(/^broker\.[a-z0-9][a-z0-9-]*$/, 'must name a broker.<id> credential item')
      .describe('Name of the credential item (broker.<id>) holding this account\'s keys in the OS credential store. Never the keys themselves.'),
  })
  .meta({ id: 'BrokerProfile', description: 'A broker account the order engine may trade (configuration object).' });
export type BrokerProfile = z.infer<typeof BrokerProfile>;

export const ProfileStatus = z
  .object({
    id: z.string(),
    account: AccountKind,
    broker: z.enum(['alpaca', 'sim']).optional(),
    accepted: z.boolean(),
    reason: z.string().optional(),
    keys: z.enum(['present', 'missing']).describe('Whether the credential item named by credentialRef holds keys.'),
  })
  .meta({ id: 'ProfileStatus', description: 'Whether this instance accepts a profile. DEV and TEST refuse live accounts (ADR-0002).' });
export type ProfileStatus = z.infer<typeof ProfileStatus>;

export const OrderEngineStatus = z
  .object({ profiles: z.array(ProfileStatus) })
  .meta({ id: 'OrderEngineStatus' });
export type OrderEngineStatus = z.infer<typeof OrderEngineStatus>;

// ---------------------------------------------------------------- market data (master, `market` channel)

export const Symbol = z
  .string()
  .regex(/^[A-Z][A-Z0-9.-]{0,9}$/, 'an exchange symbol in capitals, e.g. RGTI or BRK.B')
  .meta({ id: 'Symbol' });

export const MarketTrade = z
  .object({
    type: z.literal('trade'),
    symbol: z.string(),
    price: z.number(),
    size: z.number(),
    ts: z.string().describe('Exchange timestamp (RFC 3339, nanoseconds kept as given).'),
    exchange: z.string().optional(),
    conditions: z.array(z.string()).optional(),
    id: z.string().optional().describe('The trade id the feed gives (unique with the exchange). Two trades can share time, price, size and exchange (0.11.3).'),
    replay: z.boolean().optional().describe('True on events a replay plays (0.24.1). The live market never carries it: a screen showing a recorded session takes only these.'),
  })
  .meta({ id: 'MarketTrade' });

export const MarketQuote = z
  .object({
    type: z.literal('quote'),
    symbol: z.string(),
    bid: z.number(),
    bidSize: z.number(),
    ask: z.number(),
    askSize: z.number(),
    ts: z.string(),
    replay: z.boolean().optional().describe('True on events a replay plays (0.24.1). The live market never carries it: a screen showing a recorded session takes only these.'),
  })
  .meta({ id: 'MarketQuote', description: 'Latest NBBO. Coalesced to at most one per symbol per 100 ms; the last one always arrives.' });

export const MarketBar = z
  .object({
    type: z.literal('bar'),
    symbol: z.string(),
    t: z.string().describe('Start of the minute (RFC 3339).'),
    o: z.number(),
    h: z.number(),
    l: z.number(),
    c: z.number(),
    v: z.number(),
    vw: z.number().optional(),
    n: z.number().optional(),
    corrected: z.boolean().optional().describe('True when the provider revised a bar it already sent.'),
    replay: z.boolean().optional().describe('True on events a replay plays (0.24.1). The live market never carries it: a screen showing a recorded session takes only these.'),
  })
  .meta({ id: 'MarketBar', description: 'A completed 1-minute bar from the provider.' });

export const MarketState = z.enum(['idle', 'no-keys', 'connecting', 'live', 'refused', 'error']).meta({ id: 'MarketState' });

export const MarketStatus = z
  .object({
    type: z.literal('status'),
    provider: z.literal('alpaca'),
    feed: z.enum(['sip', 'iex']),
    state: MarketState,
    message: z.string().optional().describe('What is wrong and what to do, when state is not live or idle.'),
    symbols: z.array(z.string()).describe('Symbols the hub is subscribed to (the watch list).'),
    since: z.string().describe('When the state last changed.'),
    fallback: z
      .object({ from: z.literal('sip'), to: z.literal('iex'), reason: z.string(), since: z.string() })
      .optional()
      .describe('Set while the hub uses IEX because the key has no SIP access; feed is then iex.'),
  })
  .meta({ id: 'MarketStatus' });

export const ReplayStatus = z
  .object({
    type: z.literal('replay'),
    state: z.enum(['off', 'playing', 'paused', 'ended']),
    day: z.string().optional().describe('The New York trading date being replayed.'),
    feed: z.enum(['sip', 'iex']).optional(),
    golden: z.string().optional().describe('The golden tape being played, when it is one (0.9.2).'),
    symbols: z.array(z.string()).optional(),
    speed: z.number().optional().describe('Replay speed: 1, 2, 5, 10, or 30 times real time.'),
    clock: z.string().optional().describe('The replayed session time (RFC 3339).'),
    start: z.string().optional().describe('First recorded event of the day.'),
    end: z.string().optional().describe('Last recorded event of the day.'),
  })
  .meta({ id: 'ReplayStatus', description: 'A recorded session being played back through the market channel (DEV and TEST only). While it plays, trades, quotes, and bars on the channel are the replay, not the live market.' });
export type ReplayStatus = z.infer<typeof ReplayStatus>;

// ------------------------------------------------------------------ history fills (0.9.4, ADR-0015)

export const HistoryJob = z
  .object({
    id: z.string(),
    feed: z.enum(['iex', 'sip']),
    day: z.string(),
    symbols: z.array(z.string()),
    reason: z.enum(['manual', 'after-close']),
    state: z.enum(['queued', 'running', 'done', 'failed']),
    gaps: z.array(z.object({ from: z.string(), to: z.string(), kinds: z.array(z.enum(['trades', 'quotes', 'bars'])).optional().describe('Only these kinds are missing here (an imported MDX day has trades and bars, not quotes); absent: all.') })).describe('The parts of 09:30–16:00 ET that neither the live recording nor an earlier fill or import covered.'),
    counts: z.object({ trades: z.number(), quotes: z.number(), bars: z.number() }),
    createdAt: z.string(),
    startedAt: z.string().optional(),
    endedAt: z.string().optional(),
    note: z.string().optional(),
    error: z.string().optional(),
  })
  .meta({ id: 'HistoryJob', description: 'A fill of a recorded (or never recorded) day from Alpaca history, on the day’s own feed.' });
export type HistoryJob = z.infer<typeof HistoryJob>;

export const HistoryEvent = z.object({ type: z.literal('history'), job: HistoryJob }).meta({ id: 'HistoryEvent', description: 'A history fill changed state or progressed.' });

export const MarketEvent = z
  .discriminatedUnion('type', [MarketTrade, MarketQuote, MarketBar, MarketStatus, ReplayStatus, HistoryEvent])
  .meta({ id: 'MarketEvent', description: 'Payload of the master\'s `market` channel.' });
export type MarketEvent = z.infer<typeof MarketEvent>;
export type MarketTrade = z.infer<typeof MarketTrade>;
export type MarketQuote = z.infer<typeof MarketQuote>;
export type MarketBar = z.infer<typeof MarketBar>;
export type MarketStatus = z.infer<typeof MarketStatus>;

export const MarketSnapshot = z
  .object({
    symbol: z.string(),
    lastTrade: MarketTrade.omit({ type: true, symbol: true }).optional(),
    quote: MarketQuote.omit({ type: true, symbol: true }).optional(),
    prevClose: z.number().optional(),
    dayOpen: z.number().optional(),
    dayHigh: z.number().optional(),
    dayLow: z.number().optional(),
    dayVolume: z.number().optional(),
  })
  .meta({ id: 'MarketSnapshot' });
export type MarketSnapshot = z.infer<typeof MarketSnapshot>;

export const MarketBars = z
  .object({ symbol: z.string(), feed: z.enum(['sip', 'iex']), bars: z.array(MarketBar.omit({ type: true, symbol: true, corrected: true })) })
  .meta({ id: 'MarketBars', description: "Today's 1-minute bars from 04:00 ET, oldest first." });

// ---------------------------------------------------------------- orders (order engine, `orders` channel)

export const OrderSide = z.enum(['buy', 'sell']).meta({ id: 'OrderSide' });
export const OrderType = z.enum(['market', 'limit']).meta({ id: 'OrderType' });
export const TimeInForce = z.enum(['day', 'gtc', 'ioc']).meta({ id: 'TimeInForce' });

export const OrderRequest = z
  .strictObject({
    profileId: z.string().optional().describe('Broker profile; defaults to the first accepted profile with keys.'),
    symbol: Symbol,
    side: OrderSide,
    qty: z.number().int().positive(),
    type: OrderType,
    limitPrice: z.number().positive().optional(),
    timeInForce: TimeInForce.default('day'),
    extendedHours: z.boolean().default(false),
    clientTs: z.string().optional().describe('When the person clicked, from the client clock (RFC 3339). Journaled with the order.'),
    intent: z.enum(['entry', 'exit']).default('entry').describe('entry opens a lot; exit closes the lot named by lotId, its whole quantity.'),
    lotId: z.string().optional().describe('The lot to close (intent exit).'),
    allowPartialFill: z.boolean().optional().describe('true: a day order that may fill in parts; false: fill-or-kill. Defaults to config/trading.json.'),
  })
  .meta({ id: 'OrderRequest', description: 'What a client asks the order engine to send. The rules and risk gate decide; the broker never sees a refused order.' });
export type OrderRequest = z.infer<typeof OrderRequest>;

export const OrderStatus = z.string().meta({ id: 'OrderStatus', description: "The broker's order status (new, accepted, partially_filled, filled, canceled, rejected, expired, …)." });

export const Order = z
  .object({
    id: z.string(),
    clientOrderId: z.string(),
    profileId: z.string(),
    symbol: z.string(),
    side: OrderSide,
    qty: z.number(),
    filledQty: z.number(),
    filledAvgPrice: z.number().optional(),
    type: z.string(),
    limitPrice: z.number().optional(),
    timeInForce: z.string(),
    extendedHours: z.boolean(),
    status: OrderStatus,
    createdAt: z.string(),
    updatedAt: z.string().optional(),
    filledAt: z.string().optional(),
  })
  .meta({ id: 'Order' });
export type Order = z.infer<typeof Order>;

export const Position = z
  .object({
    symbol: z.string(),
    qty: z.number().describe('Negative for a short position.'),
    avgEntryPrice: z.number(),
    marketValue: z.number().optional(),
    unrealizedPl: z.number().optional(),
    currentPrice: z.number().optional(),
    lastdayPrice: z.number().optional().describe("Previous close, for a position carried into today."),
  })
  .meta({ id: 'Position' });
export type Position = z.infer<typeof Position>;

export const Account = z
  .object({
    profileId: z.string(),
    account: AccountKind,
    status: z.string(),
    equity: z.number(),
    lastEquity: z.number().optional().describe('Equity at the end of the previous trading day (0.15.0).'),
    cash: z.number(),
    buyingPower: z.number(),
    daytradeCount: z.number().optional(),
    patternDayTrader: z.boolean().optional(),
  })
  .meta({ id: 'Account' });
export type Account = z.infer<typeof Account>;

export const MarketClock = z
  .object({ isOpen: z.boolean(), nextOpen: z.string().nullable(), nextClose: z.string().nullable(), timestamp: z.string() })
  .meta({ id: 'MarketClock', description: 'The broker’s market clock: whether the regular session is open now, and the next open and close (0.15.0).' });
export type MarketClock = z.infer<typeof MarketClock>;

// ---------------------------------------------------------------- lots and pairs (0.7.0)

export const LotSource = z.enum(['platform', 'external', 'imported']).meta({
  id: 'LotSource',
  description: 'platform: sent by this order engine; external: filled by another program on the account (Trader v01, the broker site); imported: from fills before 0.7.0.',
});

export const FillPiece = z
  .object({
    qty: z.number(),
    price: z.number(),
    ts: z.string(),
    orderId: z.string().optional(),
    fromTotals: z.boolean().optional().describe("True when the update stream missed this piece and it was recovered from the order's own totals (filled quantity and average price)."),
  })
  .meta({ id: 'FillPiece', description: 'One execution as the broker reported it.' });
export type FillPiece = z.infer<typeof FillPiece>;

export const Lot = z
  .object({
    id: z.string(),
    symbol: z.string(),
    side: z.enum(['long', 'short']),
    qty: z.number().describe('Shares still open.'),
    entryQty: z.number().describe('Shares the entry filled.'),
    entryPrice: z.number().describe('Average entry fill price.'),
    openedAt: z.string(),
    source: LotSource,
    entryOrderId: z.string().optional(),
    clientTs: z.string().optional(),
    exitWorking: z.object({ clientOrderId: z.string(), type: z.string(), limitPrice: z.number().optional() }).optional().describe('The one working exit for this lot, if any.'),
    fills: z.array(FillPiece).describe('Every entry execution that built this lot, in order.'),
    unfilled: z.number().optional().describe('Shares of the entry order that ended without filling.'),
  })
  .meta({ id: 'Lot', description: 'One entry and what is left of it. Lots on a symbol are all long or all short.' });
export type Lot = z.infer<typeof Lot>;

export const TradePair = z
  .object({
    id: z.string(),
    lotId: z.string(),
    symbol: z.string(),
    side: z.enum(['long', 'short']),
    qty: z.number(),
    entryPrice: z.number(),
    exitPrice: z.number(),
    pl: z.number(),
    openedAt: z.string(),
    closedAt: z.string(),
    source: z.enum(['platform', 'external', 'imported', 'flatten']).describe('What closed the lot.'),
    entryFills: z.array(FillPiece).describe('The entry executions of the lot.'),
    exitFills: z.array(FillPiece).describe('The exit executions that closed this part of the lot; the exit price is their average.'),
    unfilled: z.number().optional().describe('Shares of the exit order that ended without filling; they are still open in the lot.'),
    closedBy: z.string().optional().describe('Client order id of the exit.'),
  })
  .meta({ id: 'TradePair', description: 'An entry paired with its exit.' });
export type TradePair = z.infer<typeof TradePair>;

export const ReconcileState = z
  .object({
    state: z.enum(['in-sync', 'pending', 'discrepancy']).describe('pending: orders are working, so a difference is expected for now.'),
    checkedAt: z.string(),
    symbols: z.array(z.object({ symbol: z.string(), broker: z.number(), platform: z.number() })).describe('Symbols where the broker and the lots disagree.'),
    since: z.string().optional().describe('When the current discrepancy was first seen.'),
    message: z.string().optional(),
  })
  .meta({ id: 'ReconcileState' });
export type ReconcileState = z.infer<typeof ReconcileState>;

export const LotsView = z
  .object({ lots: z.array(Lot), pairs: z.array(TradePair).describe("Today's closed pairs."), reconcile: ReconcileState, allowPartialFillDefault: z.boolean() })
  .meta({ id: 'LotsView' });
export type LotsView = z.infer<typeof LotsView>;

export const DayPnl = z
  .object({
    day: z.string().describe('New York trading date.'),
    realized: z.number().describe("From today's fills, first in, first out per symbol."),
    unrealized: z.number().describe('Open positions at the broker’s last price.'),
    total: z.number(),
    perSymbol: z.array(z.object({ symbol: z.string(), realized: z.number(), unrealized: z.number(), closed: z.number().describe('Shares closed today: the quantity the realized P/L is on.'), traded: z.number().describe('Shares filled today, both sides.'), openQty: z.number() })),
    notes: z.array(z.string()).optional(),
  })
  .meta({ id: 'DayPnl' });
export type DayPnl = z.infer<typeof DayPnl>;

/** Which account (broker profile) an orders event is about (0.15.4); absent only before a profile is connected. */
const ACCOUNT = { profileId: z.string().optional() };

export const OrdersEvent = z
  .discriminatedUnion('type', [
    z.object({ ...ACCOUNT, type: z.literal('order'), event: z.string().describe('Broker event: new, fill, partial_fill, canceled, rejected, …'), order: Order, ts: z.string() }),
    z.object({ ...ACCOUNT, type: z.literal('fill'), orderId: z.string(), symbol: z.string(), side: OrderSide, qty: z.number(), price: z.number(), ts: z.string(), positionQty: z.number().optional() }),
    z.object({ ...ACCOUNT, type: z.literal('positions'), positions: z.array(Position) }),
    z.object({ ...ACCOUNT, type: z.literal('account'), account: Account }),
    z.object({ ...ACCOUNT, type: z.literal('pnl'), pnl: DayPnl }),
    z.object({ ...ACCOUNT, type: z.literal('lots'), view: LotsView }),
    z.object({ ...ACCOUNT, type: z.literal('notice'), level: z.enum(['info', 'warn', 'error']), text: z.string(), ts: z.string() }),
    z.object({ ...ACCOUNT, type: z.literal('broker'), state: z.enum(['idle', 'connecting', 'live', 'error']), message: z.string().optional() }),
  ])
  .meta({ id: 'OrdersEvent', description: "Payload of the order engine's `orders` channel." });
export type OrdersEvent = z.infer<typeof OrdersEvent>;

// ---------------------------------------------------------------- streams (WSS)

export const Heartbeat = z
  .object({ uptimeMs: z.number().int().nonnegative() })
  .meta({ id: 'Heartbeat', description: 'Payload of the health channel.' });
export type Heartbeat = z.infer<typeof Heartbeat>;

export const StreamEvent = z
  .object({
    kind: z.literal('event'),
    channel: z.string(),
    seq: z.number().int().positive().describe('Monotonic within one boot of the producing service.'),
    bootId: z.string(),
    ts: z.string(),
    source: Source,
    data: z.unknown(),
  })
  .meta({ id: 'StreamEvent', description: 'One event on a channel. Reconnecting clients resume from their last seq (P2).' });
export type StreamEvent = z.infer<typeof StreamEvent>;

export const StreamReset = z
  .object({
    kind: z.literal('reset'),
    channel: z.string(),
    bootId: z.string(),
    reason: z.enum(['new-boot', 'gap']),
    firstSeq: z.number().int().nonnegative().describe('Lowest seq still available; 0 if none yet.'),
    source: Source,
  })
  .meta({ id: 'StreamReset', description: 'Sent when a client cannot resume (the service restarted, or the requested seq fell out of the buffer).' });
export type StreamReset = z.infer<typeof StreamReset>;

export const StreamMessage = z.discriminatedUnion('kind', [StreamEvent, StreamReset]).meta({ id: 'StreamMessage' });
export type StreamMessage = z.infer<typeof StreamMessage>;

// ---------------------------------------------------------------- errors

export const ApiError = z
  .object({ error: z.string(), detail: z.string().optional() })
  .meta({ id: 'ApiError' });
export type ApiError = z.infer<typeof ApiError>;

/** Every named schema, for spec generation. */
// ------------------------------------------------------------------ stats service (0.9.0, ADR-0008)

export const PythonRuntime = z
  .object({
    ok: z.boolean().describe('A Python with numpy, pandas, and scikit-learn was found.'),
    path: z.string().optional(),
    version: z.string().optional(),
    packages: z.record(z.string(), z.string()).describe('Package name to version; "missing" when absent.'),
    tried: z.array(z.string()).describe('Interpreters tried, in order.'),
    message: z.string().optional(),
  })
  .meta({ id: 'PythonRuntime', description: 'The Python the stats service runs trendstat with.' });
export type PythonRuntime = z.infer<typeof PythonRuntime>;

export const StatsJobKind = z.enum(['smoke', 'tapes', 'module']);
export const Feed = z.enum(['iex', 'sip']);

export const SmokeVerdict = z
  .object({
    passed: z.boolean(),
    signal: z.object({ excessBps: z.number().optional(), foldsPositive: z.string().optional(), auc: z.number().optional(), verdict: z.string().optional(), passed: z.boolean() }),
    null: z.object({ excessBps: z.number().optional(), foldsPositive: z.string().optional(), auc: z.number().optional(), verdict: z.string().optional(), passed: z.boolean() }),
  })
  .meta({ id: 'SmokeVerdict', description: "trendstat's synthetic proof: it must find the planted signal and call the shuffled null 'NOT AN EDGE', in its own words." });
export type SmokeVerdict = z.infer<typeof SmokeVerdict>;

export const StatsJob = z
  .object({
    id: z.string(),
    kind: StatsJobKind,
    module: z.string().optional().describe('For kind module: the trendstat module run, e.g. qflow.train.'),
    args: z.array(z.string()).optional(),
    feed: Feed.optional().describe('tapes and module: which feed’s recordings and bars.'),
    golden: z.string().optional().describe('tapes and module: the golden tape built from or run on (0.9.2).'),
    state: z.enum(['queued', 'running', 'done', 'failed']),
    step: z.string().optional().describe('The step running now (smoke: data, build, train, null).'),
    createdAt: z.string(),
    startedAt: z.string().optional(),
    endedAt: z.string().optional(),
    exitCode: z.number().optional(),
    error: z.string().optional(),
    smoke: SmokeVerdict.optional(),
    result: z.record(z.string(), z.unknown()).optional().describe('tapes: the symbol-days built and skipped, with reasons and coverage. Any run that prints a RESULT line: that object (tpstats.marks: the day’s bars, lines, walks and bounces). qflow.train: its walk-forward summary in its own words, under train.'),
    reports: z.array(z.string()).optional().describe('Report files the run wrote or changed, relative to the reports folder (0.17.0).'),
    tail: z.array(z.string()).describe('The last lines of output.'),
  })
  .meta({ id: 'StatsJob', description: 'A trendstat run in the stats service. One runs at a time; others queue.' });
export type StatsJob = z.infer<typeof StatsJob>;

export const StatsStatus = z
  .object({
    python: PythonRuntime,
    source: z.object({ repo: z.string(), commit: z.string() }).describe('The trendstat commit this service carries.'),
    dataDir: z.string().describe('The instance’s stats data folder; QFLOW_DATA for a run is its iex or sip subfolder.'),
    store: z.string().describe('The market-data store the tapes are read from (ADR-0011).'),
    jobs: z.object({ running: z.number(), queued: z.number(), total: z.number() }),
  })
  .meta({ id: 'StatsStatus' });
export type StatsStatus = z.infer<typeof StatsStatus>;

export const StatsRunRequest = z
  .strictObject({
    kind: StatsJobKind,
    module: z.string().regex(/^(qflow|tpstats)\.[a-z0-9_]+$/).optional(),
    args: z.array(z.string().max(200)).max(40).optional(),
    feed: Feed.optional().describe('tapes: required. module: which feed’s bars (default: SIP if built, else IEX).'),
    days: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(400).optional().describe('tapes: only these New York dates.'),
    symbols: z.array(z.string().regex(/^[A-Za-z.]{1,10}$/)).max(50).optional().describe('tapes: only these symbols.'),
    partial: z.boolean().optional().describe('tapes: include days the recording does not cover from 09:30 to 16:00 ET.'),
    force: z.boolean().optional().describe('tapes: rebuild bars that exist.'),
    golden: z.string().regex(/^(iex|sip)-\d{4}-\d{2}-\d{2}-[0-9a-f]{12}$/).optional().describe('tapes: build from this golden tape (checked against its hashes first) into a data folder of its own. module: run on that folder.'),
  })
  .meta({ id: 'StatsRunRequest', description: 'smoke: the synthetic proof. tapes: build trendstat bars from the platform’s recordings. module: any trendstat module except those that fetch data (pull, diagnose); its data comes from the platform store.' });
export type StatsRunRequest = z.infer<typeof StatsRunRequest>;

export const StatsEvent = z.object({ type: z.literal('job'), job: StatsJob }).meta({ id: 'StatsEvent', description: 'A job changed state or printed output.' });
export type StatsEvent = z.infer<typeof StatsEvent>;

export const BarsDay = z.object({ day: z.string(), bars: z.number().optional(), complete: z.boolean().optional(), coverage: z.string().optional(), gapSeconds: z.number().optional(), fromStore: z.boolean() });
export const StatsBars = z
  .object({ feeds: z.record(z.string(), z.record(z.string(), z.array(BarsDay))) })
  .meta({ id: 'StatsBars', description: 'trendstat bar files per feed (iex, sip, golden:<id>) and symbol: the days built, how many bars, whether the recording covered the whole session, and how much of it was not recorded.' });
export type StatsBars = z.infer<typeof StatsBars>;

// ---------------------------------------------------------------- the record (R1, ADR-0020)

export const RecordApp = z
  .enum(['trader-v01', 'desk', 'trader', 'tutor', 'agent'])
  .meta({ id: 'RecordApp', description: 'The app or screen that wrote a record event: desk, trader (Live Trader on the platform) and tutor are the platform screens, named per order (0.16.7); trader-v01 is an import from the original Trader.' });
/** The platform screens an order can come from (0.16.7): sent as the x-tp-screen request header. */
export const Screen = z.enum(['desk', 'trader', 'tutor', 'agent']).meta({ id: 'Screen', description: 'Which platform screen sent a request to the order engine (header x-tp-screen; desk when absent). agent (0.25.0): Trade Agent, which may trade only the simulator account.' });
export type Screen = z.infer<typeof Screen>;
export const RecordKind = z
  .enum(['decision', 'order-state', 'journal', 'note'])
  .meta({ id: 'RecordKind', description: 'decision: what the trader asked for (a click, with its request); order-state: what became of an order; journal: one execution as the app recorded it; note: free text.' });
export const RecordEvent = z
  .object({
    id: z.string().min(8).max(80).describe('Unique per event, chosen by the app; sending the same id again is ignored.'),
    app: RecordApp,
    appVersion: z.string().max(40),
    account: z.string().max(40).describe('Which of the app’s accounts or profiles (never a key).'),
    kind: RecordKind,
    ts: z.string().describe('When the app saw it (RFC 3339, UTC).'),
    symbol: z.string().max(12).optional(),
    payload: z.record(z.string(), z.unknown()).describe('The app’s own record of it, as the app holds it (no credentials).'),
  })
  .meta({ id: 'RecordEvent', description: 'One event in the record: a decision, an order’s state, or an execution, as the app that made it saw it.' });
export const RecordAppend = z.object({ events: z.array(RecordEvent).min(1).max(500) }).meta({ id: 'RecordAppend' });
export const RecordAppendResult = z.object({ accepted: z.number().int(), duplicates: z.number().int() }).meta({ id: 'RecordAppendResult' });
export const RecordStreamEvent = z.object({ type: z.literal('record'), event: RecordEvent.extend({ rx: z.string() }) }).meta({ id: 'RecordStreamEvent', description: 'An event just added to the record.' });
export type RecordEvent = z.infer<typeof RecordEvent>;

export * from './strategy.ts';

export const SCHEMAS = {
  StrategyIndicator,
  StrategyOperand,
  StrategyCondition,
  PlaybookFindings,
  StrategyMark,
  StrategySketch,
  StrategyExample,
  StrategyKept,
  StrategyStep,
  StrategyWhen,
  StrategyRules,
  StrategySpec,
  StrategyTrade,
  StrategyResult,
  StoredStrategy,
  MarketClock,
  RecordApp,
  Screen,
  RecordKind,
  RecordEvent,
  RecordAppend,
  RecordAppendResult,
  RecordStreamEvent,
  Mode,
  ServiceName,
  Source,
  Health,
  InstanceInfo,
  ServiceRecord,
  ServicesView,
  AccountKind,
  BrokerProfile,
  ProfileStatus,
  OrderEngineStatus,
  Heartbeat,
  StreamEvent,
  StreamReset,
  StreamMessage,
  ApiError,
  Symbol,
  MarketTrade,
  MarketQuote,
  MarketBar,
  ReplayStatus,
  HistoryJob,
  HistoryEvent,
  PythonRuntime,
  SmokeVerdict,
  StatsJob,
  StatsStatus,
  StatsRunRequest,
  StatsEvent,
  StatsBars,
  MarketState,
  MarketStatus,
  MarketEvent,
  MarketSnapshot,
  MarketBars,
  OrderSide,
  OrderType,
  TimeInForce,
  OrderRequest,
  OrderStatus,
  Order,
  Position,
  Account,
  OrdersEvent,
  DayPnl,
  LotSource,
  Lot,
  TradePair,
  ReconcileState,
  LotsView,
  FillPiece,
} as const;

export { z };
