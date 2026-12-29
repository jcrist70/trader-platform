/**
 * Practice (0.18.1, reworked in 0.18.2): a list of sessions with one clear "Start a session" card, and a session
 * screen with the candles, three big buttons (Long, Short, Flatten), the rules in plain words, the board and
 * your own trades, each with a button to share it.
 *
 * - On your own time: Play, Pause and a speed (1× to 60×) of your own; your clock only moves forward.
 * - Everyone at once: one clock, run by whoever opened the session.
 * - Made-up days are labelled so; recorded days are copied by the owner from the store (Add a recorded day).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CandlestickSeries, ColorType, HistogramSeries, LineSeries, LineStyle, createChart, createSeriesMarkers, type IChartApi, type IPriceLine, type ISeriesApi, type ISeriesMarkersPluginApi, type SeriesMarker, type SeriesType, type Time, type UTCTimestamp } from 'lightweight-charts';
import { COLORS, STUDIES, bollinger, dualVolume, ema, macd, vwap, type Bar, type StudyId } from './studies';
import { ApiError, get, initials, money, pct, post, type TradeCard } from './api';
import type { Ctx } from './App';
import { Avatar, Card } from './bits';
import { Coach } from './Coach';

interface Step {
  s: number;
  p: number | null;
  v: number;
  bid: number | null;
  ask: number | null;
  bv?: number;
  sv?: number;
}
interface Summary {
  id: string;
  name: string;
  kind: 'practice' | 'competition';
  pace: 'own' | 'together';
  dayKind: 'made-up' | 'recorded';
  label: string;
  symbol: string;
  startClock: string;
  createdBy: string;
  creator: string;
  createdAt: string;
  minutes: number;
  seconds: number;
  closesAt?: string;
  secret: boolean;
  maxTrades: number | null;
  maxEntries: number | null;
  openDays: number | null;
  random: RandomAsk | 'added' | null;
  speed: number;
  state: 'open' | 'closed' | 'lobby' | 'live' | 'paused' | 'done';
  sec?: number;
  seats: number;
  finished: number;
  joined: boolean;
  myState: 'ready' | 'playing' | 'done' | null;
}
interface Trade {
  side: 'long' | 'short';
  entry: number;
  exit: number;
  resultPct: number;
  openedMin: number;
  closedMin: number;
  brokeRule: boolean;
  qty?: number;
  entries?: number;
  pnl?: number;
}
interface Row {
  memberId: string;
  name: string;
  status: 'finished' | 'playing' | 'not started' | 'waiting';
  progress: number;
  rank: number | null;
  resultPct?: number;
  pnl?: number;
  trades?: number;
  kept?: number;
  score?: number;
  inPosition?: 'long' | 'short' | null;
  fills?: Fill[];
  tradeList?: TradeRow[];
}
interface Fill {
  sec: number;
  side: 'buy' | 'sell';
  price: number;
  qty: number;
  kind: 'entry' | 'add' | 'exit';
  n: number;
}
interface TradeRow {
  side: 'long' | 'short';
  entry: number;
  exit: number;
  qty: number;
  entries: number;
  openedSec: number;
  closedSec: number;
  resultPct: number;
  pnl: number | null;
  brokeRule: boolean;
}
interface Mine {
  state: 'ready' | 'playing' | 'done';
  pos: { side: 'long' | 'short'; entry: number; qty?: number; entries?: number; openedSec: number; brokeRule: boolean } | null;
  trades: Trade[];
  fills?: Fill[];
  broken: number;
  coolOffLeft: number;
  shared?: boolean;
  tradesLeft?: number | null;
}
type Quote = { bid: number | null; ask: number | null } | null;
interface View {
  session: Summary;
  sec: number;
  steps: Step[];
  quote: Quote;
  board: { revealed: boolean; rows: Row[] };
  me: Mine | null;
  rules: { maxTrades: number | null; maxEntries: number | null; coolOffMin: number; shares: number; speeds: number[]; score: string };
}
interface RandomAsk {
  symbol?: string;
  day?: string;
  from?: string;
  minutes: number;
}
interface DayMeta {
  id: string;
  symbol: string;
  feed: string;
  day: string;
  from: string;
  to: string;
  label: string;
  trades: number;
}

const SPEEDS = [1, 2, 5, 10, 30, 60];
const STATE: Record<Summary['state'], string> = { open: 'Open', closed: 'Closed', lobby: 'Waiting to start', live: 'Live', paused: 'Paused', done: 'Finished' };
const MY: Record<string, string> = { ready: 'Not started', playing: 'In progress', done: 'You finished' };
const baseOf = (clock: string) => {
  const [h, m] = clock.split(':').map(Number);
  return Date.UTC(2000, 0, 3, h!, m!) / 1000;
};
const clockAt = (startClock: string, sec: number) => {
  const [h, m] = startClock.split(':').map(Number);
  const t = h! * 60 + m! + Math.floor(sec / 60);
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
};
/** The limits a session was opened with, in words (none: no limit). */
const limits = (s: { maxTrades: number | null; maxEntries: number | null }) => [s.maxTrades ? `${s.maxTrades} trades` : '', s.maxEntries ? `${s.maxEntries === 1 ? 'no adding' : `${s.maxEntries} entries a position`}` : ''].filter(Boolean).join(', ');
const shortDate = (iso: string) => new Date(iso).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
const loadSpeed = () => {
  try {
    const v = Number(localStorage.getItem('tpc.speed'));
    return SPEEDS.includes(v) ? v : 5;
  } catch {
    return 5;
  }
};
const saveSpeed = (v: number) => {
  try {
    localStorage.setItem('tpc.speed', String(v));
  } catch {
    /* fine */
  }
};

/** One-minute candles from the steps revealed so far; the last one may still be forming. */
function toCandles(steps: Step[], base: number): Bar[] {
  const out: Bar[] = [];
  for (const st of steps) {
    if (st.p === null) continue;
    const time = base + Math.floor((st.s - 1) / 60) * 60;
    const b = out.at(-1);
    if (b && b.time === time) Object.assign(b, { high: Math.max(b.high, st.p), low: Math.min(b.low, st.p), close: st.p, volume: b.volume + st.v, buy: b.buy + (st.bv ?? 0), sell: b.sell + (st.sv ?? 0) });
    else out.push({ time, open: st.p, high: st.p, low: st.p, close: st.p, volume: st.v, buy: st.bv ?? 0, sell: st.sv ?? 0 });
  }
  return out;
}

const ALL_STUDIES = STUDIES.map((x) => x.id);
const loadStudies = (): StudyId[] => {
  try {
    const v = JSON.parse(localStorage.getItem('tpc.studies') ?? 'null') as StudyId[] | null;
    return Array.isArray(v) ? v.filter((x) => ALL_STUDIES.includes(x)) : ALL_STUDIES;
  } catch {
    return ALL_STUDIES;
  }
};
const saveStudies = (v: StudyId[]) => {
  try {
    localStorage.setItem('tpc.studies', JSON.stringify(v));
  } catch {
    /* fine */
  }
};
const T = (t: number) => t as UTCTimestamp;
/** Bright colours for comparing people on the dark chart (avatar colours are too dark there). */
const PEOPLE = ['#f59e0b', '#22d3ee', '#f472b6', '#a3e635', '#fb923c', '#c084fc', '#facc15', '#38bdf8'];
/** A price with 2 to 4 decimals (an average entry can have more than cents). */
const px = (x: number) => x.toFixed(4).replace(/(\.\d\d)(\d*?)0+$/, '$1$2');

