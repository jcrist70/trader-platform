/**
 * Coach (0.19.0): chats with the AI coach. On the left, your chats, as many as you want (0.27.0), each with its own
 * history, and one for each practice session you took part in. On the right, the chat, with the box to write in
 * always in view. The coach reads only what you allow in Settings, and gives no buy or sell calls or
 * predictions.
 *
 * Also shown inside the Tutor's and Trade Agent's Coach tabs (/embed/coach?tool=): there it can add what is on that
 * screen (asked of its page with postMessage, from the platform's own address only) to your message. The
 * chats are the same ones everywhere: a tab opens on the latest one asked from a tool, and *New chat* starts another.
 * In the strategy editor (?place=editor, 0.31.0) it is a strip: it goes on with the latest chat about the strategy that
 * is open (0.38.0), or the one a draft came from, else a new one; what an answer writes goes straight into the editor.
 */
import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, del, get, post, put, when } from './api';
import type { Ctx } from './App';
import type { StrategySpec } from '@tp/contracts';
import { describeSpec } from '../../agent/packages/strategies/src/describe';
import { cell } from './Strategies';

type Tool = 'tutor' | 'agent';
const TOOL_NAME: Record<Tool, string> = { tutor: 'Tutor', agent: 'Trade Agent' };

interface Msg {
  role: 'user' | 'assistant';
  text: string;
  ts: string;
  from?: 'community' | Tool;
  /** What this page found when the coach asked to look (0.36.0). */
  auto?: boolean;
  seen?: string[];
}
interface Thread {
  id: string;
  title: string;
  sessionId?: string | null;
  tools?: boolean;
  createdAt: string;
  updatedAt: string;
  messages: Msg[];
}
interface ThreadSummary {
  id: string;
  title: string;
  sessionId: string | null;
  updatedAt: string;
  count: number;
  last: string;
  tools: boolean;
  at: string | null;
  strategies: string[];
  named: string[];
}
interface SessionRef {
  id: string;
  name: string;
  kind: string;
  label: string;
  state: string;
  myState: string;
  createdAt: string;
}
interface Overview {
  config: { provider: 'anthropic' | 'openai' | 'ollama'; model: string; effort?: string };
  ready: { ok: boolean; why?: string };
  access: { own: boolean; community: boolean; trendstat: boolean; news: boolean };
  threads: ThreadSummary[];
  sessions: SessionRef[];
}

const SESSION_ASKS = ['How did I do in this session?', 'Which trade was my best decision, and which my worst?', 'Did I wait long enough after losses?', 'What should I practise next?'];
const PLAYING_ASKS = ['How am I doing so far?', 'What do you see on my chart right now?', 'Was my last entry well timed?', 'Am I keeping my rules?'];
const GENERAL_ASKS = ['What patterns do you see across my sessions?', 'Help me write a plan for my next session', 'How can VWAP and EMA 9 work together?'];
const TUTOR_ASKS = ['What do you see on my chart right now?', 'How am I doing on this replay so far?', 'Was my last entry well timed?'];
const AGENT_ASKS = ['Explain this strategy in plain words', 'Why did the agent take its last trade?', 'What do its losing trades have in common?', 'Help me build a strategy'];
const EDITOR_ASKS = ['Review this: what would you change first?', 'Look through my stored days: when does it work, and when not?', 'Loosen it to what I mean, not what I drew', 'What do the losing trades have in common?', 'Explain this strategy'];
const TRADE_ASKS = ['What was there when I got in, and what of it would make a rule?', 'Find more like this on my stored days: what followed?', 'Was my exit part of the idea, or just when I got out?', 'Loosen it to what I meant'];
const SESSION_MADE_ASKS = ['What did my winners have in common?', 'Which of these was a different idea?', 'What would make it a strategy I can trust?', 'Find more like these on my stored days: what followed?'];
/** How often the coach may look again by itself before it is asked to go on. */
const ROUNDS = 12;
const PROVIDER: Record<string, string> = { anthropic: 'Claude', openai: 'OpenAI', ollama: 'Ollama' };

