/** Findings (0.17.0): trendstat's own documents, and every report its runs wrote, newest first. */
import { useEffect, useState } from 'react';
import { bytes, type Api } from './api';
import { markdown } from './md';

export function FindingsPage({ api, say }: { api: Api; say: (m: string | null) => void }) {
  const [docs, setDocs] = useState<{ name: string; title: string; bytes: number }[]>([]);
  const [reports, setReports] = useState<{ dir: string; files: { path: string; mtimeMs: number; bytes: number }[] } | null>(null);
  const [view, setView] = useState<{ title: string; html?: string; text?: string; url?: string } | null>(null);
  useEffect(() => {
    if (!api.hasStats) return;
    api.docs().then(
      (d) => {
        setDocs(d);
        const first = d.find((x) => /FINDINGS/.test(x.name)) ?? d[0];
        if (first) void openDoc(first.name, first.title);
      },
      (e) => say(`Documents: ${(e as Error).message}`),
    );
    api.reports().then(setReports, () => setReports(null));
  }, []);
  const openDoc = async (name: string, title: string) => setView({ title, html: markdown(await api.doc(name)) });
  const openReport = async (path: string) => {
    if (/\.(png|svg)$/i.test(path)) setView({ title: path, url: await api.reportUrl(path) });
    else {
      const t = await api.reportText(path);
      setView(/\.md$/i.test(path) ? { title: path, html: markdown(t) } : { title: path, text: t });
    }
  };
  if (!api.hasStats) return <div className="page"><p className="muted">The stats service is not connected: start it (pnpm dev starts it), then open this page with pnpm stat.</p></div>;
  return (
    <div className="page split">
      <aside className="side">
        <h3>trendstat's documents</h3>
        <ul className="list">
          {docs.map((d) => (
            <li key={d.name} className={view?.title === d.title ? 'sel' : ''} onClick={() => void openDoc(d.name, d.title)}>
              {d.title} <div className="small muted">{d.name.replace(/^trendstat-/, '')}</div>
            </li>
          ))}
        </ul>
        <h3>Reports</h3>
        {reports?.files.length ? null : <p className="small muted">No reports yet: studies write theirs here when they run.</p>}
        <ul className="list">
          {(reports?.files ?? []).slice(0, 200).map((f) => (
            <li key={f.path} className={view?.title === f.path ? 'sel' : ''} onClick={() => void openReport(f.path)}>
              {f.path} <span className="small muted">{bytes(f.bytes)}</span>
            </li>
          ))}
        </ul>
        {reports ? <p className="small muted">in {reports.dir}</p> : null}
      </aside>
      <div className="body">
        {view ? (
          <section className="panel doc">
            {view.html ? <div className="md" dangerouslySetInnerHTML={{ __html: view.html }} /> : view.url ? <img className="report" src={view.url} alt={view.title} /> : <pre className="out">{view.text}</pre>}
          </section>
        ) : (
          <p className="muted">Pick a document or a report.</p>
        )}
      </div>
    </div>
  );
}
