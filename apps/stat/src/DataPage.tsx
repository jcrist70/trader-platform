/** Data (0.17.0): the store's catalog, one row per feed, day and symbol, and the chosen day's candles. */
import { useEffect, useMemo, useState } from 'react';
import { bytes, etTime, type Api, type Bar, type CatalogRow } from './api';
import { Chart } from './Chart';

export function DataPage({ api, say }: { api: Api; say: (m: string | null) => void }) {
  const [rows, setRows] = useState<CatalogRow[] | null>(null);
  const [engine, setEngine] = useState('');
  const [store, setStore] = useState('');
  const [feed, setFeed] = useState('');
  const [symbol, setSymbol] = useState('');
  const [pick, setPick] = useState<CatalogRow | null>(null);
  const [bars, setBars] = useState<{ bars: Bar[]; source: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = async (refresh = false) => {
    setBusy(true);
    try {
      const c = await api.catalog(refresh);
      setRows(c.rows);
      setEngine(c.engine);
      setStore(c.store);
    } catch (e) {
      say(`Catalog: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    void load();
  }, []);
  useEffect(() => {
    if (!pick) return;
    setBars(null);
    api.bars(pick.day, pick.symbol, pick.feed).then(
      (b) => setBars(b),
      (e) => say(`Candles: ${(e as Error).message}`),
    );
  }, [pick]);

  const shown = useMemo(() => (rows ?? []).filter((r) => (!feed || r.feed === feed) && (!symbol || r.symbol.includes(symbol.toUpperCase()))).sort((a, b) => b.day.localeCompare(a.day) || a.feed.localeCompare(b.feed) || a.symbol.localeCompare(b.symbol)), [rows, feed, symbol]);
  const total = shown.reduce((a, r) => a + r.bytes, 0);
  const symbols = [...new Set((rows ?? []).map((r) => r.symbol))].sort();

  return (
    <div className="page">
      <section className="bar">
        <h2>Stored days</h2>
        <select value={feed} onChange={(e) => setFeed(e.target.value)}>
          <option value="">SIP and IEX</option>
          <option value="sip">SIP</option>
          <option value="iex">IEX</option>
        </select>
        <select value={symbol} onChange={(e) => setSymbol(e.target.value)}>
          <option value="">All symbols</option>
          {symbols.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        <button onClick={() => void load(true)} disabled={busy}>
          {busy ? 'Reading…' : 'Re-read'}
        </button>
        <span className="muted small">
          {shown.length} symbol-days · {bytes(total)} · {engine} index over {store}
        </span>
      </section>
      {rows === null ? (
        <p className="muted">Reading the store…</p>
      ) : !shown.length ? (
        <p className="muted">Nothing stored yet. The master records while it runs; Load in the tutor fetches a past day.</p>
      ) : (
        <div className="tableWrap">
          <table className="grid">
            <thead>
              <tr>
                <th>Day</th>
                <th>Feed</th>
                <th>Symbol</th>
                <th title="Share of the 390 session minutes with trades">Session</th>
                <th className="num">Trades</th>
                <th className="num">Quotes</th>
                <th className="num">Bars</th>
                <th className="num" title="Of the trades, fetched afterwards from history">From history</th>
                <th title="Seconds of the regular session not held (trades / quotes)">Gaps</th>
                <th>First – last (ET)</th>
                <th className="num">Size</th>
                <th>Golden</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={`${r.feed}/${r.day}/${r.symbol}`} className={pick === r ? 'sel' : ''} onClick={() => setPick(r)}>
                  <td>{r.day}</td>
                  <td>{r.feed.toUpperCase()}</td>
                  <td>{r.symbol}</td>
                  <td>
                    <div className="cov" title={`${Math.round(r.tradeCoverage * 100)}% of the session's minutes have trades`}>
                      <div style={{ width: `${Math.round(r.tradeCoverage * 100)}%` }} className={r.complete ? 'ok' : 'part'} />
                    </div>
                    <span className="small">{Math.round(r.tradeCoverage * 100)}%</span>
                    {r.complete ? <span className="ok small"> whole</span> : null}
                  </td>
                  <td className="num">{r.trades?.records.toLocaleString() ?? '—'}</td>
                  <td className="num">{r.quotes?.records.toLocaleString() ?? '—'}</td>
                  <td className="num">{r.bars?.records.toLocaleString() ?? '—'}</td>
                  <td className="num">{r.trades?.fromHistory ? r.trades.fromHistory.toLocaleString() : '—'}</td>
                  <td className="small">{gapText(r)}</td>
                  <td className="small">
                    {etTime(r.trades?.first ?? r.quotes?.first)} – {etTime(r.trades?.last ?? r.quotes?.last)}
                  </td>
                  <td className="num">{bytes(r.bytes)}</td>
                  <td>{r.golden.length ? <span className="badge" title={r.golden.join('\n')}>golden</span> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {pick ? (
        <section className="panel">
          <h3>
            {pick.symbol} · {pick.day} · {pick.feed.toUpperCase()} {bars ? <span className="muted small">({bars.bars.length} one-minute candles, {bars.source})</span> : null}
          </h3>
          {bars ? bars.bars.length ? <Chart bars={bars.bars} height={360} /> : <p className="muted">No candles for this day.</p> : <p className="muted">Loading candles…</p>}
          {pick.golden.length ? <p className="small muted">Frozen as golden tape: {pick.golden.join(', ')} (Studies can run on it).</p> : null}
        </section>
      ) : null}
    </div>
  );
}

function gapText(r: CatalogRow): string {
  const t = r.gapSeconds.trades ?? 0;
  const q = r.gapSeconds.quotes ?? 0;
  if (!t && !q) return 'none';
  const f = (s: number) => (s >= 60 ? `${Math.round(s / 60)} min` : `${s.toFixed(0)} s`);
  return t === q ? f(t) : `${f(t)} / ${f(q)}`;
}
