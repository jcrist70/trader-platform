/** Family (0.18.0, owner only): invite people and manage members. */
import { useEffect, useState } from 'react';
import { del, get, post, put, when, type Invite } from './api';
import type { Ctx } from './App';
import { Avatar } from './bits';

export function Family({ ctx }: { ctx: Ctx }) {
  const [invites, setInvites] = useState<Invite[]>([]);
  const [addresses, setAddresses] = useState<string[]>([]);
  const [hosted, setHosted] = useState(false);
  const [resetLink, setResetLink] = useState<{ name: string; link: string } | null>(null);
  const [forName, setForName] = useState('');
  const [made, setMade] = useState<{ invite: Invite; links: string[] } | null>(null);
  const load = () =>
    get<{ invites: Invite[]; addresses: string[]; hosted?: boolean }>('/api/invites').then((r) => {
      setInvites(r.invites);
      setAddresses(r.addresses);
      setHosted(r.hosted === true);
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
      <p className="muted">
        Invite each person on their own. They open the link on their phone, tablet or laptop{hosted ? ', from anywhere' : ' while on your home Wi-Fi'}, pick a name and a passcode, and they are in.
      </p>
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
              made.links.map((l, i) => (
                <div key={l}>
                  {i === 1 && <div className="small muted mt">If that one does not open, one of these may:</div>}
                  <div className="row">
                    <code className="grow">{l}</code>
                    <button className={i === 0 ? 'btn primary' : 'btn'} onClick={() => void copy(l)}>
                      Copy link
                    </button>
                  </div>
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
              <span className="grow">
                {i.forName ?? 'anyone'}
                {i.resetFor ? <span className="muted small"> · new passcode</span> : null}
              </span>
              <span className="muted small">expires {when(i.expiresAt)}</span>
              {addresses[0] && (
                <button className="link small" onClick={() => void copy(`${addresses[0]}/join?code=${i.code}`)}>
                  Copy link
                </button>
              )}
              <button className="link small" onClick={() => del(`/api/invites/${i.code}`).then(load)}>
                Cancel
              </button>
            </div>
          ))}
        </section>
      ) : null}
      <CoachForMembers ctx={ctx} />
      <Cells ctx={ctx} />
      {hosted ? null : (
      <details className="card help-card">
        <summary>
          <b>The link does not open on their device?</b>
        </summary>
        <ol className="small">
          <li>
            They must be on <b>your home Wi-Fi</b>, not mobile data and not a guest network (guest networks keep devices from seeing each other).
          </li>
          <li>
            The Mac's firewall may be stopping it. On the Mac: System Settings → Network → Firewall → Options. If <b>node</b> is listed as <i>Block incoming connections</i>, set it to <i>Allow</i>; if it is not listed, press + and add it, or turn the firewall off at home. Then restart the platform.
          </li>
          <li>
            Try the other addresses above, one at a time. This Mac's addresses now:{' '}
            {addresses.length ? addresses.map((a) => <code key={a}>{a} </code>) : <span className="warn">none: the Mac is not on a network</span>}
          </li>
          <li>The Mac must be awake with the platform running (<code>pnpm dev</code>).</li>
        </ol>
      </details>
      )}
      <section className="card">
        <h3>Members · {members.length}</h3>
        {resetLink ? (
          <div className="invite-made">
            <div className="eyebrow">Send {resetLink.name} this link to choose a new passcode (once, within a day)</div>
            <div className="row">
              <code className="grow">{resetLink.link}</code>
              <button className="btn primary" onClick={() => void copy(resetLink.link)}>
                Copy link
              </button>
            </div>
          </div>
        ) : null}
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
                title="A one-time link, valid a day, to choose a new passcode. Their name stays."
                onClick={() =>
                  void post<{ links: string[] }>(`/api/members/${m.id}/reset`).then(
                    (r) => {
                      setResetLink({ name: m.name, link: r.links[0] ?? '' });
                      void load();
                    },
                    (err) => ctx.say((err as Error).message),
                  )
                }
              >
                New passcode
              </button>
            ) : null}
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

interface CellRow {
  user: string | null;
  name: string;
  running: boolean;
  keys: boolean;
  live: boolean;
  share?: boolean;
  data?: 'own' | 'shared' | 'none';
  lastUsed?: string;
}

/**
 * Everyone's own services (0.20.0, ADR-0027): each person's cell, started when they open a tool and stopped when
 * idle. The owner can restart or stop one, and open a member's tools to help them (support: looking only until you
 * confirm a change; the member sees every visit).
 */
