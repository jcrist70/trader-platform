/**
 * Coach (0.19.0): a chat with the AI coach. On the left, your conversations: one for each practice session
 * you took part in (current and past) and general ones. On the right, the conversation, with the box to write
 * in always in view. The coach reads only what you allow in Settings, and gives no buy or sell calls or
 * predictions.
 *
 * Also shown inside the Tutor's and Trade Agent's Coach tabs (/embed/coach?tool=): there it can add what is on that
 * screen (asked of its page with postMessage, from the platform's own address only) to your message. Both tabs open
 * the same conversation (0.26.0).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, del, get, post, put, when } from './api';
import type { Ctx } from './App';

type Tool = 'tutor' | 'agent';
const TOOL_NAME: Record<Tool, string> = { tutor: 'Tutor', agent: 'Trade Agent' };

interface Msg {
  role: 'user' | 'assistant';
  text: string;
  ts: string;
  from?: 'community' | Tool;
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
const AGENT_ASKS = ['Explain this strategy in plain words', 'Why did the agent take its last trade?', 'What do its losing trades have in common?'];
const PROVIDER: Record<string, string> = { anthropic: 'Claude', openai: 'OpenAI', ollama: 'Ollama' };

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
  const tool: Tool | undefined = embed ? (new URLSearchParams(location.search).get('tool') === 'agent' ? 'agent' : 'tutor') : undefined;
  const target = sessionId ?? (dock ? undefined : ctx.arg);
  const end = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const load = useCallback(() => void get<Overview>('/api/coach').then(setOv, (e: Error) => setErr(e.message)), []);
  useEffect(load, [load]);

  const open = useCallback(
    async (id: string) => {
      const r = await get<{ thread: Thread }>(`/api/coach/threads/${id}`);
      setThread(r.thread);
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
  const newThread = async (title?: string) => {
    const r = await post<{ thread: Thread }>('/api/coach/threads', title ? { title } : {});
    setThread(r.thread);
    load();
    if (embed) setList(false);
    setTimeout(() => box.current?.focus(), 50);
  };
  // "Ask the coach about it" from a session, or the Tutor's tab: open that session's conversation.
  useEffect(() => {
    if (target) void openSession(target);
  }, [target, openSession]);
  // Otherwise the most recent conversation (or, inside a tool, the one the tools share).
  useEffect(() => {
    if (!ov || thread || target || dock) return;
    if (embed) {
      void post<{ thread: Thread }>('/api/coach/threads', { tools: true }).then((r) => {
        setThread(r.thread);
        load();
      }, (e: Error) => setErr(e.message));
    } else if (ov.threads[0]) void open(ov.threads[0].id);
  }, [ov, thread, ctx.arg, embed, open, load]);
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

  const send = async (q?: string) => {
    const msg = (q ?? text).trim();
    if (!msg || busy) return;
    let t = thread;
    if (!t) {
      const r = await post<{ thread: Thread }>('/api/coach/threads', {});
      t = r.thread;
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
      const r = await post<{ thread: Thread }>(`/api/coach/threads/${t.id}/messages`, { text: msg, ...(tool ? { from: tool, screen: tut.screen } : {}), ...(news ? { news } : {}) });
      setThread(r.thread);
      load();
    } catch (e) {
      setThread(t);
      setText(msg);
      setErr(e instanceof ApiError ? e.message : 'The coach could not answer.');
    } finally {
      setBusy(false);
      setPartial('');
    }
  };
  const remove = async () => {
    if (!thread || !confirm('Delete this conversation? It cannot be undone.')) return;
    await del(`/api/coach/threads/${thread.id}`);
    setThread(null);
    load();
  };

  if (!ov) return <div className="center muted">{err || 'Loading…'}</div>;
  const session = thread?.sessionId ? ov.sessions.find((s) => s.id === thread.sessionId) : undefined;
  const withSession = new Set(ov.threads.map((t) => t.sessionId).filter(Boolean));
  const playing = session && session.myState !== 'done' && session.state !== 'done' && session.state !== 'closed';
  const asks = tool && thread?.tools ? (tool === 'agent' ? AGENT_ASKS : TUTOR_ASKS) : thread?.sessionId ? (playing ? PLAYING_ASKS : SESSION_ASKS) : GENERAL_ASKS;

  return (
    <div className={`coach ${embed ? 'embed' : dock ? 'dock' : 'page wide'}`}>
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
            <button className="btn gold wide" onClick={() => void newThread()}>
              + New question
            </button>
            {ov.threads.length > 0 && <div className="eyebrow mt">Conversations</div>}
            {ov.threads.map((t) => (
              <button key={t.id} className={`coach-item ${thread?.id === t.id ? 'on' : ''}`} onClick={() => void open(t.id)}>
                <b className="clip">{t.title}</b>
                <span className="muted small clip">{t.last || 'No messages yet'}</span>
                <span className="muted tiny">{when(t.updatedAt)}</span>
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
        <section className="coach-chat card">
          <header className="coach-head">
            {embed && !dock && (
              <button className="link small" onClick={() => setList((x) => !x)}>
                {list ? 'Hide list' : '☰ Conversations'}
              </button>
            )}
            <div className="grow">
              <b>{dock ? `Coach · ${thread?.title ?? ''}` : (thread?.title ?? 'New question')}</b>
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
                {' · reads '}
                {[ov.access.own && 'your record', ov.access.community && 'shared results'].filter(Boolean).join(' and ') || 'nothing of yours (Settings)'}
                {tool ? ` and your ${TOOL_NAME[tool]} screen` : ''}
              </div>
            </div>
            {session && !embed && !dock && (
              <button className="btn small" onClick={() => ctx.go('practice', session.id)}>
                Open the session
              </button>
            )}
            {thread && thread.messages.length > 0 && !dock && (
              <button className="btn ghost small" onClick={() => void remove()}>
                Delete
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
                <p className="muted">{thread?.sessionId ? (playing ? 'Ask while you play: the coach sees your trades and the candles up to where your clock stands, nothing beyond.' : `Ask about "${thread.title}": your trades, your timing, the rules.`) : tool ? `Ask about what is on your ${TOOL_NAME[tool]} screen: the coach sees it when you send. It is one conversation across the Tutor and Trade Agent.` : 'Ask anything about your practice, your habits or an idea. It never gives buy or sell calls or predictions.'}</p>
                <div className="row wrap">
                  {asks.map((a) => (
                    <button key={a} className="chip" disabled={!ov.ready.ok || busy} onClick={() => void send(a)}>
                      {a}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              thread.messages.map((m, i) => (
                <div key={i} className={`bubble ${m.role}`}>
                  {m.role === 'assistant' ? <Rich text={m.text} /> : <p>{m.text}</p>}
                  <span className="muted tiny">
                    {m.role === 'assistant' ? 'Coach' : 'You'}
                    {m.from === 'tutor' || m.from === 'agent' ? ` · from ${m.from === 'tutor' ? 'the Tutor' : 'Trade Agent'}` : ''} · {when(m.ts)}
                  </span>
                </div>
              ))
            )}
            {busy && partial && (
              <div className="bubble assistant writing" aria-live="polite">
                <Rich text={partial} />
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
                The coach is thinking…
              </div>
            )}
            <div ref={end} />
          </div>
          {err && <div className="error small">{err}</div>}
          <div className="coach-compose">
            <textarea
              ref={box}
              rows={2}
              value={text}
              placeholder={ov.ready.ok ? 'Ask the coach… (Enter sends, Shift+Enter for a new line)' : 'The coach is not set up yet'}
              disabled={!ov.ready.ok}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void send();
                }
              }}
            />
            <button className="btn primary" disabled={!ov.ready.ok || busy || !text.trim()} onClick={() => void send()}>
              Send
            </button>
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
