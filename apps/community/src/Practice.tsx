/**
 * Practice together (0.18.1): a list of sessions with one clear "Start a session" button, and a session screen
 * with the candles everyone sees on one clock, three big buttons (Long, Short, Flatten), the rules in plain
 * words, a live leaderboard and your own trades, each with a button to share it. Every day here is fabricated.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { CandlestickSeries, ColorType, createChart, type IChartApi, type ISeriesApi, type UTCTimestamp } from 'lightweight-charts';
import { ApiError, get, pct, post, type TradeCard } from './api';
import type { Ctx } from './App';
import { Avatar, Card } from './bits';

interface Bar {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
  bid: number;
  ask: number;
}
interface SessionSummary {
  id: string;
  name: string;
  symbol: string;
  kind: 'practice' | 'competition';
  createdBy: string;
  creator: string;
  createdAt: string;
  minutes: number;
  speed: number;
  state: 'lobby' | 'live' | 'paused' | 'done';
  index: number;
  seats: number;
  joined?: boolean;
}
interface Trade {
  side: 'long' | 'short';
  entry: number;
  exit: number;
  resultPct: number;
  openedMin: number;
  closedMin: number;
  brokeRule: boolean;
}
interface Row {
  memberId: string;
  name: string;
  resultPct: number;
  trades: number;
  kept: number;
  score: number;
  rank: number;
  inPosition: 'long' | 'short' | null;
}
interface View {
  session: SessionSummary;
  bars: Bar[];
  quote: { bid: number; ask: number } | null;
  board: Row[];
  me: { pos: { side: 'long' | 'short'; entry: number; openedMin: number; brokeRule: boolean } | null; trades: Trade[]; broken: number; coolOffLeft: number; tradesLeft: number } | null;
  rules: { maxTrades: number; coolOffMin: number; shares: number; score: string };
}

const STATE: Record<SessionSummary['state'], string> = { lobby: 'Waiting to start', live: 'Live', paused: 'Paused', done: 'Finished' };
/** Session minute → a timestamp the chart can show as a time of day from 9:30. */
const ts = (t: number) => (Date.UTC(2000, 0, 3, 9, 30) / 1000 + t * 60) as UTCTimestamp;
const clock = (t: number) => {
  const m = 9 * 60 + 30 + t;
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
};

export function Practice({ ctx }: { ctx: Ctx }) {
  return ctx.arg ? <SessionScreen ctx={ctx} id={ctx.arg} /> : <SessionList ctx={ctx} />;
}