function Cells({ ctx }: { ctx: Ctx }) {
  const [rows, setRows] = useState<{ cells: CellRow[]; members: { user: string; name: string }[] } | null>(null);
  const load = () => get<{ cells: CellRow[]; members: { user: string; name: string }[] }>('/c/cells').then(setRows, () => setRows(null));
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 5000);
    return () => clearInterval(t);
  }, []);
  if (!rows) return null;
  const share = (user: string, on: boolean) =>
    post(`/c/cells/${user}/share`, { on }).then(
      () => {
        ctx.say(on ? 'Your market data is shared with them; their services restarted with it.' : 'Sharing stopped.');
        void load();
      },
      (e) => ctx.say((e as Error).message),
    );
  const shareBtn = (user: string, on: boolean) => (
    <button className="link small" onClick={() => void share(user, !on)} title={on ? 'They go back to their own key, or no market data' : 'Their Tutor, charts and tradeStat get market data through your Alpaca subscription'}>
      {on ? 'Stop sharing data' : 'Share my market data'}
    </button>
  );
  const help = (user: string) =>
    post('/c/support', { user }).then(
      () => ctx.go('tools'),
      (e) => ctx.say((e as Error).message),
    );
  return (
    <section className="card">
      <h3>Everyone's own services</h3>
      <p className="muted small">Each person has their own Live Trader, Tutor, tradeStat and data. Their services start when they open a tool and stop after 30 minutes unused.</p>
      <p className="muted small">
        <b>Market data:</b> someone without their own Alpaca key (or whose plan has no SIP) can use yours: <i>Share my market data</i>. Your key never leaves your services; theirs reach Alpaca through yours. Alpaca sells your plan to you as an individual, so sharing it may not be covered by your terms: your call.
      </p>
      {rows.cells.map((c) => (
        <div key={c.user ?? 'owner'} className="row line">
          <span className="grow">
            <b>{c.name}</b>{' '}
            <span className={`small ${c.running ? 'ok' : 'muted'}`}>{c.running ? 'running' : 'stopped'}</span>
            <span className="muted small">
              {' '}
              · {c.user ? (c.keys ? 'Alpaca paper key stored' : 'no Alpaca key yet') : 'your accounts (on the Mac)'} · {c.live ? 'live allowed' : 'paper only'}
              {c.user ? ` · market data: ${c.data === 'shared' ? 'yours, shared' : c.data === 'own' ? 'their own key' : 'none'}` : ''}
            </span>
          </span>
          {c.user && (
            <>
              {shareBtn(c.user, !!c.share)}
              <button className="link small" onClick={() => void help(c.user!)}>
                Help (open their tools)
              </button>
              <button className="link small" onClick={() => post(`/c/cells/${c.user}/restart`).then(load, (e) => ctx.say((e as Error).message))}>
                Restart
              </button>
              {c.running && (
                <button className="link small" onClick={() => post(`/c/cells/${c.user}/stop`).then(load, (e) => ctx.say((e as Error).message))}>
                  Stop
                </button>
              )}
            </>
          )}
        </div>
      ))}
      {rows.members.map((m) => (
        <div key={m.user} className="row line">
          <span className="grow">
            <b>{m.name}</b> <span className="muted small">has not opened a tool yet</span>
          </span>
          {shareBtn(m.user, false)}
          <button className="link small" onClick={() => void help(m.user)}>
            Help (open their tools)
          </button>
        </div>
      ))}
    </section>
  );
}

/**
 * The coach, per person (0.22.1): let someone use your Anthropic or OpenAI key, give them a key of their own, or
 * leave it to them to add theirs. Keys go in over https and are never shown again; only their last four characters.
 */
function CoachForMembers({ ctx }: { ctx: Ctx }) {
  type Mark = { by: 'self' | 'owner'; setAt: string; end: string };
  type Row = { id: string; use: Partial<Record<'anthropic' | 'openai', boolean>>; keys: Partial<Record<'anthropic' | 'openai', Mark>> };
  const [rows, setRows] = useState<Row[] | null>(null);
  const [ownerKeys, setOwnerKeys] = useState<{ anthropic: boolean; openai: boolean }>({ anthropic: false, openai: false });
  const [giving, setGiving] = useState<{ id: string; p: 'anthropic' | 'openai'; key: string } | null>(null);
  const load = () =>
    get<{ members: Row[]; ownerKeys: { anthropic: boolean; openai: boolean } }>('/api/members/ai').then(
      (r) => {
        setRows(r.members);
        setOwnerKeys(r.ownerKeys);
      },
      () => setRows(null),
    );
  useEffect(() => {
    void load();
  }, []);
  if (!rows?.length) return null;
  const NAME = { anthropic: 'Anthropic', openai: 'OpenAI' } as const;
  const say = (e: unknown) => ctx.say((e as Error).message);
  return (
    <section className="card">
      <h3>The coach, per person</h3>
      <p className="muted small">For each person and provider: let them use your key, give them a key of their own, or leave it to them (they can add their own in My account). Their own key always comes first.</p>
      {rows.map((r) => {
        const m = ctx.members.get(r.id);
        return (
          <div key={r.id} className="line">
            <b>{m?.name ?? r.id}</b>
            {(['anthropic', 'openai'] as const).map((p) => {
              const k = r.keys[p];
              return (
                <div key={p} className="row wrap small">
                  <span style={{ minWidth: 80 }}>{NAME[p]}</span>
                  <label className="row">
                    <input
                      type="checkbox"
                      checked={r.use[p] === true}
                      disabled={!ownerKeys[p]}
                      onChange={(e) => void put(`/api/members/${r.id}/ai`, { use: { [p]: e.target.checked } }).then(load, say)}
                    />
                    <span>{ownerKeys[p] ? 'may use my key' : 'you have no key yet'}</span>
                  </label>
                  <span className="grow muted">{k ? `${k.by === 'owner' ? 'a key you gave' : 'their own key'} ending ${k.end}` : ''}</span>
                  {k?.by === 'owner' ? (
                    <button className="link small" onClick={() => void del(`/api/members/${r.id}/ai-keys/${p}`).then(load, say)}>
                      Take back
                    </button>
                  ) : !k ? (
                    giving?.id === r.id && giving.p === p ? (
                      <>
                        <input type="password" value={giving.key} onChange={(e) => setGiving({ ...giving, key: e.target.value })} placeholder="their key" autoComplete="off" />
                        <button
                          className="btn"
                          disabled={!giving.key}
                          onClick={() =>
                            void put(`/api/members/${r.id}/ai-keys/${p}`, { key: giving.key.trim() }).then(() => {
                              setGiving(null);
                              void load();
                            }, say)
                          }
                        >
                          Give
                        </button>
                      </>
                    ) : (
                      <button className="link small" onClick={() => setGiving({ id: r.id, p, key: '' })}>
                        Give a key
                      </button>
                    )
                  ) : null}
                </div>
              );
            })}
          </div>
        );
      })}
    </section>
  );
}