function Chips<T extends string | number>({ value, options, onPick, label }: { value: T; options: { v: T; label: string }[]; onPick: (v: T) => void; label?: string }) {
  return (
    <div className="row wrap chips" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={String(o.v)} className={`chip ${value === o.v ? 'on' : ''}`} aria-pressed={value === o.v} onClick={() => onPick(o.v)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Practice({ ctx }: { ctx: Ctx }) {
  return ctx.arg ? <SessionScreen ctx={ctx} id={ctx.arg} /> : <SessionList ctx={ctx} />;
}

// ---------------------------------------------------------------- the list and the form

function SessionList({ ctx }: { ctx: Ctx }) {
  const [list, setList] = useState<Summary[] | null>(null);
  const [days, setDays] = useState<DayMeta[]>([]);
  const [kind, setKind] = useState<'practice' | 'competition'>('practice');
  const [pace, setPace] = useState<'own' | 'together'>('own');
  const [dayMode, setDayMode] = useState<'made-up' | 'recorded' | 'random' | 'same'>('made-up');
  const [dayId, setDayId] = useState('');
  const [rnd, setRnd] = useState<{ symbol: string; day: string; from: string; minutes: number }>({ symbol: '', day: '', from: '', minutes: 60 });
  const [sameAs, setSameAs] = useState<Summary | null>(null);
  const [stored, setStored] = useState<{ feed: string; day: string; symbols: string[] }[]>([]);
  const formTop = useRef<HTMLElement>(null);
  const [minutes, setMinutes] = useState(60);
  const [speed, setSpeed] = useState(10);
  const [openDays, setOpenDays] = useState(0);
  const [secret, setSecret] = useState(true);
  const [maxTrades, setMaxTrades] = useState(0);
  const [maxEntries, setMaxEntries] = useState(0);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const owner = ctx.me.role === 'owner';
  const load = useCallback(() => {
    void get<{ sessions: Summary[] }>('/api/practice').then((r) => setList(r.sessions));
    void get<{ days: DayMeta[] }>('/api/days').then((r) => setDays(r.days));
  }, []);
  useEffect(() => {
    if (owner) void get<{ days: { feed: string; day: string; symbols: string[] }[] }>('/api/days/store').then((r) => setStored(r.days), () => setStored([]));
  }, [owner]);
  useEffect(load, [load]);
  useEffect(() => ctx.on((e) => (e.type === 'practice' ? load() : undefined)), [ctx, load]);

  const day = dayMode === 'recorded' ? days.find((d) => d.id === dayId) : undefined;
  const start = async () => {
    setBusy(true);
    try {
      const how =
        dayMode === 'same' && sameAs
          ? { sameDayAs: sameAs.id }
          : dayMode === 'random'
            ? owner
              ? { random: { minutes: rnd.minutes, ...(rnd.symbol ? { symbol: rnd.symbol } : {}), ...(rnd.day ? { day: rnd.day } : {}), ...(rnd.from ? { from: rnd.from } : {}) }, secret }
              : { random: 'added', secret }
            : day
              ? { dayId: day.id, secret: kind === 'competition' && secret }
              : {};
      const v = await post<View>('/api/practice', { kind, pace, minutes, speed, openDays, ...(maxTrades ? { maxTrades } : {}), ...(maxEntries ? { maxEntries } : {}), ...how });
      ctx.go('practice', v.session.id);
    } catch (e) {
      ctx.say((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  // Past: ended, or finished by you (others may still be playing an own-time one).
  const isPast = (s: Summary) => s.state === 'done' || s.state === 'closed' || s.myState === 'done';
  const open = list?.filter((s) => !isPast(s)) ?? [];
  const done = list?.filter(isPast) ?? [];
  const length = day ? (Date.parse(`2000-01-01T${day.to}:00Z`) - Date.parse(`2000-01-01T${day.from}:00Z`)) / 60_000 : dayMode === 'random' && owner ? rnd.minutes : dayMode === 'same' && sameAs ? sameAs.minutes : minutes;
  // "Use again": the form takes a past session's settings; the day is the same one, or picked the same random way.
  const useAgain = (x: Summary) => {
    setKind(x.kind);
    setPace(x.pace);
    setSpeed(x.speed);
    setMaxTrades(x.maxTrades ?? 0);
    setMaxEntries(x.maxEntries ?? 0);
    setSecret(x.secret);
    if (x.random && typeof x.random === 'object' && owner) {
      setDayMode('random');
      setRnd({ symbol: x.random.symbol ?? '', day: x.random.day ?? '', from: x.random.from ?? '', minutes: x.random.minutes });
    } else if (x.random === 'added') setDayMode('random');
    else {
      setDayMode('same');
      setSameAs(x);
    }
    if (x.dayKind === 'made-up') setMinutes(x.minutes);
    setOpenDays(x.openDays ?? 0);
    formTop.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    ctx.say(`Settings from "${x.name}": change anything, then start`);
  };
  const symbols = [...new Set(stored.flatMap((d) => (rnd.day ? (d.day === rnd.day ? d.symbols : []) : d.symbols)))].sort();
  const dates = [...new Set(stored.filter((d) => !rnd.symbol || d.symbols.includes(rnd.symbol)).map((d) => d.day))];

  return (
    <div className="page narrow">
      <h1>Practice</h1>
      <p className="muted">Trade a day together, nothing at stake. Start one here; everyone plays it when they have time, at their own speed, or all at once.</p>

      <section className="card next" ref={formTop}>
        <div className="eyebrow">Start a session</div>
        <h2>Pick a day and how to play it</h2>
        <div className="form-grid mt">
          <div className="field">
            Kind
            <Chips value={kind} onPick={(k) => { setKind(k); setOpenDays(k === 'competition' && pace === 'own' ? 3 : 0); }} label="Kind" options={[{ v: 'practice', label: 'Practice' }, { v: 'competition', label: 'Competition' }]} />
          </div>
          <div className="field">
            How
            <Chips value={pace} onPick={(x) => { setPace(x); setOpenDays(kind === 'competition' && x === 'own' ? 3 : 0); }} label="How" options={[{ v: 'own', label: 'On your own time' }, { v: 'together', label: 'Everyone at once' }]} />
          </div>
          <div className="field span">
            Day
            <Chips
              value={dayMode}
              onPick={setDayMode}
              label="Day"
              options={[
                { v: 'made-up', label: 'Made-up' },
                { v: 'recorded', label: 'A recorded day' },
                { v: 'random', label: owner ? 'Random recorded' : 'Random from added days' },
                ...(sameAs ? [{ v: 'same' as const, label: `Same day as "${sameAs.name}"` }] : []),
              ]}
            />
            {dayMode === 'recorded' && (
              <div className="row wrap">
                <select value={dayId} onChange={(e) => setDayId(e.target.value)} aria-label="Recorded day">
                  <option value="">Choose a recorded day…</option>
                  {days.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.label}
                    </option>
                  ))}
                </select>
                <button className="btn ghost" onClick={() => setAdding((a) => !a)}>
                  {adding ? 'Close' : owner ? '+ Add a recorded day' : '+ From my own data'}
                </button>
              </div>
            )}
            {dayMode === 'recorded' && !owner && days.length === 0 && <span className="muted small">Recorded days appear here once the owner adds them, or add one from your own data.</span>}
            {dayMode === 'random' && owner && (
              <div className="random-pick">
                <p className="muted small">The platform picks a window from your stored days, with real trading in it. Fix any of these, or leave them on Any.</p>
                <div className="row wrap">
                  <label className="field">
                    Symbol
                    <select value={rnd.symbol} onChange={(e) => setRnd({ ...rnd, symbol: e.target.value })}>
                      <option value="">Any</option>
                      {symbols.map((x) => (
                        <option key={x}>{x}</option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    Date
                    <select value={rnd.day} onChange={(e) => setRnd({ ...rnd, day: e.target.value })}>
                      <option value="">Any</option>
                      {dates.map((x) => (
                        <option key={x}>{x}</option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    Start (ET)
                    <span className="row">
                      <input type="time" value={rnd.from} step={300} onChange={(e) => setRnd({ ...rnd, from: e.target.value })} />
                      {rnd.from && (
                        <button className="link small" onClick={() => setRnd({ ...rnd, from: '' })}>
                          any
                        </button>
                      )}
                    </span>
                  </label>
                </div>
                <div className="field">
                  Length
                  <Chips value={rnd.minutes} onPick={(m) => setRnd({ ...rnd, minutes: m })} label="Length" options={[15, 30, 60, 90, 120].map((m) => ({ v: m, label: `${m} min` }))} />
                </div>
                <span className="muted small">
                  {rnd.symbol || 'Any symbol'} · {rnd.day || 'any day'} · {rnd.from ? `from ${rnd.from}` : 'any start in regular hours'} · {rnd.minutes} min
                </span>
              </div>
            )}
            {dayMode === 'random' && !owner && <span className="muted small">One of the recorded days the owner has added, picked at random.</span>}
            {dayMode === 'same' && sameAs && <span className="muted small">The very same day as "{sameAs.name}"{sameAs.secret ? ', kept secret' : `: ${sameAs.label}`}.</span>}
          </div>
          {adding && (
            <div className="span">
              <AddDay
                ctx={ctx}
                own={!owner}
                onAdded={(d) => {
                  setDays((x) => [d, ...x]);
                  setDayId(d.id);
                  setAdding(false);
                }}
              />
            </div>
          )}
          {dayMode === 'made-up' && (
            <div className="field">
              Length
              <Chips value={minutes} onPick={setMinutes} label="Length" options={[30, 60, 120].map((m) => ({ v: m, label: `${m} min` }))} />
            </div>
          )}
          {pace === 'together' && (
            <div className="field">
              Speed
              <Chips value={speed} onPick={setSpeed} label="Speed" options={SPEEDS.map((x) => ({ v: x, label: `${x}×` }))} />
            </div>
          )}
          {pace === 'own' && (
            <div className="field">
              Open for
              <Chips value={openDays} onPick={setOpenDays} label="Open for" options={[{ v: 0, label: 'No limit' }, { v: 1, label: '1 day' }, { v: 3, label: '3 days' }, { v: 7, label: '7 days' }]} />
            </div>
          )}
          <div className="field">
            Trades
            <Chips value={maxTrades} onPick={setMaxTrades} label="Trades" options={[{ v: 0, label: 'No limit' }, { v: 3, label: '3' }, { v: 5, label: '5' }, { v: 10, label: '10' }]} />
          </div>
          <div className="field">
            Entries per position
            <Chips value={maxEntries} onPick={setMaxEntries} label="Entries per position" options={[{ v: 0, label: 'No limit' }, { v: 1, label: '1 (no adding)' }, { v: 3, label: '3' }, { v: 5, label: '5' }]} />
          </div>
          {(dayMode === 'random' || (day && kind === 'competition')) && (
            <label className="check span">
              <input type="checkbox" checked={secret} onChange={(e) => setSecret(e.target.checked)} /> Keep the day secret until each person finishes
            </label>
          )}
        </div>
        <p className="muted small">
          {pace === 'own' ? `Each person plays it when they like, at any speed from 1× (real time) to 60×, and can pause. ${length} minutes at 1× takes ${length} minutes; at 10×, about ${Math.max(1, Math.round(length / 10))}.` : `Everyone plays at the same moment. ${length} minutes at ${speed}× takes about ${Math.max(1, Math.round(length / speed))} real minutes; you can change the speed while it runs.`}{' '}
          Results show to each person once they have finished.
        </p>
        <button className="btn gold big" disabled={busy} onClick={start}>
          Start and invite everyone
        </button>
      </section>

      <h2 className="mt">Open now</h2>
      {list === null ? (
        <p className="muted">Loading…</p>
      ) : open.length === 0 ? (
        <p className="muted">No session is open. Start one above: everyone gets a note in the practice room.</p>
      ) : (
        <div className="now-list">
          {open.map((s) => (
            <button key={s.id} className="now-item" onClick={() => ctx.go('practice', s.id)}>
              <span className={`pill ${s.state}`}>{s.pace === 'own' ? (s.myState ? MY[s.myState] : 'Open') : STATE[s.state]}</span>
              <span className="grow">
                <b>{s.name}</b>{' '}
                <span className="muted small">
                  · {s.kind} · {s.pace === 'own' ? 'own time' : 'all at once'} · {s.minutes} min{limits(s) ? ` · ${limits(s)}` : ''} · by {s.creator}
                </span>
                <span className="muted small clip">
                  {s.label} · {s.finished} of {s.seats} finished{s.closesAt ? ` · open until ${shortDate(s.closesAt)}` : ''}
                </span>
              </span>
              <span className="btn primary">{s.myState === 'playing' ? 'Continue' : s.joined && s.myState !== 'done' ? 'Play' : s.myState === 'done' ? 'Results' : 'Open'}</span>
            </button>
          ))}
        </div>
      )}

      {done.length > 0 && (
        <>
          <h2 className="mt">Past sessions</h2>
          <p className="muted small">Open one for its results, or use its settings (and the same day, or the same random pick) for a new one.</p>
          <div className="now-list">
            {done.slice(0, 30).map((s) => (
              <div key={s.id} className="now-item past">
                <button className="grow-btn" onClick={() => ctx.go('practice', s.id)}>
                  <span className="pill done">{s.kind === 'competition' ? 'Competition' : 'Practice'}</span>
                  <span className="grow">
                    <b>{s.name}</b> <span className="muted small">· {s.finished} of {s.seats} finished{s.state === 'open' ? ' · still open for others' : ''} · {shortDate(s.createdAt)}</span>
                    <span className="muted small clip">
                      {s.random ? (typeof s.random === 'object' ? `random: ${s.random.symbol ?? 'any symbol'}, ${s.random.day ?? 'any day'}, ${s.random.from ? `from ${s.random.from}` : 'any start'}, ${s.random.minutes} min · ` : 'random from added days · ') : ''}
                      {s.label} · {s.pace === 'own' ? 'own time' : 'all at once'}
                      {limits(s) ? ` · ${limits(s)}` : ''}
                    </span>
                  </span>
                </button>
                <button className="btn" onClick={() => useAgain(s)}>
                  Use again
                </button>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- owner: copy a window of a stored day

/** A member's own master, through the gateway (0.20.3): the gateway signs the request in for their own cell. */
async function ownCell<T>(path: string): Promise<T> {
  const r = await fetch(path, { headers: { authorization: 'Bearer gateway' } });
  const j = (await r.json().catch(() => ({}))) as T & { detail?: string; error?: string };
  if (!r.ok) throw new Error(j.detail ?? j.error ?? `HTTP ${r.status}`);
  return j;
}

/**
 * Add a recorded day: the owner's from the platform's store; a member's from their own data (0.20.3), whose own
 * cell computes the steps and whose own browser brings them to the community.
 */
function AddDay({ ctx, onAdded, own = false }: { ctx: Ctx; onAdded: (d: DayMeta) => void; own?: boolean }) {
  const [stored, setStored] = useState<{ feed: string; day: string; symbols: string[] }[] | null>(null);
  const [pick, setPick] = useState(0);
  const [symbol, setSymbol] = useState('');
  const [from, setFrom] = useState('09:30');
  const [to, setTo] = useState('10:30');
  const [bars, setBars] = useState<{ t: string; o: number; h: number; l: number; c: number }[] | null>(null);
  const [busy, setBusy] = useState(false);
  const el = useRef<HTMLDivElement>(null);
  useEffect(
    () =>
      void (own ? ownCell<{ days: { feed: string; day: string; symbols: string[] }[] }>('/v1/practice/days') : get<{ days: { feed: string; day: string; symbols: string[] }[] }>('/api/days/store')).then(
        (r) => setStored(r.days),
        (e: Error) => ctx.say(e.message),
      ),
    [ctx, own],
  );
  const d = stored?.[pick];
  useEffect(() => {
    if (d && !d.symbols.includes(symbol)) setSymbol(d.symbols[0] ?? '');
  }, [d, symbol]);
  useEffect(() => {
    setBars(null);
    if (!d || !symbol) return;
    const q = `feed=${d.feed}&day=${d.day}&symbol=${encodeURIComponent(symbol)}`;
    void (own ? ownCell<{ bars: { t: string; o: number; h: number; l: number; c: number }[] }>(`/v1/practice/bars?${q}`) : get<{ bars: { t: string; o: number; h: number; l: number; c: number }[] }>(`/api/days/store/bars?${q}`)).then(
      (r) => setBars(r.bars),
      () => setBars([]),
    );
  }, [d, symbol, own]);
  // The day's candles in New York time, the chosen window in colour and the rest grey.
  useEffect(() => {
    if (!el.current || !bars?.length || !d) return;
    const c = createChart(el.current, { autoSize: true, layout: { background: { type: ColorType.Solid, color: '#0b0f14' }, textColor: '#9fb0c2', attributionLogo: false }, grid: { vertLines: { visible: false }, horzLines: { color: '#141b24' } }, timeScale: { timeVisible: true, borderColor: '#1c2530' }, rightPriceScale: { borderColor: '#1c2530' } });
    const s = c.addSeries(CandlestickSeries, { upColor: '#3dd68c', downColor: '#f07178', borderVisible: false, wickUpColor: '#3dd68c', wickDownColor: '#f07178' });
    const et = (iso: string) => {
      const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
      return p;
    };
    s.setData(
      bars.map((b) => {
        const hm = et(b.t);
        const inside = hm >= from && hm < to;
        return { time: (baseOf(hm)) as UTCTimestamp, open: b.o, high: b.h, low: b.l, close: b.c, ...(inside ? {} : { color: '#3a4655', wickColor: '#3a4655' }) };
      }).sort((a, b) => a.time - b.time).filter((b, i, a) => i === 0 || b.time !== a[i - 1]!.time),
    );
    c.timeScale().fitContent();
    return () => c.remove();
  }, [bars, from, to, d]);

  const add = async () => {
    if (!d) return;
    setBusy(true);
    try {
      const r = own
        ? await ownCell<{ steps: unknown[]; trades: number; quotes: number }>(`/v1/practice/steps?feed=${d.feed}&day=${d.day}&symbol=${encodeURIComponent(symbol)}&from=${from}&to=${to}`).then((x) =>
            post<{ day: DayMeta }>('/api/days/own', { feed: d.feed, day: d.day, symbol, from, to, ...x }),
          )
        : await post<{ day: DayMeta }>('/api/days', { feed: d.feed, day: d.day, symbol, from, to });
      ctx.say(`Added: ${r.day.label}`);
      onAdded(r.day);
    } catch (e) {
      ctx.say((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (stored === null) return <div className="card add-day muted">Reading your stored days…</div>;
  if (!stored.length) return <div className="card add-day muted">{own ? 'No days in your own data yet. Days your Tutor fetches, or your Live Trader records, show up here.' : 'No stored days yet. Days the platform records (or fills from history) show up here.'}</div>;
  return (
    <div className="card add-day">
      <h3>Add a recorded day</h3>
      <p className="muted small">{own ? 'Copies one window of a day from your own data, once, for you and the family to play; it is labelled as yours.' : "Copies one window of a day from your platform's data, once, for the family to play."} Prices are exactly as recorded; nothing is filled in.</p>
      <div className="row wrap">
        <label className="field">
          Date
          <select value={pick} onChange={(e) => setPick(Number(e.target.value))}>
            {stored.map((x, i) => (
              <option key={`${x.feed}${x.day}`} value={i}>
                {x.day} ({x.feed.toUpperCase()}, {x.symbols.length} symbol{x.symbols.length === 1 ? '' : 's'})
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Symbol
          <select value={symbol} onChange={(e) => setSymbol(e.target.value)}>
            {d?.symbols.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        </label>
        <label className="field">
          From (ET)
          <input type="time" value={from} onChange={(e) => setFrom(e.target.value)} step={60} />
        </label>
        <label className="field">
          To (ET)
          <input type="time" value={to} onChange={(e) => setTo(e.target.value)} step={60} />
        </label>
      </div>
      <div className="preview" ref={el}>
        {bars === null && <div className="chart-empty muted">Loading the day…</div>}
        {bars?.length === 0 && <div className="chart-empty muted">No candles stored for this symbol on this day.</div>}
      </div>
      <button className="btn primary" disabled={busy || !symbol} onClick={add}>
        {busy ? 'Copying…' : `Add ${symbol} ${from}–${to}`}
      </button>
    </div>
  );
}

// ---------------------------------------------------------------- a session

function SessionScreen({ ctx, id }: { ctx: Ctx; id: string }) {
  const [v, setV] = useState<View | null>(null);
  const [steps, setSteps] = useState<Step[]>([]);
  const [sec, setSec] = useState(0);
  const [quote, setQuote] = useState<Quote>(null);
  const [me, setMe] = useState<Mine | null>(null);
  const [err, setErr] = useState('');
  const [ask, setAsk] = useState<{ action: 'long' | 'short'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notes, setNotes] = useState('');
  const [coachOpen, setCoachOpen] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeedState] = useState(loadSpeed);
  const speedRef = useRef(speed);
  const secRef = useRef(0);
  const chartEl = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const series = useRef<ISeriesApi<'Candlestick'> | null>(null);

  const apply = useCallback((r: View) => {
    setV(r);
    setSteps(r.steps);
    setSec(r.sec);
    secRef.current = r.sec;
    setQuote(r.quote);
    setMe(r.me);
    setErr('');
  }, []);
  const load = useCallback(() => void get<View>(`/api/practice/${id}`).then(apply, (e: Error) => setErr(e.message)), [id, apply]);
  useEffect(load, [load]);

  const s = v?.session;
  const base = useMemo(() => baseOf(s?.startClock ?? '09:30'), [s?.startClock]);
  const data = useMemo(() => toCandles(steps, base), [steps, base]);

  const [studies, setStudiesState] = useState<StudyId[]>(loadStudies);
  const toggleStudy = (id: StudyId) =>
    setStudiesState((x) => {
      const next = x.includes(id) ? x.filter((y) => y !== id) : [...x, id];
      saveStudies(next);
      return next;
    });
  const panes = (studies.includes('dualVolLeeReady') ? 1 : 0) + (studies.includes('macd') ? 1 : 0);

  // One chart for the screen, in Live Trader's colours; the whole session's width from the start, so the day
  // fills in from the left. It is rebuilt when the studies change (they decide the panes).
  const study = useRef<Partial<Record<string, ISeriesApi<SeriesType>>>>({});
  useEffect(() => {
    if (!chartEl.current) return;
    const c = createChart(chartEl.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: '#0b0f14' }, textColor: '#c3cfdb', fontSize: 13, attributionLogo: false, panes: { separatorColor: '#2a3140' } },
      grid: { vertLines: { color: '#141b24' }, horzLines: { color: '#141b24' } },
      rightPriceScale: { borderColor: '#1c2530' },
      timeScale: { borderColor: '#1c2530', timeVisible: true, secondsVisible: false, rightOffset: 4 },
      crosshair: { mode: 0 },
      localization: { timeFormatter: (t: number) => new Date(t * 1000).toISOString().slice(11, 16) },
    });
    series.current = c.addSeries(CandlestickSeries, { upColor: COLORS.up, downColor: COLORS.down, borderVisible: false, wickUpColor: COLORS.up, wickDownColor: COLORS.down, priceLineStyle: LineStyle.Dotted });
    const line = { priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false } as const;
    const st: Partial<Record<string, ISeriesApi<SeriesType>>> = {};
    if (studies.includes('ema9')) st.ema9 = c.addSeries(LineSeries, { ...line, color: '#ffeb3b', lineWidth: 2 });
    if (studies.includes('ema20')) st.ema20 = c.addSeries(LineSeries, { ...line, color: '#87ceeb', lineWidth: 2, lineStyle: LineStyle.Dashed });
    if (studies.includes('ema100')) st.ema100 = c.addSeries(LineSeries, { ...line, color: '#8b0000', lineWidth: 2 });
    if (studies.includes('vwap')) st.vwap = c.addSeries(LineSeries, { ...line, color: '#2196f3', lineWidth: 3 });
    if (studies.includes('bb')) {
      st.bbMid = c.addSeries(LineSeries, { ...line, color: '#a78bfa', lineWidth: 1 });
      st.bbUpper = c.addSeries(LineSeries, { ...line, color: '#a78bfa', lineWidth: 1, lineStyle: LineStyle.Dashed });
      st.bbLower = c.addSeries(LineSeries, { ...line, color: '#a78bfa', lineWidth: 1, lineStyle: LineStyle.Dashed });
    }
    let pane = 1;
    if (studies.includes('dualVolLeeReady')) {
      st.buy = c.addSeries(HistogramSeries, { ...line, color: COLORS.buyVol, priceFormat: { type: 'volume' } }, pane);
      st.sell = c.addSeries(HistogramSeries, { ...line, color: COLORS.sellVol, priceFormat: { type: 'volume' } }, pane);
      pane++;
    }
    if (studies.includes('macd')) {
      st.hist = c.addSeries(HistogramSeries, { ...line }, pane);
      st.macd = c.addSeries(LineSeries, { ...line, color: COLORS.macdLine, lineWidth: 1 }, pane);
      st.signal = c.addSeries(LineSeries, { ...line, color: COLORS.macdSignal, lineWidth: 1 }, pane);
      st.macd.createPriceLine({ price: 0, color: COLORS.macdZero, lineWidth: 1, lineStyle: LineStyle.Solid, axisLabelVisible: false, title: '' });
    }
    // Candles get three parts of the height, each study pane one (as in Live Trader's stretch factors).
    c.panes().forEach((p, i) => p.setStretchFactor(i === 0 ? 3 : 1));
    study.current = st;
    chart.current = c;
    shown.current = 0;
    return () => {
      c.remove();
      chart.current = null;
      series.current = null;
      study.current = {};
      markers.current = null;
      tradeLines.current = [];
    };
  }, [v === null, studies.join()]);
  const shown = useRef(0);
  useEffect(() => {
    if (!series.current || !s) return;
    const candles = data.map((b) => ({ time: T(b.time), open: b.open, high: b.high, low: b.low, close: b.close }));
    if (data.length < shown.current || shown.current === 0) series.current.setData(candles);
    else for (const b of candles.slice(Math.max(0, shown.current - 1))) series.current.update(b);
    // Studies: recomputed from the candles shown so far (a few hundred at most).
    const st = study.current;
    const pts = (p: { time: number; value: number }[]) => p.map((x) => ({ time: T(x.time), value: x.value }));
    st.ema9?.setData(pts(ema(data, 9)));
    st.ema20?.setData(pts(ema(data, 20)));
    st.ema100?.setData(pts(ema(data, 100)));
    st.vwap?.setData(pts(vwap(data)));
    if (st.bbMid) {
      const bb = bollinger(data);
      st.bbMid.setData(pts(bb.mid));
      st.bbUpper!.setData(pts(bb.upper));
      st.bbLower!.setData(pts(bb.lower));
    }
    if (st.buy) {
      const dv = dualVolume(data);
      st.buy.setData(pts(dv.buy));
      st.sell!.setData(pts(dv.sell));
    }
    if (st.hist) {
      const m = macd(data);
      st.hist.setData(m.hist.map((x) => ({ time: T(x.time), value: x.value, color: x.color })));
      st.macd!.setData(pts(m.line));
      st.signal!.setData(pts(m.signal));
    }
    if (data.length && data.length !== shown.current) chart.current?.timeScale().setVisibleLogicalRange({ from: -1, to: s.minutes + 1 });
    shown.current = data.length;
  }, [data, s, studies.join()]);

  // Entries and exits on the chart: yours while you play; everyone's you choose once results are open.
  const [hidden, setHidden] = useState<string[]>([]);
  const markers = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const tradeLines = useRef<ISeriesApi<'Line'>[]>([]);
  const colorOf = useMemo(() => {
    const ids = [ctx.me.id, ...(v?.board.rows.map((r) => r.memberId).filter((x) => x !== ctx.me.id) ?? [])];
    return (id: string) => PEOPLE[Math.max(0, ids.indexOf(id)) % PEOPLE.length]!;
  }, [v, ctx.me.id]);
  const people = useMemo(() => {
    if (!v) return [];
    const rows = v.board.rows.filter((r) => r.fills?.length && (r.memberId !== ctx.me.id || !me));
    const mine = me?.fills?.length ? [{ memberId: ctx.me.id, name: ctx.me.name, fills: me.fills, pnl: me.trades.map((t) => t.pnl ?? null) }] : [];
    return [...mine, ...rows.map((r) => ({ memberId: r.memberId, name: r.name, fills: r.fills!, pnl: (r.tradeList ?? []).map((t) => t.pnl) }))].filter((p) => !hidden.includes(p.memberId));
  }, [v, me, hidden, ctx.me.id, ctx.me.name]);
  useEffect(() => {
    const c = chart.current;
    if (!series.current || !c) return;
    markers.current ??= createSeriesMarkers(series.current, []);
    for (const l of tradeLines.current) c.removeSeries(l);
    tradeLines.current = [];
    const many = people.length > 1;
    const out: SeriesMarker<Time>[] = [];
    const tm = (sec: number) => T(base + Math.floor((Math.max(sec, 1) - 1) / 60) * 60);
    for (const p of people) {
      const color = colorOf(p.memberId);
      const tag = many ? `${initials(p.name)} ` : '';
      for (const f of p.fills) {
        const buy = f.side === 'buy';
        const exit = f.kind === 'exit';
        // A long's entries sit below the candle and its exit above; a short's the other way round, so labels
        // never cover the candles. A small dot marks the exact price.
        const below = buy;
        const tint = many ? color : exit ? '#fbbf24' : buy ? '#4ade80' : '#f87171';
        const pnl = exit ? p.pnl[f.n] : null;
        out.push({ time: tm(f.sec), position: 'atPriceMiddle', price: f.price, shape: 'circle', color: tint, size: 0.6 });
        out.push({
          time: tm(f.sec),
          position: below ? 'belowBar' : 'aboveBar',
          shape: exit ? 'square' : buy ? 'arrowUp' : 'arrowDown',
          color: tint,
          size: 1.6,
          // Comparing: whose and what (the prices are in the table); on your own: the price, and the exit's dollars.
          text: many ? `${tag}${exit ? 'out' : f.kind === 'add' ? '+' : buy ? 'L' : 'S'}` : exit ? `OUT${pnl != null ? ` ${money(pnl)}` : ` ${f.price.toFixed(2)}`}` : `${f.kind === 'add' ? 'ADD' : buy ? 'LONG' : 'SHORT'} ${f.price.toFixed(2)}`,
        });
      }
      // A dashed line from each trade's first entry to its exit.
      const byTrade = new Map<number, Fill[]>();
      for (const f of p.fills) byTrade.set(f.n, [...(byTrade.get(f.n) ?? []), f]);
      for (const fs of byTrade.values()) {
        const a = fs[0]!;
        const b = fs.find((f) => f.kind === 'exit');
        if (!b || tm(a.sec) === tm(b.sec)) continue;
        const l = c.addSeries(LineSeries, { color: many ? color : '#fbbf24', lineWidth: 2, lineStyle: LineStyle.Dashed, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, pointMarkersVisible: false });
        l.setData([
          { time: tm(a.sec), value: a.price },
          { time: tm(b.sec), value: b.price },
        ]);
        tradeLines.current.push(l);
      }
    }
    // Labels on the same candle and side are joined into one ("OUT +$250 · SHORT 18.49"), so they never overlap.
    const merged: SeriesMarker<Time>[] = [];
    for (const m of out.sort((x, y) => (x.time as number) - (y.time as number))) {
      const prev = merged.find((x) => x.time === m.time && x.position === m.position && m.position !== 'atPriceMiddle');
      if (prev) Object.assign(prev, { text: `${prev.text} · ${m.text}`, shape: m.shape, color: m.color });
      else merged.push({ ...m });
    }
    markers.current.setMarkers(merged);
  }, [people, base, studies.join(), v === null, colorOf]);

  // Entry lines for the open position: each entry as a thin line, and the average (what the result is measured
  // from) as a solid one, labelled with the side, the size and the open result.
  const entryLines = useRef<IPriceLine[]>([]);
  useEffect(() => {
    const sr = series.current;
    if (!sr) return;
    for (const l of entryLines.current) sr.removePriceLine(l);
    entryLines.current = [];
    const pos = me?.pos;
    if (!pos) return;
    const color = pos.side === 'long' ? COLORS.up : COLORS.down;
    const qty = pos.qty ?? v?.rules.shares ?? 1000;
    const open = me.fills?.filter((f) => f.n === me.trades.length && f.kind !== 'exit') ?? [];
    if (open.length > 1)
      for (const f of open)
        entryLines.current.push(sr.createPriceLine({ price: f.price, color, lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: false, title: `${f.kind === 'add' ? '+' : ''}${f.qty.toLocaleString()} @ ${f.price.toFixed(2)}` }));
    const mark = quote?.bid != null && quote.ask != null ? (pos.side === 'long' ? quote.bid : quote.ask) : null;
    const usd = mark !== null ? (mark - pos.entry) * qty * (pos.side === 'long' ? 1 : -1) : null;
    entryLines.current.push(
      sr.createPriceLine({ price: pos.entry, color, lineWidth: 2, lineStyle: LineStyle.Solid, axisLabelVisible: true, title: `${pos.side === 'long' ? 'Long' : 'Short'} ${qty.toLocaleString()}${(pos.entries ?? 1) > 1 ? ' avg' : ''}${usd !== null ? ` ${money(usd)}` : ''}` }),
    );
  }, [me, quote, v === null, studies.join()]);

  // Everyone at once: the shared clock's steps arrive live; anything else about this session reloads.
  useEffect(
    () =>
      ctx.on((e) => {
        if (e.id !== id) return;
        if (e.type === 'practice-tick' && Array.isArray(e.steps)) {
          const add = e.steps as Step[];
          setSteps((x) => (x.length && add.length && add[0]!.s <= x.at(-1)!.s ? x : [...x, ...add]));
          setSec(Number(e.sec));
          const last = [...add].reverse().find((st) => st.bid !== null);
          if (last) setQuote({ bid: last.bid, ask: last.ask });
        }
        if (e.type === 'practice') load();
      }),
    [ctx, id, load],
  );

  // On your own time: my clock, at my speed. It asks the server for the steps up to where it stands.
  useEffect(() => {
    if (!playing || !v || v.session.pace !== 'own') return;
    let last = performance.now();
    let target = secRef.current;
    let inflight = false;
    const t = setInterval(() => {
      const now = performance.now();
      target += ((now - last) / 1000) * speedRef.current;
      last = now;
      const to = Math.floor(target / 5) * 5;
      if (inflight || to <= secRef.current) return;
      inflight = true;
      post<View & { sec: number; steps: Step[]; quote: Quote; me: Mine }>(`/api/practice/${id}/play`, { to })
        .then((r) => {
          if (r.session) {
            apply(r);
            setPlaying(false);
            ctx.say('That is the end of the day: your run is finished');
            return;
          }
          setSteps((x) => [...x, ...r.steps]);
          setSec(r.sec);
          secRef.current = r.sec;
          if (r.quote) setQuote(r.quote);
          setMe(r.me);
        })
        .catch((e: Error) => {
          setPlaying(false);
          ctx.say(e.message);
        })
        .finally(() => {
          inflight = false;
        });
    }, 200);
    return () => clearInterval(t);
  }, [playing, v === null, v?.session.pace, id, apply, ctx]);

  const setSpeed = (x: number) => {
    setSpeedState(x);
    speedRef.current = x;
    saveSpeed(x);
  };

  const act = async (path: string, body: unknown = {}) => {
    setBusy(true);
    try {
      const r = await post<View & { filled?: { side: string; price: number } }>(`/api/practice/${id}/${path}`, body);
      apply(r);
      if (r.filled) ctx.say(`${r.filled.side === 'buy' ? 'Bought' : 'Sold'} ${r.rules.shares.toLocaleString()} at ${r.filled.price.toFixed(2)}`);
      if (path === 'finish') setPlaying(false);
    } catch (e) {
      const a = e as ApiError;
      if (a.status === 409 && a.data?.rule === 'cool-off' && path === 'order' && typeof body === 'object') setAsk({ action: (body as { action: 'long' | 'short' }).action, text: a.message });
      else ctx.say(a.message);
    } finally {
      setBusy(false);
    }
  };


  if (err)
    return (
      <div className="page narrow">
        <div className="error">{err}</div>
        <button className="btn" onClick={() => ctx.go('practice')}>
          ← All sessions
        </button>
      </div>
    );
  if (!v || !s) return <div className="center muted">Loading…</div>;
  const own = s.pace === 'own';
  const mine = s.createdBy === ctx.me.id || ctx.me.role === 'owner';
  const lastPrice = [...steps].reverse().find((st) => st.p !== null)?.p;
  const posQty = me?.pos?.qty ?? v.rules.shares;
  const mark = me?.pos && quote?.bid != null && quote.ask != null ? (me.pos.side === 'long' ? quote.bid : quote.ask) : null;
  const dirn = me?.pos?.side === 'short' ? -1 : 1;
  const openPct = me?.pos && mark !== null ? ((mark - me.pos.entry) / me.pos.entry) * 100 * dirn * (posQty / v.rules.shares) : 0;
  const openUsd = me?.pos && mark !== null ? (mark - me.pos.entry) * posQty * dirn : 0;
  const canEnter = (side: 'long' | 'short') => !!me && (me.pos ? me.pos.side === side && (!v.rules.maxEntries || (me.pos.entries ?? 1) < v.rules.maxEntries) : me.tradesLeft == null || me.tradesLeft > 0);
  const closed = s.state === 'closed' || s.state === 'done';
  const tradable = !!me && me.state === 'playing' && !closed && (own || s.state === 'live' || s.state === 'paused') && !!quote;
  const cards: TradeCard[] = (me?.trades ?? []).map((t) => ({ sessionId: s.id, sessionName: s.name, symbol: s.symbol, side: t.side, entry: t.entry, exit: t.exit, resultPct: t.resultPct, heldMin: Math.round(t.closedMin - t.openedMin), keptRules: !t.brokeRule, qty: t.qty ?? 100, entries: t.entries ?? 1, ...(t.pnl !== undefined ? { pnl: t.pnl } : {}) }));
  const done = me?.state === 'done';
  const progress = Math.round((sec / s.seconds) * 100);

  return (
    <div className={`page practice ${coachOpen ? 'with-coach' : ''}`}>
      <button className="link" onClick={() => ctx.go('practice')}>
        ← All sessions
      </button>
      <div className="row wrap session-head">
        <div className="grow">
          <div className="eyebrow">
            {s.kind === 'competition' ? 'Competition' : 'Practice'} · {own ? 'on your own time' : 'everyone at once'}
          </div>
          <h1>
            {s.name} {s.symbol !== '?' && <span className="muted small">{s.symbol}</span>}
          </h1>
          <div className="muted small">
            <span className={`pill ${s.dayKind}`}>{s.dayKind === 'recorded' ? 'Recorded' : 'Made-up'}</span> {s.label}
          </div>
          <div className="muted small mt-xs">
            {own && me?.state === 'done' ? `You finished at ${clockAt(s.startClock, sec)} · the whole day is shown` : sec > 0 ? `${clockAt(s.startClock, sec)} · minute ${Math.ceil(sec / 60)} of ${s.minutes}` : `${s.minutes} minutes`}{limits(s) ? ` · limits: ${limits(s)}` : ''} · by {s.creator}
            {s.closesAt ? ` · open until ${shortDate(s.closesAt)}` : ''}
          </div>
        </div>
        {!own && mine && s.state === 'lobby' && (
          <button className="btn gold big" disabled={busy} onClick={() => act('start')}>
            Start the clock
          </button>
        )}
        {!me && !closed && (
          <button className="btn gold big" disabled={busy} onClick={() => act('join')}>
            Join this session
          </button>
        )}
        {me && (
          <button className={`btn coach-btn ${coachOpen ? 'on' : ''}`} onClick={() => setCoachOpen((o) => !o)} aria-expanded={coachOpen}>
            💬 Coach
          </button>
        )}
      </div>

      {own && me && me.state !== 'done' && !closed && (
        <div className="player card">
          <button
            className={`btn big ${playing ? '' : 'gold'}`}
            onClick={() => setPlaying((p) => !p)}
            aria-label={playing ? 'Pause' : 'Play'}
          >
            {playing ? 'Pause' : me.state === 'ready' ? 'Play' : 'Continue'}
          </button>
          <div className="grow">
            <div className="row wrap">
              <span className="muted small">Speed</span>
              <Chips value={speed} onPick={setSpeed} label="Speed" options={SPEEDS.map((x) => ({ v: x, label: `${x}×` }))} />
            </div>
            <div className="progress" aria-label={`${progress}% of the day`}>
              <span style={{ width: `${progress}%` }} />
            </div>
          </div>
          {me.state === 'playing' && (
            <button className="btn ghost" disabled={busy} onClick={() => confirm('End your run here? Anything open closes at the current quote, and you cannot come back to it.') && act('finish')}>
              End my run
            </button>
          )}
        </div>
      )}
      {!own && mine && (s.state === 'live' || s.state === 'paused') && (
        <div className="player card">
          <button className="btn big" disabled={busy} onClick={() => act(s.state === 'live' ? 'pause' : 'resume')}>
            {s.state === 'live' ? 'Pause for everyone' : 'Resume'}
          </button>
          <div className="row wrap grow">
            <span className="muted small">Speed for everyone</span>
            <Chips value={s.speed} onPick={(x) => act('speed', { speed: x })} label="Speed" options={SPEEDS.map((x) => ({ v: x, label: `${x}×` }))} />
          </div>
        </div>
      )}
      {!own && s.state === 'lobby' && (
        <div className="card next">
          <b>Waiting for {mine ? 'you' : s.creator} to start the clock.</b>
          <span className="muted"> Everyone who joins sees the same candles from the same moment. {s.seats} taking part so far.</span>
        </div>
      )}

      <div className="practice-grid">
        <div className="chart-col">
          <div className="row wrap studies" role="group" aria-label="Indicators">
            {STUDIES.map((x) => (
              <button key={x.id} className={`chip small ${studies.includes(x.id) ? 'on' : ''}`} aria-pressed={studies.includes(x.id)} onClick={() => toggleStudy(x.id)} title={x.label}>
                <span className="swatch" style={{ background: x.color }} />
                {x.label}
              </button>
            ))}
          </div>
          <div className="chart-box" ref={chartEl} aria-label={`Candles for ${s.symbol}`} style={{ height: 360 + panes * 110 }}>
            {sec === 0 && <div className="chart-empty muted">{own ? (me ? 'Press Play to start your day.' : 'Join to play this day.') : 'The first candle appears when the clock starts.'}</div>}
          </div>
          <div className="quote row">
            <span className="muted small">Bid</span> <b className="mono">{quote?.bid != null ? quote.bid.toFixed(2) : '—'}</b>
            <span className="muted small">Ask</span> <b className="mono">{quote?.ask != null ? quote.ask.toFixed(2) : '—'}</b>
            <span className="spacer" />
            {lastPrice != null && <span className="muted small mono">Last {lastPrice.toFixed(2)}</span>}
          </div>
          {me && !done && (
            <div className="trade-bar">
              <button className="btn trade long" disabled={!tradable || busy || !canEnter('long')} onClick={() => act('order', { action: 'long' })}>
                {me.pos?.side === 'long' ? 'Add long' : 'Long'}
                <span>buy {v.rules.shares.toLocaleString()} at the ask</span>
              </button>
              <button className="btn trade short" disabled={!tradable || busy || !canEnter('short')} onClick={() => act('order', { action: 'short' })}>
                {me.pos?.side === 'short' ? 'Add short' : 'Short'}
                <span>sell {v.rules.shares.toLocaleString()} at the bid</span>
              </button>
              <button className="btn trade flat" disabled={!tradable || busy || !me.pos} onClick={() => act('order', { action: 'flatten' })}>
                Flatten
                <span>close the position</span>
              </button>
            </div>
          )}
          {me && !done && (
            <div className="status row wrap">
              {me.pos ? (
                <span>
                  <b className={me.pos.side === 'long' ? 'ok' : 'bad'}>{me.pos.side === 'long' ? 'Long' : 'Short'}</b> {posQty.toLocaleString()}
                  {(me.pos.entries ?? 1) > 1 ? ` (${me.pos.entries} entries)` : ''} at {px(me.pos.entry)} · <b className={openUsd >= 0 ? 'ok' : 'bad'}>{money(openUsd)}</b> <span className="muted small">({pct(openPct)})</span> open
                </span>
              ) : (
                <span className="muted">No position.{own && me.state === 'playing' && !playing ? ' Paused: you can still trade.' : ''}</span>
              )}
              <span className="spacer" />
              <span className="muted small">
                {me.trades.length} trade{me.trades.length === 1 ? '' : 's'} so far{me.tradesLeft != null ? ` · ${me.tradesLeft} left` : ''}
              </span>
              {me.coolOffLeft > 0 && !me.pos && <span className="warn small">Wait {me.coolOffLeft} min after that loss</span>}
            </div>
          )}
        </div>

        <aside className="side-col">
          <section className="card">
            <h3>{v.board.revealed ? 'Results' : 'Who is playing'}</h3>
            {!v.board.revealed && <p className="muted small">Results show once you finish, so nobody spoils the day.</p>}
            {v.board.rows.length === 0 ? (
              <p className="muted small">Nobody yet.</p>
            ) : (
              <ol className="board">
                {v.board.rows.map((r) => (
                  <li key={r.memberId} className={r.memberId === ctx.me.id ? 'me' : ''}>
                    <span className="rank">{r.rank ?? '·'}</span>
                    <Avatar m={ctx.members.get(r.memberId)} size="sm" />
                    <span className="grow">
                      <span className="clip">
                        {r.name}
                        {r.inPosition && <span className="muted small"> · {r.inPosition}</span>}
                      </span>
                      <span className="muted small">{r.score !== undefined ? `${r.trades} trade${r.trades === 1 ? '' : 's'} · ${r.kept} within the rules` : r.status === 'playing' ? `playing · ${r.progress}%` : r.status}</span>
                    </span>
                    {r.score !== undefined && (
                      <span className="right">
                        <b className="mono">{r.score}</b>
                        <span className={`small mono ${r.resultPct! >= 0 ? 'ok' : 'bad'}`}>{pct(r.resultPct!)}</span>
                        {r.pnl !== undefined && <span className={`small mono ${r.pnl >= 0 ? 'ok' : 'bad'}`}>{money(r.pnl)}</span>}
                      </span>
                    )}
                  </li>
                ))}
              </ol>
            )}
            <p className="muted small mt">Score: {v.rules.score}.</p>
          </section>
          <section className="card">
            <h3>The rules</h3>
            <ul className="rules small">
              <li>Each entry is {v.rules.shares.toLocaleString()} shares. Press Long again while long (or Short while short) to add{v.rules.maxEntries ? `, up to ${v.rules.maxEntries} entries` : ''}; your entry price is the average. Flatten closes it all.</li>
              <li>A trade runs from the first entry to flat. {v.rules.maxTrades ? `This session allows ${v.rules.maxTrades} trades.` : 'Trade as often as you like.'} Every trade counts toward the score.</li>
              <li>Results count per {v.rules.shares.toLocaleString()}-share lot, so adding doubles both the gain and the loss.</li>
              <li>After a losing trade, wait {v.rules.coolOffMin} minutes (day time) before the next. You can trade anyway; it counts as a broken rule.</li>
              <li>Anything open at the end is closed at the last quote.</li>
              {own && <li>Your clock only moves forward: pause and change speed as you like, but there is no going back.</li>}
            </ul>
          </section>
        </aside>
      </div>

      {done && me && (
        <section className="card next mt">
          <div className="eyebrow">You finished</div>
          {me.shared ? (
            <>
              <h2>Shared with everyone</h2>
              <p className="muted">Your session and notes are in the Feed, with a line in #practice.</p>
              <div className="row wrap">
                <button className="btn" onClick={() => ctx.go('feed')}>
                  See it in the Feed
                </button>
                <button className="btn" onClick={() => setCoachOpen(true)}>
                  Ask the coach about it
                </button>
                <button className="btn ghost" onClick={() => ctx.go('practice')}>
                  Start another
                </button>
              </div>
            </>
          ) : (
            <>
              <h2>Share your session</h2>
              <p className="muted">One post with all your trades and the result, plus what you did and what you learned. It goes to the Feed, with a line in #practice.</p>
              <textarea className="notes" rows={4} maxLength={2000} placeholder="What was your plan? What worked, what didn't, what will you do differently?" value={notes} onChange={(e) => setNotes(e.target.value)} />
              <div className="row wrap">
                <button
                  className="btn gold"
                  disabled={busy}
                  onClick={() =>
                    post(`/api/practice/${id}/post-result`, { text: notes }).then(
                      () => {
                        ctx.say('Shared with everyone');
                        load();
                      },
                      (e: Error) => ctx.say(e.message),
                    )
                  }
                >
                  Share with everyone
                </button>
                <button className="btn" onClick={() => setCoachOpen(true)}>
                  Ask the coach about it
                </button>
                <button className="btn ghost" onClick={() => ctx.go('practice')}>
                  Start another
                </button>
              </div>
            </>
          )}
        </section>
      )}

      {v.board.revealed && v.board.rows.some((r) => r.tradeList?.length) && (
        <section className="card mt compare">
          <h3>Compare</h3>
          <p className="muted small">Everyone's entries and exits on the same day. Choose whose to show on the chart.</p>
          {v.board.rows
            .filter((r) => r.tradeList)
            .map((r) => {
              const color = colorOf(r.memberId);
              const on = !hidden.includes(r.memberId);
              return (
                <div key={r.memberId} className="cmp-person">
                  <div className="row wrap">
                    <button className={`chip small ${on ? 'on' : ''}`} aria-pressed={on} onClick={() => setHidden((h) => (on ? [...h, r.memberId] : h.filter((x) => x !== r.memberId)))}>
                      <span className="swatch" style={{ background: color }} />
                      {r.name}
                      {r.memberId === ctx.me.id ? ' (you)' : ''}
                    </button>
                    <span className="muted small">
                      {r.rank ? `#${r.rank} · ` : ''}score {r.score} · {pct(r.resultPct ?? 0)} · {money(r.pnl ?? 0)} · {r.trades} trade{r.trades === 1 ? '' : 's'}, {r.kept} within the rules
                    </span>
                  </div>
                  {r.tradeList!.length === 0 ? (
                    <p className="muted small">No trades: sat this one out.</p>
                  ) : (
                    <div className="table-wrap">
                      <table className="cmp">
                        <thead>
                          <tr>
                            <th>#</th>
                            <th>Side</th>
                            <th>Size</th>
                            <th>In</th>
                            <th>Out</th>
                            <th>Held</th>
                            <th className="num">Result</th>
                            <th className="num">$</th>
                            <th>Rules</th>
                          </tr>
                        </thead>
                        <tbody>
                          {r.tradeList!.map((t, i) => (
                            <tr key={i}>
                              <td>{i + 1}</td>
                              <td className={t.side === 'long' ? 'ok' : 'bad'}>{t.side === 'long' ? 'Long' : 'Short'}</td>
                              <td>
                                {t.qty.toLocaleString()}
                                {t.entries > 1 ? <span className="muted"> ({t.entries})</span> : null}
                              </td>
                              <td className="mono">
                                {clockAt(s.startClock, t.openedSec)} @ {px(t.entry)}
                              </td>
                              <td className="mono">
                                {clockAt(s.startClock, t.closedSec)} @ {t.exit.toFixed(2)}
                              </td>
                              <td>{Math.max(0, Math.round((t.closedSec - t.openedSec) / 60))} min</td>
                              <td className={`num mono ${t.resultPct >= 0 ? 'ok' : 'bad'}`}>{pct(t.resultPct)}</td>
                              <td className={`num mono ${(t.pnl ?? 0) >= 0 ? 'ok' : 'bad'}`}>{t.pnl === null ? '—' : money(t.pnl)}</td>
                              <td>{t.brokeRule ? <span className="warn">broke</span> : <span className="ok">kept</span>}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              );
            })}
        </section>
      )}

      {me && !done && cards.length > 0 && (
        <section className="card mt">
          <h3>Your trades so far</h3>
          <div className="your-trades">
            {cards.map((c, n) => (
              <Card key={n} c={c} />
            ))}
          </div>
          <p className="muted small">When you finish, you share the whole session at once, with your notes.</p>
        </section>
      )}

      {coachOpen && me && (
        <div className="coach-dock" role="complementary" aria-label="Coach">
          <Coach ctx={ctx} dock sessionId={id} onClose={() => setCoachOpen(false)} />
        </div>
      )}

      {ask && (
        <div className="modal-back" role="dialog" aria-modal="true" aria-labelledby="ask-title">
          <div className="card modal">
            <h3 id="ask-title">The 15-minute rule</h3>
            <p>{ask.text}</p>
            <p className="muted small">Waiting after a loss is the habit this practice is for. If you trade anyway it counts as a broken rule on the board.</p>
            <div className="row wrap">
              <button className="btn primary" onClick={() => setAsk(null)}>
                I'll wait
              </button>
              <button
                className="btn ghost"
                onClick={() => {
                  const a = ask.action;
                  setAsk(null);
                  void act('order', { action: a, override: true });
                }}
              >
                Trade anyway
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

