/** Trades (0.17.0): the record's closed trades by day, with their timing and decision measures, on their candles. */
import { useEffect, useMemo, useState } from 'react';
import { dur, etTime, money, msText, signed, type Api, type Bar, type StatDay, type Trade } from './api';
import { Chart, type Marker, type Span } from './Chart';

const SCREENS: Record<string, string> = { desk: 'Desk', trader: 'Live Trader', tutor: 'Tutor', 'trader-v01': 'Trader v01' };

export function TradesPage({ api, say }: { api: Api; say: (m: string | null) => void }) {
  const [days, setDays] = useState<{ day: string; events: number }[] | null>(null);
  const [day, setDay] = useState('');
  const [data, setData] = useState<StatDay | null>(null);
  const [screen, setScreen] = useState('');
  const [account, setAccount] = useState('');
  const [rewound, setRewound] = useState(false);
  const [pick, setPick] = useState<Trade | null>(null);
  const [bars, setBars] = useState<Bar[] | null>(null);
  const [barsNote, setBarsNote] = useState('');

  useEffect(() => {
    api.recordDays().then(
      (d) => {
        setDays(d);
        if (d.length) setDay(d[d.length - 1]!.day);
      },
      (e) => say(`Record: ${(e as Error).message}`),
    );
  }, []);
  useEffect(() => {
    if (!day) return;
    setData(null);
    setPick(null);
    api.trades(day).then(setData, (e) => say(`Trades: ${(e as Error).message}`));
  }, [day]);
  useEffect(() => {
    setBars(null);
    setBarsNote('');
    if (!pick?.marketDay) return;
    api.bars(pick.marketDay, pick.symbol).then(
      (b) => setBars(b.bars),
      (e) => setBarsNote((e as Error).message),
    );
  }, [pick]);

  const trades = useMemo(() => (data?.trades ?? []).filter((t) => (!screen || t.screen === screen) && (!account || t.account === account) && (rewound || !t.rewound)), [data, screen, account, rewound]);
  const accounts = [...new Set((data?.trades ?? []).map((t) => t.account))].sort();
  const screens = [...new Set((data?.trades ?? []).map((t) => t.screen))].sort();
  const s = summarize(trades);

  const marks = useMemo((): { markers: Marker[]; spans: Span[] } => {
    if (!pick?.entryTime || !pick.exitTime) return { markers: [], spans: [] };
    const long = pick.side === 'long';
    return {
      markers: [
        { at: pick.entryTime, position: long ? 'belowBar' : 'aboveBar', color: '#60a5fa', shape: long ? 'arrowUp' : 'arrowDown', text: `${long ? 'BUY' : 'SELL'} ${pick.qty} @ ${pick.entryPrice}` },
        { at: pick.exitTime, position: long ? 'aboveBar' : 'belowBar', color: pick.pl >= 0 ? '#3dd68c' : '#f07178', shape: long ? 'arrowDown' : 'arrowUp', text: `${long ? 'SELL' : 'BUY'} @ ${pick.exitPrice} (${money(pick.pl)})` },
      ],
      spans: [{ from: pick.entryTime, to: pick.exitTime, color: pick.pl >= 0 ? 'rgba(61,214,140,0.10)' : 'rgba(240,113,120,0.10)' }],
    };
  }, [pick]);

  return (
    <div className="page split">
      <aside className="side">
        <h3>Record days</h3>
        {days === null ? <p className="muted small">Reading…</p> : !days.length ? <p className="muted small">The record is empty: trade on Live Trader or practise in the tutor.</p> : null}
        <ul className="list">
          {[...(days ?? [])].reverse().map((d) => (
            <li key={d.day} className={d.day === day ? 'sel' : ''} onClick={() => setDay(d.day)}>
              {d.day} <span className="muted small">{d.events} lines</span>
            </li>
          ))}
        </ul>
      </aside>
      <div className="body">
        <section className="bar">
          <h2>Trades {day ? <span className="muted">· {day}</span> : null}</h2>
          <select value={screen} onChange={(e) => setScreen(e.target.value)}>
            <option value="">Every screen</option>
            {screens.map((x) => (
              <option key={x} value={x}>
                {SCREENS[x] ?? x}
              </option>
            ))}
          </select>
          <select value={account} onChange={(e) => setAccount(e.target.value)}>
            <option value="">Every account</option>
            {accounts.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
          <label className="small">
            <input type="checkbox" checked={rewound} onChange={(e) => setRewound(e.target.checked)} /> include rewound
          </label>
        </section>
        {data ? (
          <section className="tiles">
            <Tile label="Trades" value={`${s.n}`} sub={`${s.wins} won · ${s.n - s.wins} lost`} />
            <Tile label="P/L" value={money(s.pl)} tone={s.pl >= 0 ? 'ok' : 'bad'} sub={`${money(s.n ? s.pl / s.n : 0)} a trade`} />
            <Tile label="Click to fill (median)" value={msText(s.c2f)} sub="entries" />
            <Tile label="Slippage vs quote (mean)" value={s.slip == null ? '—' : `${signed(s.slip)}¢`} sub="a share, entries; + cost" />
            <Tile label="Hold (median)" value={dur(s.hold)} sub={`${s.wall ? `${s.wall} on the wall clock` : 'market or replay clock'}`} />
            <Tile label="Best / worst while held" value={s.best == null ? '—' : `${signed(s.best, 3)} / ${signed(s.worst, 3)}`} sub="$ a share, mean" />
          </section>
        ) : day ? (
          <p className="muted">Reading the record…</p>
        ) : null}
        {data && !trades.length ? <p className="muted">No closed trades here{screen || account ? ' with these filters' : ''}.</p> : null}
        {trades.length ? (
          <div className="tableWrap">
            <table className="grid">
              <thead>
                <tr>
                  <th>Entry (ET)</th>
                  <th>Symbol</th>
                  <th>Side</th>
                  <th className="num">Qty</th>
                  <th className="num">Entry</th>
                  <th className="num">Exit</th>
                  <th className="num">P/L</th>
                  <th className="num">P/L a share</th>
                  <th className="num">Hold</th>
                  <th className="num" title="From the click to the first fill (entry)">Click→fill</th>
                  <th className="num" title="Entry fill against the quote at the click, ¢ a share; + is a cost">Slip ¢</th>
                  <th className="num" title="Exit fill against the quote at the click, ¢ a share; + is a cost">Exit slip ¢</th>
                  <th className="num" title="$ a share: the most ahead and behind while held, from 1-minute candles">Best / worst</th>
                  <th>Screen</th>
                  <th>Account</th>
                </tr>
              </thead>
              <tbody>
                {trades.map((t) => (
                  <tr key={t.id} className={`${pick?.id === t.id ? 'sel' : ''} ${t.rewound ? 'dim' : ''}`} onClick={() => setPick(t)}>
                    <td>
                      {etTime(t.entryTime ?? t.openedAt)}
                      {t.practice && t.marketDay ? <span className="muted small"> {t.marketDay}</span> : null}
                    </td>
                    <td>{t.symbol}</td>
                    <td className={t.side === 'long' ? 'ok' : 'bad'}>{t.side}</td>
                    <td className="num">{t.qty.toLocaleString()}</td>
                    <td className="num">{t.entryPrice.toFixed(2)}</td>
                    <td className="num">{t.exitPrice.toFixed(2)}</td>
                    <td className={`num ${t.pl >= 0 ? 'ok' : 'bad'}`}>{money(t.pl)}</td>
                    <td className="num">{signed(t.plPerShare, 3)}</td>
                    <td className="num" title={`${t.clock} clock`}>
                      {dur(t.holdSec)}
                      {t.clock === 'wall' ? '*' : ''}
                    </td>
                    <td className="num">{msText(t.entry.clickToFillMs)}</td>
                    <td className="num" title={t.entry.quote ? `quote ${t.entry.quote.bid} × ${t.entry.quote.ask} (${t.entry.quote.source})` : 'no quote at the click'}>
                      {signed(t.entry.slippageCents)}
                    </td>
                    <td className="num">{signed(t.exit.slippageCents)}</td>
                    <td className="num">{t.bestPerShare == null ? '—' : `${signed(t.bestPerShare, 3)} / ${signed(t.worstPerShare, 3)}`}</td>
                    <td>
                      {SCREENS[t.screen] ?? t.screen}
                      {t.rewound ? <span className="badge warn">rewound</span> : null}
                    </td>
                    <td>{t.account}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="small muted">* hold on the wall clock: a practice trade from before 0.17.0, timed at the replay speed.</p>
          </div>
        ) : null}
        {pick ? (
          <section className="panel">
            <h3>
              {pick.side === 'long' ? 'Long' : 'Short'} {pick.qty.toLocaleString()} {pick.symbol} · {money(pick.pl)} {pick.marketDay ? <span className="muted small">on {pick.marketDay}</span> : null}
            </h3>
            {pick.marketDay ? bars ? <Chart bars={bars} markers={marks.markers} spans={marks.spans} focus={{ from: pick.entryTime!, to: pick.exitTime! }} height={340} /> : <p className="muted">{barsNote || 'Loading candles…'}</p> : null}
            <div className="legs">
              <LegView title="Entry" leg={pick.entry} />
              <LegView title="Exit" leg={pick.exit} />
            </div>
            {pick.notes.map((n) => (
              <p key={n} className="small muted">
                {n}
              </p>
            ))}
          </section>
        ) : null}
        {data?.orders.some((o) => !o.fills.length) ? (
          <details className="panel">
            <summary>Orders that did not fill ({data.orders.filter((o) => !o.fills.length).length})</summary>
            <table className="grid small">
              <thead>
                <tr>
                  <th>Click (ET)</th>
                  <th>Symbol</th>
                  <th>Side</th>
                  <th className="num">Qty</th>
                  <th>Type</th>
                  <th className="num">Limit</th>
                  <th>Outcome</th>
                  <th>Screen</th>
                </tr>
              </thead>
              <tbody>
                {data.orders
                  .filter((o) => !o.fills.length)
                  .map((o) => (
                    <tr key={o.clientOrderId}>
                      <td>{etTime(o.clientTs)}</td>
                      <td>{o.symbol ?? '—'}</td>
                      <td>{o.side ?? '—'}</td>
                      <td className="num">{o.qty ?? '—'}</td>
                      <td>{o.type ?? '—'}</td>
                      <td className="num">{o.limitPrice ?? '—'}</td>
                      <td>{o.refused ? `refused: ${o.refused}` : (o.status ?? '—')}</td>
                      <td>{SCREENS[o.screen] ?? o.screen}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </details>
        ) : null}
      </div>
    </div>
  );
}

function LegView({ title, leg }: { title: string; leg: Trade['entry'] }) {
  return (
    <div className="leg">
      <h4>{title}</h4>
      <dl>
        <dt>Order</dt>
        <dd>{leg.what ?? '—'}</dd>
        <dt>Click</dt>
        <dd>{etTime(leg.clientTs)}</dd>
        <dt>Click → sent</dt>
        <dd>{msText(leg.clickToSentMs)}</dd>
        <dt>Broker acknowledged</dt>
        <dd>{msText(leg.ackMs)}</dd>
        <dt>Click → fill</dt>
        <dd>{msText(leg.clickToFillMs)}</dd>
        <dt>Filled at</dt>
        <dd>{leg.fillPrice}</dd>
        <dt>Quote at the click</dt>
        <dd>{leg.quote ? `${leg.quote.bid} × ${leg.quote.ask} (${leg.quote.source === 'tape' ? 'recorded' : leg.quote.source === 'replay' ? 'replayed' : 'button price'})` : 'not in the store'}</dd>
        <dt>Slippage</dt>
        <dd>{leg.slippageCents == null ? '—' : `${signed(leg.slippageCents)}¢ a share`}</dd>
        <dt>Against the limit</dt>
        <dd>{leg.vsLimitCents == null ? '—' : `${signed(leg.vsLimitCents)}¢ a share`}</dd>
      </dl>
    </div>
  );
}

function Tile({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: 'ok' | 'bad' }) {
  return (
    <div className="tile">
      <div className="label">{label}</div>
      <div className={`value ${tone ?? ''}`}>{value}</div>
      {sub ? <div className="sub">{sub}</div> : null}
    </div>
  );
}

function median(xs: number[]): number | undefined {
  if (!xs.length) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, x) => a + x, 0) / xs.length : undefined);

function summarize(ts: Trade[]) {
  const counted = ts.filter((t) => !t.rewound);
  const nums = (f: (t: Trade) => number | undefined) => counted.map(f).filter((x): x is number => x != null && Number.isFinite(x));
  return {
    n: counted.length,
    wins: counted.filter((t) => t.pl > 0).length,
    pl: counted.reduce((a, t) => a + t.pl, 0),
    c2f: median(nums((t) => t.entry.clickToFillMs)),
    slip: mean(nums((t) => t.entry.slippageCents)),
    hold: median(nums((t) => t.holdSec)),
    wall: counted.filter((t) => t.clock === 'wall').length,
    best: mean(nums((t) => t.bestPerShare)),
    worst: mean(nums((t) => t.worstPerShare)),
  };
}
