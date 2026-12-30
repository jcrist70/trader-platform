/** My account (0.22.0; Settings since 0.18.0): Alpaca paper accounts, passcode, devices, what the coach may read. */
import { useEffect, useState } from 'react';
import { del, get, post, put, when, type AiAccess } from './api';
import type { Ctx } from './App';
import { CoachSetup } from './Coach';
import type { Account, PaperAccount } from './Tools';
import { MfaCard } from './Mfa';

const ITEMS: { key: keyof AiAccess; label: string; hint: string }[] = [
  { key: 'own', label: 'My own record', hint: 'Your practice sessions: trades, entries and exits, the candles you saw, your results; your Tutor or Trade Agent screen when you ask from there.' },
  { key: 'chats', label: 'My other chats', hint: 'In one chat, what you talked about in your others (yours only). Off: each chat stands alone. Needs “My own record”.' },
  { key: 'community', label: 'What people shared', hint: 'Other people’s trades and results on a day, once you have finished it yourself.' },
  { key: 'trendstat', label: 'Trend Stats findings', hint: 'The platform’s statistics research (trendstat): its findings and claims, with what held up and what did not.' },
  { key: 'news', label: 'Market news and events', hint: 'Headlines (Alpaca News) for the symbol and day you are practising, only up to where your clock stands.' },
];

export function Settings({ ctx, onOut }: { ctx: Ctx; onOut: () => void }) {
  return (
    <div className="page narrow">
      <h1>My account</h1>
      <AlpacaSetup ctx={ctx} />
      <MarketData ctx={ctx} />
      <CoachKeys ctx={ctx} />
      <MfaCard ctx={ctx} mfa={ctx.mfa} onChange={ctx.refresh} />
      <Passcode ctx={ctx} />
      <Devices ctx={ctx} />
      <section className="card">
        <h3>What the coach may read</h3>
        <p className="muted small">The coach answers only from what you allow here. It never sees anyone else's private record.</p>
        {ITEMS.map((i) => (
          <label key={i.key} className="toggle">
            <input
              type="checkbox"
              checked={ctx.ai[i.key] !== false}
              onChange={(e) => put<{ ai: AiAccess }>('/api/me/ai', { [i.key]: e.target.checked }).then((r) => ctx.setAi(r.ai), (err) => ctx.say((err as Error).message))}
            />
            <span>
              <b>{i.label}</b>
              <span className="muted small"> {i.hint}</span>
            </span>
          </label>
        ))}
      </section>
      <CoachSetup ctx={ctx} />
      <section className="card">
        <h3>Account</h3>
        <p className="muted small">
          Signed in as <b>{ctx.me.name}</b>
          {ctx.me.role === 'owner' ? ' (owner)' : ''}. Forgot your passcode? {ctx.me.role === 'owner' ? 'pnpm core1 community reset --mode prod --print gives a code (on the Mac: pnpm community reset).' : 'Ask the owner: Family → New passcode gives you a link to choose a new one.'}
        </p>
        <button className="btn" onClick={() => post('/api/signout').then(onOut)}>
          Sign out
        </button>
      </section>
    </div>
  );
}

/**
 * Your own Alpaca paper accounts (0.22.0; one key since 0.20.0): as many as you have. Each key is checked once
 * against Alpaca's paper API (a live key is refused: paper first), stored in your own space, and never shown again,
 * to you or anyone; the list keeps a name and the key's last four characters. The owner adds them here over https.
 */
