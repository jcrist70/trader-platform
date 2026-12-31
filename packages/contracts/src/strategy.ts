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

const StrategyCompare = z
  .object({ a: StrategyOperand, op: z.enum(['>', '>=', '<', '<=', 'crossesAbove', 'crossesBelow', 'within']), b: StrategyOperand, tol: z.number().min(0).finite().optional() })
  .strict()
  .meta({ description: 'a op b, on a finished candle. crossesAbove: at or below on the candle before, above now (crossesBelow the other way round). within: no further apart than tol.' });
export type StrategyCompare = z.infer<typeof StrategyCompare>;
/** What a rule may ask besides prices (0.30.0): a step it remembers, what it holds, which way the last trade went. */
const StrategyState = z.discriminatedUnion('k', [
  z.object({ k: z.literal('step'), id: IndicatorId, is: z.boolean(), before: z.literal(true).optional(), for: z.number().int().min(2).max(389).optional() }).strict().meta({ description: 'A remembered step is on (is: true) or off. before: as it was before this candle. for: it has been on for at least so many candles, this one and the one it went on with included.' }),
  z.object({ k: z.literal('holding'), side: z.enum(['long', 'short', 'nothing']), is: z.boolean() }).strict().meta({ description: 'What the strategy holds as the candle finishes.' }),
  z.object({ k: z.literal('last'), side: z.enum(['long', 'short']), is: z.boolean() }).strict().meta({ description: 'Which way today’s last trade went, the open one included. Before the first trade it was neither.' }),
]);
export type StrategyState = z.infer<typeof StrategyState>;
export const StrategyCondition = z
  .union([StrategyCompare, StrategyState])
  .meta({ id: 'StrategyCondition', description: 'A comparison (a op b), or something remembered: a step, what is held, the last trade.' });
export type StrategyCondition = z.infer<typeof StrategyCondition>;
export const isCompare = (c: StrategyCondition): c is StrategyCompare => !('k' in c);

export const StrategyWhen = z.array(z.array(StrategyCondition).min(1).max(12)).max(12).meta({ id: 'StrategyWhen', description: 'Any of these groups; in a group, all of its conditions. Empty: never.' });
export type StrategyWhen = z.infer<typeof StrategyWhen>;

export const StrategyStep = z
  .object({
    id: IndicatorId,
    /** What it is called in plain words; left out: its id. */
    name: z.string().trim().min(1).max(40).optional(),
    on: StrategyWhen,
    off: StrategyWhen,
    /** Forgotten this many candles after `on` last held. */
    lasts: z.number().int().min(1).max(389).optional(),
  })
  .strict()
  .meta({ id: 'StrategyStep', description: 'A step to remember through the day: off at the open, on from the candle on which `on` holds, off again when `off` does. At most one change a candle. Steps are looked at in order, before the entries and exits; one sees the steps above it as of this candle, itself and those below as of the candle before.' });
export type StrategyStep = z.infer<typeof StrategyStep>;

