/**
 * OpenAPI 3.1 and AsyncAPI 3.0 documents generated from the zod contracts.
 * Services serve their own document at /openapi.json; tools/gen-specs.ts writes all of them to disk.
 */
import { z } from 'zod/v4';
import { CONTRACTS_VERSION, SCHEMAS, type ServiceName } from './index.ts';

type JsonObject = Record<string, unknown>;

export function jsonSchemas(): Record<string, JsonObject> {
  const out: Record<string, JsonObject> = {};
  for (const [name, schema] of Object.entries(SCHEMAS)) {
    out[name] = z.toJSONSchema(schema as z.ZodType, { target: 'draft-2020-12', unrepresentable: 'any' }) as JsonObject;
  }
  return out;
}

const ref = (name: keyof typeof SCHEMAS) => ({ $ref: `#/components/schemas/${name}` });
const okJson = (name: keyof typeof SCHEMAS, description: string) => ({
  description,
  content: { 'application/json': { schema: ref(name) } },
});
const unauthorized = { description: 'Missing or wrong bearer token', content: { 'application/json': { schema: ref('ApiError') } } };

/** Every contract as an OpenAPI component; cross-references point at #/components/schemas/<id>. */
function componentSchemas(): Record<string, JsonObject> {
  const reg = z.toJSONSchema(z.globalRegistry, { uri: (id) => `#/components/schemas/${id}`, unrepresentable: 'any' }) as {
    schemas: Record<string, JsonObject>;
  };
  const out: Record<string, JsonObject> = {};
  for (const name of Object.keys(SCHEMAS)) {
    const { $schema: _s, $id: _i, ...rest } = (reg.schemas[name] ?? {}) as JsonObject & { $schema?: string; $id?: string };
    out[name] = rest;
  }
  return out;
}

function components(): JsonObject {
  return {
    schemas: componentSchemas(),
    securitySchemes: { bearer: { type: 'http', scheme: 'bearer', description: 'Per-service token from the instance credential store (ADR-0004).' } },
  };
}

