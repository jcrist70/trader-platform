/**
 * Entry of Trader's screens on the platform (0.15.0): signs in from the URL fragment the way the desk does
 * (`pnpm trader` opens it), puts the platform's `window.api` in place, then starts Trader's own renderer.
 */
import { platformApi } from './api';

const hash = new URLSearchParams(location.hash.slice(1));
for (const k of ['t', 'op', 'ot']) if (hash.get(k)) sessionStorage.setItem(`tp.trader.${k}`, hash.get(k)!);
if (location.hash) history.replaceState(null, '', location.pathname);
const token = sessionStorage.getItem('tp.trader.t');
const op = sessionStorage.getItem('tp.trader.op');
const ot = sessionStorage.getItem('tp.trader.ot');

// Behind the gateway (0.20.0, ADR-0027): the person's own cell, signed in by the gateway; no token in the page.
const viaGateway = !token && (await fetch('/c/me').then((r) => r.ok, () => false));
if (viaGateway) {
  window.api = platformApi({ master: { base: location.origin, token: 'gateway' }, engine: { base: `${location.origin}/c/order-engine`, token: 'gateway' } });
  await import('../renderer/main');
} else if (!token) {
  document.getElementById('root')!.innerHTML = '<p style="font:14px system-ui;color:#cbd5e1;padding:24px">Not signed in. Open Live Trader from the community’s Tools, or on the Mac with <code>pnpm trader</code>.</p>';
} else {
  window.api = platformApi({ master: { base: location.origin, token }, ...(op && ot ? { engine: { base: `http://127.0.0.1:${op}`, token: ot } } : {}) });
  await import('../renderer/main');
}
