/** Your settings (0.18.0): what the coach may read, and signing out. */
import { useEffect, useState } from 'react';
import { del, get, post, put, when, type AiAccess } from './api';
import type { Ctx } from './App';
import { CoachSetup } from './Coach';
import type { Account } from './Tools';

const ITEMS: { key: keyof AiAccess; label: string; hint: string }[] = [
  { key: 'own', label: 'My own record', hint: 'Your practice sessions: trades, entries and exits, the candles you saw, your results; and your Tutor screen when you ask from the Tutor.' },
  { key: 'community', label: 'What people shared', hint: 'Other people’s trades and results on a day, once you have finished it yourself.' },
  { key: 'trendstat', label: 'trendstat’s findings', hint: 'The platform’s statistics research: its findings and claims, with what held up and what did not.' },
  { key: 'news', label: 'Market news and events', hint: 'Headlines (Alpaca News) for the symbol and day you are practising, only up to where your clock stands.' },
];

export function Settings({ ctx, onOut }: { ctx: Ctx; onOut: () => void }) {
  return (
    <div className="page narrow">
      <h1>Your settings</h1>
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
      <AlpacaSetup ctx={ctx} />
      <CoachSetup ctx={ctx} />
      <section className="card">
        <h3>Account</h3>
        <p className="muted small">
          Signed in as <b>{ctx.me.name}</b>
          {ctx.me.role === 'owner' ? ' (owner)' : ''}. Forgot your passcode? {ctx.me.role === 'owner' ? 'Run pnpm community on the Mac for a reset code.' : 'Ask the owner to remove you and send a new invitation.'}
        </p>
        <button className="btn" onClick={() => post('/api/signout').then(onOut)}>
          Sign out
        </button>
      </section>
    </div>
  );
}

/**
 * Your own Alpaca account (0.20.0, ADR-0027): each person adds their own paper key from their own device. The
 * gateway checks it against Alpaca's paper API (a live key is refused: paper first), stores it in your own cell,
 * and can never show it again, to you or anyone.
 */
function AlpacaSetup({ ctx }: { ctx: Ctx }) {
  const [a, setA] = useState<Account | null>(null);
  const [keyId, setKeyId] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () => get<Account>('/c/account').then(setA, () => setA(null));
  useEffect(() => {
    void load();
  }, []);
  if (!a) return null;
  const save = () => {
    setBusy(true);
    put<{ keys: Account['keys'] }>('/c/account/keys', { keyId: keyId.trim(), secret: secret.trim() })
      .then(
        () => {
          setKeyId('');
          setSecret('');
          ctx.say('Key checked with Alpaca and stored. Your services restarted with it.');
          void load();
        },
        (e) => ctx.say((e as Error).message),
      )
      .finally(() => setBusy(false));
  };
  return (
    <section className="card">
      <h3>Your Alpaca account</h3>
      {a.owner ? (
        <p className="muted small">Your own accounts are set up on the Mac (<code>pnpm secrets</code>, <code>pnpm profiles</code>); they may be live, so they never go through this page.</p>
      ) : (
        <>
          <p className="muted small">
            Live Trader trades your own Alpaca <b>paper</b> account, and your market data comes through your own key into your own store. Paper first: live keys are not taken yet. Get a paper key at alpaca.markets → Paper account → API keys.
          </p>
          {a.data === 'shared' && <p className="ok small">Your market data comes through the owner's Alpaca subscription, shared with you. Your own key, if you add one, is used for trading (and for data too if its plan has SIP).</p>}
          {a.keys.paper ? (
            <div className="row line">
              <span className="grow ok small">
                Paper key ending <code>{a.keys.paper.keyEnd}</code> stored {when(a.keys.paper.setAt)}. It is never shown again.
              </span>
              <button
                className="btn"
                onClick={() => {
                  if (confirm('Remove your Alpaca key? Live Trader stops trading your paper account until you add one again.')) void del('/c/account/keys').then(load, (e) => ctx.say((e as Error).message));
                }}
              >
                Remove
              </button>
            </div>
          ) : (
            <p className="warn small">No key yet: Live Trader has no account{a.data === 'shared' ? '' : ', and you have no market data until you add a key or the owner shares theirs'}.</p>
          )}
          <div className="row wrap">
            <label className="field grow">
              Key ID
              <input value={keyId} onChange={(e) => setKeyId(e.target.value)} placeholder="PK…" autoComplete="off" spellCheck={false} />
            </label>
            <label className="field grow">
              Secret
              <input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" />
            </label>
            <button className="btn primary" disabled={busy || !keyId || !secret} onClick={save}>
              {busy ? 'Checking with Alpaca…' : a.keys.paper ? 'Replace key' : 'Save key'}
            </button>
          </div>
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
        </>
      )}
    </section>
  );
}
