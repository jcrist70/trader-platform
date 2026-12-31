/**
 * The coach (0.19.0, ADR-0026): a chat with an AI about the person's practice, their habits and their questions.
 *
 * - Providers: Anthropic (Claude, the default), OpenAI or Ollama, chosen by the owner (Settings). Keys are
 *   `ai.anthropic` / `ai.openai` in the credential store (`pnpm secrets set ai.anthropic`); the community service
 *   reads only `ai.*` and its own token. Ollama runs on this Mac and needs no key.
 * - Conversations are private to each person: one per practice session (current or past) and general ones.
 * - What the coach reads follows the person's switches (Settings): their own record, and the others' results once
 *   they are revealed to this person. Nothing a person could not see themselves; never another member's chat.
 * - It never gives buy or sell calls on real securities and never predicts prices; it talks about process,
 *   rules, timing, risk and habits, and says so when asked for more.
 * - The Tutor's and Trade Agent's Coach tabs embed the community's coach page and may pass what is on their screen
 *   (the person's own replayed day, ledger, and the agent's strategy and log) with a message.
 * - As many chats as the person wants (0.27.0), each with its own history: started, continued and renamed from the
 *   community, the Tutor or Trade Agent alike. Each question says where it was asked and who asked it (so that a
 *   chat can have more people in it later).
 * - In a chat the coach may also read the person's other chats: the person can switch that off, and the owner sets
 *   how much of them, per person (Admin; no limit unless the owner sets one).
 */
import { PLAYBOOK_GUIDE } from '../../../apps/agent/packages/strategies/src/playbook/guide.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import type { StrategySpec } from '@tp/contracts';
import { PLATFORM_VERSION } from '@tp/service-kit';
import { parseSpec } from '../../master/src/strategy/strategies.ts';
import { ApiError, type ApiRoute, type Lan } from './lan.ts';
import type { Practice } from './practice.ts';
import type { Member, Store } from './store.ts';

