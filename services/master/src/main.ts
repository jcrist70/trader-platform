/**
 * Master service (ADR-0001). Rev 0.1.0: the shell — health, instance, discovery of every service in its
 * instance, and a status page at `/` (the first web URL). Market hub, data, record, jobs, and stats
 * arrive as components in later revs. The master reads the order engine; it never places, changes,
 * or cancels orders, and it does not supervise the order engine.
 */
import { Health, ServicesView, type ServiceName, type ServicesView as ServicesViewT } from '@tp/contracts';
import { readServiceRecord } from '@tp/instance';
import { PLATFORM_VERSION, runAsMain, type ServiceContext } from '@tp/service-kit';

const VERSION = PLATFORM_VERSION;
const SERVICES: ServiceName[] = ['master', 'order-engine'];

async function servicesView(ctx: ServiceContext): Promise<ServicesViewT> {
  const services = await Promise.all(
    SERVICES.map(async (service) => {
      const rec = readServiceRecord(ctx.root, service);
      if (!rec) return { service, running: false, error: 'no run record' };
      try {
        const res = await fetch(`http://127.0.0.1:${rec.port}/health`, { signal: AbortSignal.timeout(1000) });
        return { service, running: true, health: Health.parse(await res.json()) };
      } catch (err) {
        return { service, running: false, error: (err as Error).message };
      }
    }),
  );
  return ServicesView.parse({ mode: ctx.mode, services });
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);

function statusPage(ctx: ServiceContext, view: ServicesViewT): string {
  const rows = view.services
    .map((s) => {
      const h = s.health;
      const state = s.running ? '<span class="ok">running</span>' : `<span class="down">down</span>`;
      return `<tr><td>${esc(s.service)}</td><td>${state}</td><td>${h ? esc(h.version) : '—'}</td><td>${h ? Math.round(h.uptimeMs / 1000) + ' s' : '—'}</td><td>${h ? esc(h.bootId.slice(0, 8)) : esc(s.error ?? '')}</td></tr>`;
    })
    .join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>trader-platform · ${ctx.mode.toUpperCase()}</title>
<meta http-equiv="refresh" content="2">
<style>body{font:14px system-ui;background:#0b0f17;color:#e2e8f0;margin:32px}h1{font-size:20px}.mode{padding:2px 8px;border-radius:6px;background:${ctx.mode === 'prod' ? '#7f1d1d' : ctx.mode === 'dev' ? '#1e3a8a' : '#374151'}}
table{border-collapse:collapse;margin-top:16px}td,th{padding:6px 14px;border-bottom:1px solid #1f2937;text-align:left}.ok{color:#4ade80}.down{color:#f87171}code{color:#93c5fd}</style></head>
<body><h1>trader-platform <span class="mode">${ctx.mode.toUpperCase()}</span></h1>
<div>Instance root <code>${esc(ctx.root)}</code></div>
<table><tr><th>Service</th><th>State</th><th>Version</th><th>Uptime</th><th>Boot</th></tr>${rows}</table>
<p><a style="color:#93c5fd" href="/health">/health</a> · <a style="color:#93c5fd" href="/openapi.json">/openapi.json</a></p></body></html>`;
}

await runAsMain({
  service: 'master',
  version: VERSION,
  routes: (ctx) => [
    { method: 'GET', path: '/v1/services', auth: true, handler: async () => ({ status: 200, body: await servicesView(ctx) }) },
    { method: 'GET', path: '/', auth: false, handler: async () => ({ status: 200, body: statusPage(ctx, await servicesView(ctx)), contentType: 'text/html; charset=utf-8' }) },
    {
      method: 'GET',
      path: '/openapi.json',
      auth: false,
      handler: async () => ({ status: 200, body: (await import('@tp/contracts/specs')).openApi('master', VERSION) }),
    },
  ],
});
