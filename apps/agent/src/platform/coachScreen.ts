/**
 * What the coach is told of Trade Agent's screen (0.26.0): the replay and the ledger as the Tutor tells them, and
 * the agent's own part: the strategy with its rules and settings, and its log. Plain text, built when a question
 * is sent, never past the replay's clock (the log holds finished candles only).
 */
import type { StrategyResult, StrategySpec } from '@tp/contracts';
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
    s.strategy.last ? `Its last test, on ${s.strategy.last.all.days} stored days of ${s.strategy.last.symbol} (filled at the next candle's open, less $${s.strategy.last.cost} a share each way): ${JSON.stringify(s.strategy.last.all)}. Day by day: ${s.strategy.last.daily.map((d) => `${d.day} ${d.trades} trades $${d.pl}`).join('; ')}.` : '',
    ledgerText(s.ledger as unknown as ScreenRow[], s.date),
    events.length
      ? `The agent's log, oldest first${skipped.size ? ` (every trade and refusal; of the other candles the latest ${QUIET_BARS}, ${skipped.size} earlier ones without a trade left out)` : ''}:\n${events.filter((e) => !skipped.has(e)).map(eventLine).join('\n')}`
      : 'The agent has not decided on a candle yet.',
    candlesText(s.bars, s.live, s.simNowMs),
  ]
    .filter(Boolean)
    .join('\n\n');
}
