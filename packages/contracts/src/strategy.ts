/**
 * A strategy as data (0.28.0, ADR-0029): what a person builds in Trade Agent, what the coach drafts, what is kept in
 * versions, tested on stored days and shared. One interpreter runs it (apps/agent/packages/strategies/src/rules.ts);
 * nothing in it is executed as code.
 */
import { z } from 'zod/v4';

const Clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'a New York time, HH:MM');
const Period = z.number().int().min(1).max(400);
const IndicatorId = z.string().regex(/^[a-z][a-z0-9_]{0,23}$/, 'a short name: letters, digits and _, starting with a letter');

export const StrategyIndicator = z
  .discriminatedUnion('type', [
    z.object({ id: IndicatorId, type: z.literal('ema'), period: Period }).strict(),
    z.object({ id: IndicatorId, type: z.literal('sma'), period: Period }).strict(),
    z.object({ id: IndicatorId, type: z.literal('bb'), period: Period.min(2), mult: z.number().positive().max(10) }).strict(),
    z.object({ id: IndicatorId, type: z.literal('rsi'), period: Period }).strict(),
    z.object({ id: IndicatorId, type: z.literal('macd'), fast: Period, slow: Period, signal: Period }).strict(),
    z.object({ id: IndicatorId, type: z.literal('vwap') }).strict(),
    z.object({ id: IndicatorId, type: z.literal('atr'), period: Period }).strict(),
    z.object({ id: IndicatorId, type: z.literal('range'), period: Period }).strict(),
    z.object({ id: IndicatorId, type: z.literal('volavg'), period: Period }).strict(),
  ])
  .meta({ id: 'StrategyIndicator', description: 'An indicator the rules use, on 1-minute candles, started from the day’s pre-market ones (vwap and volavg count from the open). bb: upper, mid, lower. macd: macd, signal, hist. range: high and low of the previous N candles (this one not counted). volavg: average volume of the previous N candles. vwap: since the open.' });
export type StrategyIndicator = z.infer<typeof StrategyIndicator>;

/** What each indicator gives; the first one is meant when a rule names none. */
export const INDICATOR_OUTS: Record<StrategyIndicator['type'], readonly string[]> = {
  ema: ['value'],
  sma: ['value'],
  bb: ['upper', 'mid', 'lower'],
  rsi: ['value'],
  macd: ['macd', 'signal', 'hist'],
  vwap: ['value'],
  atr: ['value'],
  range: ['high', 'low'],
  volavg: ['value'],
};

const Ago = z.number().int().min(0).max(50).optional();
export const StrategyOperand = z
  .discriminatedUnion('k', [
    z.object({ k: z.literal('price'), field: z.enum(['open', 'high', 'low', 'close', 'volume']), ago: Ago }).strict(),
    z.object({ k: z.literal('ind'), id: IndicatorId, out: z.enum(['value', 'upper', 'mid', 'lower', 'macd', 'signal', 'hist', 'high', 'low']).optional(), ago: Ago }).strict(),
    z.object({ k: z.literal('num'), value: z.number().finite() }).strict(),
  ])
  .meta({ id: 'StrategyOperand', description: 'One side of a condition: a price of the finished candle, an indicator, or a number. ago: that many candles earlier.' });
export type StrategyOperand = z.infer<typeof StrategyOperand>;

export const StrategyCondition = z
  .object({ a: StrategyOperand, op: z.enum(['>', '>=', '<', '<=', 'crossesAbove', 'crossesBelow', 'within']), b: StrategyOperand, tol: z.number().min(0).finite().optional() })
  .strict()
  .meta({ id: 'StrategyCondition', description: 'a op b, on a finished candle. crossesAbove: at or below on the candle before, above now (crossesBelow the other way round). within: no further apart than tol.' });
export type StrategyCondition = z.infer<typeof StrategyCondition>;

export const StrategyWhen = z.array(z.array(StrategyCondition).min(1).max(12)).max(12).meta({ id: 'StrategyWhen', description: 'Any of these groups; in a group, all of its conditions. Empty: never.' });
export type StrategyWhen = z.infer<typeof StrategyWhen>;

