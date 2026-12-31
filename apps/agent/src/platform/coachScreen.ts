/**
 * What the coach is told of Trade Agent's screen (0.26.0): the replay and the ledger as the Tutor tells them, and
 * the agent's own part: the strategy with its rules and settings, and its log. Plain text, built when a question
 * is sent, never past the replay's clock (the log holds finished candles only).
 */
import { playbookOf } from '../../packages/strategies/src/playbook/same.js';
import type { Checked, Learned } from '../../packages/strategies/src/playbook/learn.ts';
import type { PlaybookFindings, StrategyExample, StrategyResult, StrategySketch, StrategySpec, StrategyTrade } from '@tp/contracts';
import { fillsOf } from '../../packages/strategies/src/fills.ts';
import { describeSpec } from '../../packages/strategies/src/describe.ts';
import type { AgentDecisionEvent, LedgerRow, StrategyParams } from '../../packages/shared/src/index.ts';
import { candlesText, et, ledgerText, replayTime, type ScreenBar, type ScreenRow } from '../../../tutor/src/platform/coachScreen.ts';

/** Finished candles without a trade are nearly alike: the latest ones are listed; every trade and refusal always is. */
const QUIET_BARS = 30;

export interface AgentScreen {
  symbol: string;
  date: string;
  simNowMs: number | null;
  bars: readonly ScreenBar[];
  live: ScreenBar | null;
  ledger: readonly LedgerRow[];
  /** Newest first, as the screen keeps it. */
  events: readonly AgentDecisionEvent[];
  strategy: { id: string; label: string; description: string; help: string; params: StrategyParams; own?: boolean; spec?: StrategySpec; last?: StrategyResult };
  controls: { on: boolean; qty: number; maxPos: number; tol: number; warmupBars: number };
}

function eventLine(e: AgentDecisionEvent): string {
  const intents = e.intents.map((i) => `${i.action} ${i.side} ${i.qty}`).join(', then ');
  const refused = e.decisions.filter((d) => !d.ok).map((d) => d.reason).join('; ');
  return `${et(e.barTime * 1000).hm} close ${e.bar.close}: ${e.feedback.summary}${intents ? ` | orders: ${intents}` : ''}${refused ? ` | REFUSED: ${refused}` : ''}`;
}

export function agentScreen(s: AgentScreen): string {
  const events = [...s.events].reverse();
  const quiet = events.filter((e) => e.intents.length === 0);
  const skipped = new Set(quiet.slice(0, Math.max(0, quiet.length - QUIET_BARS)));
  const params = Object.entries(s.strategy.params).map(([k, v]) => `${k}=${String(v)}`).join(', ');
  return [
    `Trade Agent: ${s.symbol} on ${s.date} (a recorded day replayed), ${replayTime(s.simNowMs)}, strategy ${s.strategy.label}.`,
    `The strategy trades this replay by itself on the simulator account${s.controls.on ? '' : ' (switched off now)'}; the person chooses it and its settings and can also trade by hand, so a trade in the ledger that the log does not show was theirs.\nStrategy ${s.strategy.id}: ${s.strategy.description}\nIts rules:\n${s.strategy.help}\nIts settings: ${params || 'none'}. ${s.controls.qty} shares an order, at most ${s.controls.maxPos} held, tolerance $${s.controls.tol}, needs ${s.controls.warmupBars} candles to warm up, the day's pre-market ones included. It decides on finished candles only.`,
    s.strategy.spec ? `As data${s.strategy.own ? `, their own strategy "${s.strategy.id.split('@')[0]}"` : ' (a built-in: a change to it becomes a strategy of their own)'}:\n${JSON.stringify(s.strategy.spec)}` : '',
    s.strategy.last ? `Its last test, on ${s.strategy.last.all.days} stored days of ${s.strategy.last.symbol} (${fillsOf(s.strategy.last)}): ${JSON.stringify(s.strategy.last.all)}. Day by day: ${s.strategy.last.daily.map((d) => `${d.day} ${d.trades} trades $${d.pl}`).join('; ')}.` : '',
    ledgerText(s.ledger as unknown as ScreenRow[], s.date),
    events.length
      ? `The agent's log, oldest first${skipped.size ? ` (every trade and refusal; of the other candles the latest ${QUIET_BARS}, ${skipped.size} earlier ones without a trade left out)` : ''}:\n${events.filter((e) => !skipped.has(e)).map(eventLine).join('\n')}`
      : 'The agent has not decided on a candle yet.',
    candlesText(s.bars, s.live, s.simNowMs),
  ]
    .filter(Boolean)
    .join('\n\n');
}

