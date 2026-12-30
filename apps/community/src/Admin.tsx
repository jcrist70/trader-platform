/**
 * Admin (0.23.0, owner only): members (a new passcode, 2-step reset, sign out everywhere, paper or live, remove),
 * everyone's sign-ins, their services and data sharing, the coach per person, the site's certificate, and the
 * audit trail of what you and the members changed.
 */
import { useEffect, useState } from 'react';
import { call, del, get, post, put, when } from './api';
import type { Ctx } from './App';
import { Avatar } from './bits';
import { CoachPeople } from './CoachPeople';
import { Cells } from './Family';

interface AdminMember {
  id: string;
  name: string;
  role: 'owner' | 'member';
  color: string;
  createdAt: string;
  mfa: { since: string; recoveryLeft: number } | null;
  signIns: number;
  lastSeen?: string;
}
interface SignIn {
  id: string;
  memberId: string;
  name: string;
  createdAt: string;
  lastSeen: string;
  mfaAt?: string;
  pending?: 'code' | 'enroll';
  current: boolean;
}
interface AuditEvent {
  ts: string;
  event: string;
  service: string;
  who?: string;
  detail: Record<string, unknown>;
}

export function Admin({ ctx }: { ctx: Ctx }) {
  return (
    <div className="page">
      <h1>Admin</h1>
      <Members ctx={ctx} />
      <SignIns ctx={ctx} />
      <Cells ctx={ctx} />
      <CoachPeople ctx={ctx} />
      <Certificate />
      <Audit />
    </div>
  );
}

function Members({ ctx }: { ctx: Ctx }) {
  const [rows, setRows] = useState<{ members: AdminMember[]; mfaRequired: boolean } | null>(null);
  const [live, setLive] = useState<Map<string, boolean>>(new Map());
  const [link, setLink] = useState<{ name: string; link: string } | null>(null);
  const load = () => {
    void get<{ members: AdminMember[]; mfaRequired: boolean }>('/api/admin/members').then(setRows, () => setRows(null));
    void get<{ cells: { user: string | null; live: boolean }[] }>('/c/cells').then((r) => setLive(new Map(r.cells.filter((c) => c.user).map((c) => [c.user!, c.live]))), () => undefined);
  };
  useEffect(load, []);
  if (!rows) return null;
  const say = (e: unknown) => ctx.say((e as Error).message);
  return (
    <section className="card">
      <h3>Members · {rows.members.length}</h3>
      <p className="muted small">2-step sign-in is {rows.mfaRequired ? 'required for everyone here' : 'each person’s choice here'}. Paper or live: live keys are not taken yet (paper first); the switch is kept for when they are.</p>
      {link ? (
        <div className="invite-made">
          <div className="eyebrow">Send {link.name} this link to choose a new passcode (once, within a day)</div>
          <div className="row">
            <code className="grow">{link.link}</code>
            <button className="btn primary" onClick={() => void navigator.clipboard?.writeText(link.link).then(() => ctx.say('Copied.'))}>
              Copy link
            </button>
          </div>
        </div>
      ) : null}
      {rows.members.map((m) => {
        const isOwner = m.role === 'owner';
        return (
          <div key={m.id} className="line">
            <div className="row wrap">
              <Avatar m={{ ...m, role: m.role }} />
              <span className="grow">
                <b>{m.name}</b> <span className="muted small">{isOwner ? 'owner' : `joined ${when(m.createdAt)}`}</span>
                <br />
                <span className="small">
                  {m.mfa ? <span className="ok">2-step on</span> : <span className={rows.mfaRequired ? 'warn' : 'muted'}>2-step off</span>}
                  {m.mfa ? <span className="muted"> · {m.mfa.recoveryLeft} recovery codes left</span> : null}
                  <span className="muted">
                    {' '}
                    · {m.signIns} sign-in{m.signIns === 1 ? '' : 's'}
                    {m.lastSeen ? ` · last seen ${when(m.lastSeen)}` : ''}
                  </span>
                </span>
              </span>
            </div>
            {!isOwner ? (
              <div className="row wrap small">
                <label className="row">
                  <input type="checkbox" checked={live.get(m.id) === true} onChange={(e) => void put(`/c/cells/${m.id}/policy`, { live: e.target.checked }).then(load, say)} /> live allowed
                </label>
                <button className="link small" title="A one-time link, valid a day, to choose a new passcode. Their name and 2-step stay." onClick={() => void post<{ links: string[] }>(`/api/members/${m.id}/reset`).then((r) => setLink({ name: m.name, link: r.links[0] ?? '' }), say)}>
                  New passcode
                </button>
                {m.mfa ? (
                  <button
                    className="link small"
                    title="For a lost phone: their 2-step goes, they are signed out, and they set it up again at their next sign-in."
                    onClick={() => {
                      if (confirm(`Reset ${m.name}'s 2-step? They are signed out and set it up again at their next sign-in.`)) void del(`/api/admin/members/${m.id}/mfa`).then(load, say);
                    }}
                  >
                    Reset 2-step
                  </button>
                ) : null}
                {m.signIns ? (
                  <button className="link small" onClick={() => void post<{ ended: number }>(`/api/admin/members/${m.id}/signout`).then((r) => (ctx.say(`Signed ${m.name} out of ${r.ended} device${r.ended === 1 ? '' : 's'}.`), load()), say)}>
                    Sign out everywhere
                  </button>
                ) : null}
                <button
                  className="link small"
                  onClick={() => {
                    if (confirm(`Remove ${m.name}? They are signed out and cannot sign in again. Their posts stay.`)) void del(`/api/members/${m.id}`).then(() => (ctx.refresh(), load()), say);
                  }}
                >
                  Remove
                </button>
              </div>
            ) : null}
          </div>
        );
      })}
    </section>
  );
}