const Distance = z.object({ unit: z.enum(['usd', 'pct']), value: z.number().positive().finite() }).strict();
export const StrategyRules = z
  .object({
    indicators: z.array(StrategyIndicator).max(24),
    steps: z.array(StrategyStep).max(12).optional(),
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
    const steps = new Set<string>();
    (r.steps ?? []).forEach((s, n) => {
      if (steps.has(s.id)) ctx.addIssue({ code: 'custom', path: ['steps', n, 'id'], message: `two steps are called "${s.id}"` });
      steps.add(s.id);
      if (!s.on.length) ctx.addIssue({ code: 'custom', path: ['steps', n, 'on'], message: `say when the step "${s.name ?? s.id}" goes on` });
    });
    const lists: [(string | number)[], StrategyWhen][] = [...(['long', 'short', 'exitLong', 'exitShort'] as const).map((side): [(string | number)[], StrategyWhen] => [[side], r[side]]), ...(r.steps ?? []).flatMap((s, n): [(string | number)[], StrategyWhen][] => [[['steps', n, 'on'], s.on], [['steps', n, 'off'], s.off]])];
    for (const [where, when] of lists)
      when.forEach((g, i) =>
        g.forEach((c, j) => {
          if (!isCompare(c)) {
            if (c.k === 'step' && !steps.has(c.id)) ctx.addIssue({ code: 'custom', path: [...where, i, j], message: `there is no step called "${c.id}"` });
            if (c.k === 'step' && c.for && (!c.is || c.before)) ctx.addIssue({ code: 'custom', path: [...where, i, j, 'for'], message: 'how long it has been on can only be asked of a step that is on now' });
            return;
          }
          for (const s of ['a', 'b'] as const) {
            const o = c[s];
            if (o.k !== 'ind') continue;
            const ind = byId.get(o.id);
            if (!ind) ctx.addIssue({ code: 'custom', path: [...where, i, j, s], message: `there is no indicator called "${o.id}"` });
            else if (o.out && !INDICATOR_OUTS[ind.type].includes(o.out)) ctx.addIssue({ code: 'custom', path: [...where, i, j, s], message: `${o.id} (${ind.type}) has no "${o.out}"; it has ${INDICATOR_OUTS[ind.type].join(', ')}` });
          }
          if (c.op === 'within' && c.tol === undefined) ctx.addIssue({ code: 'custom', path: [...where, i, j, 'tol'], message: 'within needs a distance (tol)' });
        }),
      );
    if (r.long.length && !r.exitLong.length && !(r.onOpposite === 'flip' && r.short.length) && !r.stop && !r.target && !r.flatAt) ctx.addIssue({ code: 'custom', path: ['exitLong'], message: 'a long has no way out: add an exit, a stop, a target or a time' });
    if (r.short.length && !r.exitShort.length && !(r.onOpposite === 'flip' && r.long.length) && !r.stop && !r.target && !r.flatAt) ctx.addIssue({ code: 'custom', path: ['exitShort'], message: 'a short has no way out: add an exit, a stop, a target or a time' });
    if (r.from && r.to && r.from >= r.to) ctx.addIssue({ code: 'custom', path: ['to'], message: 'entries must end after they begin' });
  })
  .meta({ id: 'StrategyRules' });
export type StrategyRules = z.infer<typeof StrategyRules>;

export const StrategyMatch = z.enum(['exactly', 'closely', 'loosely', 'very loosely']);
/**
 * What a person drew on a real day (0.33.0): numbered marks on a chart, by time and price. It holds no market data, only
 * where to find the day; `line` is the playbook's line the mark was read as.
 */
