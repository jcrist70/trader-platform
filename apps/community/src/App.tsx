/**
 * The community app (0.18.0): sign-in, then one shell with a left menu (a bottom bar on a phone) whose every
 * item says what it is for, and Home first with a "Start here" path, so there is always a next step.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { get, live, post, type AiAccess, type Member, type Page, type Step } from './api';
import { Auth } from './Auth';
import { Home } from './Home';
import { Chat } from './Chat';
import { Feed } from './Feed';
import { Milestones } from './Milestones';
import { Family } from './Family';
import { Settings } from './Settings';
import { Practice } from './Practice';
import { Coach } from './Coach';
import { Tools } from './Tools';
import { Icon } from './icons';

declare const __TP_VERSION__: string;

export interface Ctx {
  me: Member;
  ai: AiAccess;
  members: Map<string, Member>;
  online: Set<string>;
  unread: Record<string, number>;
  steps: Step[];
  go: (p: Page, arg?: string) => void;
  arg?: string;
  /** Subscribe to live events; returns the unsubscribe. */
  on: (f: (e: { type: string; [k: string]: unknown }) => void) => () => void;
  refresh: () => void;
  say: (msg: string) => void;
  setAi: (a: AiAccess) => void;
}

const NAV: { id: Page; label: string; hint: string; icon: string; owner?: boolean }[] = [
  { id: 'home', label: 'Home', hint: 'Start here: your next step', icon: 'home' },
  { id: 'chat', label: 'Chat', hint: 'Talk with everyone, live', icon: 'chat' },
  { id: 'feed', label: 'Feed', hint: 'Lessons, wins and questions', icon: 'feed' },
  { id: 'practice', label: 'Practice', hint: 'Play a day, your time or together', icon: 'practice' },
  { id: 'milestones', label: 'Milestones', hint: 'Goals the platform tracks', icon: 'star' },
  { id: 'coach', label: 'Coach', hint: 'Ask the AI about how it went', icon: 'coach' },
  { id: 'tools', label: 'Tools', hint: 'Live Trader, Tutor, tradeStat, desk', icon: 'tools', owner: true },
  { id: 'family', label: 'Family', hint: 'Invite people, manage members', icon: 'people', owner: true },
  { id: 'settings', label: 'Settings', hint: 'The coach’s AI and keys, what it reads, sign out', icon: 'gear' },
];

export function App() {
  const [hello, setHello] = useState<{ signedIn: boolean; setupNeeded: boolean } | null>(null);
  useEffect(() => {
    get<{ signedIn: boolean; setupNeeded: boolean }>('/api/hello').then(setHello, () => setHello({ signedIn: false, setupNeeded: false }));
  }, []);
  if (!hello) return <div className="center muted">Loading…</div>;
  if (!hello.signedIn) return <Auth setupNeeded={hello.setupNeeded} onIn={() => setHello({ signedIn: true, setupNeeded: false })} />;
  return <Shell onOut={() => setHello({ signedIn: false, setupNeeded: false })} />;
}

function pageFromPath(): { page: Page; arg?: string } {
  // The Tutor's Coach tab (0.19.0): /embed/coach[/<session id>].
  if (location.pathname.startsWith('/embed/coach')) {
    const id = location.pathname.split('/')[3];
    return { page: 'coach', ...(id ? { arg: decodeURIComponent(id) } : {}) };
  }
  const [, p, arg] = location.pathname.split('/');
  const page = (NAV.some((n) => n.id === p) ? p : 'home') as Page;
  return { page, ...(arg ? { arg: decodeURIComponent(arg) } : {}) };
}

