/**
 * The coach, per person (Admin): the owner's own row first. Whose key answers them (0.22.1): the owner's, one the
 * owner gives, or their own; how much of their other chats goes with each question (0.27.0); and what they used this
 * month, as the provider counted it. Keys go in over https and are never shown again; only their last four characters.
 */
import { useEffect, useState } from 'react';
import { del, get, put } from './api';
import type { Ctx } from './App';

type Prov = 'anthropic' | 'openai';
interface Mark {
  by: 'self' | 'owner';
  setAt: string;
  end: string;
}
interface Row {
  id: string;
  use: Partial<Record<Prov, boolean>>;
  keys: Partial<Record<Prov, Mark>>;
  /** Tokens of their other chats read with a question; null is no limit. */
  others: number | null;
  readsOthers: boolean;
  month: { questions: number; read: number; cached: number; written: number } | null;
}
const NAME: Record<Prov, string> = { anthropic: 'Anthropic', openai: 'OpenAI' };
const PRESETS = [0, 15_000, 50_000, 200_000];
const n = (x: number) => (x >= 1e6 ? `${(x / 1e6).toFixed(1)}M` : x >= 1000 ? `${Math.round(x / 1000)}k` : String(x));

function Others({ row, save }: { row: Row; save: (tokens: number | null) => void }) {
  const [own, setOwn] = useState<string | null>(row.others !== null && !PRESETS.includes(row.others) ? String(row.others) : null);
  return (
    <span className="row">
      <select
        aria-label="How much of their other chats the coach reads"
        value={own !== null ? 'own' : row.others === null ? 'all' : String(row.others)}
        onChange={(e) => {
          const v = e.target.value;
          if (v === 'own') return setOwn(String(row.others ?? 100_000));
          setOwn(null);
          save(v === 'all' ? null : Number(v));
        }}
      >
        <option value="all">No limit</option>
        <option value="0">None: each chat on its own</option>
        {PRESETS.slice(1).map((p) => (
          <option key={p} value={p}>
            Up to {n(p)} tokens
          </option>
        ))}
        <option value="own">Another limit…</option>
      </select>
      {own !== null && (
        <>
          <input type="number" min={0} step={1000} value={own} aria-label="Tokens" onChange={(e) => setOwn(e.target.value)} />
          <button className="btn small" disabled={!/^\d+$/.test(own)} onClick={() => save(Number(own))}>
            Set
          </button>
        </>
      )}
    </span>
  );
}

export function CoachPeople({ ctx }: { ctx: Ctx }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [ownerKeys, setOwnerKeys] = useState<Record<Prov, boolean>>({ anthropic: false, openai: false });
  const [giving, setGiving] = useState<{ id: string; p: Prov; key: string } | null>(null);
  const load = () =>
    get<{ owner?: Row; members: Row[]; ownerKeys: Record<Prov, boolean> }>('/api/members/ai').then(
      (r) => {
        setRows([...(r.owner ? [r.owner] : []), ...r.members]);
        setOwnerKeys(r.ownerKeys);
      },
      () => setRows(null),
    );
  useEffect(() => void load(), []);
  if (!rows?.length) return null;
  const say = (e: unknown) => ctx.say((e as Error).message);
  return (
    <section className="card">
      <h3>The coach, per person</h3>
      <p className="muted small">
        <b>Key:</b> let someone use yours, give them one, or leave it to them (My account). Their own key always comes first.{' '}
        <b>Other chats:</b> a chat always goes to the coach whole; this is how much of the person's other chats goes along, the most recent first. Anthropic keeps what it has just read, so asking again within five minutes costs a fraction.
      </p>
      {rows.map((r) => {
        const me = r.id === ctx.me.id;
        return (
          <div key={r.id} className="line coach-person">
            <div className="coach-person-head">
              <b>{ctx.members.get(r.id)?.name ?? r.id}</b>
              {me && <span className="muted small"> (you)</span>}
              <span className="muted small coach-use">
                {r.month ? `This month: ${r.month.questions} question${r.month.questions === 1 ? '' : 's'} · ${n(r.month.read)} tokens read${r.month.read ? ` (${Math.round((100 * r.month.cached) / r.month.read)}% cached)` : ''} · ${n(r.month.written)} written` : 'No questions this month'}
              </span>
            </div>
            <div className="coach-set">
              <span className="muted">Other chats</span>
              <Others key={String(r.others)} row={r} save={(others) => void put(`/api/members/${r.id}/ai`, { others }).then(() => load().then(() => ctx.say('Saved')), say)} />
              <span className="muted">{r.readsOthers ? '' : me ? 'you switched this off in My account' : 'switched off by them'}</span>
            </div>
            {(['anthropic', 'openai'] as const).map((p) => {
              const k = r.keys[p];
              if (me)
                return (
                  <div key={p} className="coach-set">
                    <span className="muted">{NAME[p]}</span>
                    <span>{ownerKeys[p] ? 'your key' : 'no key yet'}</span>
                    <button className="link" onClick={() => ctx.go('settings')}>
                      My account
                    </button>
                  </div>
                );
              return (
                <div key={p} className="coach-set">
                  <span className="muted">{NAME[p]}</span>
                  <label className="row">
                    <input type="checkbox" checked={r.use[p] === true} disabled={!ownerKeys[p]} onChange={(e) => void put(`/api/members/${r.id}/ai`, { use: { [p]: e.target.checked } }).then(load, say)} />
                    <span>{ownerKeys[p] ? 'may use my key' : 'you have no key yet'}</span>
                    {k ? <span className="muted">· {k.by === 'owner' ? 'a key you gave' : 'their own key'} ending {k.end}</span> : null}
                  </label>
                  {k?.by === 'owner' ? (
                    <button className="link" onClick={() => void del(`/api/members/${r.id}/ai-keys/${p}`).then(load, say)}>
                      Take back
                    </button>
                  ) : k ? (
                    <span />
                  ) : giving?.id === r.id && giving.p === p ? (
                    <span className="row">
                      <input type="password" value={giving.key} onChange={(e) => setGiving({ ...giving, key: e.target.value })} placeholder="their key" autoComplete="off" />
                      <button
                        className="btn small"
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
                    </span>
                  ) : (
                    <button className="link" onClick={() => setGiving({ id: r.id, p, key: '' })}>
                      Give a key
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        );
      })}
    </section>
  );
}
