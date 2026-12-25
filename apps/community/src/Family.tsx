/** Family (0.18.0, owner only): invite people and manage members. */
import { useEffect, useState } from 'react';
import { del, get, post, when, type Invite } from './api';
import type { Ctx } from './App';
import { Avatar } from './bits';

export function Family({ ctx }: { ctx: Ctx }) {
  const [invites, setInvites] = useState<Invite[]>([]);
  const [addresses, setAddresses] = useState<string[]>([]);
  const [forName, setForName] = useState('');
  const [made, setMade] = useState<{ invite: Invite; links: string[] } | null>(null);
  const load = () =>
    get<{ invites: Invite[]; addresses: string[] }>('/api/invites').then((r) => {
      setInvites(r.invites);
      setAddresses(r.addresses);
    });
  useEffect(() => {
    void load();
  }, []);
  const copy = (t: string) =>
    navigator.clipboard?.writeText(t).then(
      () => ctx.say('Copied.'),
      () => ctx.say('Copy it by hand: this browser did not allow copying.'),
    );
  const members = [...ctx.members.values()];

  return (
    <div className="page narrow">
      <h1>Family</h1>
      <p className="muted">Invite each person on their own. They open the link on their phone, tablet or laptop while on your home Wi-Fi, pick a name and a passcode, and they are in.</p>
      <section className="card">
        <h3>Invite someone</h3>
        <form
          className="row wrap"
          onSubmit={(e) => {
            e.preventDefault();
            post<{ invite: Invite; links: string[] }>('/api/invites', forName.trim() ? { forName: forName.trim() } : {}).then(
              (r) => {
                setMade(r);
                setForName('');
                void load();
                ctx.refresh();
              },
              (err) => ctx.say((err as Error).message),
            );
          }}
        >
          <label className="field grow">
            Their name (optional, they can change it)
            <input value={forName} onChange={(e) => setForName(e.target.value)} placeholder="e.g. Anna" maxLength={24} />
          </label>
          <button className="btn primary">Create invitation</button>
        </form>
        {made ? (
          <div className="invite-made">
            <div className="eyebrow">Send them this</div>
            {made.links.length ? (
              made.links.map((l) => (
                <div key={l} className="row">
                  <code className="grow">{l}</code>
                  <button className="btn" onClick={() => void copy(l)}>
                    Copy link
                  </button>
                </div>
              ))
            ) : (
              <p className="warn small">This Mac has no network address right now. Connect it to your Wi-Fi.</p>
            )}
            <p className="small muted">
              Or they open {addresses[0] ?? 'the community address'}/join and type the code <b className="code">{made.invite.code}</b>. It works once and expires in 7 days.
            </p>
          </div>
        ) : null}
      </section>
      {invites.length ? (
        <section className="card">
          <h3>Waiting to be used</h3>
          {invites.map((i) => (
            <div key={i.code} className="row line">
              <span className="code">{i.code}</span>
              <span className="grow">{i.forName ?? 'anyone'}</span>
              <span className="muted small">expires {when(i.expiresAt)}</span>
              <button className="link small" onClick={() => del(`/api/invites/${i.code}`).then(load)}>
                Cancel
              </button>
            </div>
          ))}
        </section>
      ) : null}
      <section className="card">
        <h3>Members · {members.length}</h3>
        {members.map((m) => (
          <div key={m.id} className="row line">
            <Avatar m={m} />
            <span className="grow">
              <b>{m.name}</b> <span className="muted small">{m.role === 'owner' ? 'owner' : `joined ${when(m.createdAt)}`}</span>
            </span>
            {ctx.online.has(m.id) ? <span className="ok small">online</span> : null}
            {m.role !== 'owner' ? (
              <button
                className="link small"
                onClick={() => {
                  if (confirm(`Remove ${m.name}? They are signed out and cannot sign in again. Their posts stay.`)) void del(`/api/members/${m.id}`).then(() => ctx.refresh());
                }}
              >
                Remove
              </button>
            ) : null}
          </div>
        ))}
      </section>
    </div>
  );
}