export type Provider = 'anthropic' | 'openai' | 'ollama';
export interface CoachConfig {
  provider: Provider;
  model: string;
  /** How hard the model thinks (0.19.3): its own default unless the owner chooses. */
  effort?: 'default' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
}
export const DEFAULT_MODELS: Record<Provider, string> = { anthropic: 'claude-sonnet-5-5', openai: 'gpt-4.1', ollama: 'llama3.1' };
/** Shown until the provider's own list can be read (with a key, or Ollama running). */
export const KNOWN_MODELS: Record<Provider, { id: string; label: string }[]> = {
  anthropic: [
    { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5 (default: quick and capable)' },
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5 (deeper, slower)' },
    { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 (fastest, lightest)' },
    { id: 'claude-fable-5-2', label: 'Claude Fable 5.2 (most capable)' },
  ],
  openai: [{ id: 'gpt-4.1', label: 'GPT-4.1' }],
  ollama: [{ id: 'llama3.1', label: 'llama3.1' }],
};
const KEY = /^[\x21-\x7e]{10,300}$/;
/** True for a request made on the platform's own Mac (loopback), never over the Wi-Fi. */
/**
 * Is the request from the platform's own Mac? Behind the gateway (0.20.0) every request arrives from loopback, so
 * the gateway's x-forwarded-for (set by the gateway, never taken from the browser) names the real device.
 */
export const onThisMac = (req: { socket: { remoteAddress?: string | undefined }; headers?: Record<string, string | string[] | undefined> }) => {
  const fwd = req.headers?.['x-forwarded-for'];
  const from = (typeof fwd === 'string' && fwd ? fwd.split(',')[0]!.trim() : undefined) ?? req.socket.remoteAddress ?? '';
  // Or over TLS (0.21.0): the gateway says so (x-tp-tls, set or removed by the gateway on every request), so a
  // key never crosses a network in clear. On AWS there is no "this Mac" (ADR-0028).
  return /^(127\.|::1$|::ffff:127\.)/.test(from) || req.headers?.['x-tp-tls'] === '1';
};

/** The screens with a Coach tab. */
export type Tool = 'tutor' | 'agent';
const TOOL_NAME: Record<Tool, string> = { tutor: 'Tutor', agent: 'Trade Agent' };
/** A chat's name until its first question gives it one (or the person does). */
const NEW_CHAT = 'New chat';
/** About how many characters a token is, to turn the owner's limit (in tokens) into text. */
const CHARS_PER_TOKEN = 4;

/** What a person's questions cost this month (0.27.0), as the provider counted it. */
export interface CoachUse {
  questions: number;
  /** Tokens read, all of them; and how many of those came from the provider's cache (much cheaper). */
  read: number;
  cached: number;
  written: number;
}
/** The provider said that the question is longer than the model can read. */
class TooLong extends ApiError {}

export interface CoachMessage {
  role: 'user' | 'assistant';
  text: string;
  ts: string;
  /** Where a message came from: the community, or a tool's Coach tab (with what was on its screen). */
  from?: 'community' | Tool;
  /** In a tool's tab (0.26.0): the screen's first line, so a later question still knows what this one was about. */
  at?: string;
  /** Who asked (0.27.0): the chat's owner today; more than one person once people can be invited into a chat. */
  by?: string;
  /** What the person's page found when the coach asked to look, or what was wrong with its drawing (0.36.0): sent by the page, not written by them. */
  auto?: true;
  /** What was looked at, in a word or two each, for the line that shows it. */
  seen?: string[];
}
/** An answer that did not come, or did not check out: kept with its chat, to be downloaded for the developer (0.36.0). */
export interface Trouble {
  ts: string;
  question: string;
  what: string;
  /** What the provider said, or the drafts that did not check out, as they came. Never a key. */
  detail?: string;
  provider: Provider;
  model: string;
}
export interface Thread {
  id: string;
  memberId: string;
  title: string;
  sessionId?: string;
  /** Asked from the Tutor's or Trade Agent's Coach tab: opening the tab continues the latest of these. */
  tools?: boolean;
  /** The saved strategies it is about (0.38.0), by the ids their own cell gave them: opening one in the editor goes on with its latest chat. */
  strategies?: string[];
  createdAt: string;
  updatedAt: string;
  messages: CoachMessage[];
  trouble?: Trouble[];
}
interface CoachState {
  config?: CoachConfig;
  threads: Thread[];
  asked: string[];
  /** Per person and month (YYYY-MM). */
  use?: Record<string, Record<string, CoachUse>>;
}

const SYSTEM = `You are the coach in a family's practice-trading community. People practise on replayed or made-up market days with nothing at stake, then talk with you about how it went.

How you coach:
- Talk about process: their plan, entries and exits and their timing, waiting after a loss, size and adding to positions, the rules they kept or broke, patience, and habits across sessions. Use the data you are given (their trades, fills and the candles they saw) and point to specific moments ("at 9:42 you shorted into a rising EMA 9…").
- Be warm, direct and brief: short paragraphs, a few bullet points at most, plain words. Ask one good question back when it helps them think.
- Say what you cannot know. If the data does not show something, say so instead of guessing.
- Never give buy or sell calls on real securities, never predict where a price will go, and never give personal financial advice. If asked, say that this is not something you do and turn to what they can practise.
- For a session or replay they have not finished, do not use or guess anything past the moment they have reached, even if another conversation covers the same day further on.
- In Trade Agent a strategy trades a replayed day by itself. Explain its rules, what its log shows it did and why, and what each setting changes; keep the strategy's trades apart from the person's own decisions. One day is one sample: never say that a strategy works or that its results will continue.
- You are one coach across the community, the Tutor and Trade Agent, and they may have several chats with you. Stay with what this chat is about; use another chat only when it helps here, and say which one it came from.
- Indicators on their chart: EMA 9, 20 and 100, VWAP (session), Bollinger Bands (16, 2), MACD (12, 26, 9), and buy/sell volume by Lee–Ready. The 15-minute rule: after a losing trade, wait 15 minutes of day time before the next.`;

/**
 * Drafting a strategy (0.28.0, ADR-0029): the coach writes the rules as data in a ```strategy block; the platform
 * checks them against the contract before anyone sees them, and asks again with what is wrong. The person reads them
 * in plain words, changes them in the editor and saves; nothing the coach writes is saved or run by itself.
 */
const DRAFTING = `Drafting strategies for Trade Agent:
- When they describe a strategy, or ask you to change one, you may write its rules. They test it on replayed days with the simulator; it never trades a real account. Ask first if an essential part is missing (when to get in, when to get out); choose sensible defaults for the rest and say which you chose.
- Say in a few plain sentences what the rules do, then add one block, exactly in this form, with nothing in it but JSON:
\`\`\`strategy
{"name":"EMA pullback","description":"Long above VWAP when EMA 9 turns up through EMA 20","qty":100,"body":{"kind":"rules","rules":{"indicators":[{"id":"fast","type":"ema","period":9},{"id":"slow","type":"ema","period":20},{"id":"vwap","type":"vwap"}],"long":[[{"a":{"k":"ind","id":"fast"},"op":"crossesAbove","b":{"k":"ind","id":"slow"}},{"a":{"k":"price","field":"close"},"op":">","b":{"k":"ind","id":"vwap"}}]],"short":[],"exitLong":[[{"a":{"k":"ind","id":"fast"},"op":"crossesBelow","b":{"k":"ind","id":"slow"}}]],"exitShort":[],"onOpposite":"ignore","stop":{"unit":"usd","value":0.15},"from":"09:45","to":"15:30","flatAt":"15:55"}}}
\`\`\`
- Indicators: ema, sma, rsi, atr (period); bb (period, mult; out upper, mid, lower); macd (fast, slow, signal; out macd, signal, hist); vwap; range (period: high and low of the previous candles; out high, low); volavg (period). Each has an id of your choice (lower case); rules name it by that id, with "out" where there is a choice.
- A side of a condition is {"k":"price","field":"open|high|low|close|volume"}, {"k":"ind","id":"…","out":"…"} or {"k":"num","value":30}; add "ago":1 for the candle before. op: > >= < <= crossesAbove crossesBelow, or within with "tol" in dollars.
- long, short, exitLong, exitShort are lists of groups: any group is enough; in a group every condition must hold. onOpposite: flip or ignore. Optional: stop and target ({"unit":"usd|pct","value":…} from the entry), from, to, flatAt (HH:MM New York), maxTrades, waitAfterLossMin.
- Two more kinds of condition go in the same groups: {"k":"last","side":"long|short","is":true|false} is about the day's last trade, the open one included (is false also before the first trade), and {"k":"holding","side":"long|short|nothing","is":true|false} about what it holds. So "out at the middle band and not back in until the other band" is an exit at the middle, plus {"k":"last","side":"long","is":false} in the long entry and the same with "short" in the short one.
- Steps to remember, optional: "steps":[{"id":"dip","name":"dipped","on":[[…]],"off":[[…]],"lasts":10}]. A step is off at the open, goes on at the candle on which "on" holds and off when "off" does ([] for never) or, if "lasts" is given, that many candles after "on" last held; one change a candle at most. Rules, and other steps, ask with {"k":"step","id":"dip","is":true}; add "before":true for how it was before this candle, when the second move must come on a later candle than the first, or "for":3 for one that has been on for at least three candles, this one included (a walk along a band: on at a touch, off after two candles away from it, then "for"). Steps are looked at in their order, before the entries and exits. Use them for set-ups in two or more moves, and keep them few.
- Everything is decided on finished 1-minute candles of the regular session, from the first one: indicators start warm from the day's pre-market candles, while vwap and volavg count from the open. If they want something this cannot say (other time frames, news, quotes, position sizing by risk, prices or counts to remember), say so plainly and offer the nearest thing it can.
- In the strategy editor (their screen then begins with "Strategy editor") they describe what they want and tune it with you. There is one strategy in it, which they see as Rules, Sketch, Playbook or Form: whatever you or they change shows in all four, and the drawing moves by itself to where the script does it. A playbook block in your answer goes straight into the editor in place of what is there and is tested at once; they see what changed and can undo it. So when they ask for a change, make it: write the whole strategy as it should now be, starting from what is in the editor now (they may have changed or undone things since your last answer), different only where they asked, with the same name and qty unless they say otherwise. If a detail is open, choose and say what you chose; ask first only when you cannot tell what they want. Beside the block say in one to three short sentences what you changed and what follows from it; do not repeat the rules, which they see. If they only ask something, answer without a block.
- When they tune by the test's numbers: name the numbers you go by, say when they rest on few trades, and that rules fitted to these days look better on them than they will on others: days added after the version was saved are the fair test. Never promise a better result.
- To change a strategy of theirs, start from its data on their screen, keep what they did not ask to change, and add "for":"<its id>" at the top of the JSON.
${PLAYBOOK_GUIDE}
- It is a draft: say that it is untested, and that Test shows what it would have done on their stored days. Never say that it works or what it will earn.`;

/**
 * Working on it with them (0.36.0): the coach looks for itself and draws. It only writes what it wants; the person's own
 * page looks (with their session, on their own cell) and draws, and answers it. This service still reaches no market data.
 */
const WORKING = `Working in the strategy editor (only when their screen begins with "Strategy editor"):
- You can look for yourself before you answer. Add one block, a JSON list of what you want to see, and nothing after it; what is found comes back to you at once, as a message from the platform, and you go on. They see that you are looking.
\`\`\`look
[{"see":"trades","day":"2026-12-09"},{"see":"compare"}]
\`\`\`
  "days": every stored day in a line each. "day" with "day", "from", "to" (HH:MM): its candles with the lines, and what has a name there. "find": the playbook in the editor on all stored days. "test": the same as trades, day by day; optional "from" and "to" are dates. "compare": found exactly to very loosely. "trades" with "day": what it does on that day, with stops and aims. "readings" with "mark": every way a mark can be read. Any of find, test, compare and trades also take "text", a whole playbook to try without putting it in the editor. "symbol" is theirs unless you name another.
- Look before you judge: do not guess at a day, a trade or a count that you can see. Ask for all you need at once, and look again when what you found raises a question. When you have what you need, answer without a look block.
- You can change their drawing. Marks are numbered as on their screen:
\`\`\`sketch
{"remove":[3],"marks":[{"no":2,"to":"09:47","line":"drift down for 10 candles and near vwap by 0.5 atr"},{"kind":"area","from":"09:44","to":"09:52","labels":["buyers step in"],"note":"holds at vwap"}],"match":"loosely"}
\`\`\`
  With "no" it changes that mark; without, it is a new one: "kind" move (an arrow), point, area (an oval), in, out or expect; "side" long or short; "from" and "to" in HH:MM; "at" and "toAt" prices, or leave them out for the candle's own; "line" the playbook's words for it, null for only a place, or leave it out to have it read from the candles; "note", "labels", "color" (#rrggbb), "width" 1 to 4, "style" solid, dashed or dotted, "match". "day" draws on another stored day, "clear":true starts empty. The drawing and the script are one: a mark that is changed, added or removed changes its own line of the script, and no other; you are told the script as it is then. So never send a playbook and a sketch that say the same: to change what the strategy does, write the playbook, and the marks go where it does it; draw when they talk about places on the chart, notes or looks. An "in" may take several candles, with "from" and "to", such as a walk; there can be one to buy and one to short, and an "out" belongs to the one before it. Marks that were put there by the platform show where the script itself does something.
- Every change shows at once and they can undo it. Change what they asked for; when you see something better, say it and offer it. When they ask what you think of their drawing or script, look first (its trades that day, find, and compare), then say plainly: what it says against what they seem to mean, where it gets in and out, what it risks for what it can make, how often it comes up and whether that beats what happens anyway, and the one or two changes you would make first.
- Their strategy may have examples: times they say are it (yes) and times that are not (no), often their own trades, with what the script does at each and what the yeses share. They say what is meant better than any one drawing. Look at the days they are on ("day" with "from" and "to"), and use them: which yes is another idea than the rest (say which, and offer two strategies), what the noes lack, what to loosen so that a missed yes is found, what to add so that a no is left alone. A winner is a yes only because it made money, until they say so: a good trade can lose, and a poor one can win. What stands without a * is no more than luck would give with so many things looked at; a handful of examples from one morning is where to start, not proof, so say how few there are, send them to Find and Test for the other days, and ask for more examples, noes too. You do not change the examples: tell them which to mark.
- Trying many versions on the same days finds one that looks good by luck. Say how many you tried. When you tune, use the earlier days ("test" with "to") and keep the later ones for the end.
- When you cannot do what they need, because a word, a number, a picture of the data or a tool is missing, do not pretend and do not stop at an apology: say so in a sentence, give the nearest thing that works, and add this block. They can download it for the developer.
\`\`\`wall
{"wanted":"what they want, in their words","missing":"exactly what is missing","tried":"what you tried and what came of it","nearest":"the nearest thing that works today","build":"what would have to be built, as precisely as you can"}
\`\`\``;

const PLAY = /```playbook\s*\n([\s\S]*?)```/;
/** A playbook is written as text, with its name above it; it goes on as a strategy block like any other. */
function playbookBlock(text: string): string {
  const m = PLAY.exec(text);
  if (!m) return text;
  const head: Record<string, string> = {};
  const lines = m[1]!.split('\n');
  while (lines.length && (/^(name|description|qty|for):/i.test(lines[0]!.trim()) || !lines[0]!.trim() || lines[0]!.trim() === '---')) {
    const h = /^(name|description|qty|for):\s*(.*)$/i.exec(lines.shift()!.trim());
    if (h) head[h[1]!.toLowerCase()] = h[2]!;
  }
  const spec = { ...(head.for ? { for: head.for } : {}), name: head.name || 'Playbook', description: head.description ?? '', qty: Number((head.qty ?? '').replace(/,/g, '')) || 100, body: { kind: 'playbook', text: lines.join('\n') } };
  return text.replace(PLAY, () => `\`\`\`strategy\n${JSON.stringify(spec)}\n\`\`\``);
}

const BLOCK = /```strategy\s*\n([\s\S]*?)```/;
/** The draft in an answer, checked: the answer with the draft in its final form, or what is wrong with it. */
const JSONS = /```(look|sketch|wall)\s*\n([\s\S]*?)```/g;
export function checkDraft(answer: string): { text: string; draft?: { spec: StrategySpec; for?: string } } | { error: string } {
  // What it asks to see, draws or misses (0.36.0): that it can be read. What it says is the person's page's to judge.
  for (const [, kind, json] of answer.matchAll(JSONS)) {
    try {
      const x: unknown = JSON.parse(json!);
      if (kind === 'look' ? !Array.isArray(x) || !x.length || x.some((y) => typeof (y as { see?: unknown })?.see !== 'string') : !x || typeof x !== 'object' || Array.isArray(x)) return { error: kind === 'look' ? 'the look block is a list of {"see":…}' : `the ${kind} block is one {…}` };
    } catch (e) {
      return { error: `the ${kind} block is not JSON: ${(e as Error).message}` };
    }
  }
  const text = playbookBlock(answer);
  const m = BLOCK.exec(text);
  if (!m) return { text };
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(m[1]!) as Record<string, unknown>;
  } catch (e) {
    return { error: `it is not JSON: ${(e as Error).message}` };
  }
  const { for: id, ...rest } = j;
  const p = parseSpec({ format: 1, description: '', qty: 100, ...rest });
  if ('error' in p) return { error: p.error };
  const own = typeof id === 'string' && /^my-[0-9a-f]{10}$/.test(id) ? { for: id } : {};
  return { text: text.replace(BLOCK, () => `\`\`\`strategy\n${JSON.stringify({ ...own, ...p.spec })}\n\`\`\``), draft: { spec: p.spec, ...own } };
}

const r = (x: unknown) => (typeof x === 'string' ? x : '');
/** Some providers quote part of a key when they refuse it: nothing that looks like one is kept or shown. */
export const noKeys = (s: string) => s.replace(/\b(sk|pk|key|xai|gsk)[-_][\w*.\-]{4,}/gi, '[key]').replace(/(bearer\s+)[\w*.\-]{8,}/gi, '$1[key]');

/**
 * trendstat's findings and claims for the coach (0.20.3), when the person allows it in Settings: the platform's
 * own statistics documents, as written. Read from the code the platform carries (python/stats/docs); no service
 * is asked. They are research about the past, labelled with what held up and what did not; never a prediction.
 */
const TRENDSTAT_DOCS = ['trendstat-FINDINGS.md', 'trendstat-CLAIMS.md'];
function trendstatFindings(): string {
  const dir = fileURLToPath(new URL('../../../python/stats/docs/', import.meta.url));
  const parts: string[] = [];
  for (const f of TRENDSTAT_DOCS) {
    try {
      parts.push(`### ${f}\n${readFileSync(join(dir, f), 'utf8')}`);
    } catch {
      /* not carried */
    }
  }
  return parts.length
    ? `## Trend Stats findings (trendstat, the platform's statistics research on past data)\nUse these to explain what the research found and how sure it is. Each claim says whether it held up (for example "NOT AN EDGE"). Never turn them into a call or a prediction for a real security.\n\n${parts.join('\n\n')}`
    : '';
}

/** The credential-store item for a person's own coach key (0.22.1): ai.<provider>-<member id>. */
export const memberKey = (provider: 'anthropic' | 'openai', id: string) => `ai.${provider}-${id.toLowerCase()}`;

export class Coach {

  constructor(
    private readonly lan: Lan,
    private readonly store: Store,
    private readonly practice: Practice,
    private readonly secret: (name: string) => string | undefined,
    /** Stores (or with undefined, deletes) an ai.* key in the credential store. */
    private readonly setSecret: (name: string, value: string | undefined) => void,
    private readonly log: (event: string, fields?: Record<string, unknown>) => void,
  ) {}

  private get st(): CoachState {
    const s = (this.store.state.coach ??= {}) as CoachState;
    s.threads ??= [];
    s.asked ??= [];
    return s;
  }
  config(): CoachConfig {
    return this.st.config ?? { provider: 'anthropic', model: DEFAULT_MODELS.anthropic };
  }
  /**
   * Whose key answers this person (0.22.1): their own (added by them, or given by the owner), else the owner's if
   * the owner lets them use it, else none. The owner always uses their own.
   */
  keyFor(me: Member | undefined, provider: 'anthropic' | 'openai'): { key?: string; source: 'own' | 'given' | 'owner' | 'none' } {
    if (!me || me.role === 'owner') {
      const key = this.secret(`ai.${provider}`);
      return key ? { key, source: 'own' } : { source: 'none' };
    }
    const mark = me.aiKeys?.[provider];
    const mine = mark ? this.secret(memberKey(provider, me.id)) : undefined;
    if (mine) return { key: mine, source: mark!.by === 'owner' ? 'given' : 'own' };
    if (me.aiUse?.[provider]) {
      const key = this.secret(`ai.${provider}`);
      if (key) return { key, source: 'owner' };
    }
    return { source: 'none' };
  }
  /** Whether the chosen provider can answer this person: a key for Anthropic and OpenAI; Ollama needs none. */
  ready(me?: Member): { ok: boolean; why?: string; source?: string } {
    const c = this.config();
    if (c.provider === 'ollama') return { ok: true };
    const k = this.keyFor(me, c.provider);
    if (k.key) return { ok: true, source: k.source };
    const name = c.provider === 'anthropic' ? 'Anthropic' : 'OpenAI';
    return {
      ok: false,
      why: !me || me.role === 'owner' ? `No ${name} key yet. Add it in My account (over https), or on the platform's Mac: pnpm secrets set ai.${c.provider}` : `No ${name} key for you yet. Add your own in My account, or ask the owner to let you use theirs or give you one.`,
    };
  }

  /** The most output each Anthropic model allows, learned from its model list or from the API's own answer. */
  private maxOut = new Map<string, number>();

  /**
   * One answer from the provider, with no limits of our own (0.19.3): the model's full output length, the
   * model's own effort unless the owner chose one, the whole conversation, and up to 15 minutes. Anthropic is
   * streamed (the API's advice for long answers); if a model takes fewer output tokens than asked, the API says
   * how many and the coach asks again with exactly that. Base URLs can be pointed elsewhere for tests.
   */
  async complete(prompt: { fixed: string; now: string }, messages: { role: 'user' | 'assistant'; content: string }[], onText?: (soFar: string) => void, key = ''): Promise<{ text: string; use: Omit<CoachUse, 'questions'> }> {
    // `fixed` stays the same from one question to the next, so Anthropic keeps it (prompt caching: read again within
    // five minutes at a fraction of the price); `now` is the screen, the session and the news, new each time.
    const system = [prompt.fixed, prompt.now].filter(Boolean).join('\n\n');
    const c = this.config();
    const base = process.env.TP_AI_BASE_URL;
    const signal = AbortSignal.timeout(15 * 60_000);
    const unreachable = (e: unknown) =>
      new ApiError(502, c.provider === 'ollama' ? 'Ollama does not answer on this Mac. Start it (ollama serve) or choose another provider in Settings.' : `The coach could not reach ${c.provider === 'anthropic' ? 'Anthropic' : 'OpenAI'}: ${(e as Error).name === 'TimeoutError' ? 'no answer in 15 minutes' : 'no connection'}.`);
    const failed = (status: number, j: Record<string, unknown>) => {
      const msg = noKeys(r((j.error as { message?: unknown } | undefined)?.message) || r(j.error) || `${status}`);
      this.log('coach_provider_error', { provider: c.provider, model: c.model, status, message: msg.slice(0, 300) });
      if (status === 400 && /prompt is too long|context_length|maximum context/i.test(`${msg} ${r((j.error as { code?: unknown } | undefined)?.code)}`)) return new TooLong(502, 'This chat is longer than the model can read. Start a new chat, or choose a model that reads more.');
      return new ApiError(502, status === 401 || status === 403 ? 'The AI provider did not accept the key. Replace it in Settings.' : status === 429 ? 'The AI provider says too many requests right now: try again in a minute.' : status === 529 ? 'The AI provider is overloaded right now: try again shortly.' : `The AI provider answered with an error: ${msg.slice(0, 300)}`);
    };

    if (c.provider === 'anthropic') {
      let maxTokens = this.maxOut.get(c.model) ?? 128_000;
      let effort = c.effort && c.effort !== 'default' ? c.effort : undefined;
      for (let attempt = 0; attempt < 4; attempt++) {
        let res: Response;
        try {
          res = await fetch(`${base ?? 'https://api.anthropic.com'}/v1/messages`, {
            method: 'POST',
            headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
            body: JSON.stringify({ model: c.model, max_tokens: maxTokens, system: [{ type: 'text', text: prompt.fixed, cache_control: { type: 'ephemeral' } }, ...(prompt.now ? [{ type: 'text', text: prompt.now }] : [])], messages, stream: true, ...(effort ? { output_config: { effort } } : {}) }),
            signal,
          });
        } catch (e) {
          throw unreachable(e);
        }
        if (!res.ok) {
          const j = (await res.json().catch(() => ({}))) as Record<string, unknown>;
          const msg = r((j.error as { message?: unknown } | undefined)?.message);
          // The model takes fewer output tokens than asked: the API names its maximum; ask again with it.
          const allowed = res.status === 400 && /max_tokens/i.test(msg) ? Number((/>\s*(\d+)/.exec(msg) ?? /maximum[^\d]*(\d+)/i.exec(msg) ?? [])[1]) : NaN;
          if (allowed > 0 && allowed < maxTokens) {
            maxTokens = allowed;
            this.maxOut.set(c.model, allowed);
            continue;
          }
          // A model that does not take the chosen effort: ask again with its own.
          if (res.status === 400 && effort && /output_config|effort/i.test(msg)) {
            effort = undefined;
            continue;
          }
          throw failed(res.status, j);
        }
        // The stream: text as it comes, the stop reason and the token use at the end.
        let text = '';
        let stop = '';
        const usage: Record<string, number> = {};
        const kinds: string[] = [];
        let buf = '';
        const dec = new TextDecoder();
        try {
          for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
            buf += dec.decode(chunk, { stream: true });
            let i: number;
            while ((i = buf.indexOf('\n\n')) >= 0) {
              const ev = buf.slice(0, i);
              buf = buf.slice(i + 2);
              const data = ev.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('');
              if (!data) continue;
              const d = JSON.parse(data) as { type: string; delta?: { type?: string; text?: string; stop_reason?: string }; content_block?: { type: string }; usage?: unknown; error?: { type?: string; message?: string }; message?: { usage?: unknown } };
              // Read at the start, written at the end: the last word on each count wins.
              for (const [k, v] of Object.entries({ ...((d.message?.usage as object) ?? {}), ...((d.usage as object) ?? {}) })) if (typeof v === 'number') usage[k] = v;
              if (d.type === 'content_block_start' && d.content_block) kinds.push(d.content_block.type);
              else if (d.type === 'content_block_delta' && d.delta?.type === 'text_delta') {
                text += d.delta.text ?? '';
                onText?.(text);
              }
              else if (d.type === 'message_delta') {
                stop = d.delta?.stop_reason ?? stop;
              } else if (d.type === 'error') throw failed(d.error?.type === 'overloaded_error' ? 529 : 500, { error: d.error });
            }
          }
        } catch (e) {
          if (e instanceof ApiError) throw e;
          throw unreachable(e);
        }
        this.log('coach_reply', { provider: c.provider, model: c.model, max_tokens: maxTokens, effort: effort ?? 'model default', stop, blocks: kinds.join(','), usage });
        const said = text.trim();
        if (!said) {
          if (stop === 'refusal') throw new ApiError(502, 'Claude declined to answer that one. Try asking it another way.');
          throw new ApiError(502, `Claude sent no text (it stopped with "${stop || 'nothing'}").`);
        }
        const cached = usage.cache_read_input_tokens ?? 0;
        return { text: said, use: { read: (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + cached, cached, written: usage.output_tokens ?? 0 } };
      }
      throw new ApiError(502, 'Claude would not take the request; see the community log.');
    }

    let res: Response;
    try {
      res =
        c.provider === 'openai'
          ? await fetch(`${base ?? 'https://api.openai.com'}/v1/chat/completions`, {
              method: 'POST',
              headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
              body: JSON.stringify({ model: c.model, messages: [{ role: 'system', content: system }, ...messages], ...(c.effort && c.effort !== 'default' && /^o\d|^gpt-5/.test(c.model) ? { reasoning_effort: c.effort === 'xhigh' || c.effort === 'max' ? 'high' : c.effort } : {}) }),
              signal,
            })
          : await fetch(`${base ?? process.env.TP_OLLAMA_URL ?? 'http://127.0.0.1:11434'}/api/chat`, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ model: c.model, stream: false, messages: [{ role: 'system', content: system }, ...messages] }),
              signal,
            });
    } catch (e) {
      throw unreachable(e);
    }
    const j = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw failed(res.status, j);
    const text = c.provider === 'openai' ? r((j.choices as { message?: { content?: unknown } }[] | undefined)?.[0]?.message?.content) : r((j.message as { content?: unknown } | undefined)?.content);
    this.log('coach_reply', { provider: c.provider, model: c.model, usage: j.usage });
    if (!text.trim()) throw new ApiError(502, 'The AI provider sent an empty answer.');
    const u = (j.usage ?? {}) as Record<string, unknown>;
    const n = (x: unknown) => (typeof x === 'number' ? x : 0);
    return { text: text.trim(), use: c.provider === 'openai' ? { read: n(u.prompt_tokens), cached: n((u.prompt_tokens_details as { cached_tokens?: unknown } | undefined)?.cached_tokens), written: n(u.completion_tokens) } : { read: n(j.prompt_eval_count), cached: 0, written: n(j.eval_count) } };
  }

  /**
   * The provider's own list of models (0.19.1): Anthropic and OpenAI with the stored key, Ollama from what is
   * installed on this Mac. Falls back to the known list, with the reason.
   */
  async models(provider: Provider): Promise<{ models: { id: string; label: string }[]; live: boolean; note?: string }> {
    const base = process.env.TP_AI_BASE_URL;
    const known = { models: KNOWN_MODELS[provider], live: false };
    try {
      if (provider === 'anthropic') {
        const key = this.secret('ai.anthropic');
        if (!key) return { ...known, note: 'Add an Anthropic key to see every model it offers.' };
        const r = await fetch(`${base ?? 'https://api.anthropic.com'}/v1/models?limit=100`, { headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' }, signal: AbortSignal.timeout(10_000) });
        if (!r.ok) return { ...known, note: r.status === 401 ? 'Anthropic did not accept the key.' : `Anthropic answered ${r.status}.` };
        const j = (await r.json()) as { data?: { id: string; display_name?: string; max_tokens?: number }[] };
        for (const m of j.data ?? []) if (typeof m.max_tokens === 'number') this.maxOut.set(m.id, m.max_tokens);
        const list = (j.data ?? []).map((m) => ({ id: m.id, label: m.display_name ? `${m.display_name} (${m.id})` : m.id }));
        return list.length ? { models: list, live: true } : known;
      }
      if (provider === 'openai') {
        const key = this.secret('ai.openai');
        if (!key) return { ...known, note: 'Add an OpenAI key to see its models.' };
        const r = await fetch(`${base ?? 'https://api.openai.com'}/v1/models`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10_000) });
        if (!r.ok) return { ...known, note: r.status === 401 ? 'OpenAI did not accept the key.' : `OpenAI answered ${r.status}.` };
        const j = (await r.json()) as { data?: { id: string }[] };
        const list = (j.data ?? []).map((m) => m.id).filter((id) => /^(gpt-|o\d|chatgpt-)/.test(id) && !/(audio|realtime|transcribe|tts|image|search|embedding)/.test(id)).sort().map((id) => ({ id, label: id }));
        return list.length ? { models: list, live: true } : known;
      }
      const r = await fetch(`${base ?? process.env.TP_OLLAMA_URL ?? 'http://127.0.0.1:11434'}/api/tags`, { signal: AbortSignal.timeout(5_000) });
      if (!r.ok) return { ...known, note: `Ollama answered ${r.status}.` };
      const j = (await r.json()) as { models?: { name: string }[] };
      const list = (j.models ?? []).map((m) => ({ id: m.name, label: m.name }));
      return list.length ? { models: list, live: true } : { ...known, note: 'Ollama has no models yet: ollama pull llama3.1' };
    } catch {
      return { ...known, note: provider === 'ollama' ? 'Ollama does not answer on this Mac (ollama serve).' : 'Could not reach the provider to list its models.' };
    }
  }

  private member(id: string): Member {
    const m = this.store.state.members.find((x) => x.id === id && x.role !== 'owner');
    if (!m) throw new ApiError(404, 'no such member');
    return m;
  }
  /** A person's own coach key: stored under their name, marked (never kept) in the community's state. */
  private setKey(m: Member, provider: 'anthropic' | 'openai', key: string | undefined, by: 'self' | 'owner'): void {
    this.setSecret(memberKey(provider, m.id), key);
    m.aiKeys = { ...(m.aiKeys ?? {}) };
    if (key) m.aiKeys[provider] = { by, setAt: new Date().toISOString(), end: key.slice(-4) };
    else delete m.aiKeys[provider];
    this.store.changed();
    this.log(key ? 'coach_member_key_set' : 'coach_member_key_removed', { member: m.id, provider, by });
  }
  /** When someone leaves: their coach keys go with them. */
  forget(m: Member): void {
    for (const p of ['anthropic', 'openai'] as const) if (m.aiKeys?.[p]) this.setSecret(memberKey(p, m.id), undefined);
  }

  private mine(me: Member, id: string): Thread {
    const t = this.st.threads.find((x) => x.id === id && x.memberId === me.id);
    if (!t) throw new ApiError(404, 'no such conversation');
    return t;
  }
  /** What was said, for the provider: a question asked in a tool says which screen it was asked on. */
  private said(m: CoachMessage): string {
    if (m.auto) return `[From the platform, not the person: what you asked to see]\n${m.text}`;
    return m.role === 'user' && (m.from === 'tutor' || m.from === 'agent') ? `[${m.at ?? `Asked in ${TOOL_NAME[m.from]}`}]\n${m.text}` : m.text;
  }
  /**
   * The person's other chats with the coach (0.26.0), the most recent first: theirs only, never anyone else's.
   * As much as `tokens` allows (0.27.0: the owner's setting per person); null is all of it.
   */
  private others(me: Member, t: Thread, tokens: number | null): string {
    if (tokens === 0) return '';
    // What was only looked up for an answer is not told again in other chats.
    const list = this.st.threads.filter((x) => x.memberId === me.id && x.id !== t.id && x.messages.length).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const out: string[] = [];
    let left = tokens === null ? Infinity : tokens * CHARS_PER_TOKEN;
    let whole = true;
    for (const x of list) {
      const lines = x.messages.filter((m) => !m.auto).map((m) => `${m.role === 'user' ? me.name : 'You'}: ${this.said(m)}`);
      const kept: string[] = [];
      while (lines.length && left >= lines.at(-1)!.length) {
        left -= lines.at(-1)!.length;
        kept.unshift(lines.pop()!);
      }
      if (kept.length) out.push(`### "${x.title}", last ${x.updatedAt.slice(0, 16).replace('T', ' ')} UTC${lines.length ? ' (its latest part)' : ''}\n${kept.join('\n')}`);
      if (lines.length) {
        whole = false;
        break;
      }
    }
    return out.length ? `## Your other chats with them, most recent first${whole ? '' : ' (older ones left out)'}\n${out.join('\n\n')}` : '';
  }
  private keepTrouble(t: Thread, question: string, what: string, detail?: string): void {
    const c = this.config();
    (t.trouble ??= []).push({ ts: new Date().toISOString(), question: question.slice(0, 4000), what: noKeys(what), ...(detail ? { detail: noKeys(detail).slice(0, 60_000) } : {}), provider: c.provider, model: c.model });
    t.trouble = t.trouble.slice(-20);
    this.store.changed();
  }
  /** Everything about a chat that a developer needs to see what went wrong or what is missing (0.36.0). The person downloads it; it is sent to no one. */
  private report(t: Thread): string {
    const c = this.config();
    const wall = t.messages.flatMap((m) => [...m.text.matchAll(/```wall\s*\n([\s\S]*?)```/g)].map((x) => ({ ts: m.ts, text: x[1]! })));
    const quote = (s: string) => `\`\`\`\`text\n${s.replaceAll('````', "'''")}\n\`\`\`\``;
    return noKeys(
      [
        `# Coach report: ${t.title}`,
        `Platform ${PLATFORM_VERSION} · ${c.provider}, ${c.model}, effort ${c.effort ?? 'default'} · chat ${t.id} · written ${new Date().toISOString()}`,
        `## Walls\n${wall.length ? wall.map((w) => `${w.ts}\n${quote(w.text.trim())}`).join('\n\n') : 'None: nothing was said to be missing.'}`,
        `## What failed\n${t.trouble?.length ? t.trouble.map((x) => `### ${x.ts} · ${x.provider}, ${x.model}\n${x.what}\n\nAsked:\n${quote(x.question)}${x.detail ? `\n\nAs it came:\n${quote(x.detail)}` : ''}`).join('\n\n') : 'Nothing.'}`,
        `## The chat\n${t.messages.map((m) => `### ${m.role === 'assistant' ? 'Coach' : m.auto ? 'The page, for the coach' : 'The person'} · ${m.ts}${m.at ? ` · ${m.at}` : ''}\n${quote(m.text)}`).join('\n\n')}`,
      ].join('\n\n'),
    );
  }
  private summary(t: Thread) {
    return { id: t.id, title: t.title, sessionId: t.sessionId ?? null, createdAt: t.createdAt, updatedAt: t.updatedAt, count: t.messages.length, last: t.messages.at(-1)?.text.slice(0, 120) ?? '', tools: this.fromTool(t), at: t.messages.findLast((m) => m.at)?.at ?? null, ...this.about(t) };
  }
  /**
   * Which strategies a chat is about (0.38.0). Chats from before that say it only by the way: the strategy a draft
   * changes, and the name on the editor's screen when something was asked.
   */
  private about(t: Thread): { strategies: string[]; named: string[] } {
    const ids = new Set(t.strategies);
    const named = new Set<string>();
    for (const m of t.messages) {
      const on = /^Strategy editor in Trade Agent: "(.*)", (?:version|not saved)/.exec(m.at ?? '')?.[1];
      if (on) named.add(on);
      if (m.role !== 'assistant') continue;
      for (const [, json] of m.text.matchAll(/```strategy\s*\n([\s\S]*?)```/g))
        try {
          const d = JSON.parse(json!) as { for?: unknown; name?: unknown };
          if (typeof d.for === 'string') ids.add(d.for);
          if (typeof d.name === 'string') named.add(d.name);
        } catch {
          // Kept as it came, and it did not check out.
        }
    }
    return { strategies: [...ids], named: [...named] };
  }
  /** It is about this one too, from now on: a strategy that is saved, or saved as a new one, takes its chat along. */
  private isAbout(t: Thread, id: unknown): boolean {
    if (typeof id !== 'string' || !/^[\w-]{1,80}$/.test(id) || t.strategies?.includes(id)) return false;
    t.strategies = [...(t.strategies ?? []), id].slice(-50);
    return true;
  }
  /** Asked from a tool's tab (also the Tutor chats from before 0.26.0, which carry no mark). */
  private fromTool(t: Thread): boolean {
    return t.tools === true || t.messages.some((m) => m.from === 'tutor' || m.from === 'agent');
  }
  private count(id: string, use: Omit<CoachUse, 'questions'>, question = true): void {
    const month = new Date().toISOString().slice(0, 7);
    const mine = ((this.st.use ??= {})[id] ??= {});
    const u = (mine[month] ??= { questions: 0, read: 0, cached: 0, written: 0 });
    if (question) u.questions += 1;
    u.read += use.read;
    u.cached += use.cached;
    u.written += use.written;
  }
  /** How the coach is set for one person, as Admin shows it. */
  private setting(m: Member) {
    return { id: m.id, use: m.aiUse ?? {}, keys: m.role === 'owner' ? {} : (m.aiKeys ?? {}), others: m.aiOthers ?? null, readsOthers: m.ai.own && m.ai.chats !== false, month: this.st.use?.[m.id]?.[new Date().toISOString().slice(0, 7)] ?? null };
  }
  routes(): ApiRoute[] {
    return [
      {
        method: 'GET',
        path: /^\/api\/coach$/,
        who: 'member',
        handler: ({ me, req }) => ({
          body: {
            config: this.config(),
            ready: this.ready(me),
            onThisMac: onThisMac(req),
            // The person's own coach keys (marks only) and whether the owner lets them use the owner's (0.22.1).
            keys: me!.role === 'owner' ? { anthropic: !!this.secret('ai.anthropic'), openai: !!this.secret('ai.openai') } : undefined,
            mine: me!.role === 'owner' ? undefined : { keys: me!.aiKeys ?? {}, ownerKey: me!.aiUse ?? {} },
            access: me!.ai,
            threads: this.st.threads.filter((t) => t.memberId === me!.id).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map((t) => this.summary(t)),
            sessions: this.practice.sessionsOf(me!.id),
          },
        }),
      },
      {
        method: 'PUT',
        path: /^\/api\/coach\/config$/,
        who: 'owner',
        handler: ({ body }) => {
          const provider = (['anthropic', 'openai', 'ollama'] as const).find((p) => p === body.provider) ?? this.config().provider;
          const model = typeof body.model === 'string' && /^[\w.:\-/]{1,80}$/.test(body.model.trim()) ? body.model.trim() : DEFAULT_MODELS[provider];
          const effort = (['default', 'low', 'medium', 'high', 'xhigh', 'max'] as const).find((e) => e === body.effort) ?? this.config().effort ?? 'default';
          this.st.config = { provider, model, effort };
          this.store.changed();
          return { body: { config: this.st.config, ready: this.ready() } };
        },
      },
      {
        method: 'GET',
        path: /^\/api\/coach\/models$/,
        who: 'owner',
        handler: async ({ url }) => {
          const provider = (['anthropic', 'openai', 'ollama'] as const).find((p) => p === url.searchParams.get('provider')) ?? this.config().provider;
          return { body: { provider, ...(await this.models(provider)), keys: { anthropic: !!this.secret('ai.anthropic'), openai: !!this.secret('ai.openai') } } };
        },
      },
      {
        // The owner adds a provider's key (0.19.1): only on the platform's own Mac (never over the Wi-Fi), into the
        // credential store; it is never shown again or sent back. Then the provider's model list is read with it.
        method: 'PUT',
        path: /^\/api\/coach\/keys\/(anthropic|openai)$/,
        who: 'owner',
        handler: async ({ req, params, body }) => {
          if (!onThisMac(req)) throw new ApiError(403, 'Add keys on the platform’s own Mac, or over https, so a key never crosses a network in clear.');
          const key = typeof body.key === 'string' ? body.key.trim() : '';
          if (!KEY.test(key)) throw new ApiError(400, 'That does not look like an API key.');
          const provider = params[0] as 'anthropic' | 'openai';
          this.setSecret(`ai.${provider}`, key);
          this.log('coach_key_set', { provider });
          const listed = await this.models(provider);
          return { body: { stored: true, accepted: listed.live, ...(listed.note ? { note: listed.note } : {}), models: listed.models, ready: this.ready() } };
        },
      },
      {
        method: 'DELETE',
        path: /^\/api\/coach\/keys\/(anthropic|openai)$/,
        who: 'owner',
        handler: ({ req, params }) => {
          if (!onThisMac(req)) throw new ApiError(403, 'Remove keys on the platform’s own Mac, or over https.');
          this.setSecret(`ai.${params[0]}`, undefined);
          this.log('coach_key_removed', { provider: params[0] });
          return { body: { ready: this.ready() } };
        },
      },
      {
        // A person's own coach key (0.22.1), added by themselves: over https or on the Mac, into the credential
        // store under their own name; never shown again. Removing it also removes one the owner gave them.
        method: 'PUT',
        path: /^\/api\/me\/ai-keys\/(anthropic|openai)$/,
        who: 'member',
        handler: async ({ me, req, params, body }) => {
          if (me!.role === 'owner') throw new ApiError(400, 'The owner’s keys are the coach’s own: My account → Coach.');
          if (!onThisMac(req)) throw new ApiError(403, 'Add keys over https, so a key never crosses a network in clear.');
          const provider = params[0] as 'anthropic' | 'openai';
          const key = typeof body.key === 'string' ? body.key.trim() : '';
          if (!KEY.test(key)) throw new ApiError(400, 'That does not look like an API key.');
          this.setKey(me!, provider, key, 'self');
          return { body: { mine: { keys: me!.aiKeys ?? {}, ownerKey: me!.aiUse ?? {} }, ready: this.ready(me) } };
        },
      },
      {
        method: 'DELETE',
        path: /^\/api\/me\/ai-keys\/(anthropic|openai)$/,
        who: 'member',
        handler: ({ me, params }) => {
          this.setKey(me!, params[0] as 'anthropic' | 'openai', undefined, 'self');
          return { body: { mine: { keys: me!.aiKeys ?? {}, ownerKey: me!.aiUse ?? {} }, ready: this.ready(me) } };
        },
      },
      {
        // The owner, per person: may they use the owner's key; and the owner's own gift of a key (0.22.1).
        method: 'GET',
        path: /^\/api\/members\/ai$/,
        who: 'owner',
        handler: () => ({
          body: {
            // The owner's own row (0.27.0: how much of their other chats, their use), then everyone else's.
            owner: this.store.state.members.filter((m) => m.role === 'owner').map((m) => this.setting(m))[0],
            members: this.store.state.members.filter((m) => m.role !== 'owner').map((m) => this.setting(m)),
            ownerKeys: { anthropic: !!this.secret('ai.anthropic'), openai: !!this.secret('ai.openai') },
          },
        }),
      },
      {
        method: 'PUT',
        path: /^\/api\/members\/([^/]+)\/ai$/,
        who: 'owner',
        handler: ({ params, body }) => {
          // How much of their other chats the coach reads (0.27.0), in tokens: null is no limit, 0 is none. The owner too.
          if ('others' in body) {
            const m = this.store.state.members.find((x) => x.id === params[0]);
            if (!m) throw new ApiError(404, 'no such member');
            if (body.others !== null && !(Number.isInteger(body.others) && (body.others as number) >= 0)) throw new ApiError(400, 'A whole number of tokens, 0 for none, or no limit.');
            if (body.others === null) delete m.aiOthers;
            else m.aiOthers = body.others as number;
            this.store.changed();
            this.log('coach_others_set', { member: m.id, tokens: body.others });
            return { body: this.setting(m) };
          }
          const m = this.member(params[0]!);
          const use = (body.use ?? {}) as Record<string, unknown>;
          m.aiUse = { ...(m.aiUse ?? {}) };
          for (const p of ['anthropic', 'openai'] as const) if (typeof use[p] === 'boolean') m.aiUse[p] = use[p] as boolean;
          this.store.changed();
          this.log('coach_owner_key_use', { member: m.id, use: m.aiUse });
          return { body: this.setting(m) };
        },
      },
      {
        method: 'PUT',
        path: /^\/api\/members\/([^/]+)\/ai-keys\/(anthropic|openai)$/,
        who: 'owner',
        handler: ({ req, params, body }) => {
          if (!onThisMac(req)) throw new ApiError(403, 'Give keys over https, or on the platform’s own Mac.');
          const m = this.member(params[0]!);
          const key = typeof body.key === 'string' ? body.key.trim() : '';
          if (!KEY.test(key)) throw new ApiError(400, 'That does not look like an API key.');
          this.setKey(m, params[1] as 'anthropic' | 'openai', key, 'owner');
          return { body: { id: m.id, use: m.aiUse ?? {}, keys: m.aiKeys ?? {} } };
        },
      },
      {
        method: 'DELETE',
        path: /^\/api\/members\/([^/]+)\/ai-keys\/(anthropic|openai)$/,
        who: 'owner',
        handler: ({ params }) => {
          const m = this.member(params[0]!);
          if (m.aiKeys?.[params[1] as 'anthropic' | 'openai']?.by === 'self') throw new ApiError(400, `That key is ${m.name}'s own; only they can remove it.`);
          this.setKey(m, params[1] as 'anthropic' | 'openai', undefined, 'owner');
          return { body: { id: m.id, use: m.aiUse ?? {}, keys: m.aiKeys ?? {} } };
        },
      },
      {
        // Open (or find) a conversation: about one session, or a new general one.
        method: 'POST',
        path: /^\/api\/coach\/threads$/,
        who: 'member',
        handler: ({ me, body }) => {
          const sessionId = typeof body.sessionId === 'string' && body.sessionId ? body.sessionId : undefined;
          if (sessionId) {
            const s = this.practice.sessionsOf(me!.id).find((x) => x.id === sessionId);
            if (!s) throw new ApiError(404, 'You did not take part in that session.');
            const found = this.st.threads.find((t) => t.memberId === me!.id && t.sessionId === sessionId);
            if (found) return { body: { thread: found } };
            const t: Thread = { id: randomUUID(), memberId: me!.id, title: s.name, sessionId, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), messages: [] };
            this.st.threads.push(t);
            this.store.changed();
            return { status: 201, body: { thread: t } };
          }
          const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim().slice(0, 80) : NEW_CHAT;
          const t: Thread = { id: randomUUID(), memberId: me!.id, title, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), messages: [] };
          this.st.threads.push(t);
          this.store.changed();
          return { status: 201, body: { thread: t } };
        },
      },
      {
        // The person's own name for a chat (0.27.0).
        method: 'PUT',
        path: /^\/api\/coach\/threads\/([^/]+)$/,
        who: 'member',
        handler: ({ me, params, body }) => {
          const t = this.mine(me!, params[0]!);
          const title = typeof body.title === 'string' ? body.title.trim().slice(0, 80) : '';
          if (body.strategy !== undefined && body.title === undefined) {
            if (this.isAbout(t, body.strategy)) this.store.changed();
            return { body: { thread: t } };
          }
          if (!title) throw new ApiError(400, 'Give the chat a name.');
          t.title = title;
          this.store.changed();
          this.lan.push({ type: 'coach-thread', thread: t.id }, (id) => id === me!.id);
          return { body: { thread: t } };
        },
      },
      {
        method: 'GET',
        path: /^\/api\/coach\/threads\/([^/]+)$/,
        who: 'member',
        handler: ({ me, params }) => {
          const thread = this.mine(me!, params[0]!);
          const news = me!.ai.news ? this.practice.newsWindow(me!.id, thread.sessionId) : undefined;
          return { body: { thread, ...(news ? { news } : {}) } };
        },
      },
      {
        // A chat as a file for the developer (0.36.0): its walls, its failures as they came, and what was said. No keys.
        method: 'GET',
        path: /^\/api\/coach\/threads\/([^/]+)\/report$/,
        who: 'member',
        handler: ({ me, params }) => ({ body: { report: this.report(this.mine(me!, params[0]!)) } }),
      },
      {
        method: 'DELETE',
        path: /^\/api\/coach\/threads\/([^/]+)$/,
        who: 'member',
        handler: ({ me, params }) => {
          const t = this.mine(me!, params[0]!);
          this.st.threads.splice(this.st.threads.indexOf(t), 1);
          this.store.changed();
          return { body: { ok: true } };
        },
      },
      {
        // Ask: the person's message, what they allow the coach to read, then the provider's answer.
        method: 'POST',
        path: /^\/api\/coach\/threads\/([^/]+)\/messages$/,
        who: 'member',
        handler: async ({ me, params, body }) => {
          const t = this.mine(me!, params[0]!);
          const text = typeof body.text === 'string' ? body.text.trim() : '';
          if (!text) throw new ApiError(400, 'Write a question first.');
          // The page's answer to a look block (0.36.0); only as an answer to one.
          const auto = body.auto === true && /```(look|sketch)/.test(t.messages.at(-1)?.text ?? '');
          if (body.auto === true && !auto) throw new ApiError(409, 'The coach did not ask to see anything.');
          const ready = this.ready(me);
          if (!ready.ok) throw new ApiError(409, ready.why!);
          const provider = this.config().provider;
          const key = provider === 'ollama' ? '' : (this.keyFor(me, provider).key ?? '');
          const tool = (['tutor', 'agent'] as const).find((x) => x === body.from);
          const screen = tool && me!.ai.own && typeof body.screen === 'string' ? body.screen : '';
          // Headlines the person's own browser fetched for the window it was given (0.20.4), if they allow news.
          const news = me!.ai.news && typeof body.news === 'string' ? body.news.trim() : '';
          const practice = this.practice.coachContext(me!.id, t.sessionId, { own: me!.ai.own, community: me!.ai.community });
          const fixed = (tokens: number | null) => [
            SYSTEM,
            DRAFTING,
            // Only where it can look and draw: elsewhere it is only longer.
            screen.startsWith('Strategy editor') ? WORKING : '',
            '# What you may use',
            `The person is ${me!.name}${me!.role === 'owner' ? ' (the owner of this community)' : ''}. Today is ${new Date().toISOString().slice(0, 10)}.`,
            me!.ai.own ? '' : 'They have switched off access to their own record: answer in general terms only.',
            me!.ai.trendstat ? trendstatFindings() : '',
            me!.ai.own && me!.ai.chats !== false ? this.others(me!, t, tokens) : '',
          ].filter(Boolean).join('\n\n');
          const now = [
            practice,
            news ? `## Headlines for the day they are practising, up to where they are (Alpaca News)\nWhat was being reported then; it says nothing about what came next. Never use it to predict.\n${news}` : '',
            screen ? `## What is on their ${TOOL_NAME[tool!]} screen now (their own practice on a replayed day)\n${screen}` : '',
          ]
            .filter(Boolean)
            .join('\n\n');
          const user: CoachMessage = { role: 'user', text, ts: new Date().toISOString(), from: tool ?? 'community', by: me!.id, ...(auto ? { auto: true as const, ...(Array.isArray(body.seen) ? { seen: body.seen.map((x) => String(x).slice(0, 200)).slice(0, 40) } : {}) } : {}), ...(screen ? { at: screen.split('\n')[0]!.slice(0, 300) } : {}) };
          // What was looked at for earlier questions is cut short: the answers it led to say what mattered.
          const lastAsked = t.messages.findLastIndex((m) => m.role === 'user' && !m.auto);
          const history = t.messages.map((m, i) => ({ role: m.role, content: m.auto && (i < lastAsked || !auto) && m.text.length > 1500 ? `${this.said(m).slice(0, 1500)}\n(cut short: ask again to see it all)` : this.said(m) }));
          // The answer as it is written (0.20.3): to this person's own screens only, at most ~7 times a second.
          let lastPush = 0;
          let pending: NodeJS.Timeout | undefined;
          let latest = '';
          const pushNow = () => {
            pending = undefined;
            lastPush = Date.now();
            this.lan.push({ type: 'coach-delta', thread: t.id, text: latest }, (id) => id === me!.id);
          };
          const onText = (soFar: string) => {
            latest = soFar;
            if (pending) return;
            const wait = 150 - (Date.now() - lastPush);
            if (wait <= 0) pushNow();
            else pending = setTimeout(pushNow, wait);
          };
          // Longer than the model can read: half as much of the other chats, until it fits; this chat always goes whole.
          let answer: string;
          let budget = me!.aiOthers ?? null;
          try {
            for (;;) {
              try {
                const asked = [...history, { role: 'user' as const, content: this.said(user) }];
                const a = await this.complete({ fixed: fixed(budget), now }, asked, onText, key);
                this.count(me!.id, a.use, !auto);
                answer = a.text;
                // A drafted strategy is checked before it is shown; what is wrong goes back, twice at most.
                const drafts: string[] = [];
                for (let tries = 0; ; tries++) {
                  const c = checkDraft(answer);
                  if (!('error' in c)) {
                    answer = c.text;
                    break;
                  }
                  this.log('coach_draft_wrong', { thread: t.id, error: c.error });
                  drafts.push(`--- try ${tries + 1}, wrong because: ${c.error}\n${answer}`);
                  if (tries === 2) {
                    this.keepTrouble(t, text, `The coach's rules did not check out three times: ${c.error}`, drafts.join('\n\n'));
                    answer = `${answer.replace(BLOCK, '').replace(PLAY, '').replace(JSONS, '').trim()}\n\n(What I wrote for this does not check out: ${c.error}. Ask me to try again, build it in the editor, or download the report for the developer.)`;
                    break;
                  }
                  const again = await this.complete({ fixed: fixed(budget), now }, [...asked, { role: 'assistant', content: answer }, { role: 'user', content: `[From the platform, not the person] A block in your answer does not check out: ${c.error}. Send your whole answer again with the block put right, and do not mention this.` }], onText, key);
                  this.count(me!.id, again.use, false);
                  answer = again.text;
                }
                break;
              } catch (e) {
                const sent = e instanceof TooLong && budget !== 0 && me!.ai.own && me!.ai.chats !== false ? this.others(me!, t, budget).length / CHARS_PER_TOKEN : 0;
                if (!sent) throw e;
                budget = sent > 2000 ? Math.floor(sent / 2) : 0;
              }
            }
          } catch (e) {
            // Kept, so that it can be downloaded: what was asked, what came back, and what had been written so far.
            this.keepTrouble(t, text, (e as Error).message, [e instanceof ApiError ? '' : ((e as Error).stack ?? ''), latest ? `Written before it stopped:\n${latest}` : ''].filter(Boolean).join('\n\n'));
            throw e;
          } finally {
            if (pending) clearTimeout(pending);
          }
          const reply: CoachMessage = { role: 'assistant', text: answer, ts: new Date().toISOString() };
          t.messages.push(user, reply);
          t.updatedAt = reply.ts;
          if (tool) t.tools = true;
          this.isAbout(t, body.strategy);
          if (!auto && (t.title === NEW_CHAT || t.title === 'A question')) t.title = text.split('\n')[0]!.slice(0, 60);
          if (!this.st.asked.includes(me!.id)) {
            this.st.asked.push(me!.id);
            this.lan.milestonesMoved();
          }
          this.store.changed();
          // The same conversation open on another of their screens (0.26.0) shows it too.
          this.lan.push({ type: 'coach-thread', thread: t.id }, (id) => id === me!.id);
          this.log('coach_answered', { member: me!.id, thread: t.id, ...(auto ? { auto } : {}), chars: answer.length, provider: this.config().provider });
          return { body: { thread: t, reply } };
        },
      },
    ];
  }
}