export const StrategyMark = z
  .object({
    id: z.string().regex(/^[a-z0-9]{1,12}$/),
    /** move: an arrow over some candles; point: one candle; area: an oval around some (0.35.0); in / out: where to trade; expect: what should follow. */
    kind: z.enum(['move', 'point', 'area', 'in', 'out', 'expect']),
    side: z.enum(['long', 'short']).optional(),
    t1: z.number().int(),
    p1: z.number().finite(),
    t2: z.number().int(),
    p2: z.number().finite(),
    line: z.string().max(200).optional(),
    note: z.string().max(300).optional(),
    /** What the person says of it, in a word or two each: kept and told, never part of the rules (0.35.0). */
    labels: z.array(z.string().trim().min(1).max(40)).max(8).optional(),
    /** This one looked for more or less exactly than the rest. */
    match: StrategyMatch.optional(),
    /** The line of the playbook it stands for (0.37.0): the setup, and which of its stages, ways out or expectation. */
    of: z.object({ setup: z.string().max(200), side: z.enum(['long', 'short']).optional(), part: z.enum(['stage', 'exit', 'expect']), n: z.number().int().min(1).max(99) }).strict().optional(),
    /** Put there by the platform, where the script finds it that day; not drawn by a person. */
    auto: z.literal(true).optional(),
    /** How it looks; without them, the color of its kind, 2 wide, solid (0.34.0). */
    color: z.string().regex(/^#[0-9a-f]{6}$/).optional(),
    width: z.number().int().min(1).max(4).optional(),
    style: z.enum(['solid', 'dashed', 'dotted']).optional(),
  })
  .strict()
  .meta({ id: 'StrategyMark' });
export type StrategyMark = z.infer<typeof StrategyMark>;
export const StrategySketch = z
  .object({
    symbol: z.string().regex(/^[A-Z][A-Z0-9.]{0,9}$/),
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    /** The part of the day on show, epoch seconds. */
    from: z.number().int(),
    to: z.number().int(),
    marks: z.array(StrategyMark).max(40),
    /** How exactly it is looked for (0.35.0); without it, exactly. */
    match: StrategyMatch.optional(),
  })
  .strict()
  .meta({ id: 'StrategySketch', description: 'The example a strategy was drawn from: a stored day and numbered marks on it. No market data.' });
export type StrategySketch = z.infer<typeof StrategySketch>;

/** A time that is what the strategy means, or is not (0.40.0, ADR-0034): from a trade, from Find or from the chart. */
export const StrategyExample = z
  .object({
    id: z.string().min(1).max(80),
    symbol: z.string().regex(/^[A-Z][A-Z0-9.]{0,9}$/),
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    side: z.enum(['long', 'short']),
    /** Epoch seconds: when it was filled, or the candle that was picked. */
    in: z.number().int(),
    out: z.number().int().optional(),
    /** The person's own fills. */
    inPrice: z.number().finite().optional(),
    outPrice: z.number().finite().optional(),
    pl: z.number().finite().optional(),
    from: z.enum(['tutor', 'trader', 'agent', 'stats', 'find', 'chart']),
    is: z.enum(['yes', 'no']),
  })
  .strict()
  .meta({ id: 'StrategyExample', description: 'A time that is what the strategy means (yes) or is not (no), on a stored day. The person’s own prices, no market data. Not run, and not shared.' });
export type StrategyExample = z.infer<typeof StrategyExample>;

/** Work from before the modes were one strategy (0.33.0 to 0.36.1): kept with it, never run, and allowed to be unfinished. */
export const StrategyKept = z
  .object({ rules: z.unknown().optional(), playbook: z.unknown().optional() })
  .strict()
  .refine((k) => JSON.stringify(k).length <= 60_000, { message: 'what is kept of the other modes is too long' })
  .meta({ id: 'StrategyKept', description: 'The work done in the modes that are not the one that runs, as the editor left it. Not run, not checked, not shared.' });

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
      z.object({ kind: z.literal('rules'), rules: StrategyRules, sketch: StrategySketch.optional() }).strict(),
      // A built-in with other settings, for what rules cannot say (JC BB 2 and 3 weigh distances with a tolerance). Code is
      // planned as a third kind (ADR-0029); nothing accepts it today.
      // The playbook (0.33.0, ADR-0030): the text is the strategy; the sketch is the example it was drawn from.
      z.object({ kind: z.literal('playbook'), text: z.string().trim().min(1).max(20_000), sketch: StrategySketch.optional() }).strict(),
      z.object({ kind: z.literal('builtin'), base: z.string().max(80), params: z.record(z.string().max(40), z.union([z.number().finite(), z.string().max(80), z.boolean()])) }).strict(),
    ]),
    kept: StrategyKept.optional(),
    examples: z.array(StrategyExample).max(200).optional(),
  })
  .strict()
  .meta({ id: 'StrategySpec', description: 'A strategy as data: rules, a playbook, or a built-in with other settings.' });
export type StrategySpec = z.infer<typeof StrategySpec>;

/**
 * What is wrong with a spec, one line each. A condition is one of two shapes, and zod only says that it was neither:
 * this says what is wrong with the one that was meant.
 */
export function specProblems(e: z.ZodError): { path: PropertyKey[]; message: string }[] {
  const open = (issues: z.core.$ZodIssue[], at: PropertyKey[]): { path: PropertyKey[]; message: string }[] =>
    issues.flatMap((i) => {
      const path = [...at, ...i.path];
      if (i.code !== 'invalid_union' || i.errors.length !== 2) return [{ path, message: i.message }];
      const state = i.errors[0]!.some((x) => x.code === 'unrecognized_keys' && x.keys.includes('k'));
      return open(i.errors[state ? 1 : 0]!, path);
    });
  return open(e.issues, []);
}

