/**
 * Strategies (0.28.0, ADR-0029): what people shared, as the rules themselves with how they did, measured by the
 * platform on the same stored days for everyone; a copy for whoever wants one; and sharing one of your own. Your own
 * live in your own cell: this page asks it, and your browser carries a copy across.
 */
import { useCallback, useEffect, useState } from 'react';
import type { StoredStrategy, StrategyResult, StrategySpec } from '@tp/contracts';
import { describeSpec } from '../../agent/packages/strategies/src/describe';
import { ResultView, usd } from '../../agent/src/platform/ResultView';
import { del, get, post, when } from './api';
import type { Ctx } from './App';

/** A request to the person's own cell, through the gateway. */
export async function cell<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, { method, headers: { authorization: 'Bearer gateway', ...(method === 'POST' ? { 'x-tpc': '1' } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const j = (await r.json().catch(() => ({}))) as T & { detail?: string; error?: string };
  if (!r.ok) throw new Error(j.detail ?? j.error ?? (r.status === 503 ? 'Your own services are starting: try again in a few seconds.' : `Your services answered ${r.status}.`));
  return j;
}

interface Shared {
  id: string;
  memberId: string;
  sourceId: string;
  note: string;
  copies: number;
  versions: { version: number; sharedAt: string }[];
  latest: { version: number; sharedAt: string; spec: StrategySpec; result?: StrategyResult };
}

function One({ s, ctx, mine, open }: { s: Shared; ctx: Ctx; mine: StoredStrategy[]; open: boolean }) {
  const [more, setMore] = useState(open);
  const [busy, setBusy] = useState('');
  const { spec, result: r, version, sharedAt } = s.latest;
  const by = ctx.members.get(s.memberId);
  const me = s.memberId === ctx.me.id;
  const copied = mine.find((x) => x.from?.share === s.id);
  const act = (what: string, f: () => Promise<unknown>, done?: string) => {
    setBusy(what);
    void f().then(() => done && ctx.say(done), (e: Error) => ctx.say(e.message)).finally(() => setBusy(''));
  };
  return (
    <article className="card strat" id={s.id}>
      <header className="row wrap">
        <div className="grow">
          <h3>{spec.name}</h3>
          <div className="muted small">
            {me ? 'You' : (by?.name ?? 'Someone')} · version {version} · {when(sharedAt)}
            {s.copies ? ` · ${s.copies} cop${s.copies === 1 ? 'y' : 'ies'}` : ''}
          </div>
        </div>
        {r ? (
          <div className="strat-sum">
            <b className={r.all.net >= 0 ? 'ok' : 'loss'}>{usd(r.all.net)}</b>
            <span className="muted small">
              {r.all.trades} trades on {r.all.days} days of {r.symbol}
              {r.after ? ` · ${usd(r.after.net)} on the ${r.after.days} since it was shared` : ''}
            </span>
          </div>
        ) : (
          <span className="muted small">Not measured yet</span>
        )}
      </header>
      {s.note && <p>{s.note}</p>}
      {spec.description && <p className="muted">{spec.description}</p>}
      <ul className="strat-words">
        {describeSpec(spec).map((l) => (
          <li key={l}>{l}</li>
        ))}
        <li>{spec.qty.toLocaleString('en-US')} shares an entry.</li>
      </ul>
      {more && r && <ResultView r={r} savedWord="shared" />}
      <footer className="row wrap">
        {r && (
          <button className="btn small" onClick={() => setMore((x) => !x)} aria-expanded={more}>
            {more ? 'Less' : 'How it did'}
          </button>
        )}
        <button className="btn small" disabled={!!busy} onClick={() => act('measure', () => post(`/api/strategies/${s.id}/measure`, {}), 'Measured on every day there is by now')}>
          {busy === 'measure' ? 'Measuring…' : 'Measure again'}
        </button>
        {!me &&
          (copied && copied.from!.version >= version ? (
            <span className="muted small">You have a copy: {copied.spec.name}</span>
          ) : (
            <button
              className="btn small primary"
              disabled={!!busy}
              onClick={() =>
                act(
                  'copy',
                  async () => {
                    await cell('POST', '/v1/strategies', { spec: { ...spec, basedOn: s.id }, from: { share: s.id, name: by?.name ?? 'someone', version } });
                    await post(`/api/strategies/${s.id}/copied`, {});
                  },
                  'A copy is yours now: Trade Agent, under My strategies',
                )
              }
            >
              {copied ? `Copy version ${version}` : 'Copy to mine'}
            </button>
          ))}
        {(me || ctx.me.role === 'owner') && (
          <button className="link small" disabled={!!busy} onClick={() => confirm(`Stop sharing "${spec.name}"? Copies people made stay theirs.`) && act('del', () => del(`/api/strategies/${s.id}`), 'Not shared any more')}>
            Stop sharing
          </button>
        )}
      </footer>
    </article>
  );
}

export function Strategies({ ctx }: { ctx: Ctx }) {
  const [all, setAll] = useState<Shared[] | null>(null);
  const [mine, setMine] = useState<StoredStrategy[] | null>(null);
  const [cellErr, setCellErr] = useState('');
  const [pick, setPick] = useState(ctx.arg?.startsWith('my-') ? ctx.arg : '');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    void get<{ strategies: Shared[] }>('/api/strategies').then((r) => setAll(r.strategies), (e: Error) => ctx.say(e.message));
    void cell<{ strategies: StoredStrategy[] }>('GET', '/v1/strategies').then(
      (r) => {
        setMine(r.strategies);
        setCellErr('');
      },
      (e: Error) => setCellErr(e.message),
    );
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(load, [load]);
  // A member's own services start when they are first asked: look again until they answer.
  useEffect(() => {
    if (!cellErr) return;
    const t = setTimeout(load, 3000);
    return () => clearTimeout(t);
  }, [cellErr, load]);
  useEffect(() => ctx.on((e) => void (e.type === 'strategy' && load())), [ctx.on, load]); // eslint-disable-line react-hooks/exhaustive-deps

  const chosen = mine?.find((x) => x.id === pick);
  const before = chosen && all?.find((s) => s.memberId === ctx.me.id && s.sourceId === chosen.id);
  const same = !!before && before.latest.version >= chosen!.version;
  return (
    <div className="page">
      <h1>Strategies</h1>
      <p className="muted">
        Rules people built in Trade Agent. The numbers are the platform's own, measured on the same stored days for everyone. They say what would have happened on those days, not what will.
      </p>
      <section className="card">
        <h3>Share one of yours</h3>
        {mine === null ? (
          <p className="muted small">{cellErr || 'Looking at your strategies…'}</p>
        ) : mine.length === 0 ? (
          <p className="muted small">
            You have none yet. Build one in <a href="/agent" target="_blank" rel="noopener">Trade Agent</a>: copy a built-in and change it, or ask the coach there.
          </p>
        ) : (
          <>
            <div className="row wrap">
              <select aria-label="Which strategy" value={pick} onChange={(e) => setPick(e.target.value)}>
                <option value="">Choose…</option>
                {mine.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.spec.name} — version {x.version}
                  </option>
                ))}
              </select>
              <input className="grow" value={note} maxLength={1000} placeholder="A word about it (optional): the idea, when it struggles" onChange={(e) => setNote(e.target.value)} />
              <button
                className="btn primary"
                disabled={!chosen || same || busy}
                onClick={() => {
                  setBusy(true);
                  void post('/api/strategies', { sourceId: chosen!.id, version: chosen!.version, spec: chosen!.spec, note })
                    .then(() => {
                      ctx.say('Shared, with how it did');
                      setNote('');
                      load();
                    }, (e: Error) => ctx.say(e.message))
                    .finally(() => setBusy(false));
                }}
              >
                {busy ? 'Measuring and sharing…' : before && !same ? `Share version ${chosen!.version}` : 'Share'}
              </button>
            </div>
            {chosen && (
              <div className="strat-preview">
                <p className="muted small">
                  {same ? `Version ${chosen.version} is already shared.` : 'Everyone here will see its name, these rules, your note, and how it did on the stored days, good or bad:'}
                </p>
                <ul className="strat-words">
                  {describeSpec(chosen.spec).map((l) => (
                    <li key={l}>{l}</li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </section>
      {all?.length === 0 && <p className="muted">Nobody has shared one yet.</p>}
      {all?.map((s) => <One key={s.id} s={s} ctx={ctx} mine={mine ?? []} open={ctx.arg === s.id || ctx.arg === s.sourceId} />)}
    </div>
  );
}