export function openApi(service: ServiceName, version: string): JsonObject {
  const common: JsonObject = {
    '/health': { get: { summary: 'Liveness of this instance', security: [], responses: { 200: okJson('Health', 'Healthy') } } },
    '/v1/instance': { get: { summary: 'Where this instance lives', responses: { 200: okJson('InstanceInfo', 'Instance'), 401: unauthorized } } },
    '/openapi.json': { get: { summary: 'This document', security: [], responses: { 200: { description: 'OpenAPI 3.1' } } } },
  };
  const json = (description: string) => ({ description, content: { 'application/json': {} } });
  const body = (name: keyof typeof SCHEMAS | undefined, example: Record<string, unknown>) => ({
    required: true,
    content: { 'application/json': { ...(name ? { schema: ref(name) } : { schema: { type: 'object' } }), example } },
  });
  const err = { 400: json('Bad input'), 401: unauthorized, 409: json('Not possible in this state (no key, no profile)'), 422: json('Refused by the rules and risk gate or the broker'), 502: json('Alpaca error') };
  const own: JsonObject =
    service === 'master'
      ? {
          '/': { get: { summary: 'Status page (web URL)', security: [], responses: { 200: { description: 'HTML', content: { 'text/html': {} } } } } },
          '/desk': { get: { summary: 'The desk (web URL); signed in through pnpm desk', security: [], responses: { 200: { description: 'HTML', content: { 'text/html': {} } } } } },
          '/v1/services': { get: { summary: 'Health of every service in this instance', responses: { 200: okJson('ServicesView', 'Services'), 401: unauthorized } } },
          '/v1/market': { get: { summary: 'Market hub status, watch list, and latest trade and quote per symbol', responses: { 200: json('{ status: MarketStatus, latest }'), 401: unauthorized } } },
          '/v1/market/watch': { post: { summary: 'Add or remove a watch-list symbol', requestBody: body(undefined, { symbol: 'RGTI', watch: true }), responses: { 200: okJson('MarketStatus', 'New status'), ...err } } },
          '/v1/market/bars': { get: { summary: "Today's 1-minute bars from 04:00 ET", parameters: [{ name: 'symbol', in: 'query', required: true, schema: { type: 'string' } }, { name: 'date', in: 'query', schema: { type: 'string', format: 'date' } }], responses: { 200: okJson('MarketBars', 'Bars'), ...err } } },
          '/v1/market/snapshot': { get: { summary: 'Latest trade, quote, and day figures', parameters: [{ name: 'symbol', in: 'query', required: true, schema: { type: 'string' } }], responses: { 200: okJson('MarketSnapshot', 'Snapshot'), ...err } } },
          '/v1/recorder': { get: { summary: 'Session recorder state and counts', responses: { 200: json('Recorder status'), 401: unauthorized } } },
          '/v1/tapes': { get: { summary: 'What the market-data store holds', responses: { 200: json('Tapes per feed, day, and symbol'), 401: unauthorized } } },
          '/v1/history': { get: { summary: 'History fills (newest first); with ?id= one fill; with ?feed=&day=[&symbols=] the gaps a fill would fetch now', parameters: [{ name: 'id', in: 'query', schema: { type: 'string' } }, { name: 'feed', in: 'query', schema: { type: 'string', enum: ['iex', 'sip'] } }, { name: 'day', in: 'query', schema: { type: 'string' } }, { name: 'symbols', in: 'query', schema: { type: 'string' } }], responses: { 200: json('{ jobs: HistoryJob[] }, HistoryJob, or the gaps'), 401: unauthorized, 404: json('No such fill') } } },
          '/v1/record': {
            get: { summary: 'The record (R1): with ?day= that day’s events (filter with app, kind, symbol, account); without, the days held', parameters: [{ name: 'day', in: 'query', schema: { type: 'string' } }, { name: 'app', in: 'query', schema: { type: 'string' } }, { name: 'kind', in: 'query', schema: { type: 'string' } }, { name: 'symbol', in: 'query', schema: { type: 'string' } }, { name: 'account', in: 'query', schema: { type: 'string' } }], responses: { 200: json('{ day, events } or { root, days }'), 401: unauthorized } },
            post: { summary: 'Append events to the record; an id already held is ignored. Takes token.record (apps) or the master token', requestBody: body('RecordAppend', { events: [{ id: 'trader-v01-6c1f2e', app: 'trader-v01', appVersion: '0.1.0', account: '1', kind: 'decision', ts: '2026-12-22T15:31:02.120Z', symbol: 'RGTI', payload: { action: 'long', qty: 100, tol: 0.01, clickBid: 12.4, clickAsk: 12.41 } }] }), responses: { 200: okJson('RecordAppendResult', 'Accepted and duplicate counts'), 400: json('Bad input, or a payload that looks like it holds a credential'), 401: unauthorized } },
          },
          '/v1/market/dualvol': { get: { summary: 'Buy and sell volume per minute (tick rule, Lee–Ready, aggressor) from the day’s recorded trades and quotes, computed with Trader v01’s code', parameters: [{ name: 'symbol', in: 'query', required: true, schema: { type: 'string' } }], responses: { 200: json('DualVolPack (Trader v01 shape)'), 400: json('symbol is required'), 401: unauthorized } } },
          '/trader': { get: { summary: 'Trader v01’s screens on the platform (sign in with pnpm trader)', security: [], responses: { 200: { description: 'HTML page' } } } },
          '/v1/history/fill': { post: { summary: 'Fill a day’s gaps in 09:30–16:00 ET from Alpaca history, on the day’s own feed; a day never recorded needs symbols and is fetched whole', requestBody: body(undefined, { feed: 'sip', day: '2026-12-21', symbols: ['RGTI'] }), responses: { 201: okJson('HistoryJob', 'Queued'), 400: json('Bad input'), 401: unauthorized, 409: json('No market-data key') } } },
          '/v1/strategies': {
            get: { summary: 'The person’s own strategies, latest versions (0.28.0); with ?id= (&version=) one of them; with ?copy=<built-in id> a built-in as a new strategy, not saved', parameters: [{ name: 'id', in: 'query', schema: { type: 'string' } }, { name: 'version', in: 'query', schema: { type: 'integer' } }, { name: 'copy', in: 'query', schema: { type: 'string' } }], responses: { 200: json('{ strategies: StoredStrategy[] }, a StoredStrategy, or { spec: StrategySpec }'), 401: unauthorized, 404: json('No such strategy') } },
            post: { summary: 'Save a strategy: a new one, or with id its next version. Versions never change', requestBody: body(undefined, { id: 'my-0123456789', spec: { format: 1, name: 'EMA 9/21', description: '', qty: 100, body: { kind: 'rules', rules: { indicators: [{ id: 'fast', type: 'ema', period: 9 }, { id: 'slow', type: 'ema', period: 21 }], long: [[{ a: { k: 'ind', id: 'fast' }, op: 'crossesAbove', b: { k: 'ind', id: 'slow' } }]], short: [], exitLong: [[{ a: { k: 'ind', id: 'fast' }, op: 'crossesBelow', b: { k: 'ind', id: 'slow' } }]], exitShort: [], onOpposite: 'ignore' } } } }), responses: { 200: okJson('StoredStrategy', 'The next version'), 201: okJson('StoredStrategy', 'Version 1'), 400: json('What is wrong with it'), 401: unauthorized } },
          },
          '/v1/strategies/archive': { post: { summary: 'Hide a strategy; its versions stay, because the record names them', requestBody: body(undefined, { id: 'my-0123456789' }), responses: { 200: json('{ ok }'), 401: unauthorized, 404: json('No such strategy') } } },
          '/v1/strategies/day': { get: { summary: 'One stored day of a symbol from 04:00 to 16:00 as [time, open, high, low, close, volume, bid, ask, hole] a minute (bid and ask as it opened, null where none is stored; hole 1 on the first candle after a gap in the recording), and which days are stored (?symbol=&day=; the latest without a day)', responses: { 200: json('{ symbol, day, feed, days, bars }'), 400: json('Bad symbol'), 401: unauthorized, 404: json('That day is not stored'), 409: json('Nothing stored') } } },
          '/v1/strategies/find': { post: { summary: 'Every time a playbook’s setups were complete on the stored days of a symbol, what followed, and what went with it', requestBody: body(undefined, { text: 'setup dip, long\n  1 touch lower band\n  exit if touch middle\n  expect touch middle within 20 candles', symbol: 'RGTI' }), responses: { 200: okJson('PlaybookFindings', 'What was found'), 400: json('What is wrong with the playbook, by line'), 401: unauthorized, 409: json('Nothing stored, or a test is running') } } },
          '/v1/strategies/test': { post: { summary: 'Test a strategy (id, or a spec not saved yet) on the stored days of a symbol: decided on finished candles, filled at the recorded bid and ask when the next candle opened; where no quotes are stored, at its open less cost, half an assumed spread', requestBody: body(undefined, { id: 'my-0123456789', symbol: 'RGTI', cost: 0.005 }), responses: { 200: okJson('StrategyResult', 'What happened on those days'), 400: json('What is wrong with it'), 401: unauthorized, 409: json('Nothing stored, or a test is running') } } },
          '/v1/replay': { get: { summary: 'Replay state, whether this mode may replay, and the recorded days and golden tapes it can play', responses: { 200: json('{ allowed, status: ReplayStatus, days, golden }'), 401: unauthorized } } },
          '/v1/replay/start': { post: { summary: 'Play a recorded day, or a golden tape (checked against its hashes first), through the market channel (DEV and TEST only)', requestBody: body(undefined, { day: '2026-12-21', feed: 'iex', from: '09:30', speed: 5 }), responses: { 201: okJson('ReplayStatus', 'Replay started'), 403: json('PROD never replays'), ...err } } },
          '/v1/replay/control': { post: { summary: 'Pause, resume, change speed (1, 2, 5, 10, 30), or stop the replay', requestBody: body(undefined, { action: 'speed', speed: 10 }), responses: { 200: okJson('ReplayStatus', 'Replay state'), ...err, 409: json('No replay is running') } } },
        }
      : {
          '/v1/status': { get: { summary: 'Broker profiles and whether this instance accepts them', responses: { 200: okJson('OrderEngineStatus', 'Status'), 401: unauthorized } } },
          '/v1/broker': { get: { summary: 'Active profile, update-stream state, account, and risk limits', responses: { 200: json('Broker state'), 401: unauthorized } } },
          '/v1/positions': { get: { summary: 'Open positions', responses: { 200: json('{ positions: Position[] }'), ...err } } },
          '/v1/clock': { get: { summary: 'The broker’s market clock: open now, next open and close', responses: { 200: okJson('MarketClock', 'Clock'), ...err } } },
          '/v1/pnl': { get: { summary: "Today's P/L: realized from closed pairs, unrealized from open lots", responses: { 200: okJson('DayPnl', 'Day P/L'), ...err } } },
          '/v1/lots': { get: { summary: "Open lots, today's closed pairs, reconciliation state, and the partial-fill default", responses: { 200: okJson('LotsView', 'Lots'), ...err } } },
          '/v1/lots/reconcile': { post: { summary: 'Check the lots against the broker now (the engine also does this on its own, continuously)', requestBody: body(undefined, {}), responses: { 200: okJson('ReconcileState', 'Reconciliation state'), ...err } } },
          '/v1/lots/flatten': { post: { summary: 'Flatten or cover every lot of one symbol at market, after cancelling its working orders', requestBody: body(undefined, { symbol: 'RGTI' }), responses: { 201: json('{ order: Order }'), 404: json('Nothing held in that symbol'), ...err } } },
          '/v1/lots/flatten-all': { post: { summary: 'Cancel every working order, then flatten or cover every symbol at market', requestBody: body(undefined, {}), responses: { 201: json('{ results }'), ...err } } },
          '/v1/orders': {
            get: { summary: "Today's orders", parameters: [{ name: 'status', in: 'query', schema: { type: 'string', enum: ['open', 'all'] } }], responses: { 200: json('{ orders: Order[] }'), ...err } },
            post: { summary: 'Send an entry (opens or adds to a lot) or an exit of one lot (intent exit, lotId) through the rules and risk gate', requestBody: body('OrderRequest', { symbol: 'RGTI', side: 'buy', qty: 100, type: 'limit', limitPrice: 12.85, intent: 'entry', allowPartialFill: true, clientTs: '2026-12-21T18:40:00.000Z' }), responses: { 201: json('{ order: Order }'), ...err } },
          },
          '/v1/orders/cancel': { post: { summary: 'Cancel an order', requestBody: body(undefined, { id: '<order id>' }), responses: { 202: json('Cancel sent'), ...err } } },
          '/v1/positions/close': { post: { summary: 'Same as /v1/lots/flatten (kept for older callers)', requestBody: body(undefined, { symbol: 'RGTI' }), responses: { 201: json('{ order: Order }'), 404: json('No such position'), ...err } } },
          '/v1/positions/close-all': { post: { summary: 'Same as /v1/lots/flatten-all (kept for older callers)', requestBody: body(undefined, {}), responses: { 201: json('{ results }'), ...err } } },
        };
  const stats: JsonObject = {
    '/v1/stats': { get: { summary: 'The Python running trendstat, the trendstat commit carried, the data folder, and job counts', parameters: [{ name: 'refresh', in: 'query', schema: { type: 'string', enum: ['1'] } }], responses: { 200: okJson('StatsStatus', 'Stats status'), 401: unauthorized } } },
    '/v1/stats/bars': { get: { summary: 'trendstat bar files per feed and symbol: days built, bars per day, and whether the recording covered the whole session', responses: { 200: okJson('StatsBars', 'Bars built'), 401: unauthorized } } },
    '/v1/stats/jobs': {
      get: { summary: 'All runs, newest first; with ?id= one run', parameters: [{ name: 'id', in: 'query', schema: { type: 'string' } }], responses: { 200: json('{ jobs: StatsJob[] } or StatsJob'), 401: unauthorized, 404: json('No such run') } },
      post: { summary: "Run trendstat: kind smoke (its synthetic proof), kind tapes (build its bars from the platform's recordings), or kind module (a qflow module with arguments on one feed's bars; pull and diagnose are refused, data comes from the store)", requestBody: body('StatsRunRequest', { kind: 'tapes', feed: 'iex', days: ['2026-12-22'], symbols: ['RGTI'] }), responses: { 201: okJson('StatsJob', 'Queued'), 400: json('Bad input'), 401: unauthorized, 403: json('A module that fetches data itself'), 409: json('No usable Python') } },
    },
  };
  return {
    openapi: '3.1.0',
    info: { title: `trader-platform ${service}`, version, 'x-contracts-version': CONTRACTS_VERSION },
    servers: [{ url: 'http://127.0.0.1:{port}', variables: { port: { default: service === 'master' ? '47510' : service === 'stats' ? '47530' : '47520', description: 'DEV block; PROD uses 47410/47420/47430' } } }],
    security: [{ bearer: [] }],
    paths: { ...common, ...(service === 'stats' ? stats : own) },
    components: components(),
  };
}