/** Where a drafted strategy goes: the page that frames this one. */
const toEditor = (d: StrategySpec & { for?: string }, chat: string | undefined, asked = false) => {
  const { for: forId, ...spec } = d;
  window.parent.postMessage({ type: 'tp-coach-strategy', spec, asked, ...(forId ? { for: forId } : {}), ...(chat ? { chat } : {}) }, new URLSearchParams(location.search).get('parent') || location.origin);
};
/** The editor looks and draws for the coach (0.36.0), and says what came of it. */
let asks = 0;
function work(w: { looks?: unknown; sketch?: unknown }): Promise<{ text: string; seen: string[]; reply: boolean }> {
  const parentOrigin = new URLSearchParams(location.search).get('parent') || location.origin;
  const n = ++asks;
  return new Promise((resolve) => {
    const done = (r: { text: string; seen: string[]; reply: boolean }) => {
      removeEventListener('message', on);
      clearTimeout(late);
      resolve(r);
    };
    const on = (e: MessageEvent) => {
      if (e.origin === parentOrigin && e.data?.type === 'tp-coach-worked' && e.data.n === n) done({ text: String(e.data.text ?? ''), seen: Array.isArray(e.data.seen) ? e.data.seen.map(String) : [], reply: e.data.reply === true });
    };
    const late = setTimeout(() => done({ text: 'The page did not answer within three minutes.', seen: ['no answer'], reply: true }), 180_000);
    addEventListener('message', on);
    window.parent.postMessage({ type: 'tp-coach-work', n, ...w }, parentOrigin);
  });
}
const blockIn = (text: string, kind: 'look' | 'sketch'): unknown => {
  const m = new RegExp(`\`\`\`${kind}\\s*\\n([\\s\\S]*?)\`\`\``).exec(text)?.[1];
  try {
    return m ? (JSON.parse(m) as unknown) : undefined;
  } catch {
    return undefined;
  }
};
/** The chat as a file for the developer, with what was on the screen; made here from what there is if the server cannot. */
async function downloadReport(thread: Thread | null, err: string): Promise<void> {
  const base = thread
    ? await get<{ report: string }>(`/api/coach/threads/${thread.id}/report`).then(
        (r) => r.report,
        (e: Error) => `# Coach report: ${thread.title}\n(The server did not write it: ${e.message})\n\n${thread.messages.map((m) => `### ${m.role} ${m.ts}\n${m.text}`).join('\n\n')}`,
      )
    : '# Coach report\nNo chat had begun.';
  const { screen } = await toolScreen();
  const body = [base, err ? `## The error on the screen\n${err}` : '', screen ? `## What was on the screen\n\`\`\`\`text\n${screen}\n\`\`\`\`` : '', `## The browser\n${navigator.userAgent}, window ${innerWidth}×${innerHeight}, ${location.pathname}`].filter(Boolean).join('\n\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([body], { type: 'text/markdown' }));
  a.download = `coach-report-${new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-')}.md`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
/** The chats about the strategy that is open in the editor, the latest first; by its name for those from before 0.38.0. */
const aboutIt = (threads: ThreadSummary[], id: string | undefined, name: string): ThreadSummary[] => {
  if (!id) return [];
  const had = threads.filter((t) => t.count && t.strategies.includes(id));
  return had.length ? had : threads.filter((t) => t.count && !t.strategies.length && t.named.includes(name));
};
const inEditor = () => new URLSearchParams(location.search).get('place') === 'editor';

/** A strategy the coach drafted (0.28.0): its rules in plain words, to open in Trade Agent's editor or to save. */
function Draft({ json, tool, say, chat }: { json: string; tool: Tool | undefined; say: (m: string) => void; chat: string | undefined }) {
  const [saved, setSaved] = useState('');
  let d: (StrategySpec & { for?: string }) | undefined;
  try {
    d = JSON.parse(json) as StrategySpec & { for?: string };
  } catch {
    return null;
  }
  const { for: forId, ...spec } = d;
  if (inEditor())
    return (
      <button className="link small draft-again" title={describeSpec(spec).join('\n')} onClick={() => toEditor(d, chat)}>
        Put these rules in the editor again
      </button>
    );
  return (
    <div className="draft">
      <div className="row">
        <b className="grow">{spec.name}</b>
        <span className="muted tiny">draft · untested</span>
      </div>
      <ul>
        {describeSpec(spec).map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
      {tool ? (
        <button className="btn small" onClick={() => toEditor(d, chat)}>
          Open in the editor
        </button>
      ) : (
        <button
          className="btn small"
          disabled={!!saved}
          onClick={() =>
            void cell<{ id: string; version: number }>('POST', '/v1/strategies', { spec, ...(forId ? { id: forId } : {}) }).then(
              (s) => {
                setSaved(`Saved as version ${s.version}: it is in Trade Agent, under My strategies`);
                say('Saved to your strategies');
              },
              (e: Error) => say(e.message),
            )
          }
        >
          {saved || 'Save to my strategies'}
        </button>
      )}
    </div>
  );
}
/** An answer, with a drafted strategy as a card in its place (while it is being written: a line saying so). */
function Answer({ text: whole, tool, say, chat, onReport }: { text: string; tool: Tool | undefined; say: (m: string) => void; chat?: string | undefined; onReport?: () => void }) {
  // What it asked to see, drew or missed is said in a line, not shown as data (0.36.0).
  const extra: React.ReactNode[] = [];
  const text = whole
    .replace(/```(look|sketch|wall)\s*\n([\s\S]*?)(```|$)/g, (_m, kind: string, json: string, closed: string) => {
      const key = extra.length;
      if (!closed) extra.push(<p key={key} className="muted small">{kind === 'look' ? 'Choosing what to look at…' : kind === 'sketch' ? 'Drawing…' : 'Writing down what is missing…'}</p>);
      else if (kind === 'sketch') extra.push(<p key={key} className="muted small">✎ A change to the drawing</p>);
      else if (kind === 'wall') extra.push(<Wall key={key} json={json} {...(onReport ? { onReport } : {})} />);
      return '';
    })
    .trim();
  if (extra.length)
    return (
      <>
        {text && <Answer text={text} tool={tool} say={say} chat={chat} />}
        {extra}
      </>
    );
  const [before, rest] = text.split(/```strategy\s*\n?/, 2) as [string, string | undefined];
  if (rest === undefined) return <Rich text={text} />;
  const end = rest.indexOf('```');
  const after = end < 0 ? '' : text.slice(text.indexOf('```', before.length + 3) + 3).trim();
  return (
    <>
      {before.trim() && <Rich text={before.trim()} />}
      {end < 0 ? <p className="muted">Writing the rules…</p> : <Draft json={rest.slice(0, end)} tool={tool} say={say} chat={chat} />}
      {after && <Rich text={after} />}
    </>
  );
}

/** Where the coach could not go on (0.36.0): what is missing, and a file for the developer. */
function Wall({ json, onReport }: { json: string; onReport?: () => void }) {
  let w: Record<string, string>;
  try {
    w = JSON.parse(json) as Record<string, string>;
  } catch {
    return null;
  }
  return (
    <div className="draft wall">
      <b>This needs work on the platform</b>
      <ul>
        {([['wanted', 'Wanted'], ['missing', 'Missing'], ['tried', 'Tried'], ['nearest', 'Works today'], ['build', 'To build']] as const).map(([k, label]) => w[k] && (
          <li key={k}>
            <b>{label}:</b> {String(w[k])}
          </li>
        ))}
      </ul>
      {onReport && (
        <button className="btn small" onClick={onReport}>
          Download for the developer
        </button>
      )}
    </div>
  );
}

/** Light formatting of an answer: paragraphs, bullet lines and **bold**; everything else is plain text. */
function Rich({ text }: { text: string }) {
  const blocks = text.split(/\n{2,}/);
  const inline = (s: string) => s.split(/(\*\*[^*]+\*\*)/g).map((p, i) => (p.startsWith('**') && p.endsWith('**') ? <b key={i}>{p.slice(2, -2)}</b> : <span key={i}>{p}</span>));
  return (
    <>
      {blocks.map((b, i) => {
        const lines = b.split('\n');
        if (lines.every((l) => /^\s*([-*•]|\d+\.)\s+/.test(l)))
          return (
            <ul key={i}>
              {lines.map((l, j) => (
                <li key={j}>{inline(l.replace(/^\s*([-*•]|\d+\.)\s+/, ''))}</li>
              ))}
            </ul>
          );
        return (
          <p key={i}>
            {lines.map((l, j) => (
              <span key={j}>
                {j ? <br /> : null}
                {inline(l.replace(/^#+\s*/, ''))}
              </span>
            ))}
          </p>
        );
      })}
    </>
  );
}

type NewsWindow = { symbol: string; start: string; end: string };

/** What is on the tool's screen, asked of the page that frames this one (same address behind the gateway). */
function toolScreen(): Promise<{ screen: string; news?: NewsWindow }> {
  const parentOrigin = new URLSearchParams(location.search).get('parent') ?? '';
  if (window.parent === window || !(parentOrigin === location.origin || /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(parentOrigin))) return Promise.resolve({ screen: '' });
  return new Promise((resolve) => {
    const done = (s: { screen: string; news?: NewsWindow }) => {
      removeEventListener('message', on);
      resolve(s);
    };
    const on = (e: MessageEvent) => {
      if (e.origin === parentOrigin && e.data && e.data.type === 'tp-coach-screen' && typeof e.data.screen === 'string') done({ screen: e.data.screen, ...(e.data.news && typeof e.data.news.symbol === 'string' ? { news: e.data.news as NewsWindow } : {}) });
    };
    addEventListener('message', on);
    window.parent.postMessage({ type: 'tp-coach-need-screen' }, parentOrigin);
    setTimeout(() => done({ screen: '' }), 800);
  });
}

/**
 * Headlines for the window the coach was given (0.20.4), from the person's own cell (their own key or the owner's
 * shared data) through the gateway. Nothing if news is off, unavailable, or empty.
 */
async function headlines(w: NewsWindow | undefined): Promise<string> {
  if (!w) return '';
  try {
    const r = await fetch(`/v1/market/news?${new URLSearchParams({ symbol: w.symbol, start: w.start, end: w.end })}`, { headers: { authorization: 'Bearer gateway' } });
    if (!r.ok) return '';
    const j = (await r.json()) as { news: { at: string; headline: string; source: string }[] };
    const et = (iso: string) => new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
    return j.news.map((n) => `- ${et(n.at)} ET · ${n.headline}${n.source ? ` (${n.source})` : ''}`).join('\n');
  } catch {
    return '';
  }
}

/**
 * embed: inside the Tutor's or Trade Agent's tab. dock (0.19.1): beside a practice session, on that session's conversation, so you
 * can talk while you play or look over the day without leaving it.
 */
export function Coach({ ctx, embed = false, dock = false, sessionId, onClose }: { ctx: Ctx; embed?: boolean; dock?: boolean; sessionId?: string; onClose?: () => void }) {
  const [ov, setOv] = useState<Overview | null>(null);
  const [thread, setThread] = useState<Thread | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  /** The answer as the coach writes it (0.20.3), until the whole one arrives. */
  const [partial, setPartial] = useState('');
  const [err, setErr] = useState('');
  const [list, setList] = useState(!embed && !dock);
  const [setup, setSetup] = useState(false);
  /** A new chat, not kept until its first question. */
  const [fresh, setFresh] = useState(false);
  const [find, setFind] = useState('');
  const [naming, setNaming] = useState<string | null>(null);
  /** Looking by itself for an answer: which round; what is being looked at. */
  const [looking, setLooking] = useState('');
  const [more, setMore] = useState(false);
  const halt = useRef(false);
  const tool: Tool | undefined = embed ? (new URLSearchParams(location.search).get('tool') === 'agent' ? 'agent' : 'tutor') : undefined;
  const editor = embed && inEditor();
  /** The saved strategy in the editor; not yet, until it is saved. */
  const [strategy, setStrategy] = useState(() => (editor && new URLSearchParams(location.search).get('strategy')) || undefined);
  const about = useRef(strategy);
  about.current = strategy;
  const target = sessionId ?? (dock ? undefined : ctx.arg);
  const end = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const load = useCallback(() => void get<Overview>('/api/coach').then(setOv, (e: Error) => setErr(e.message)), []);
  useEffect(load, [load]);

  const open = useCallback(
    async (id: string) => {
      const r = await get<{ thread: Thread }>(`/api/coach/threads/${id}`);
      setThread(r.thread);
      setFresh(false);
      setNaming(null);
      if (embed) setList(false);
    },
    [embed],
  );
  const openSession = useCallback(
    async (sessionId: string) => {
      try {
        const r = await post<{ thread: Thread }>('/api/coach/threads', { sessionId });
        setThread(r.thread);
        load();
        if (embed) setList(false);
      } catch (e) {
        ctx.say((e as Error).message);
      }
    },
    [ctx, load, embed],
  );
  const newChat = () => {
    setThread(null);
    setFresh(true);
    setNaming(null);
    setErr('');
    if (embed) setList(false);
    setTimeout(() => box.current?.focus(), 50);
  };
  // "Ask the coach about it" from a session, or the Tutor's tab: open that session's conversation.
  useEffect(() => {
    if (target) void openSession(target);
  }, [target, openSession]);
  // Otherwise the most recent chat (inside a tool, the latest one asked from a tool; none yet: a new one).
  useEffect(() => {
    if (!ov || thread || fresh || target || dock) return;
    if (editor) {
      const chat = new URLSearchParams(location.search).get('chat');
      const last = chat && ov.threads.some((x) => x.id === chat) ? chat : aboutIt(ov.threads, strategy, new URLSearchParams(location.search).get('name') ?? '')[0]?.id;
      if (last) void open(last).catch(() => setFresh(true));
      else setFresh(true);
    } else if (embed) {
      const t = ov.threads.find((x) => x.tools);
      if (t) void open(t.id);
      else setFresh(true);
    } else if (ov.threads[0]) void open(ov.threads[0].id);
  }, [ov, thread, fresh, target, dock, embed, editor, open, strategy]);
  // Saved while it is talked about: the chat is about that one from now on.
  const current = useRef<Thread | null>(null);
  current.current = thread;
  useEffect(() => {
    if (!editor) return;
    const parentOrigin = new URLSearchParams(location.search).get('parent') || location.origin;
    const on = (e: MessageEvent) => {
      if (e.origin !== parentOrigin || e.source !== window.parent || e.data?.type !== 'tp-coach-about' || typeof e.data.strategy !== 'string') return;
      setStrategy(e.data.strategy);
      const t = current.current;
      if (t?.messages.length) void put(`/api/coach/threads/${t.id}`, { strategy: e.data.strategy }).then(load, () => undefined);
    };
    addEventListener('message', on);
    return () => removeEventListener('message', on);
  }, [editor, load]);
  const said = !!thread?.messages.length;
  useEffect(() => {
    if (editor) window.parent.postMessage({ type: 'tp-coach-talk', said }, new URLSearchParams(location.search).get('parent') || location.origin);
  }, [editor, said]);
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [thread?.messages.length, busy, partial]);
  // The answer as it is written, for the conversation on screen.
  const threadId = thread?.id;
  useEffect(
    () =>
      ctx.on((e) => {
        if (e.type === 'coach-delta' && e.thread === threadId && typeof e.text === 'string') setPartial(e.text);
      }),
    [ctx, threadId],
  );

  // Asked from another of this person's screens (0.26.0): the same conversation, up to date here too.
  useEffect(
    () =>
      ctx.on((e) => {
        if (e.type !== 'coach-thread') return;
        load();
        if (e.thread === threadId && !busy) void get<{ thread: Thread }>(`/api/coach/threads/${threadId}`).then((r) => setThread((t) => (t?.id === r.thread.id ? r.thread : t)), () => undefined);
      }),
    [ctx, threadId, busy, load],
  );

  /** An answer put to work: the rules into the editor, the drawing on the chart, and what it wants to see. */
  const act = async (id: string, said: string): Promise<{ text: string; seen: string[]; reply: boolean } | undefined> => {
    const rules = /```strategy\s*\n([\s\S]*?)```/.exec(said)?.[1];
    if (rules) toEditor(JSON.parse(rules) as StrategySpec & { for?: string }, id, true);
    const [looks, sketch] = [blockIn(said, 'look'), blockIn(said, 'sketch')];
    if (looks === undefined && sketch === undefined) return undefined;
    setLooking(looks === undefined ? 'Drawing on your chart…' : `Looking at ${(Array.isArray(looks) ? (looks as Record<string, unknown>[]) : []).map((l) => [l.see, l.day, l.mark].filter(Boolean).join(' ')).join(', ')}…`);
    return work({ ...(looks !== undefined ? { looks } : {}), ...(sketch !== undefined ? { sketch } : {}) });
  };
  /** Go on until it has what it needs, it is stopped, or it has looked often enough to ask first. */
  const goOn = async (start: Thread) => {
    let t = start;
    halt.current = false;
    setMore(false);
    for (let n = 0; ; n++) {
      const got = await act(t.id, t.messages.at(-1)?.text ?? '');
      if (!got?.reply) return;
      if (halt.current || n >= ROUNDS) return setMore(true);
      setPartial('');
      const { screen } = await toolScreen();
      t = (await post<{ thread: Thread }>(`/api/coach/threads/${t.id}/messages`, { text: got.text, auto: true, seen: got.seen, from: 'agent', screen, ...(about.current ? { strategy: about.current } : {}) })).thread;
      setThread(t);
    }
  };
  const resume = async () => {
    if (!thread || busy) return;
    setBusy(true);
    setErr('');
    try {
      await goOn(thread);
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'The coach could not go on.');
      setMore(true);
    } finally {
      setBusy(false);
      setPartial('');
      setLooking('');
      load();
    }
  };
  const send = async (q?: string) => {
    const msg = (q ?? text).trim();
    if (!msg || busy) return;
    setMore(false);
    let t = thread;
    if (!t) {
      const r = await post<{ thread: Thread }>('/api/coach/threads', {});
      t = r.thread;
      setFresh(false);
    }
    setBusy(true);
    setPartial('');
    setErr('');
    setText('');
    // Shown at once; the coach's answer follows.
    setThread({ ...t, messages: [...t.messages, { role: 'user', text: msg, ts: new Date().toISOString(), ...(tool ? { from: tool } : {}) }] });
    try {
      const tut = tool ? await toolScreen() : { screen: '' };
      // The news window: the tool's replay, or the session's day up to where this person is (asked fresh now).
      const win = ctx.ai.news ? (embed ? tut.news : (await get<{ news?: NewsWindow }>(`/api/coach/threads/${t.id}`).catch(() => ({}) as { news?: NewsWindow })).news) : undefined;
      const news = await headlines(win);
      const r = await post<{ thread: Thread }>(`/api/coach/threads/${t.id}/messages`, { text: msg, ...(tool ? { from: tool, screen: tut.screen } : {}), ...(news ? { news } : {}), ...(about.current ? { strategy: about.current } : {}) });
      setThread(r.thread);
      load();
      if (editor) {
        // From here on the question is answered as far as it goes: a failure keeps what there is, and can go on from it.
        try {
          await goOn(r.thread);
        } catch (e) {
          setErr(e instanceof ApiError ? e.message : 'The coach could not go on.');
          setMore(true);
        }
        load();
      }
    } catch (e) {
      setThread(t);
      setText(msg);
      setErr(e instanceof ApiError ? e.message : 'The coach could not answer.');
    } finally {
      setBusy(false);
      setPartial('');
      setLooking('');
    }
  };
  const report = () => void downloadReport(thread, err);
  const remove = async () => {
    if (!thread || !confirm(`Delete the chat "${thread.title}"? It cannot be undone.`)) return;
    await del(`/api/coach/threads/${thread.id}`);
    newChat();
    load();
  };
  const rename = async () => {
    const title = naming?.trim();
    setNaming(null);
    if (!thread || !title || title === thread.title) return;
    const r = await put<{ thread: Thread }>(`/api/coach/threads/${thread.id}`, { title });
    setThread(r.thread);
    load();
  };

  if (!ov) return <div className="center muted">{err || 'Loading…'}</div>;
  const session = thread?.sessionId ? ov.sessions.find((s) => s.id === thread.sessionId) : undefined;
  const its = editor ? aboutIt(ov.threads, strategy, new URLSearchParams(location.search).get('name') ?? '') : [];
  const withSession = new Set(ov.threads.map((t) => t.sessionId).filter(Boolean));
  const playing = session && session.myState !== 'done' && session.state !== 'done' && session.state !== 'closed';
  const asks = editor ? ({ trade: TRADE_ASKS, session: SESSION_MADE_ASKS }[new URLSearchParams(location.search).get('asks') ?? ''] ?? EDITOR_ASKS) : tool && !thread?.sessionId ? (tool === 'agent' ? AGENT_ASKS : TUTOR_ASKS) : thread?.sessionId ? (playing ? PLAYING_ASKS : SESSION_ASKS) : GENERAL_ASKS;

  return (
    <div className={`coach ${editor ? 'embed in-editor' : embed ? 'embed' : dock ? 'dock' : 'page wide'}`}>
      {!embed && !dock && <h1>Coach</h1>}
      {!ov.ready.ok && !setup && (
        <div className="card warn-card">
          <b>The coach is not set up yet.</b>{' '}
          {ctx.me.role === 'owner' ? (
            <button className="link" onClick={() => setSetup(true)}>
              Add a key and choose the AI →
            </button>
          ) : (
            'Ask the owner to connect an AI.'
          )}
        </div>
      )}
      {setup && ctx.me.role === 'owner' && (
        <div className="coach-setup-inline">
          <CoachSetup ctx={ctx} onChange={load} onClose={() => setSetup(false)} />
        </div>
      )}
      <div className="coach-grid">
        {list && (
          <aside className="coach-list">
            <button className="btn gold wide" onClick={newChat}>
              + New chat
            </button>
            {embed && (
              <button className="link small" onClick={() => setList(false)}>
                ‹ Back to the chat
              </button>
            )}
            {ov.threads.length > 7 && <input className="coach-find" type="search" placeholder="Find a chat" value={find} onChange={(e) => setFind(e.target.value)} />}
            {ov.threads.length > 0 && <div className="eyebrow mt">Chats</div>}
            {ov.threads.filter((t) => `${t.title} ${t.at ?? ''} ${t.last}`.toLowerCase().includes(find.trim().toLowerCase())).map((t) => (
              <button key={t.id} className={`coach-item ${thread?.id === t.id ? 'on' : ''}`} onClick={() => void open(t.id)}>
                <b className="clip">{t.title}</b>
                <span className="muted small clip">{t.last || 'No messages yet'}</span>
                <span className="muted tiny clip">{when(t.updatedAt)}{t.at ? ` · ${t.at.replace(/ \(a recorded day replayed\)/, '').replace(/, replay.*/, '')}` : ''}</span>
              </button>
            ))}
            {ov.sessions.some((s) => !withSession.has(s.id)) && <div className="eyebrow mt">Talk about a session</div>}
            {ov.sessions
              .filter((s) => !withSession.has(s.id))
              .map((s) => (
                <button key={s.id} className="coach-item" onClick={() => void openSession(s.id)}>
                  <b className="clip">{s.name}</b>
                  <span className="muted small clip">
                    {s.kind} · {s.myState === 'done' ? 'you finished' : s.myState === 'playing' ? 'in progress' : 'not started'} · {s.label}
                  </span>
                </button>
              ))}
          </aside>
        )}
        <section className="coach-chat card" hidden={embed && list}>
          <header className="coach-head">
            {embed && !dock && (
              <button className="link small" onClick={() => setList(true)}>
                ☰ Chats
              </button>
            )}
            <div className="grow">
              {naming !== null ? (
                <input
                  className="coach-name"
                  autoFocus
                  value={naming}
                  maxLength={80}
                  aria-label="The chat's name"
                  onChange={(e) => setNaming(e.target.value)}
                  onBlur={() => void rename()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void rename();
                    if (e.key === 'Escape') setNaming(null);
                  }}
                />
              ) : (
                <b className="clip" title={thread?.title}>{dock ? `Coach · ${thread?.title ?? ''}` : (thread?.title ?? 'New chat')}</b>
              )}
              <div className="muted tiny">
                {ctx.me.role === 'owner' ? (
                  <button className="link tiny" onClick={() => setSetup((x) => !x)} title="Change the AI, the model or the keys">
                    ⚙ {PROVIDER[ov.config.provider]} · {ov.config.model}
                    {ov.config.effort && ov.config.effort !== 'default' ? ` · ${ov.config.effort} effort` : ''}
                  </button>
                ) : (
                  <>
                    {PROVIDER[ov.config.provider]} · {ov.config.model}
                  </>
                )}
                <span className="coach-reads">
                {' · reads '}
                {[ov.access.own && 'your record', ov.access.community && 'shared results'].filter(Boolean).join(' and ') || 'nothing of yours (Settings)'}
                {tool ? ` and your ${TOOL_NAME[tool]} screen` : ''}
                </span>
              </div>
            </div>
            {session && !embed && !dock && (
              <button className="btn small" onClick={() => ctx.go('practice', session.id)}>
                Open the session
              </button>
            )}
            {thread && thread.messages.length > 0 && !dock && (
              <span className="coach-acts">
                <button className="link tiny" onClick={() => setNaming(thread.title)}>
                  Rename
                </button>
                <button className="link tiny" onClick={() => void remove()}>
                  Delete
                </button>
              </span>
            )}
            {embed && !dock && (
              <button className="btn small" onClick={newChat} title="Start a new chat, with its own history">
                + New
              </button>
            )}
            {dock && onClose && (
              <button className="btn ghost small" onClick={onClose} aria-label="Close the coach">
                ✕
              </button>
            )}
          </header>
          <div className="coach-msgs">
            {!thread || thread.messages.length === 0 ? (
              <div className="coach-empty">
                {!editor && <p className="muted">{thread?.sessionId ? (playing ? 'Ask while you play: the coach sees your trades and the candles up to where your clock stands, nothing beyond.' : `Ask about "${thread.title}": your trades, your timing, the rules.`) : tool ? `Ask about what is on your ${TOOL_NAME[tool]} screen: the coach sees it when you send. Each chat keeps its own history, and you can go on with it from the Tutor, Trade Agent or the community.` : 'Ask anything about your practice, your habits or an idea. It never gives buy or sell calls or predictions.'}</p>}
                {editor && !ov.access.own && <p className="muted small">The coach may not read your screens (Settings), so it cannot see these rules: describe the whole strategy.</p>}
                <div className="row wrap">
                  {asks.map((a) => (
                    <button key={a} className="chip" disabled={!ov.ready.ok || busy} onClick={() => void send(a)}>
                      {a}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              thread.messages.map((m, i) => m.auto ? (
                <details key={i} className="coach-looked">
                  <summary>Looked at {m.seen?.join(', ') || 'your screen'}</summary>
                  <pre>{m.text}</pre>
                </details>
              ) : (
                <div key={i} className={`bubble ${m.role}`}>
                  {m.role === 'assistant' ? <Answer text={m.text} tool={tool} say={ctx.say} chat={thread.id} onReport={report} /> : <p>{m.text}</p>}
                  <span className="muted tiny">
                    {m.role === 'assistant' ? 'Coach' : 'You'}
                    {m.from === 'tutor' || m.from === 'agent' ? ` · from ${m.from === 'tutor' ? 'the Tutor' : 'Trade Agent'}` : ''} · {when(m.ts)}
                  </span>
                </div>
              ))
            )}
            {busy && partial && (
              <div className="bubble assistant writing" aria-live="polite">
                <Answer text={partial} tool={tool} say={ctx.say} />
                <span className="muted tiny">Coach · writing…</span>
              </div>
            )}
            {busy && !partial && (
              <div className="bubble assistant thinking" aria-live="polite">
                <span className="dots">
                  <i />
                  <i />
                  <i />
                </span>{' '}
                {looking || 'The coach is thinking…'}
              </div>
            )}
            <div ref={end} />
          </div>
          {more && !busy && (
            <div className="row coach-more">
              <span className="muted small">The coach wanted to look further.</span>
              <button className="btn small" onClick={() => void resume()}>
                Go on
              </button>
            </div>
          )}
          {err && (
            <div className="error small">
              {err}{' '}
              <button className="link small" onClick={report}>
                Download a report for the developer
              </button>
            </div>
          )}
          <div className="coach-compose">
            <textarea
              ref={box}
              rows={editor ? 1 : 2}
              value={text}
              placeholder={ov.ready.ok ? editor ? 'Describe what you want, or what to change, and the coach writes it below (Enter sends)' : 'Ask the coach… (Enter sends, Shift+Enter for a new line)' : 'The coach is not set up yet'}
              disabled={!ov.ready.ok}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void send();
                }
              }}
            />
            {busy && looking ? (
              <button className="btn" title="Stop after what it is doing now" onClick={() => (halt.current = true)}>
                Stop
              </button>
            ) : (
              <button className="btn primary" disabled={!ov.ready.ok || busy || !text.trim()} onClick={() => void send()}>
                Send
              </button>
            )}
            {editor && !busy && (its.length > 1 || (its.length === 1 && its[0]!.id !== thread?.id)) && (
              <select className="coach-its" aria-label="Chats about this strategy" title="Chats about this strategy" value={its.some((t) => t.id === thread?.id) ? thread!.id : ''} onChange={(e) => e.target.value && void open(e.target.value)}>
                {!its.some((t) => t.id === thread?.id) && <option value="">Chats ({its.length})</option>}
                {its.map((t) => (
                  <option key={t.id} value={t.id}>
                    {when(t.updatedAt)} · {t.title}
                  </option>
                ))}
              </select>
            )}
            {editor && said && !busy && (
              <button className="link tiny coach-report" title="Start another chat about this strategy. This one is kept with it." onClick={newChat}>
                New chat
              </button>
            )}
            {said && (
              <button className="link tiny coach-report" title="This chat, what failed in it, what was missing and what is on the screen, as a file for the developer. No keys in it." onClick={report}>
                Report
              </button>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

type Prov = 'anthropic' | 'openai' | 'ollama';
const KEY_NAME: Record<'anthropic' | 'openai', string> = { anthropic: 'Anthropic', openai: 'OpenAI' };

/** The owner's choice of AI and its keys (Settings, 0.19.1). */
export function CoachSetup({ ctx, onChange, onClose }: { ctx: Ctx; onChange?: () => void; onClose?: () => void }) {
  const [ov, setOv] = useState<(Overview & { onThisMac?: boolean }) | null>(null);
  const [provider, setProvider] = useState<Prov>('anthropic');
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState('default');
  const [models, setModels] = useState<{ models: { id: string; label: string }[]; live: boolean; note?: string; keys: { anthropic: boolean; openai: boolean } } | null>(null);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const loadModels = useCallback((p: Prov) => {
    setModels(null);
    void get<{ models: { id: string; label: string }[]; live: boolean; note?: string; keys: { anthropic: boolean; openai: boolean } }>(`/api/coach/models?provider=${p}`).then(setModels, () => setModels(null));
  }, []);
  useEffect(() => {
    void get<Overview & { onThisMac?: boolean }>('/api/coach').then((o) => {
      setOv(o);
      setProvider(o.config.provider);
      setModel(o.config.model);
      setEffort(o.config.effort ?? 'default');
      loadModels(o.config.provider);
    });
  }, [loadModels]);
  if (!ov || ctx.me.role !== 'owner') return null;

  const pick = (p: Prov) => {
    setProvider(p);
    setModel('');
    setKey('');
    loadModels(p);
  };
  // The chosen model if the list has it, else the list's first (the provider's own default first).
  const list = models?.models ?? [];
  const chosen = list.some((m) => m.id === model) ? model : (list[0]?.id ?? model);
  const save = () =>
    put<{ config: Overview['config']; ready: Overview['ready'] }>('/api/coach/config', { provider, model: chosen, effort }).then(
      (r) => {
        setOv({ ...ov, config: r.config, ready: r.ready });
        setModel(r.config.model);
        onChange?.();
        ctx.say(`The coach uses ${PROVIDER[r.config.provider]}: ${r.config.model}`);
      },
      (e: Error) => ctx.say(e.message),
    );
  const saveKey = async () => {
    if (provider === 'ollama') return;
    setBusy(true);
    try {
      const r = await put<{ accepted: boolean; note?: string; ready: Overview['ready'] }>(`/api/coach/keys/${provider}`, { key });
      setKey('');
      ctx.say(r.accepted ? `${KEY_NAME[provider]} key stored and accepted` : `Key stored. ${r.note ?? ''}`);
      setOv({ ...ov, ready: r.ready });
      loadModels(provider);
      onChange?.();
    } catch (e) {
      ctx.say((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const removeKey = async () => {
    if (provider === 'ollama' || !confirm(`Remove the ${KEY_NAME[provider]} key from this Mac?`)) return;
    const r = await del<{ ready: Overview['ready'] }>(`/api/coach/keys/${provider}`);
    setOv({ ...ov, ready: r.ready });
    loadModels(provider);
    onChange?.();
  };
  const hasKey = provider !== 'ollama' && models?.keys[provider];

  return (
    <section className="card mt coach-setup">
      <div className="row">
        <h3 className="grow">The coach's AI (owner)</h3>
        {onClose && (
          <button className="btn ghost small" onClick={onClose} aria-label="Close">
            ✕
          </button>
        )}
      </div>
      <div className="row wrap">
        <label className="field">
          Provider
          <select value={provider} onChange={(e) => pick(e.target.value as Prov)}>
            <option value="anthropic">Anthropic (Claude)</option>
            <option value="openai">OpenAI</option>
            <option value="ollama">Ollama (on this Mac, no key)</option>
          </select>
        </label>
        <label className="field grow">
          Model
          <select value={chosen} onChange={(e) => setModel(e.target.value)} disabled={!models}>
            {!models && <option>Loading…</option>}
            {list.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Thinking effort
          <select value={effort} onChange={(e) => setEffort(e.target.value)}>
            <option value="default">The model's own (default)</option>
            <option value="low">Low: fastest</option>
            <option value="medium">Medium</option>
            <option value="high">High</option>
            <option value="xhigh">Extra high</option>
            <option value="max">Max: deepest, slowest</option>
          </select>
        </label>
        <button className="btn primary" onClick={() => void save()} disabled={!models}>
          Use this
        </button>
      </div>
      {models && <p className="muted small">{models.live ? `The list comes from ${PROVIDER[provider]} itself.` : models.note ?? 'The usual models.'}</p>}

      {provider !== 'ollama' && (
        <div className="key-box">
          <b>{KEY_NAME[provider]} key</b> <span className={`small ${hasKey ? 'ok' : 'warn'}`}>{hasKey ? '· stored on this Mac' : '· none yet'}</span>
          {ov.onThisMac ? (
            <div className="row wrap">
              <input type="password" autoComplete="off" spellCheck={false} placeholder={hasKey ? 'Paste a new key to replace it' : provider === 'anthropic' ? 'sk-ant-…' : 'sk-…'} value={key} onChange={(e) => setKey(e.target.value)} />
              <button className="btn primary" disabled={busy || key.trim().length < 10} onClick={() => void saveKey()}>
                {busy ? 'Checking…' : 'Save key'}
              </button>
              {hasKey && (
                <button className="btn ghost" onClick={() => void removeKey()}>
                  Remove
                </button>
              )}
            </div>
          ) : (
            <p className="muted small">Keys are added on the platform's own Mac, so they never cross the Wi-Fi: open the community there (pnpm open).</p>
          )}
          <p className="muted small">It goes straight into the Mac's credential store and is never shown again. {provider === 'anthropic' ? 'Get one at console.anthropic.com → API keys.' : 'Get one at platform.openai.com → API keys.'}</p>
        </div>
      )}
      <p className={`small ${ov.ready.ok ? 'ok' : 'warn'}`}>{ov.ready.ok ? `In use: ${PROVIDER[ov.config.provider]} · ${ov.config.model} · ${ov.config.effort && ov.config.effort !== 'default' ? `${ov.config.effort} effort` : 'the model’s own effort'}. No limits of the platform's own on length or history.` : ov.ready.why}</p>
    </section>
  );
}
