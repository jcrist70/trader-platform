/** Your settings (0.18.0): what the coach may read, and signing out. */
import { post, put, type AiAccess } from './api';
import type { Ctx } from './App';

const ITEMS: { key: keyof AiAccess; label: string; hint: string }[] = [
  { key: 'own', label: 'My own record', hint: 'Your practice sessions, trades, milestones and posts.' },
  { key: 'community', label: 'What people shared', hint: 'Posts, chat in the rooms and competition results.' },
  { key: 'trendstat', label: 'trendstat’s findings', hint: 'The platform’s statistics documents and study results.' },
  { key: 'news', label: 'Market news and events', hint: 'Needs a news source; none is connected yet.' },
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
