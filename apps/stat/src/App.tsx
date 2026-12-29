/**
 * tradeStat v0 (0.17.0): four pages.
 *  - Data: every stored feed, day and symbol from the catalog, how fully it covers the session, and its candles.
 *  - Trades: the record's closed trades by day, each with its timing and decision measures, on its candles.
 *  - Studies: trendstat through the stats service: build bars, chart a day as trendstat sees it, the signal
 *    against its shuffled null, and every module with its options.
 *  - Findings: trendstat's own documents and the reports its runs wrote.
 */
import { useEffect, useMemo, useState } from 'react';
import type { Api } from './api';
import { DataPage } from './DataPage';
import { TradesPage } from './TradesPage';
import { StudiesPage } from './StudiesPage';
import { FindingsPage } from './FindingsPage';
import { iconUrl } from '@tp/service-kit/icons';

declare const __TP_VERSION__: string;
type Page = 'data' | 'trades' | 'studies' | 'findings';
const PAGES: { id: Page; label: string }[] = [
  { id: 'data', label: 'Data' },
  { id: 'trades', label: 'Trades' },
  { id: 'studies', label: 'Studies' },
  { id: 'findings', label: 'Findings' },
];

export function App({ api }: { api: Api }) {
  const initial = (location.hash.replace('#', '') as Page) || 'data';
  const [page, setPage] = useState<Page>(PAGES.some((p) => p.id === initial) ? initial : 'data');
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    history.replaceState(null, '', `#${page}`);
    // The tab's icon follows the page: Studies is trendstat's own tool in the community's list (0.24.7).
    const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (link) link.href = iconUrl(page === 'studies' ? 'studies' : 'stat');
  }, [page]);
  const say = useMemo(() => (m: string | null) => setNotice(m), []);
  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          Trade Stats <span className="ver">{__TP_VERSION__}</span>
        </div>
        <nav>
          {PAGES.map((p) => (
            <button key={p.id} className={page === p.id ? 'tab on' : 'tab'} onClick={() => setPage(p.id)}>
              {p.label}
            </button>
          ))}
        </nav>
        <div className="spacer" />
        {!api.hasStats ? <span className="warn small">Stats service not connected: Studies and Findings are off</span> : null}
      </header>
      {notice ? (
        <div className="notice" onClick={() => setNotice(null)}>
          {notice}
        </div>
      ) : null}
      <main>
        {page === 'data' ? <DataPage api={api} say={say} /> : null}
        {page === 'trades' ? <TradesPage api={api} say={say} /> : null}
        {page === 'studies' ? <StudiesPage api={api} say={say} /> : null}
        {page === 'findings' ? <FindingsPage api={api} say={say} /> : null}
      </main>
    </div>
  );
}
