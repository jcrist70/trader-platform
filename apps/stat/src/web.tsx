/**
 * tradeStat's entry (0.17.0): signs in from the URL fragment as the desk does (`pnpm stat` opens it) and starts
 * the screens. The master's token reads the catalog and the record; the stats service's port and token run
 * trendstat's studies.
 */
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { client } from './api';
import './styles.css';

const hash = new URLSearchParams(location.hash.slice(1));
for (const k of ['t', 'sp', 'st']) if (hash.get(k)) sessionStorage.setItem(`tp.stat.${k}`, hash.get(k)!);
// Keep the page asked for (#page=studies from the community's Tools menu, 0.18.5); drop the tokens.
if (location.hash) history.replaceState(null, '', location.pathname + (hash.get('page') ? `#${hash.get('page')}` : ''));
const token = sessionStorage.getItem('tp.stat.t');
const sp = sessionStorage.getItem('tp.stat.sp');
const st = sessionStorage.getItem('tp.stat.st');

const root = document.getElementById('root')!;
// Behind the gateway (0.20.0, ADR-0027): the person's own cell, signed in by the gateway; no token in the page.
const viaGateway = !token && (await fetch('/c/me').then((r) => r.ok, () => false));
if (viaGateway) createRoot(root).render(<App api={client({ master: { base: location.origin, token: 'gateway' }, stats: { base: `${location.origin}/c/stats`, token: 'gateway' } })} />);
else if (!token) root.innerHTML = '<p style="font:14px system-ui;color:#cbd5e1;padding:24px">Not signed in. Open Trade Stats from the community’s Tools, or on the Mac with <code>pnpm stat</code>.</p>';
else createRoot(root).render(<App api={client({ master: { base: location.origin, token }, ...(sp && st ? { stats: { base: `http://127.0.0.1:${sp}`, token: st } } : {}) })} />);