export function asyncApi(service: ServiceName, version: string): JsonObject {
  return {
    asyncapi: '3.0.0',
    info: { title: `trader-platform ${service} streams`, version, 'x-contracts-version': CONTRACTS_VERSION },
    servers: { local: { host: '127.0.0.1', protocol: 'ws', pathname: '/ws', description: 'Query: channel, token, from (seq), boot (bootId)' } },
    channels: {
      health: {
        address: 'health',
        description: 'Heartbeat every TP_HEARTBEAT_MS (default 1000 ms). Payload: Heartbeat.',
        messages: { event: { payload: ref('StreamEvent') }, reset: { payload: ref('StreamReset') } },
      },
      ...(service === 'stats'
        ? {
            stats: {
              address: 'stats',
              description: 'trendstat runs: state changes and their latest output. Payload: StatsEvent.',
              messages: { event: { payload: ref('StreamEvent') }, reset: { payload: ref('StreamReset') }, data: { payload: ref('StatsEvent') } },
            },
          }
        : service === 'master'
        ? {
            market: {
              address: 'market',
              description: 'Live market data for the watch list: trades, coalesced quotes, 1-minute bars, and hub status. Payload: MarketEvent.',
              messages: { event: { payload: ref('StreamEvent') }, reset: { payload: ref('StreamReset') }, data: { payload: ref('MarketEvent') } },
            },
            record: {
              address: 'record',
              description: 'Events as they are added to the record (R1). Payload: RecordStreamEvent.',
              messages: { event: { payload: ref('StreamEvent') }, reset: { payload: ref('StreamReset') }, data: { payload: ref('RecordStreamEvent') } },
            },
          }
        : {
            orders: {
              address: 'orders',
              description: 'Order updates, fills, positions, account, and broker connection state. Payload: OrdersEvent.',
              messages: { event: { payload: ref('StreamEvent') }, reset: { payload: ref('StreamReset') }, data: { payload: ref('OrdersEvent') } },
            },
          }),
    },
    operations: {
      receiveHealth: { action: 'receive', channel: { $ref: '#/channels/health' } },
      ...(service === 'stats'
        ? { receiveStats: { action: 'receive', channel: { $ref: '#/channels/stats' } } }
        : service === 'master'
        ? { receiveMarket: { action: 'receive', channel: { $ref: '#/channels/market' } }, receiveRecord: { action: 'receive', channel: { $ref: '#/channels/record' } } }
        : { receiveOrders: { action: 'receive', channel: { $ref: '#/channels/orders' } } }),
    },
    components: { schemas: componentSchemas() },
  };
}