function AlpacaSetup({ ctx }: { ctx: Ctx }) {
  const [a, setA] = useState<Account | null>(null);
  const [label, setLabel] = useState('');
  const [keyId, setKeyId] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () => get<Account>('/c/account').then(setA, () => setA(null));
  useEffect(() => {
    void load();
  }, []);
  if (!a) return null;
  const list: PaperAccount[] = a.accounts ?? [];
  const save = () => {
    setBusy(true);
    post<{ account: PaperAccount }>('/c/account/keys', { label: label.trim(), keyId: keyId.trim(), secret: secret.trim() })
      .then(
        (r) => {
          setLabel('');
          setKeyId('');
          setSecret('');
          ctx.say(`Checked with Alpaca and stored: ${r.account.label}. Live Trader lists it now.`);
          void load();
        },
        (e) => ctx.say((e as Error).message),
      )
      .finally(() => setBusy(false));
  };
  return (
    <section className="card">
      <h3>Your Alpaca paper accounts</h3>
      <p className="muted small">
        Live Trader trades the paper accounts you add here{a.owner ? '' : ', and your market data comes through the first one'}. Paper first: live keys are not taken yet. Get a key at alpaca.markets → your paper account → API keys; each paper account has its own.
      </p>
      {!a.owner && a.data === 'shared' && <p className="ok small">Your market data comes through the owner's Alpaca subscription, shared with you.</p>}
      {list.length ? (
        list.map((x) => (
          <div key={x.id} className="row line">
            <span className="grow">
              <b>{x.label}</b>{' '}
              <span className="muted small">
                {x.fromMac ? 'set up on the Mac' : `key ending ${x.keyEnd ?? '····'}${x.accountEnd ? ` · account ···${x.accountEnd}` : ''} · added ${x.setAt ? when(x.setAt) : ''}`}
              </span>
            </span>
            {!x.fromMac && a.canAddKeys !== false ? (
              <button
                className="link small"
                onClick={() => {
                  if (confirm(`Remove ${x.label}? Live Trader stops trading it until you add its key again.`)) void del(`/c/account/keys/${x.id}`).then(load, (e) => ctx.say((e as Error).message));
                }}
              >
                Remove
              </button>
            ) : null}
          </div>
        ))
      ) : (
        <p className="warn small">No paper account yet: Live Trader has nothing to trade{a.owner || a.data === 'shared' ? '' : ', and you have no market data until you add one or the owner shares theirs'}.</p>
      )}
      {a.canAddKeys === false ? (
        <p className="muted small">{a.owner ? 'Your keys go in over https (the hosted platform), or on the Mac with pnpm secrets.' : 'Only you can add keys, from your own sign-in.'}</p>
      ) : (
        <div className="row wrap mt">
          <label className="field">
            Name (yours to choose)
            <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Paper 2" maxLength={40} />
          </label>
          <label className="field grow">
            Key ID
            <input value={keyId} onChange={(e) => setKeyId(e.target.value)} placeholder="PK…" autoComplete="off" spellCheck={false} />
          </label>
          <label className="field grow">
            Secret
            <input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" />
          </label>
          <button className="btn primary" disabled={busy || !keyId || !secret} onClick={save}>
            {busy ? 'Checking with Alpaca…' : 'Add account'}
          </button>
        </div>
      )}
      {a.supportVisits.length > 0 && (
        <details className="mt">
          <summary className="small">The owner's support visits ({a.supportVisits.length})</summary>
          <ul className="small muted">
            {a.supportVisits.map((v, i) => (
              <li key={i}>
                {when(v.ts)}: {v.by} {v.event === 'support_start' ? 'opened your account' : v.event === 'support_end' ? 'left' : v.event === 'changes_allowed' ? 'allowed changes for 5 minutes' : `changed ${v.method ?? ''} ${v.path ?? ''}`}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

/** A new passcode, knowing the current one (0.22.0). Other devices are signed out; this one stays. */
function Passcode({ ctx }: { ctx: Ctx }) {
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <section className="card">
      <h3>Passcode</h3>
      <form
        className="row wrap"
        onSubmit={(e) => {
          e.preventDefault();
          if (next !== again) return ctx.say('The two new passcodes are not the same.');
          setBusy(true);
          put('/api/me/passcode', { current: cur, next })
            .then(
              () => {
                setCur('');
                setNext('');
                setAgain('');
                ctx.say('Passcode changed. Your other devices are signed out.');
              },
              (err) => ctx.say((err as Error).message),
            )
            .finally(() => setBusy(false));
        }}
      >
        <input type="text" autoComplete="username" value={ctx.me.name} readOnly hidden />
        <label className="field grow">
          Current passcode
          <input type="password" value={cur} onChange={(e) => setCur(e.target.value)} autoComplete="current-password" required />
        </label>
        <label className="field grow">
          New passcode
          <input type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" required minLength={6} />
        </label>
        <label className="field grow">
          New passcode again
          <input type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" required minLength={6} />
        </label>
        <button className="btn primary" disabled={busy}>
          {busy ? 'One moment…' : 'Change passcode'}
        </button>
      </form>
    </section>
  );
}

/** Where you are signed in (0.22.0): this device, and the others, which you can sign out at once. */
function Devices({ ctx }: { ctx: Ctx }) {
  const [list, setList] = useState<{ current: boolean; createdAt: string; lastSeen: string }[] | null>(null);
  const load = () => get<{ sessions: { current: boolean; createdAt: string; lastSeen: string }[] }>('/api/me/sessions').then((r) => setList(r.sessions), () => setList(null));
  useEffect(() => {
    void load();
  }, []);
  if (!list) return null;
  const others = list.filter((x) => !x.current);
  return (
    <section className="card">
      <h3>Devices</h3>
      {list.map((x, i) => (
        <div key={i} className="row line small">
          <span className="grow">{x.current ? <b>This device</b> : 'Another device'}</span>
          <span className="muted">signed in {when(x.createdAt)} · last seen {when(x.lastSeen)}</span>
        </div>
      ))}
      {others.length ? (
        <button className="btn mt" onClick={() => void post<{ ended: number }>('/api/me/signout-others').then((r) => (ctx.say(`Signed out ${r.ended} other device${r.ended === 1 ? '' : 's'}.`), load()), (e) => ctx.say((e as Error).message))}>
          Sign out the other {others.length === 1 ? 'device' : `${others.length} devices`}
        </button>
      ) : (
        <p className="muted small">Signed in on this device only.</p>
      )}
    </section>
  );
}

/**
 * Market data (0.22.1): SIP needs Alpaca's paid plan; without it the platform falls back to IEX by itself and says
 * so here. Or choose IEX outright (the free plan). Earlier days are SIP for everyone: Alpaca's free plan has them.
 */
function MarketData({ ctx }: { ctx: Ctx }) {
  type St = { feed: 'sip' | 'iex'; fallback?: { reason: string; since: string }; state?: string };
  const [st, setSt] = useState<St | null>(null);
  const [chosen, setChosen] = useState<'sip' | 'iex' | null>(null);
  const load = () =>
    get<{ status: St & { configured?: 'sip' | 'iex' } }>('/v1/market').then(
      (r) => {
        setSt(r.status);
        setChosen(r.status.fallback ? 'sip' : r.status.feed);
      },
      () => setSt(null),
    );
  useEffect(() => {
    void load();
  }, []);
  if (!st || !chosen) return null;
  const pick = (feed: 'sip' | 'iex') =>
    put<{ status: St }>('/v1/market/feed', { feed }).then(
      (r) => {
        setSt(r.status);
        setChosen(feed);
        ctx.say(feed === 'iex' ? 'Market data now comes from IEX.' : 'Market data now asks for SIP (and falls back to IEX by itself if your plan has no SIP).');
      },
      (e) => ctx.say((e as Error).message),
    );
  return (
    <section className="card">
      <h3>Market data</h3>
      <p className="muted small">
        SIP is every US exchange, and needs Alpaca's paid market-data plan. IEX is one exchange, free with any Alpaca account. Earlier days come as SIP either way (Alpaca's free plan has them).
      </p>
      <label className="toggle">
        <input type="radio" name="feed" checked={chosen === 'sip'} onChange={() => void pick('sip')} />
        <span>
          <b>SIP when my plan has it</b>
          <span className="muted small"> If it does not, the platform uses IEX by itself, and checks every 30 minutes whether SIP works again.</span>
        </span>
      </label>
      <label className="toggle">
        <input type="radio" name="feed" checked={chosen === 'iex'} onChange={() => void pick('iex')} />
        <span>
          <b>IEX always</b>
          <span className="muted small"> For a free Alpaca plan.</span>
        </span>
      </label>
      <p className="small mt">
        Now: <b>{st.feed.toUpperCase()}</b>
        {st.fallback ? <span className="warn"> · IEX because your key's plan has no SIP (since {when(st.fallback.since)})</span> : null}
      </p>
    </section>
  );
}

/**
 * The coach's key for you (0.22.1): your own (added here over https, or given to you by the owner), or the owner's
 * if the owner lets you use it. The owner's own keys are in the Coach card below.
 */
function CoachKeys({ ctx }: { ctx: Ctx }) {
  type Mark = { by: 'self' | 'owner'; setAt: string; end: string };
  type Mine = { keys: Partial<Record<'anthropic' | 'openai', Mark>>; ownerKey: Partial<Record<'anthropic' | 'openai', boolean>> };
  const [o, setO] = useState<{ mine?: Mine; onThisMac?: boolean; config: { provider: string }; ready: { ok: boolean; why?: string; source?: string } } | null>(null);
  const [key, setKey] = useState<Record<string, string>>({});
  const load = () => get<NonNullable<typeof o>>('/api/coach').then(setO, () => setO(null));
  useEffect(() => {
    void load();
  }, []);
  if (!o?.mine || ctx.me.role === 'owner') return null;
  const mine = o.mine;
  const NAME = { anthropic: 'Anthropic (Claude)', openai: 'OpenAI' } as const;
  return (
    <section className="card">
      <h3>The coach's key for you</h3>
      <p className="muted small">
        The coach uses {o.config.provider === 'anthropic' ? 'Anthropic' : o.config.provider === 'openai' ? 'OpenAI' : 'Ollama'} now.{' '}
        {o.ready.ok ? (o.ready.source === 'owner' ? 'It answers you with the owner’s key, which the owner lets you use.' : o.ready.source === 'given' ? 'It answers you with a key the owner gave you.' : o.ready.source === 'own' ? 'It answers you with your own key.' : '') : (o.ready.why ?? '')}
      </p>
      {(['anthropic', 'openai'] as const).map((p) => {
        const m = mine.keys[p];
        return (
          <div key={p} className="row wrap line">
            <span className="grow">
              <b>{NAME[p]}</b>{' '}
              <span className="muted small">
                {m ? `${m.by === 'owner' ? 'given by the owner' : 'your own'} key ending ${m.end}, added ${when(m.setAt)}` : mine.ownerKey[p] ? 'the owner’s key (the owner lets you)' : 'no key'}
              </span>
            </span>
            {m ? (
              <button className="link small" onClick={() => void del(`/api/me/ai-keys/${p}`).then(load, (e) => ctx.say((e as Error).message))}>
                Remove
              </button>
            ) : o.onThisMac ? (
              <>
                <input type="password" value={key[p] ?? ''} onChange={(e) => setKey({ ...key, [p]: e.target.value })} placeholder={p === 'anthropic' ? 'sk-ant-…' : 'sk-…'} autoComplete="off" />
                <button
                  className="btn"
                  disabled={!key[p]}
                  onClick={() =>
                    void put(`/api/me/ai-keys/${p}`, { key: (key[p] ?? '').trim() }).then(
                      () => {
                        setKey({ ...key, [p]: '' });
                        ctx.say(`Your ${NAME[p]} key is stored. It is never shown again.`);
                        void load();
                      },
                      (e) => ctx.say((e as Error).message),
                    )
                  }
                >
                  Add my key
                </button>
              </>
            ) : (
              <span className="muted small">Add a key over https.</span>
            )}
          </div>
        );
      })}
    </section>
  );
}