const Distance = z.object({ unit: z.enum(['usd', 'pct']), value: z.number().positive().finite() }).strict();
export const StrategyRules = z
  .object({
    indicators: z.array(StrategyIndicator).max(24),
    long: StrategyWhen,
    short: StrategyWhen,
    exitLong: StrategyWhen,
    exitShort: StrategyWhen,
    /** The signal the other way while holding: turn the position round, or leave it to the exits. */
    onOpposite: z.enum(['flip', 'ignore']),
    stop: Distance.optional(),
    target: Distance.optional(),
    /** Entries only from / to (New York time, when the candle finishes); everything out at flatAt. */
    from: Clock.optional(),
    to: Clock.optional(),
    flatAt: Clock.optional(),
    maxTrades: z.number().int().min(1).max(500).optional(),
    waitAfterLossMin: z.number().int().min(1).max(390).optional(),
    /** Candles before the first decision; left out: as many as the indicators need. */
    warmup: z.number().int().min(1).max(389).optional(),
  })
  .strict()
  .superRefine((r, ctx) => {
    const byId = new Map<string, StrategyIndicator>();
    r.indicators.forEach((i, n) => {
      if (byId.has(i.id)) ctx.addIssue({ code: 'custom', path: ['indicators', n, 'id'], message: `two indicators are called "${i.id}"` });
      byId.set(i.id, i);
      if (i.type === 'macd' && i.fast >= i.slow) ctx.addIssue({ code: 'custom', path: ['indicators', n], message: `${i.id}: the fast length must be shorter than the slow one` });
    });
    if (!r.long.length && !r.short.length) ctx.addIssue({ code: 'custom', path: ['long'], message: 'say when to go long or short' });
    for (const side of ['long', 'short', 'exitLong', 'exitShort'] as const)
      r[side].forEach((g, i) =>
        g.forEach((c, j) => {
          for (const s of ['a', 'b'] as const) {
            const o = c[s];
            if (o.k !== 'ind') continue;
            const ind = byId.get(o.id);
            if (!ind) ctx.addIssue({ code: 'custom', path: [side, i, j, s], message: `there is no indicator called "${o.id}"` });
            else if (o.out && !INDICATOR_OUTS[ind.type].includes(o.out)) ctx.addIssue({ code: 'custom', path: [side, i, j, s], message: `${o.id} (${ind.type}) has no "${o.out}"; it has ${INDICATOR_OUTS[ind.type].join(', ')}` });
          }
          if (c.op === 'within' && c.tol === undefined) ctx.addIssue({ code: 'custom', path: [side, i, j, 'tol'], message: 'within needs a distance (tol)' });
        }),
      );
    if (r.long.length && !r.exitLong.length && !(r.onOpposite === 'flip' && r.short.length) && !r.stop && !r.target && !r.flatAt) ctx.addIssue({ code: 'custom', path: ['exitLong'], message: 'a long has no way out: add an exit, a stop, a target or a time' });
    if (r.short.length && !r.exitShort.length && !(r.onOpposite === 'flip' && r.long.length) && !r.stop && !r.target && !r.flatAt) ctx.addIssue({ code: 'custom', path: ['exitShort'], message: 'a short has no way out: add an exit, a stop, a target or a time' });
    if (r.from && r.to && r.from >= r.to) ctx.addIssue({ code: 'custom', path: ['to'], message: 'entries must end after they begin' });
  })
  .meta({ id: 'StrategyRules' });
export type StrategyRules = z.infer<typeof StrategyRules>;

export const StrategySpec = z
  .object({
    format: z.literal(1),
    name: z.string().trim().min(1).max(60),
    description: z.string().max(2000),
    /** Shares an entry. */
    qty: z.number().int().min(1).max(1_000_000),
    /** The built-in or shared strategy it started from. */
    basedOn: z.string().max(80).optional(),
    body: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('rules'), rules: StrategyRules }).strict(),
      // A built-in with other settings, for the ones whose steps rules cannot say yet (JC BB 3's mid-walk). Code is
      // planned as a third kind (ADR-0029); nothing accepts it today.
      z.object({ kind: z.literal('builtin'), base: z.string().max(80), params: z.record(z.string().max(40), z.union([z.number().finite(), z.string().max(80), z.boolean()])) }).strict(),
    ]),
  })
  .strict()
  .meta({ id: 'StrategySpec', description: 'A strategy as data: rules, or a built-in with other settings.' });
export type StrategySpec = z.infer<typeof StrategySpec>;

const Stat = z.object({
  days: z.number().int(),
  trades: z.number().int(),
  wins: z.number().int(),
  losses: z.number().int(),
  /** Dollars for the strategy's own quantity, after the stated cost. */
  net: z.number(),
  perTrade: z.number(),
  perShare: z.number(),
  profitFactor: z.number().nullable(),
  maxDrawdown: z.number(),
  avgHeldMin: z.number(),
  daysUp: z.number().int(),
  /** 95% range of the average day, from resampling the days; null below five days. */
  dayRange: z.tuple([z.number(), z.number()]).nullable(),
});
export const StrategyTrade = z
  .object({ day: z.string(), side: z.enum(['long', 'short']), qty: z.number(), in: z.string(), entry: z.number(), out: z.string(), exit: z.number(), pl: z.number(), why: z.string(), exitWhy: z.string() })
  .meta({ id: 'StrategyTrade', description: 'One trade of a test: New York times and the recorded prices it was filled at; pl after the stated cost.' });
export type StrategyTrade = z.infer<typeof StrategyTrade>;
export const StrategyResult = z
  .object({
    symbol: z.string(),
    at: z.string(),
    /** Dollars a share, each way, taken off every fill. */
    cost: z.number(),
    all: Stat,
    /** Only the days after this version was saved: days its author could not have looked at. */
    after: Stat.nullable(),
    savedOn: z.string().nullable(),
    /** Days without pre-market candles, on which it had to warm up after the open; absent before 0.29.0, when every day did. */
    cold: z.number().int().optional(),
    daily: z.array(z.object({ day: z.string(), feed: z.string(), trades: z.number().int(), pl: z.number() })),
    skipped: z.array(z.object({ day: z.string(), why: z.string() })),
    examples: z.array(z.object({ label: z.string(), trade: StrategyTrade })),
    trades: z.array(StrategyTrade).optional(),
  })
  .meta({ id: 'StrategyResult', description: 'A strategy tested on stored days: decided on finished candles, filled at the next recorded candle’s open, less a stated cost. What happened, not what will.' });
export type StrategyResult = z.infer<typeof StrategyResult>;

export const StoredStrategy = z
  .object({
    id: z.string(),
    version: z.number().int().min(1),
    savedAt: z.string(),
    spec: StrategySpec,
    /** Where it came from, when it is a copy of one somebody shared. */
    from: z.object({ share: z.string(), name: z.string().max(60), version: z.number().int() }).optional(),
    versions: z.array(z.object({ version: z.number().int(), savedAt: z.string() })),
    last: StrategyResult.optional(),
  })
  .meta({ id: 'StoredStrategy', description: 'One of the person’s own strategies: its latest version, and which versions there are. Every save is a new version and no version ever changes.' });
export type StoredStrategy = z.infer<typeof StoredStrategy>;
