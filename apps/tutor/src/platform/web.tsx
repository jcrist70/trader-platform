/**
 * Entry of the tutor's screens on the platform (0.16.1): signs in from the URL fragment the way the desk does
 * (`pnpm tutor` opens it), puts the platform's `window.tt` in place, then starts tradeTutor's own renderer.
 */
import { platformTutor } from './api';

declare const __TP_VERSION__: string;

const hash = new URLSearchParams(location.hash.slice(1));
for (const k of ['t', 'op', 'ot']) if (hash.get(k)) sessionStorage.setItem(`tp.tutor.${k}`, hash.get(k)!);
if (location.hash) history.replaceState(null, '', location.pathname);
const token = sessionStorage.getItem('tp.tutor.t');
const op = sessionStorage.getItem('tp.tutor.op');
const ot = sessionStorage.getItem('tp.tutor.ot');

// Behind the gateway (0.20.0, ADR-0027): the person's own cell, signed in by the gateway; no token in the page.
const viaGateway = !token && (await fetch('/c/me').then((r) => r.ok, () => false));
if (viaGateway) {
  (window as unknown as { tt: unknown }).tt = platformTutor({ master: { base: location.origin, token: 'gateway' }, version: __TP_VERSION__, engine: { base: `${location.origin}/c/order-engine`, token: 'gateway' } });
  await import('../renderer/src/main');
} else if (!token) {
  document.getElementById('root')!.innerHTML = '<p style="font:14px system-ui;color:#cbd5e1;padding:24px">Not signed in. Open the Tutor from the community’s Tools, or on the Mac with <code>pnpm tutor</code>.</p>';
} else {
  (window as unknown as { tt: unknown }).tt = platformTutor({ master: { base: location.origin, token }, version: __TP_VERSION__, ...(op && ot ? { engine: { base: `http://127.0.0.1:${op}`, token: ot } } : {}) });
  await import('../renderer/src/main');
}