function SignIns({ ctx }: { ctx: Ctx }) {
  const [rows, setRows] = useState<SignIn[] | null>(null);
  const load = () => get<{ sessions: SignIn[] }>('/api/admin/sessions').then((r) => setRows(r.sessions), () => setRows(null));
  useEffect(() => {
    void load();
  }, []);
  if (!rows) return null;
  return (
    <section className="card">
      <h3>Sign-ins · {rows.length}</h3>
      {rows.map((x) => (
        <div key={x.id} className="row line small">
          <span className="grow">
            <b>{x.name}</b> {x.current ? <span className="ok">this device</span> : null} {x.pending ? <span className="warn">{x.pending === 'code' ? 'waiting for the 2-step code' : 'setting up 2-step'}</span> : null}
            <br />
            <span className="muted">
              signed in {when(x.createdAt)} · last seen {when(x.lastSeen)}
              {x.mfaAt ? ` · last code ${when(x.mfaAt)}` : ''}
            </span>
          </span>
          {!x.current ? (
            <button className="link small" onClick={() => void del(`/api/admin/sessions/${x.id}`).then(load, (e) => ctx.say((e as Error).message))}>
              Sign out
            </button>
          ) : null}
        </div>
      ))}
    </section>
  );
}

function Certificate() {
  const [c, setC] = useState<{ host?: string; issuer?: string; validTo?: string; daysLeft?: number; ok?: boolean; error?: string } | null>(null);
  useEffect(() => {
    void get<NonNullable<typeof c>>('/api/admin/certificate').then(setC, (e) => setC({ error: (e as Error).message }));
  }, []);
  if (!c) return null;
  return (
    <section className="card">
      <h3>The site’s certificate</h3>
      {c.validTo ? (
        <p className="small">
          <b>{c.host}</b>: {c.ok ? <span className="ok">trusted</span> : <span className="warn">not trusted ({c.error})</span>}, from {c.issuer ?? 'unknown'}, valid until {new Date(c.validTo).toLocaleDateString()} (
          <span className={(c.daysLeft ?? 0) < 20 ? 'warn' : 'ok'}>{c.daysLeft} days</span>). Let's Encrypt renews it by itself on WEB1 (certbot) about 30 days before; to check by hand there:{' '}
          <code>sudo certbot renew --dry-run</code>.
        </p>
      ) : (
        <p className="small muted">{c.error}</p>
      )}
    </section>
  );
}

const LABEL: Record<string, string> = {
  owner_setup: 'owner passcode set',
  setup_code: 'owner reset code made',
  member_joined: 'joined',
  member_removed: 'removed',
  invite_made: 'invitation made',
  invite_revoked: 'invitation withdrawn',
  passcode_reset_link: 'new-passcode link made',
  passcode_reset: 'chose a new passcode (link)',
  passcode_changed: 'changed passcode',
  signout_others: 'signed out other devices',
  session_revoked: 'sign-in ended by the owner',
  mfa_on: '2-step turned on',
  mfa_off: '2-step turned off',
  mfa_reset: '2-step reset',
  mfa_failed: 'wrong 2-step code',
  mfa_recovery_used: 'recovery code used',
  mfa_recovery_new: 'new recovery codes',
  coach_key_set: 'coach key added (owner)',
  coach_key_removed: 'coach key removed (owner)',
  coach_owner_key_use: 'coach: use of the owner’s key changed',
  coach_member_key_set: 'coach key added',
  coach_member_key_removed: 'coach key removed',
  keys_set: 'Alpaca paper account added',
  keys_removed: 'Alpaca paper account removed',
  keys_refused: 'Alpaca key refused',
  share_on: 'market data shared',
  share_off: 'market data sharing stopped',
  policy_set: 'paper/live changed',
  cell_restart: 'services restarted',
  cell_stop: 'services stopped',
  support_start: 'owner support visit',
};

function Audit() {
  const [rows, setRows] = useState<AuditEvent[] | null>(null);
  const [all, setAll] = useState(false);
  useEffect(() => {
    void call<{ events: AuditEvent[] }>('GET', '/api/admin/audit').then((r) => setRows(r.events), () => setRows(null));
  }, []);
  if (!rows) return null;
  const shown = all ? rows : rows.slice(0, 40);
  return (
    <section className="card">
      <h3>Audit · what changed</h3>
      <p className="muted small">From the platform's own logs: keys and passcodes are never in them.</p>
      {shown.map((e, i) => {
        const extra = Object.entries(e.detail)
          .filter(([k, v]) => !['member', 'name'].includes(k) && v !== null && v !== undefined)
          .map(([k, v]) => `${k} ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
          .join(' · ');
        return (
          <div key={i} className="row line small">
            <span className="muted" style={{ minWidth: 130 }}>
              {new Date(e.ts).toLocaleString()}
            </span>
            <span className="grow">
              <b>{e.who ?? (e.detail.name as string | undefined) ?? ''}</b> {LABEL[e.event] ?? e.event}
              {extra ? <span className="muted"> · {extra}</span> : null}
            </span>
          </div>
        );
      })}
      {rows.length > 40 && !all ? (
        <button className="link small" onClick={() => setAll(true)}>
          All {rows.length}
        </button>
      ) : null}
    </section>
  );
}