function Shell({ onOut }: { onOut: () => void }) {
  const [me, setMe] = useState<{ member: Member; ai: AiAccess; startHere: Step[]; unread: Record<string, number> } | null>(null);
  const [members, setMembers] = useState<Map<string, Member>>(new Map());
  const [online, setOnline] = useState<Set<string>>(new Set());
  const [up, setUp] = useState(true);
  const [route, setRoute] = useState(pageFromPath());
  const [toast, setToast] = useState('');
  const [reached, setReached] = useState<{ id: string; title: string } | null>(null);
  const subs = useRef(new Set<(e: { type: string; [k: string]: unknown }) => void>());
  const toastT = useRef<number | undefined>(undefined);

  const refresh = useCallback(() => {
    get<{ member: Member; ai: AiAccess; startHere: Step[]; unread: Record<string, number> }>('/api/me').then(setMe, (e) => (e.status === 401 ? onOut() : undefined));
    get<{ members: Member[]; online: string[] }>('/api/members').then((r) => {
      setMembers(new Map(r.members.map((m) => [m.id, m])));
      setOnline(new Set(r.online));
    });
  }, [onOut]);
  useEffect(() => refresh(), [refresh]);
  useEffect(
    () =>
      live(
        (e) => {
          if (e.type === 'presence') setOnline(new Set(e.online as string[]));
          if (e.type === 'members') refresh();
          if (e.type === 'milestone-reached') {
            const m = e.milestone as { id: string; title: string };
            setReached({ id: m.id, title: m.title });
            refresh();
          }
          if (e.type === 'message' || e.type === 'post') refresh();
          for (const f of subs.current) f(e);
        },
        setUp,
      ),
    [refresh],
  );
  useEffect(() => {
    const onPop = () => setRoute(pageFromPath());
    addEventListener('popstate', onPop);
    return () => removeEventListener('popstate', onPop);
  }, []);

  const go = useCallback((page: Page, arg?: string) => {
    history.pushState(null, '', `/${page === 'home' ? '' : page}${arg ? `/${encodeURIComponent(arg)}` : ''}`);
    setRoute({ page, ...(arg ? { arg } : {}) });
    window.scrollTo(0, 0);
  }, []);
  const say = useCallback((msg: string) => {
    setToast(msg);
    clearTimeout(toastT.current);
    toastT.current = window.setTimeout(() => setToast(''), 3500);
  }, []);
  const on = useCallback((f: (e: { type: string; [k: string]: unknown }) => void) => {
    subs.current.add(f);
    return () => void subs.current.delete(f);
  }, []);

  const ctx = useMemo<Ctx | null>(
    () =>
      me
        ? {
            me: me.member,
            ai: me.ai,
            members,
            online,
            unread: me.unread,
            steps: me.startHere,
            go,
            ...(route.arg ? { arg: route.arg } : {}),
            on,
            refresh,
            say,
            setAi: (ai) => setMe({ ...me, ai }),
          }
        : null,
    [me, members, online, go, route.arg, on, refresh, say],
  );
  if (!ctx) return <div className="center muted">Loading…</div>;
  // Inside the Tutor: the coach alone, no menu; links that would leave it open the community in a new tab.
  if (location.pathname.startsWith('/embed/')) {
    const embedCtx: Ctx = { ...ctx, go: (page, arg) => void window.open(`/${page === 'home' ? '' : page}${arg ? `/${encodeURIComponent(arg)}` : ''}`, '_blank', 'noopener') };
    return (
      <div className="embed-shell">
        <Coach ctx={embedCtx} embed />
        {toast ? <div className="toast">{toast}</div> : null}
      </div>
    );
  }
  const unreadTotal = Object.values(ctx.unread).reduce((a, b) => a + b, 0);
  const nextStep = ctx.steps.find((s) => !s.done);
  const nav = NAV.filter((n) => !n.owner || ctx.me.role === 'owner');

  return (
    <div className="shell">
      <header className="top">
        <button className="brand" onClick={() => go('home')}>
          Community <span className="ver">{__TP_VERSION__}</span>
        </button>
        {!up ? <span className="offline">Reconnecting…</span> : null}
        <div className="spacer" />
        <span className="online-count" title="Signed in right now">
          <span className="dot on" aria-hidden="true" /> {online.size} online
        </span>
        <button className="me" onClick={() => go('settings')} aria-label={`Your settings, ${ctx.me.name}`}>
          <span className="avatar sm" style={{ background: ctx.me.color }} aria-hidden="true">
            {ctx.me.name.slice(0, 2).toUpperCase()}
          </span>
          <span className="me-name">{ctx.me.name}</span>
        </button>
      </header>
      <div className="body">
        <nav className="side" aria-label="Community">
          {nav.map((n) => (
            <button key={n.id} className={route.page === n.id ? 'nav on' : 'nav'} aria-current={route.page === n.id ? 'page' : undefined} onClick={() => go(n.id)}>
              <Icon name={n.icon} />
              <span className="nav-text">
                <span className="nav-label">
                  {n.label}
                  {n.id === 'chat' && unreadTotal ? <span className="badge">{unreadTotal}</span> : null}
                  {n.id === 'home' && nextStep ? <span className="badge gold">{ctx.steps.filter((s) => !s.done).length}</span> : null}
                </span>
                <span className="nav-hint">{n.hint}</span>
              </span>
            </button>
          ))}
        </nav>
        <main className="main">
          {reached ? (
            <div className="reached" role="status">
              <Icon name="star" />
              <div className="grow">
                <b>Milestone reached: {reached.title}</b>
                <div className="muted small">Measured by the platform. Share it, or keep it to yourself.</div>
              </div>
              <button
                className="btn gold"
                onClick={() =>
                  post(`/api/milestones/${encodeURIComponent(reached.id)}/share`, { alsoWins: true }).then(
                    () => {
                      setReached(null);
                      say('Shared on the feed and in #wins.');
                    },
                    (e) => say((e as Error).message),
                  )
                }
              >
                Share
              </button>
              <button className="btn ghost" onClick={() => setReached(null)}>
                Keep private
              </button>
            </div>
          ) : null}
          {route.page === 'home' ? <Home ctx={ctx} /> : null}
          {route.page === 'chat' ? <Chat ctx={ctx} /> : null}
          {route.page === 'feed' ? <Feed ctx={ctx} /> : null}
          {route.page === 'milestones' ? <Milestones ctx={ctx} /> : null}
          {route.page === 'practice' ? <Practice ctx={ctx} /> : null}
          {route.page === 'coach' ? <Coach ctx={ctx} /> : null}
          {route.page === 'tools' && ctx.me.role === 'owner' ? <Tools ctx={ctx} /> : null}
          {route.page === 'family' && ctx.me.role === 'owner' ? <Family ctx={ctx} /> : null}
          {route.page === 'settings' ? <Settings ctx={ctx} onOut={onOut} /> : null}
        </main>
      </div>
      {toast ? (
        <div className="toast" role="status">
          {toast}
        </div>
      ) : null}
    </div>
  );
}