const sum = (t: readonly StrategyTrade[]) => `${t.length} trades, ${t.filter((x) => x.pl > 0).length} won, $${t.reduce((a, x) => a + x.pl, 0).toFixed(2)}`;
/** A test's trades, cut three ways over all of them; one by one only the worst and the best. */
function cuts(trades: readonly StrategyTrade[]): string[] {
  const by = (what: string, key: (t: StrategyTrade) => string) => {
    const m = new Map<string, StrategyTrade[]>();
    for (const t of trades) m.set(key(t), [...(m.get(key(t)) ?? []), t]);
    return `By ${what}: ${[...m].sort(([a], [b]) => a.localeCompare(b)).map(([k, t]) => `${k}: ${sum(t)}`).join('; ')}.`;
  };
  const line = (t: StrategyTrade) => `${t.day} ${t.side} ${t.in} at ${t.entry} → ${t.out} at ${t.exit}, $${t.pl} (${t.why} → ${t.exitWhy})`;
  const ranked = [...trades].sort((a, b) => a.pl - b.pl);
  const worst = ranked.filter((t) => t.pl < 0).slice(0, 12);
  const best = ranked.filter((t) => t.pl > 0).slice(-5).reverse();
  return [
    by('side', (t) => t.side),
    by('half hour of the entry (New York)', (t) => `${t.in.slice(0, 2)}:${Number(t.in.slice(3)) < 30 ? '00' : '30'}`),
    // "stop: the candle reached 10.75…": the kind, not each one's price.
    by('way out', (t) => (/^(stop|target|time)\b/.exec(t.exitWhy)?.[1] ?? t.exitWhy)),
    worst.length ? `Its worst:\n${worst.map(line).join('\n')}` : '',
    best.length ? `Its best:\n${best.map(line).join('\n')}` : '',
  ].filter(Boolean);
}

/** The drawing, in words: what was marked where, and how it was read. */
function sketchText(k: StrategySketch): string {
  const hm = (t: number) => et(t * 1000).hm;
  const kinds = { move: 'an arrow', point: 'a candle', area: 'an oval around an area', in: 'where to get in', out: 'where to get out', expect: 'what should follow' };
  return `On their chart, ${k.symbol}, ${k.day}${k.match ? `, to be found ${k.match}` : ''} (marks the platform put where the script does it say so; the others they drew):\n${[...k.marks]
    .sort((a, b) => a.t1 - b.t1)
    .map((m, i) => `${i + 1}. ${kinds[m.kind]}${m.side && m.kind === 'in' ? ` ${m.side}` : ''}, ${hm(m.t1)} at ${m.p1}${m.t1 !== m.t2 ? ` to ${hm(m.t2)} at ${m.p2}` : ''}, ${m.auto ? 'put there by the platform' : 'drawn'}, says "${m.line || 'nothing: only a place'}"${m.match ? `, to be found ${m.match}` : ''}${m.labels?.length ? `, labelled ${m.labels.join(', ')}` : ''}${m.note ? `, their note on it: "${m.note}"` : ''}`)
    .join('\n')}`;
}
export function foundText(f: PlaybookFindings): string {
  const share = (s: { hits: number; of: number }) => `${s.hits} of ${s.of}`;
  return f.setups
    .map((s) =>
      [
        `Setup "${s.name}"${s.side ? ` (${s.side})` : ''}: complete ${s.found} times on ${f.days} days of ${f.symbol}. How often each stage was reached: ${s.funnel.map((x) => `${x.line}: ${x.reached}`).join('; ')}.`,
        s.expect ? `${s.expect.line}: ${share(s.expect)} times (95% range ${s.expect.range.map((x) => `${Math.round(x * 100)}%`).join(' to ')}); from any candle ${s.expect.base.side} the middle band: ${share(s.expect.base)} (${s.expect.base.of ? Math.round((100 * s.expect.base.hits) / s.expect.base.of) : 0}%).` : '',
        s.goesWith.why ?? '',
        s.goesWith.items.length ? `What went with success, of ${s.goesWith.looked} things looked at on the earlier days (the best reaches ${s.goesWith.luck} by luck alone): ${s.goesWith.items.map((i) => `"only if ${i.line}" score ${i.score}, earlier days ${share(i.early.with)} with it and ${share(i.early.without)} without, later days ${share(i.later.with)} and ${share(i.later.without)}`).join('; ')}.` : '',
        `The latest ones: ${s.times.slice(-15).map((t) => `${t.day} ${t.steps.map((x) => `${x.stage}@${x.time}`).join(' ')} ${t.hit === null ? 'not known' : t.hit ? `came after ${t.after} candles` : 'did not come'}`).join('; ')}.`,
      ]
        .filter(Boolean)
        .join('\n'),
    )
    .join('\n\n');
}

