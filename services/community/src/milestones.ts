/**
 * Milestones (0.18.0): goals a member picks from suggestions (or writes), whose progress the platform
 * measures, never typed in. Each goal names a metric; the metric counts from the community's own records:
 * chat, posts and comments now, practice sessions and their trades from 0.18.1. Money goals on a live
 * account are measured from the owner's record when that is connected (later); none is shown as reached
 * before it is.
 */
import type { Milestone, State } from './store.ts';

/** A finished practice trade, as the practice engine (0.18.1) keeps them. */
export interface PracticeTrade {
  memberId: string;
  sessionId: string;
  side: 'long' | 'short';
  entry: number;
  exit: number;
  resultPct: number;
  openedMin: number;
  closedMin: number;
  brokeRule: boolean;
  /** Shares at the close (0.18.3: a position can be added to) and the result in dollars. */
  qty?: number;
  entries?: number;
  pnl?: number;
}
/** A practice session a member took part in, as the practice engine keeps them. */
export interface PracticeEntry {
  memberId: string;
  sessionId: string;
  finishedAt?: string;
  resultPct: number;
  trades: number;
  brokenRules: number;
  competition: boolean;
}

const practice = (s: State) => (s.practice ?? { entries: [], trades: [] }) as { entries: PracticeEntry[]; trades: PracticeTrade[] };
const etDay = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));

export interface Metric {
  id: string;
  unit: string;
  count: (s: State, memberId: string) => number;
}

export const METRICS: Record<string, Metric> = {
  'messages-sent': { id: 'messages-sent', unit: 'messages', count: (s, m) => s.messages.filter((x) => x.memberId === m && !x.celebrate).length },
  'posts-shared': { id: 'posts-shared', unit: 'posts', count: (s, m) => s.posts.filter((x) => x.memberId === m).length },
  'post-mortems': { id: 'post-mortems', unit: 'post-mortems', count: (s, m) => s.posts.filter((x) => x.memberId === m && x.kind === 'trade').length },
  'helped-others': { id: 'helped-others', unit: 'replies to others', count: (s, m) => s.posts.reduce((a, p) => a + (p.memberId === m ? 0 : p.comments.filter((c) => c.memberId === m).length), 0) },
  'cheered-others': { id: 'cheered-others', unit: 'cheers given', count: (s, m) => s.posts.filter((p) => p.memberId !== m && p.reactions.includes(m)).length + s.messages.filter((x) => x.memberId !== m && x.reactions.includes(m)).length },
  'days-active': { id: 'days-active', unit: 'days', count: (s, m) => new Set([...s.messages.filter((x) => x.memberId === m).map((x) => etDay(x.ts)), ...s.posts.filter((x) => x.memberId === m).map((x) => etDay(x.ts))]).size },
  'sessions-finished': { id: 'sessions-finished', unit: 'sessions', count: (s, m) => practice(s).entries.filter((e) => e.memberId === m && e.finishedAt).length },
  'sessions-rules-kept': { id: 'sessions-rules-kept', unit: 'sessions', count: (s, m) => practice(s).entries.filter((e) => e.memberId === m && e.finishedAt && e.trades > 0 && e.brokenRules === 0).length },
  'sessions-positive': { id: 'sessions-positive', unit: 'sessions', count: (s, m) => practice(s).entries.filter((e) => e.memberId === m && e.finishedAt && e.resultPct > 0).length },
  'trades-no-fast-reentry': { id: 'trades-no-fast-reentry', unit: 'trades', count: (s, m) => practice(s).trades.filter((t) => t.memberId === m && !t.brokeRule).length },
  'competitions-finished': { id: 'competitions-finished', unit: 'competitions', count: (s, m) => practice(s).entries.filter((e) => e.memberId === m && e.finishedAt && e.competition).length },
  'two-trade-sessions': { id: 'two-trade-sessions', unit: 'sessions', count: (s, m) => practice(s).entries.filter((e) => e.memberId === m && e.finishedAt && e.trades > 0 && e.trades <= 2).length },
};

export interface Suggestion {
  id: string;
  group: 'Getting started' | 'Discipline' | 'Practice' | 'Together';
  title: string;
  why: string;
  metric: keyof typeof METRICS;
  target: number;
}

/** The list a member picks from (owner: "new milestones needs a list of suggestions"). */
export const SUGGESTIONS: Suggestion[] = [
  { id: 'hello', group: 'Getting started', title: 'Say hello in chat', why: 'The first step into the community.', metric: 'messages-sent', target: 1 },
  { id: 'first-session', group: 'Getting started', title: 'Finish your first practice session', why: 'Get a feel for the screen with nothing at stake.', metric: 'sessions-finished', target: 1 },
  { id: 'first-postmortem', group: 'Getting started', title: 'Share your first post-mortem', why: 'What you saw, what you did, what you would change.', metric: 'post-mortems', target: 1 },
  { id: 'no-revenge-10', group: 'Discipline', title: '10 trades with no new trade within 15 minutes of a loss', why: 'Trend Stats found fast re-entries after a loss are where money goes.', metric: 'trades-no-fast-reentry', target: 10 },
  { id: 'rules-5', group: 'Discipline', title: '5 sessions with every rule kept', why: 'Process first; results follow over many sessions.', metric: 'sessions-rules-kept', target: 5 },
  { id: 'two-max-5', group: 'Discipline', title: '5 sessions with two trades or fewer', why: 'Fewer, better trades. Sitting out is a decision too.', metric: 'two-trade-sessions', target: 5 },
  { id: 'sessions-10', group: 'Practice', title: 'Finish 10 practice sessions', why: 'Reps build the eye.', metric: 'sessions-finished', target: 10 },
  { id: 'positive-3', group: 'Practice', title: '3 practice sessions in the green', why: 'A result to aim at, measured on practice only.', metric: 'sessions-positive', target: 3 },
  { id: 'competition-1', group: 'Practice', title: 'Take part in a family competition', why: 'Same day, same rules, together.', metric: 'competitions-finished', target: 1 },
  { id: 'cheer-10', group: 'Together', title: 'Cheer 10 times for someone else', why: 'Celebrate other people’s wins, money and process alike.', metric: 'cheered-others', target: 10 },
  { id: 'help-5', group: 'Together', title: 'Reply to 5 posts by others', why: 'Support helps everyone improve.', metric: 'helped-others', target: 5 },
  { id: 'active-7', group: 'Together', title: 'Show up on 7 different days', why: 'Consistency beats intensity.', metric: 'days-active', target: 7 },
];

export interface MilestoneView extends Milestone {
  progress: number;
  unit: string;
  reached: boolean;
}

export function view(s: State, ms: Milestone): MilestoneView {
  const metric = METRICS[ms.metric];
  const progress = metric ? Math.min(ms.target, metric.count(s, ms.memberId)) : 0;
  return { ...ms, progress, unit: metric?.unit ?? '', reached: !!ms.reachedAt };
}

/** Marks newly reached milestones; returns them so the caller can celebrate. */
export function checkReached(s: State, now = new Date().toISOString()): Milestone[] {
  const out: Milestone[] = [];
  for (const ms of s.milestones) {
    if (ms.reachedAt) continue;
    const metric = METRICS[ms.metric];
    if (metric && metric.count(s, ms.memberId) >= ms.target) {
      ms.reachedAt = now;
      out.push(ms);
    }
  }
  return out;
}