const Stat = z.object({
  days: z.number().int(),
  trades: z.number().int(),
  wins: z.number().int(),
  losses: z.number().int(),
  /** Dollars for the strategy's own quantity, at the fills of the test. */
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
  .meta({ id: 'StrategyTrade', description: 'One trade of a test: New York times and the recorded prices it was filled at: the ask for a buy and the bid for a sale, or the candle’s open where no quotes are stored, and then pl is less the assumed half spread.' });
export type StrategyTrade = z.infer<typeof StrategyTrade>;
export const StrategyResult = z
  .object({
    symbol: z.string(),
    at: z.string(),
    /** Half the spread assumed where no quotes are stored: dollars a share, taken off each such fill. */
    cost: z.number(),
    all: Stat,
    /** Only the days after this version was saved: days its author could not have looked at. */
    after: Stat.nullable(),
    savedOn: z.string().nullable(),
    /** Days without pre-market candles, on which it had to warm up after the open; absent before 0.29.0, when every day did. */
    cold: z.number().int().optional(),
    /** How many fills were at a recorded bid or ask (0.42.0); absent before, when every fill was a candle’s open less the cost. */
    fills: z.object({ quoted: z.number().int(), of: z.number().int() }).optional(),
    /** The same trades from midpoint to midpoint: what they made before the spread. */
    noSpread: z.number().optional(),
    /** Trades left out because the recording has a hole while they were on. */
    left: z.number().int().optional(),
    daily: z.array(z.object({ day: z.string(), feed: z.string(), trades: z.number().int(), pl: z.number() })),
    skipped: z.array(z.object({ day: z.string(), why: z.string() })),
    examples: z.array(z.object({ label: z.string(), trade: StrategyTrade })),
    trades: z.array(StrategyTrade).optional(),
  })
  .meta({ id: 'StrategyResult', description: 'A strategy tested on stored days: decided on finished candles, filled at the recorded bid and ask when the next candle opened. No fees. What happened, not what will.' });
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

const Share = z.object({ hits: z.number().int(), of: z.number().int() });
export const PlaybookFindings = z
  .object({
    symbol: z.string(),
    at: z.string(),
    days: z.number().int(),
    setups: z.array(
      z.object({
        name: z.string(),
        side: z.enum(['long', 'short']).optional(),
        /** How often each stage was reached: where a setup that never trades stops. */
        funnel: z.array(z.object({ line: z.string(), reached: z.number().int() })),
        found: z.number().int(),
        times: z.array(z.object({ day: z.string(), steps: z.array(z.object({ stage: z.number().int(), time: z.string(), t: z.number().int() })), hit: z.boolean().nullable(), after: z.number().int().nullable(), best: z.number().nullable(), worst: z.number().nullable() })),
        /** What was expected: how often it came, its 95% range, and how often it comes from any candle on that side of the middle band. */
        expect: z.object({ line: z.string(), hits: z.number().int(), of: z.number().int(), range: z.tuple([z.number(), z.number()]), base: Share.extend({ side: z.enum(['above', 'below']) }) }).optional(),
        /** What was different when it came true: found on the earlier days, counted again on the later ones. `luck`: what the best of so many reaches by chance. */
        goesWith: z.object({
          looked: z.number().int(),
          luck: z.number().nullable(),
          items: z.array(z.object({ label: z.string(), line: z.string(), score: z.number(), early: z.object({ with: Share, without: Share }), later: z.object({ with: Share, without: Share }) })),
          why: z.string().optional(),
        }),
      }),
    ),
  })
  .meta({ id: 'PlaybookFindings', description: 'Every time a playbook’s setups were complete on stored days, what followed, and what went with it. What happened, not what will.' });
export type PlaybookFindings = z.infer<typeof PlaybookFindings>;