export interface EditorScreen {
  spec: StrategySpec;
  /** The version it is, if it has been saved; `dirty`: changed since. */
  version?: number;
  dirty: boolean;
  problems: readonly string[];
  result: StrategyResult | null;
  /** The result is of these very rules, not of what they were before. */
  current: boolean;
  /** Which way of working is open (0.33.0). */
  mode?: string;
  /** The trade it was made of, and what of a day is not shown yet (0.39.0). */
  about?: string;
  until?: string;
  /** Its examples, what the script does with them, and what they share (0.40.0). */
  examples?: readonly StrategyExample[];
  checked?: Checked | undefined;
  learned?: Learned | undefined;
  found?: PlaybookFindings;
  foundCurrent?: boolean;
}
/** The examples as the coach is told them: each time, what the script does with it, and what the yeses share. */
export function examplesText(all: readonly StrategyExample[], checked: Checked | undefined, learned: Learned | undefined): string {
  const [yes, no] = [all.filter((e) => e.is === 'yes'), all.filter((e) => e.is === 'no')];
  const line = (e: StrategyExample) => {
    const c = checked?.each.find((x) => x.id === e.id);
    return `- ${e.is === 'yes' ? 'YES' : 'NO'}: ${e.symbol} ${e.day} ${et(e.in * 1000).hm} ${e.side}${e.inPrice !== undefined ? ` at ${e.inPrice}` : ''}${e.out !== undefined ? `, out ${et(e.out * 1000).hm}${e.outPrice !== undefined ? ` at ${e.outPrice}` : ''}` : ''}${e.pl !== undefined ? `, $${e.pl}` : ''} (${e.from})${c ? (c.found ? `: the script gets in there${c.trade ? ` at ${c.trade.entry}, out at ${c.trade.exit}, $${c.trade.pl}` : ''}` : ': the script does not get in there') : ''}`;
  };
  return [
    `Their examples, ${yes.length} yes and ${no.length} no, on ${new Set(all.map((e) => e.day)).size} day(s). Yes: this is what they mean. No: this is not.`,
    ...all.slice(-60).map(line),
    checked?.later ? `Their own yeses, in and out when they were but each a candle later at the recorded bid and ask, would have made $${checked.later.pl} (${checked.later.n} of them): that is what a script which knew when could have made.` : '',
    checked ? `On those days, as far as they are shown, the script would also get in at ${checked.others} other times.` : '',
    learned?.shares.length ? `What the yeses share (yes, no, and how often any candle around them has it; * is more than luck reaches with ${learned.looked} things looked at):\n${learned.shares.map((x) => `${x.beyondLuck ? '* ' : ''}${x.line} (${x.side}): ${x.yes} yes, ${x.no} no, ${Math.round(x.any * 100)}% of candles`).join('\n')}` : '',
  ].filter(Boolean).join('\n');
}
/** What the coach is told in the strategy editor (0.31.0): the rules as they stand there, and their test. */
export function editorScreen(s: EditorScreen): string {
  const r = s.result;
  return [
    `Strategy editor in Trade Agent: "${s.spec.name || 'no name yet'}", ${s.version ? `version ${s.version}${s.dirty ? ', changed since and not saved' : ', saved'}` : 'not saved yet'}.`,
    s.about ?? '',
    s.until ? `${s.until}.` : '',
    s.examples?.length ? examplesText(s.examples, s.checked, s.learned) : '',
    ...(s.spec.body.kind !== 'builtin'
      ? [`The strategy, as a playbook${s.mode ? ` (they are looking at it as ${s.mode}; Rules, Sketch, Playbook and Form show this one strategy)` : ''}, ${s.spec.qty} shares an entry:\n${playbookOf(s.spec.body)?.trim() || '(nothing written yet)'}`, s.spec.body.sketch?.marks.length ? sketchText(s.spec.body.sketch) : '']
      : []),
    s.found ? `${s.foundCurrent ? 'What Find found for exactly this playbook' : 'What Find found before the last changes to it'}:\n${foundText(s.found)}` : '',
    s.spec.body.kind === 'playbook' ? '' : `The same, as data:\n${JSON.stringify({ ...s.spec, kept: undefined, examples: undefined })}`,
    s.spec.body.kind === 'playbook' ? '' : `The same in plain words:\n${[...describeSpec(s.spec), `${s.spec.qty} shares an entry.`].join('\n')}`,
    s.problems.length ? `It cannot be saved or tested yet: ${s.problems.join('; ')}.` : '',
    r
      ? [
          `${s.current ? 'The test of exactly these rules' : 'The latest test, made before the last changes to the rules'}, on ${r.all.days} stored days of ${r.symbol} (${fillsOf(r)}): ${JSON.stringify(r.all)}.${r.noSpread !== undefined ? ` The same trades from midpoint to midpoint, with no spread: $${r.noSpread}.` : ''}${r.after ? ` Only the ${r.after.days} days after this version was saved: ${JSON.stringify(r.after)}.` : ''}`,
          `Day by day: ${r.daily.map((d) => `${d.day} ${d.trades} trades $${d.pl}`).join('; ')}.`,
          ...(r.trades?.length ? cuts(r.trades) : []),
        ].join('\n')
      : 'It has not been tested here yet.',
  ]
    .filter(Boolean)
    .join('\n\n');
}
