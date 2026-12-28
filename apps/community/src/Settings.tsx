/** My account (0.22.0; Settings since 0.18.0): Alpaca paper accounts, passcode, devices, what the coach may read. */
import { useEffect, useState } from 'react';
import { del, get, post, put, when, type AiAccess } from './api';
import type { Ctx } from './App';
import { CoachSetup } from './Coach';
import type { Account, PaperAccount } from './Tools';

const ITEMS: { key: keyof AiAccess; label: string; hint: string }[] = [
  { key: 'own', label: 'My own record', hint: 'Your practice sessions: trades, entries and exits, the candles you saw, your results; and your Tutor screen when you ask from the Tutor.' },
  { key: 'community', label: 'What people shared', hint: 'Other people’s trades and results on a day, once you have finished it yourself.' },
  { key: 'trendstat', label: 'trendstat’s findings', hint: 'The platform’s statistics research: its findings and claims, with what held up and what did not.' },
  { key: 'news', label: 'Market news and events', hint: 'Headlines (Alpaca News) for the symbol and day you are practising, only up to where your clock stands.' },
];

export function Settings({ ctx, onOut }: { ctx: Ctx; onOut: () => void }) {
  return (
    <div className="page narrow">
      <h1>My account</h1>
      <AlpacaSetup ctx={ctx} />
      <Passcode ctx={ctx} />
      <Devices ctx={ctx} />
      <section className="card">
        <h3>What the coach may read</h3>
        <p className="muted small">The coach answers only from what you allow here. It never sees anyone else's private record.</p>
        {ITEMS.map((i) => (
          <label key={i.key} className="toggle">
            <input
              type="checkbox"
              checked={ctx.ai[i.key]}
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