function SessionList({ ctx }: { ctx: Ctx }) {
  const [list, setList] = useState<SessionSummary[] | null>(null);
  const [kind, setKind] = useState<'practice' | 'competition'>('practice');
  const [minutes, setMinutes] = useState(60);
  const [speed, setSpeed] = useState(10);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => void get<{ sessions: SessionSummary[] }>('/api/practice').then((r) => setList(r.sessions)), []);
  useEffect(load, [load]);
  useEffect(() => ctx.on((e) => (e.type === 'practice' ? load() : undefined)), [ctx, load]);

  const start = async () => {
    setBusy(true);
    try {
      const v = await post<View>('/api/practice', { kind, minutes, speed });
      ctx.go('practice', v.session.id);
    } catch (e) {
      ctx.say((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const open = list?.filter((s) => s.state !== 'done') ?? [];
  const done = list?.filter((s) => s.state === 'done') ?? [];

  return (
    <div className="page narrow">
      <h1>Practice</h1>
      <p className="muted">Trade a made-up day together. Everyone sees the same candles on the same clock; nothing is at stake. Each day is fabricated by the platform and labelled so.</p>

      <section className="card next">
        <div className="eyebrow">Start a session</div>
        <h2>Open a made-up day for everyone</h2>
        <div className="row wrap mt">
          <div className="field">
            Kind
            <div className="row">
              <button className={`chip ${kind === 'practice' ? 'on' : ''}`} onClick={() => setKind('practice')}>
                Practice
              </button>
              <button className={`chip ${kind === 'competition' ? 'on' : ''}`} onClick={() => setKind('competition')}>
                Competition
              </button>
            </div>
          </div>
          <div className="field">
            Length
            <div className="row">
              {[30, 60, 120].map((m) => (
                <button key={m} className={`chip ${minutes === m ? 'on' : ''}`} onClick={() => setMinutes(m)}>
                  {m} min
                </button>
              ))}
            </div>
          </div>
          <div className="field">
            Speed
            <div className="row">
              {[5, 10, 30].map((x) => (
                <button key={x} className={`chip ${speed === x ? 'on' : ''}`} onClick={() => setSpeed(x)}>
                  {x}×
                </button>
              ))}
            </div>
          </div>
        </div>
        <p className="muted small">
          {kind === 'competition' ? 'A competition takes people only before it starts, and its results count toward competition milestones. ' : 'People can join a practice session while it runs. '}
          {minutes} minutes at {speed}× takes about {Math.round((minutes * 60) / speed / 60)} real minutes.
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
              <span className={`pill ${s.state}`}>{STATE[s.state]}</span>
              <span className="grow">
                <b>{s.name}</b> <span className="muted small">· {s.kind === 'competition' ? 'competition' : 'practice'} · {s.minutes} min · {s.speed}× · started by {s.creator}</span>
                <span className="muted small clip">
                  {s.seats} taking part{s.joined ? ', you included' : ''}
                </span>
              </span>
              <span className="btn primary">{s.joined ? 'Open' : 'Join'}</span>
            </button>
          ))}
        </div>
      )}

      {done.length > 0 && (
        <>
          <h2 className="mt">Finished</h2>
          <div className="now-list">
            {done.slice(0, 10).map((s) => (
              <button key={s.id} className="now-item" onClick={() => ctx.go('practice', s.id)}>
                <span className="pill done">Finished</span>
                <span className="grow">
                  <b>{s.name}</b> <span className="muted small">· {s.seats} took part{s.joined ? ', you included' : ''}</span>
                </span>
                <span className="muted small">Results →</span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function SessionScreen({ ctx, id }: { ctx: Ctx; id: string }) {
  const [v, setV] = useState<View | null>(null);
  const [err, setErr] = useState('');
  const [ask, setAsk] = useState<{ action: 'long' | 'short'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const chartEl = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const series = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const shown = useRef(0);

  const load = useCallback(
    () =>
      void get<View>(`/api/practice/${id}`).then(
        (r) => {
          setV(r);
          setErr('');
        },
        (e: Error) => setErr(e.message),
      ),
    [id],
  );
  useEffect(load, [load]);

  // One chart for the screen; candles are appended as the clock moves.
  useEffect(() => {
    if (!chartEl.current) return;
    const c = createChart(chartEl.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: '#0b0f14' }, textColor: '#9fb0c2', attributionLogo: false },
      grid: { vertLines: { color: '#141b24' }, horzLines: { color: '#141b24' } },
      rightPriceScale: { borderColor: '#1c2530' },
      timeScale: { borderColor: '#1c2530', timeVisible: true, secondsVisible: false, rightOffset: 4 },
      crosshair: { mode: 0 },
      localization: { timeFormatter: (t: number) => clock(Math.round((t - ts(0)) / 60)) },
    });
    series.current = c.addSeries(CandlestickSeries, { upColor: '#3dd68c', downColor: '#f07178', borderVisible: false, wickUpColor: '#3dd68c', wickDownColor: '#f07178' });
    chart.current = c;
    shown.current = 0;
    return () => {
      c.remove();
      chart.current = null;
      series.current = null;
    };
  }, [v === null]);

  useEffect(() => {
    if (!v || !series.current) return;
    if (v.bars.length < shown.current || shown.current === 0) series.current.setData(v.bars.map((b) => ({ time: ts(b.t), open: b.o, high: b.h, low: b.l, close: b.c })));
    else for (const b of v.bars.slice(shown.current)) series.current.update({ time: ts(b.t), open: b.o, high: b.h, low: b.l, close: b.c });
    // The whole session's width from the start, so the day fills in from left to right.
    if (v.bars.length && shown.current !== v.bars.length) chart.current?.timeScale().setVisibleLogicalRange({ from: -1, to: v.session.minutes + 1 });
    shown.current = v.bars.length;
  }, [v]);

  // Live: a tick adds a candle here and asks for the board; anything else about this session reloads.
  useEffect(
    () =>
      ctx.on((e) => {
        if (e.id !== id) return;
        if (e.type === 'practice-tick') load();
        if (e.type === 'practice') load();
      }),
    [ctx, id, load],
  );

  const act = async (path: string, body: unknown = {}) => {
    setBusy(true);
    try {
      const r = await post<View & { filled?: { side: string; price: number } }>(`/api/practice/${id}/${path}`, body);
      setV(r);
      if (r.filled) ctx.say(`${r.filled.side === 'buy' ? 'Bought' : 'Sold'} ${r.rules.shares} at ${r.filled.price.toFixed(2)}`);
    } catch (e) {
      const a = e as ApiError;
      if (a.status === 409 && a.data?.rule === 'cool-off' && (path === 'order') && typeof body === 'object') setAsk({ action: (body as { action: 'long' | 'short' }).action, text: a.message });
      else ctx.say(a.message);
    } finally {
      setBusy(false);
    }
  };

  const share = async (n: number, where: 'chat' | 'feed', c: TradeCard) => {
    try {
      if (where === 'chat') await post('/api/rooms/practice/messages', { card: { sessionId: id, n }, text: '' });
      else await post('/api/posts', { card: { sessionId: id, n }, text: `${c.resultPct >= 0 ? 'What went right' : 'What I learned'}: ` });
      ctx.say(where === 'chat' ? 'Shared in the practice room' : 'Posted to the feed: add your notes there');
      if (where === 'feed') ctx.go('feed');
    } catch (e) {
      ctx.say((e as Error).message);
    }
  };

  if (err) return <div className="page narrow"><div className="error">{err}</div><button className="btn" onClick={() => ctx.go('practice')}>← All sessions</button></div>;
  if (!v) return <div className="center muted">Loading…</div>;
  const s = v.session;
  const me = v.me;
  const mine = s.createdBy === ctx.me.id || ctx.me.role === 'owner';
  const last = v.bars.at(-1);
  const openPct = me?.pos && v.quote ? (((me.pos.side === 'long' ? v.quote.bid : v.quote.ask) - me.pos.entry) / me.pos.entry) * 100 * (me.pos.side === 'long' ? 1 : -1) : 0;
  const tradable = !!me && (s.state === 'live' || s.state === 'paused');
  const cards: TradeCard[] = (me?.trades ?? []).map((t) => ({ sessionId: s.id, sessionName: s.name, symbol: s.symbol, side: t.side, entry: t.entry, exit: t.exit, resultPct: t.resultPct, heldMin: t.closedMin - t.openedMin, keptRules: !t.brokeRule }));

  return (
    <div className="page practice">
      <div className="row wrap">
        <button className="link" onClick={() => ctx.go('practice')}>
          ← All sessions
        </button>
      </div>
      <div className="row wrap session-head">
        <div className="grow">
          <div className="eyebrow">{s.kind === 'competition' ? 'Competition' : 'Practice'} · fabricated day</div>
          <h1>
            {s.name} <span className="muted small">{s.symbol}</span>
          </h1>
          <div className="muted small">
            <span className={`pill ${s.state}`}>{STATE[s.state]}</span> {s.index > 0 ? `${clock(s.index)} · minute ${s.index} of ${s.minutes}` : `${s.minutes} minutes at ${s.speed}×`} · started by {s.creator}
          </div>
        </div>
        {mine && s.state === 'lobby' && (
          <button className="btn gold big" disabled={busy} onClick={() => act('start')}>
            Start the clock
          </button>
        )}
        {mine && s.state === 'live' && (
          <button className="btn" disabled={busy} onClick={() => act('pause')}>
            Pause for everyone
          </button>
        )}
        {mine && s.state === 'paused' && (
          <button className="btn primary" disabled={busy} onClick={() => act('resume')}>
            Resume
          </button>
        )}
        {!me && s.state !== 'done' && (
          <button className="btn gold big" disabled={busy} onClick={() => act('join')}>
            Join this session
          </button>
        )}
      </div>

      {s.state === 'lobby' && (
        <div className="card next">
          <b>Waiting for {mine ? 'you' : s.creator} to start the clock.</b>
          <span className="muted"> Everyone who joins sees the same candles from the same moment. {s.seats} taking part so far.</span>
        </div>
      )}

      <div className="practice-grid">
        <div className="chart-col">
          <div className="chart-box" ref={chartEl} aria-label={`Candles for ${s.symbol}`}>
            {s.index === 0 && <div className="chart-empty muted">The first candle appears when the clock starts.</div>}
          </div>
          <div className="quote row">
            <span className="muted small">Bid</span> <b className="mono">{v.quote ? v.quote.bid.toFixed(2) : '—'}</b>
            <span className="muted small">Ask</span> <b className="mono">{v.quote ? v.quote.ask.toFixed(2) : '—'}</b>
            <span className="spacer" />
            {last && <span className="muted small mono">Last {last.c.toFixed(2)}</span>}
          </div>
          {me && (
            <div className="trade-bar">
              <button className="btn trade long" disabled={!tradable || busy || !!me.pos || me.tradesLeft <= 0} onClick={() => act('order', { action: 'long' })}>
                Long
                <span>buy {v.rules.shares} at the ask</span>
              </button>
              <button className="btn trade short" disabled={!tradable || busy || !!me.pos || me.tradesLeft <= 0} onClick={() => act('order', { action: 'short' })}>
                Short
                <span>sell {v.rules.shares} at the bid</span>
              </button>
              <button className="btn trade flat" disabled={!tradable || busy || !me.pos} onClick={() => act('order', { action: 'flatten' })}>
                Flatten
                <span>close the position</span>
              </button>
            </div>
          )}
          {me && (
            <div className="status row wrap">
              {me.pos ? (
                <span>
                  <b className={me.pos.side === 'long' ? 'ok' : 'bad'}>{me.pos.side === 'long' ? 'Long' : 'Short'}</b> {v.rules.shares} from {me.pos.entry.toFixed(2)} ·{' '}
                  <b className={openPct >= 0 ? 'ok' : 'bad'}>{pct(openPct)}</b> open
                </span>
              ) : (
                <span className="muted">No position.</span>
              )}
              <span className="spacer" />
              <span className="muted small">{me.tradesLeft} of {v.rules.maxTrades} trades left</span>
              {me.coolOffLeft > 0 && !me.pos && <span className="warn small">Wait {me.coolOffLeft} min after that loss</span>}
            </div>
          )}
        </div>

        <aside className="side-col">
          <section className="card">
            <h3>Leaderboard</h3>
            {v.board.length === 0 ? (
              <p className="muted small">Nobody yet.</p>
            ) : (
              <ol className="board">
                {v.board.map((r) => (
                  <li key={r.memberId} className={r.memberId === ctx.me.id ? 'me' : ''}>
                    <span className="rank">{r.rank}</span>
                    <Avatar m={ctx.members.get(r.memberId)} size="sm" />
                    <span className="grow">
                      <span className="clip">
                        {r.name}
                        {r.inPosition && <span className="muted small"> · {r.inPosition}</span>}
                      </span>
                      <span className="muted small">
                        {r.trades} trade{r.trades === 1 ? '' : 's'} · {r.kept} within the rules
                      </span>
                    </span>
                    <span className="right">
                      <b className="mono">{r.score}</b>
                      <span className={`small mono ${r.resultPct >= 0 ? 'ok' : 'bad'}`}>{pct(r.resultPct)}</span>
                    </span>
                  </li>
                ))}
              </ol>
            )}
            <p className="muted small mt">Score: {v.rules.score}.</p>
          </section>
          <section className="card">
            <h3>The rules</h3>
            <ul className="rules small">
              <li>{v.rules.shares} shares a trade, one position at a time.</li>
              <li>At most {v.rules.maxTrades} trades.</li>
              <li>After a losing trade, wait {v.rules.coolOffMin} minutes before the next. You can trade anyway; it counts as a broken rule.</li>
              <li>Anything open at the end is closed at the last quote.</li>
            </ul>
          </section>
        </aside>
      </div>

      {me && cards.length > 0 && (
        <section className="card mt">
          <h3>Your trades</h3>
          {cards.map((c, n) => (
            <div key={n} className="row wrap your-trade">
              <div className="grow">
                <Card c={c} />
              </div>
              <button className="btn" onClick={() => share(n, 'chat', c)}>
                Share in chat
              </button>
              <button className="btn" onClick={() => share(n, 'feed', c)}>
                Write it up
              </button>
            </div>
          ))}
        </section>
      )}

      {s.state === 'done' && me && (
        <section className="card next mt">
          <div className="eyebrow">Finished</div>
          <h2>How did it go?</h2>
          <p className="muted">Post your result so everyone can see it, write up a trade above, or ask the coach what to work on.</p>
          <div className="row wrap">
            <button className="btn gold" onClick={() => post(`/api/practice/${id}/post-result`).then(() => ctx.say('Result posted to the feed'), (e: Error) => ctx.say(e.message))}>
              Post my result
            </button>
            <button className="btn" onClick={() => ctx.go('coach', id)}>
              Ask the coach about it
            </button>
            <button className="btn ghost" onClick={() => ctx.go('practice')}>
              Start another
            </button>
          </div>
        </section>
      )}

      {ask && (
        <div className="modal-back" role="dialog" aria-modal="true" aria-labelledby="ask-title">
          <div className="card modal">
            <h3 id="ask-title">The 15-minute rule</h3>
            <p>{ask.text}</p>
            <p className="muted small">Waiting after a loss is the habit this practice is for. If you trade anyway it counts as a broken rule on the leaderboard.</p>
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
