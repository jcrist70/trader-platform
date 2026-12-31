/**
 * Entry of Trade Agent's screens on the platform (0.25.0): signs in as the Tutor's page does (the gateway's cell,
 * or the URL fragment on the Mac), puts the platform's `window.ta` in place, then starts tradeAgent's own renderer.
 */
import { platformAgent } from './agentDesk';

declare const __TP_VERSION__: string;

const hash = new URLSearchParams(location.hash.slice(1));
for (const k of ['t', 'op', 'ot']) if (hash.get(k)) sessionStorage.setItem(`tp.agent.${k}`, hash.get(k)!);
if (location.hash) history.replaceState(null, '', location.pathname);
// The editor inside another tool (0.39.0) is signed in as that tool is: the same cell, the same tab.
const editor = location.pathname === '/agent/editor';
if (editor && !sessionStorage.getItem('tp.agent.t')) for (const k of ['t', 'op', 'ot']) if (sessionStorage.getItem(`tp.tutor.${k}`)) sessionStorage.setItem(`tp.agent.${k}`, sessionStorage.getItem(`tp.tutor.${k}`)!);
const start = () => (editor ? import('./EditorPage') : import('../renderer/src/main'));
const token = sessionStorage.getItem('tp.agent.t');
const op = sessionStorage.getItem('tp.agent.op');
const ot = sessionStorage.getItem('tp.agent.ot');

const put = (api: unknown) => {
  (window as unknown as { ta: unknown; tt: unknown }).ta = api;
  (window as unknown as { ta: unknown; tt: unknown }).tt = api;
};
const viaGateway = !token && (await fetch('/c/me').then((r) => r.ok, () => false));
if (viaGateway) {
  put(platformAgent({ master: { base: location.origin, token: 'gateway' }, version: __TP_VERSION__, engine: { base: `${location.origin}/c/order-engine`, token: 'gateway' } }));
  await start();
} else if (!token) {
  document.getElementById('root')!.innerHTML = '<p style="font:14px system-ui;color:#cbd5e1;padding:24px">Not signed in. Open Trade Agent from the community’s Tools.</p>';
} else {
  put(platformAgent({ master: { base: location.origin, token }, version: __TP_VERSION__, ...(op && ot ? { engine: { base: `http://127.0.0.1:${op}`, token: ot } } : {}) }));
  await start();
}
