/**
 * Studies (0.17.0): trendstat through the stats service. Choose the data (a golden tape, or everything stored
 * for a feed), build trendstat's bars from it, then: see a day as trendstat sees it (its indicators, walks and
 * bounces on the candles), test its model against the shuffled null, or run any of its modules with its own
 * options. Every run's output, result and reports stay listed under Runs.
 *
 * Nothing here claims a prediction: a study's own words are shown, with its sample sizes; trendstat itself
 * refuses to trust a single day (validate: "thin for the sample size you need").
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { etTime, type Api, type Bar, type BuiltBars, type Job, type ModuleOption, type StatsStatus, type StudyModule, type Verdict } from './api';
import { Chart, type Line, type Span } from './Chart';

type DataKey = string; // 'sip' | 'iex' | 'golden:<id>'
const dataOf = (k: DataKey): { golden?: string; feed?: 'iex' | 'sip' } => (k.startsWith('golden:') ? { golden: k.slice(7) } : { feed: k as 'iex' | 'sip' });
const jobData = (j: Job): DataKey => (j.golden ? `golden:${j.golden}` : (j.feed ?? ''));
const LINE_STYLE: Record<string, { color: string; dashed?: boolean; label: string }> = {
  ema9: { color: '#facc15', label: 'EMA9' },
  ema20: { color: '#7dd3fc', dashed: true, label: 'EMA20' },
  ema50: { color: '#ef4444', label: 'EMA50' },
  bb_up: { color: '#94a3b8', dashed: true, label: 'BB20 upper' },
  bb_mid: { color: '#64748b', dashed: true, label: 'BB20 middle' },
  bb_dn: { color: '#94a3b8', dashed: true, label: 'BB20 lower' },
  vwap: { color: '#3b82f6', label: 'VWAP' },
};

interface MarksDay {
  day: string;
  bars: Bar[];
  walks: { side: string; from: string; to: string; bars: number; atr_move: number; ret_pct: number }[];
  bounces: { side: string; from: string; to: string; bars: number; atr_move: number }[];
  lines: string[];
}

export function StudiesPage({ api, say }: { api: Api; say: (m: string | null) => void }) {
  const [status, setStatus] = useState<StatsStatus | null>(null);
  const [golden, setGolden] = useState<{ id: string; feed: string; day: string; symbols: string[] }[]>([]);
  const [built, setBuilt] = useState<BuiltBars>({});
  const [data, setData] = useState<DataKey>('');
  const [jobs, setJobs] = useState<Job[]>([]);
  const [mods, setMods] = useState<StudyModule[] | null>(null);
  const [openJob, setOpenJob] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);

  const refresh = async () => {
    try {
      const [j, b, st] = await Promise.all([api.jobs(), api.builtBars(), api.stats()]);
      setJobs(j);
      setBuilt(b);
      setStatus(st);
    } catch (e) {
      say(`Stats service: ${(e as Error).message}`);
    }
  };
  useEffect(() => {
    if (!api.hasStats) return;
    void (async () => {
      try {
        setStatus(await api.stats());
        const r = await api.replayInfo();
        setGolden(r.golden);
        setData((d) => d || (r.golden.length ? `golden:${r.golden[r.golden.length - 1]!.id}` : 'sip'));
      } catch (e) {
        say(`Stats service: ${(e as Error).message}`);
      }
      await refresh();
      api.modules().then(
        (m) => setMods(m.modules),
        (e) => say(`Modules: ${(e as Error).message}`),
      );
    })();
  }, []);
  const busy = jobs.some((j) => j.state === 'queued' || j.state === 'running');
  useEffect(() => {
    window.clearInterval(timer.current);
    if (busy) timer.current = window.setInterval(() => void refresh(), 1500);
    return () => window.clearInterval(timer.current);
  }, [busy]);

  const run = async (req: Parameters<Api['run']>[0]) => {
    try {
      const j = await api.run(req);
      setOpenJob(j.id);
      await refresh();
      return j;
    } catch (e) {
      say(`Run: ${(e as Error).message}`);
      return undefined;
    }
  };

  if (!api.hasStats) return <div className="page"><p className="muted">The stats service is not connected. Start it (<code>pnpm dev</code> starts it), then open this page again with <code>pnpm stat</code>.</p></div>;

  const builtHere = built[data] ?? {};
  const symbols = Object.keys(builtHere).sort();
  const forData = jobs.filter((j) => jobData(j) === data);
  return (
    <div className="page">
      <section className="bar">
        <h2>Studies</h2>
        <span className="small muted">
          Trend Stats · trendstat {status?.source.commit ?? '…'} · Python {status?.python.ok ? status.python.version ?? 'ok' : <span className="bad">{status?.python.message ?? 'not found'}</span>} · {status ? `${status.jobs.total} runs` : ''}
        </span>
      </section>

      <section className="panel">
        <h3>1 · Data</h3>
        <div className="row">
          <label>
            Run on{' '}
            <select value={data} onChange={(e) => setData(e.target.value)}>
              {golden.map((g) => (
                <option key={g.id} value={`golden:${g.id}`}>
                  Golden tape {g.day} {g.feed.toUpperCase()} ({g.symbols.join(', ')}) — frozen, checked by hash
                </option>
              ))}
              <option value="sip">Every SIP day stored</option>
              <option value="iex">Every IEX day stored</option>
            </select>
          </label>
          <button onClick={() => void run({ kind: 'tapes', ...dataOf(data) })}>Build Trend Stats bars</button>
          <button className="ghost" onClick={() => void run({ kind: 'tapes', ...dataOf(data), partial: true })} title="Also days the recording does not cover from 09:30 to 16:00">
            … including partial days
          </button>
        </div>
        {symbols.length ? (
          <table className="grid small">
            <thead>
              <tr>
                <th>Symbol</th>
                <th>Days built</th>
                <th>Whole session</th>
                <th>Unrecorded</th>
              </tr>
            </thead>
            <tbody>
              {symbols.map((s) => (
                <tr key={s}>
                  <td>{s}</td>
                  <td>
                    {builtHere[s]!.length} ({builtHere[s]!.map((d) => d.day).join(', ')})
                  </td>
                  <td>
                    {builtHere[s]!.filter((d) => d.complete).length} of {builtHere[s]!.length}
                  </td>
                  <td className="muted">{builtHere[s]!.map((d) => (d.gapSeconds != null ? `${d.day.slice(5)}: ${d.gapSeconds < 60 ? `${d.gapSeconds.toFixed(0)} s` : `${Math.round(d.gapSeconds / 60)} min`}` : '')).filter(Boolean).slice(-6).join(' · ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted small">No Trend Stats bars built for this data yet: Build Trend Stats bars first (one run; it reads the store, nothing is fetched).</p>
        )}
        {symbols.length && symbols.every((s) => builtHere[s]!.length < 20) ? <p className="small warn">Trend Stats' own check wants many days: with {Math.max(...symbols.map((s) => builtHere[s]!.length))} day(s), validate says "thin for the sample size you need" and walk-forward has no folds. Descriptive studies (walks) still run.</p> : null}
      </section>

      <WalksPanel api={api} data={data} symbols={symbols} builtHere={builtHere} jobs={forData} run={run} />
      <ProofPanel data={data} jobs={jobs} run={run} />
      <ModulesPanel mods={mods} data={data} run={run} />
      <RunsPanel api={api} jobs={jobs} open={openJob} setOpen={setOpenJob} />
    </div>
  );
}

function WalksPanel({ api, data, symbols, builtHere, jobs, run }: { api: Api; data: DataKey; symbols: string[]; builtHere: BuiltBars[string]; jobs: Job[]; run: (r: Parameters<Api['run']>[0]) => Promise<Job | undefined> }) {
  const [symbol, setSymbol] = useState('RGTI');
  const [day, setDay] = useState('');
  const [minLen, setMinLen] = useState(5);
  const [minAtr, setMinAtr] = useState(1);
  const [show, setShow] = useState<Record<string, boolean>>({ ema9: true, ema20: true, ema50: true, bb_up: true, bb_mid: false, bb_dn: true, vwap: true, walks: true, bounces: false });
  useEffect(() => {
    if (symbols.length && !symbols.includes(symbol)) setSymbol(symbols[0]!);
  }, [symbols.join()]);
  const days = (builtHere?.[symbol] ?? []).map((d) => d.day);
  useEffect(() => {
    if (days.length && !days.includes(day)) setDay(days[days.length - 1]!);
  }, [days.join()]);
  const latest = jobs.find((j) => j.module === 'tpstats.marks' && j.state === 'done' && (j.args ?? []).includes(symbol));
  const running = jobs.find((j) => j.module === 'tpstats.marks' && (j.state === 'queued' || j.state === 'running'));
  const result = latest?.result as { days?: MarksDay[]; options?: { min_len: number; min_atr: number } } | undefined;
  const d = result?.days?.find((x) => x.day === day) ?? result?.days?.[result.days.length - 1];
  const lines = useMemo((): Line[] => (d ? d.lines.filter((l) => show[l]).map((l) => ({ name: l, color: LINE_STYLE[l]?.color ?? '#888', ...(LINE_STYLE[l]?.dashed ? { dashed: true } : {}), points: d.bars.map((b) => ({ t: b.t, v: b[l] as number | null })) })) : []), [d, show]);
  const spans = useMemo((): Span[] => (d ? [...(show.walks ? d.walks.map((w) => ({ from: w.from, to: w.to, color: w.side === 'up' ? 'rgba(61,214,140,0.16)' : 'rgba(240,113,120,0.16)' })) : []), ...(show.bounces ? d.bounces.map((w) => ({ from: w.from, to: w.to, color: 'rgba(148,163,184,0.16)' })) : [])] : []), [d, show]);
  const go = () => void run({ kind: 'module', module: 'tpstats.marks', ...dataOf(data), args: ['--symbol', symbol, ...(day ? ['--day', day] : []), '--min-len', String(minLen), '--min-atr', String(minAtr)] });
  return (
    <section className="panel">
      <h3>2 · A day as Trend Stats sees it: walks and bounces</h3>
      <p className="small muted">
        Trend Stats' own indicators and its walk finder (qflow.walks), unchanged: a walk is at least {minLen} bars holding one side of EMA9 with EMA9 moving that way, covering at least {minAtr} ATR; a bounce is ≥3 EMA9 crossings with under 0.5 ATR of progress. Found after the fact: a description, not a signal.
      </p>
      <div className="row">
        <select value={symbol} onChange={(e) => setSymbol(e.target.value)} disabled={!symbols.length}>
          {(symbols.length ? symbols : ['RGTI']).map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        <select value={day} onChange={(e) => setDay(e.target.value)} disabled={!days.length}>
          {days.map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
        <label className="small">
          min bars <input type="number" min={2} value={minLen} onChange={(e) => setMinLen(Number(e.target.value) || 5)} style={{ width: 52 }} />
        </label>
        <label className="small">
          min ATR <input type="number" min={0.1} step={0.1} value={minAtr} onChange={(e) => setMinAtr(Number(e.target.value) || 1)} style={{ width: 52 }} />
        </label>
        <button onClick={go} disabled={!symbols.length || !!running}>
          {running ? 'Running…' : 'Run'}
        </button>
        {latest ? <span className="small muted">from run {latest.id} ({etTime(latest.endedAt)})</span> : null}
      </div>
      {d ? (
        <>
          <div className="row small">
            {[...d.lines, 'walks', 'bounces'].map((l) => (
              <label key={l} className="chip" style={{ borderColor: LINE_STYLE[l]?.color ?? (l === 'walks' ? '#3dd68c' : '#94a3b8') }}>
                <input type="checkbox" checked={!!show[l]} onChange={(e) => setShow({ ...show, [l]: e.target.checked })} /> {LINE_STYLE[l]?.label ?? l}
              </label>
            ))}
          </div>
          <Chart bars={d.bars} lines={lines} spans={spans} height={400} />
          <p className="small">
            {symbol} {d.day}: {d.bars.length} bars, <b>{d.walks.length} walks</b> ({d.walks.filter((w) => w.side === 'up').length} up, {d.walks.filter((w) => w.side === 'down').length} down), {d.bounces.length} bounces. One day: a sample of {d.walks.length}, too few to generalise from.
          </p>
          <table className="grid small">
            <thead>
              <tr>
                <th>Walk</th>
                <th>From – to (ET)</th>
                <th className="num">Bars</th>
                <th className="num">ATR</th>
                <th className="num">Move</th>
              </tr>
            </thead>
            <tbody>
              {d.walks.map((w) => (
                <tr key={w.from}>
                  <td className={w.side === 'up' ? 'ok' : 'bad'}>{w.side}</td>
                  <td>
                    {etTime(w.from)} – {etTime(w.to)}
                  </td>
                  <td className="num">{w.bars}</td>
                  <td className="num">{w.atr_move?.toFixed(2)}</td>
                  <td className="num">{w.ret_pct > 0 ? '+' : ''}{w.ret_pct?.toFixed(2)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : (
        <p className="muted small">{symbols.length ? 'Run it to draw the day.' : 'Build Trend Stats bars first (1 · Data).'}</p>
      )}
    </section>
  );
}

function VerdictCard({ title, v, expect }: { title: string; v?: Verdict; expect: string }) {
  return (
    <div className="tile wide">
      <div className="label">{title}</div>
      {v ? (
        <>
          <div className={`value ${v.noFolds ? 'muted' : v.passed ? 'ok' : 'bad'}`}>{v.noFolds ? 'no usable folds' : (v.verdict ?? 'no verdict printed')}</div>
          <div className="sub">
            {v.excessBps != null ? `excess EV ${v.excessBps} bps · folds positive ${v.foldsPositive} · mean AUC ${v.auc}` : v.noFolds ? 'too few days for a walk-forward test' : ''}
          </div>
        </>
      ) : (
        <div className="sub">not run on this data yet</div>
      )}
      <div className="sub muted">{expect}</div>
    </div>
  );
}

function ProofPanel({ data, jobs, run }: { data: DataKey; jobs: Job[]; run: (r: Parameters<Api['run']>[0]) => Promise<Job | undefined> }) {
  const mine = jobs.filter((j) => jobData(j) === data && j.module === 'qflow.train' && (j.state === 'done' || j.state === 'failed'));
  const sig = mine.find((j) => !(j.args ?? []).includes('--shuffle'));
  const nul = mine.find((j) => (j.args ?? []).includes('--shuffle'));
  const smoke = jobs.find((j) => j.kind === 'smoke' && (j.state === 'done' || j.state === 'failed'));
  const going = jobs.some((j) => (j.module === 'qflow.train' || j.kind === 'smoke' || j.module === 'qflow.build') && (j.state === 'queued' || j.state === 'running'));
  const tr = (j?: Job) => (j?.result?.train as Verdict | undefined) ?? (j ? { passed: false, verdict: j.error ?? 'failed' } : undefined);
  return (
    <section className="panel">
      <h3>3 · Signal against its shuffled null</h3>
      <p className="small muted">Trend Stats' test of its own model: build the events, train walk-forward (training never after the test block), then train again on shuffled labels. Something is only worth a look when the signal survives walk-forward and the null says NOT AN EDGE. The synthetic proof checks the harness itself: it must find a planted signal and reject the shuffle.</p>
      <div className="row">
        <button
          disabled={going}
          onClick={async () => {
            await run({ kind: 'module', module: 'qflow.build', ...dataOf(data) });
            await run({ kind: 'module', module: 'qflow.train', ...dataOf(data) });
            await run({ kind: 'module', module: 'qflow.train', ...dataOf(data), args: ['--shuffle'] });
          }}
        >
          Build, train, train the null
        </button>
        <button className="ghost" disabled={going} onClick={() => void run({ kind: 'smoke' })}>
          Synthetic proof
        </button>
      </div>
      <div className="tiles">
        <VerdictCard title="Signal (walk-forward)" v={tr(sig)} expect="should survive walk-forward" />
        <VerdictCard title="Shuffled null" v={tr(nul)} expect="should say NOT AN EDGE" />
        <VerdictCard title="Synthetic proof: planted signal" v={smoke?.smoke?.signal} expect="must survive" />
        <VerdictCard title="Synthetic proof: shuffled" v={smoke?.smoke?.null} expect="must be NOT AN EDGE" />
      </div>
    </section>
  );
}

function argsFor(opts: ModuleOption[], vals: Record<string, string | boolean>): string[] {
  const out: string[] = [];
  for (const o of opts) {
    const key = o.names.join(',');
    const v = vals[key];
    if (v === undefined || v === '' || v === false) continue;
    const flag = o.names.find((n) => n.startsWith('--')) ?? o.names[0]!;
    const many = o.nargs === '+' || o.nargs === '*';
    const parts = many ? String(v).split(/\s+/).filter(Boolean) : [String(v)];
    if (o.positional) out.push(...parts);
    else if (o.action === 'store_true' || o.action === 'store_false') out.push(flag);
    else out.push(flag, ...parts);
  }
  return out;
}

function ModulesPanel({ mods, data, run }: { mods: StudyModule[] | null; data: DataKey; run: (r: Parameters<Api['run']>[0]) => Promise<Job | undefined> }) {
  const [q, setQ] = useState('');
  const [reads, setReads] = useState('');
  const [sel, setSel] = useState<StudyModule | null>(null);
  const [vals, setVals] = useState<Record<string, string | boolean>>({});
  const list = (mods ?? []).filter((m) => m.runnable && (!q || `${m.module} ${m.summary}`.toLowerCase().includes(q.toLowerCase())) && (!reads || m.reads.includes(reads)));
  useEffect(() => setVals({}), [sel]);
  const args = sel ? argsFor(sel.options, vals) : [];
  return (
    <section className="panel">
      <h3>4 · Every Trend Stats module</h3>
      <div className="row">
        <input placeholder="Search modules" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={reads} onChange={(e) => setReads(e.target.value)}>
          <option value="">Reads anything</option>
          <option value="bars">Reads bars</option>
          <option value="ledgers">Reads your ledgers</option>
          <option value="raw prints">Reads raw prints</option>
        </select>
        <span className="small muted">{mods ? `${list.length} of ${mods.filter((m) => m.runnable).length} runnable` : 'reading…'}</span>
      </div>
      <div className="modules">
        <ul className="list">
          {list.map((m) => (
            <li key={m.module} className={sel?.module === m.module ? 'sel' : ''} onClick={() => setSel(m)} title={m.summary}>
              <b>{m.module.replace(/^qflow\./, '')}</b>
              {m.refused ? <span className="badge warn">refused</span> : null}
              {m.reads.includes('ledgers') ? <span className="badge">ledgers</span> : null}
              <div className="small muted clip">{m.summary}</div>
            </li>
          ))}
        </ul>
        {sel ? (
          <div className="moduleView">
            <h4>{sel.module}</h4>
            <div className="small">
              reads: {sel.reads.join(', ') || 'nothing from the data folder'} {sel.reads.includes('ledgers') ? <span className="warn">— your trade ledgers are not exported to Trend Stats yet; this one may stop for lack of them</span> : null}
              {sel.reads.includes('raw prints') ? <span className="warn"> — raw prints are not exported to Trend Stats yet</span> : null}
            </div>
            {sel.options.length ? (
              <div className="form">
                {sel.options.map((o) => {
                  const key = o.names.join(',');
                  const label = o.names.join(' ');
                  return (
                    <label key={key} title={o.help ?? ''}>
                      <span className="optName">{label}</span>
                      {o.action === 'store_true' || o.action === 'store_false' ? (
                        <input type="checkbox" checked={!!vals[key]} onChange={(e) => setVals({ ...vals, [key]: e.target.checked })} />
                      ) : o.choices ? (
                        <select value={String(vals[key] ?? '')} onChange={(e) => setVals({ ...vals, [key]: e.target.value })}>
                          <option value="">{o.default != null ? `default: ${String(o.default)}` : o.positional ? 'choose' : '—'}</option>
                          {o.choices.map((c) => (
                            <option key={String(c)}>{String(c)}</option>
                          ))}
                        </select>
                      ) : (
                        <input value={String(vals[key] ?? '')} placeholder={o.default != null ? `default: ${String(o.default)}` : o.positional ? 'required' : ''} onChange={(e) => setVals({ ...vals, [key]: e.target.value })} />
                      )}
                      {o.help ? <span className="small muted">{o.help}</span> : null}
                    </label>
                  );
                })}
              </div>
            ) : (
              <p className="small muted">No options.</p>
            )}
            <div className="row">
              <button disabled={!!sel.refused} onClick={() => void run({ kind: 'module', module: sel.module, ...dataOf(data), args })}>
                Run on this data
              </button>
              <code className="small">
                python -m {sel.module} {args.join(' ')}
              </code>
            </div>
            {sel.refused ? <p className="warn small">{sel.refused}</p> : null}
            <pre className="doc">{sel.doc || '(no description)'}</pre>
          </div>
        ) : (
          <p className="muted small">Pick a module to see what it does and its options.</p>
        )}
      </div>
    </section>
  );
}

function RunsPanel({ api, jobs, open, setOpen }: { api: Api; jobs: Job[]; open: string | null; setOpen: (id: string | null) => void }) {
  const job = jobs.find((j) => j.id === open) ?? null;
  const [out, setOut] = useState('');
  const [report, setReport] = useState<{ path: string; url?: string; text?: string } | null>(null);
  useEffect(() => {
    setOut('');
    setReport(null);
    if (job && (job.state === 'done' || job.state === 'failed')) api.output(job.id).then(setOut, () => setOut(''));
  }, [open, job?.state]);
  const openReport = async (path: string) => {
    if (/\.(png|svg)$/i.test(path)) setReport({ path, url: await api.reportUrl(path) });
    else setReport({ path, text: await api.reportText(path) });
  };
  return (
    <section className="panel">
      <h3>Runs</h3>
      <div className="modules">
        <ul className="list">
          {jobs.slice(0, 60).map((j) => (
            <li key={j.id} className={open === j.id ? 'sel' : ''} onClick={() => setOpen(j.id)}>
              <span className={`dot ${j.state}`} /> <b>{j.kind === 'module' ? j.module!.replace(/^qflow\./, '') : j.kind === 'tapes' ? 'build bars' : 'synthetic proof'}</b> <span className="small muted">{(j.args ?? []).join(' ')}</span>
              <div className="small muted">
                {j.golden ? `golden ${j.golden.slice(4, 14)}` : (j.feed?.toUpperCase() ?? '')} · {etTime(j.createdAt)} · {j.state}
              </div>
            </li>
          ))}
        </ul>
        {job ? (
          <div className="moduleView">
            <h4>
              {job.module ?? job.kind} <span className="small muted">{job.id}</span>
            </h4>
            <p className="small">
              {job.state}
              {job.step ? ` (${job.step})` : ''} · data {job.golden ? `golden ${job.golden}` : job.feed?.toUpperCase()} {job.error ? <span className="bad">· {job.error}</span> : null}
            </p>
            {job.reports?.length ? (
              <div className="row small">
                Reports:{' '}
                {job.reports.map((r) => (
                  <button key={r} className="link" onClick={() => void openReport(r)}>
                    {r}
                  </button>
                ))}
              </div>
            ) : null}
            {report ? report.url ? <img className="report" src={report.url} alt={report.path} /> : <pre className="out">{report.text}</pre> : null}
            <pre className="out">{out || job.tail.join('\n')}</pre>
          </div>
        ) : (
          <p className="muted small">Pick a run to see its output, result and reports.</p>
        )}
      </div>
    </section>
  );
}
