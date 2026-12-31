/**
 * Master service (ADR-0001): health, instance, discovery of every service in its instance, the status
 * page at `/`, the market hub (0.4.0) with its `market` channel, and the desk page at `/desk`. Data,
 * record, jobs, and stats arrive as components in later revs. The master reads the order engine; it never places, changes,
 * or cancels orders, and it does not supervise the order engine.
 */
import { Health, ServicesView, type ServiceName, type ServicesView as ServicesViewT } from '@tp/contracts';
import { readFileSync } from 'node:fs';
import { ensureToken, readServiceRecord, recordRoot, storeRoot } from '@tp/instance';
import { RecordStore, recordRoutes } from './record/record.ts';
import { statRoutes } from './stat/routes.ts';
import { strategyRoutes } from './strategy/strategies.ts';
import { buildStat, statHtml } from '../../../apps/stat/build.ts';
import { buildTrader, traderHtml } from '../../../apps/trader/build.ts';
import { sessionRoutes } from './session.ts';
import { recordedSteps, storedBars, storedDays } from '../../community/src/days.ts';
import { buildTutor, tutorHtml } from '../../../apps/tutor/build.ts';
import { agentHtml, buildAgent } from '../../../apps/agent/build.ts';
import { MarketHub } from './market/hub.ts';
import { replayAllowed } from './market/replay.ts';
import { Simulator } from './sim/sim.ts';
import { HttpError, PLATFORM_VERSION, queryOf, runAsMain, type ServiceContext } from '@tp/service-kit';
import { iconLink } from '@tp/service-kit/icons';

const VERSION = PLATFORM_VERSION;
const SERVICES: ServiceName[] = ['master', 'order-engine', 'stats'];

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
  return `<!doctype html><html><head><meta charset="utf-8"><title>trader-platform · ${ctx.mode.toUpperCase()}</title>${iconLink('platform')}
<meta http-equiv="refresh" content="2">
<style>body{font:14px system-ui;background:#0b0f17;color:#e2e8f0;margin:32px}h1{font-size:20px}.mode{padding:2px 8px;border-radius:6px;background:${ctx.mode === 'prod' ? '#7f1d1d' : ctx.mode === 'dev' ? '#1e3a8a' : '#374151'}}
table{border-collapse:collapse;margin-top:16px}td,th{padding:6px 14px;border-bottom:1px solid #1f2937;text-align:left}.ok{color:#4ade80}.down{color:#f87171}code{color:#93c5fd}</style></head>
<body><h1>trader-platform <span class="mode">${ctx.mode.toUpperCase()}</span></h1>
<div>Instance root <code>${esc(ctx.root)}</code></div>
<div>Credentials <code>${esc(ctx.store.description)}</code> · namespace <code>${esc(ctx.store.namespace)}</code></div>
<table><tr><th>Service</th><th>State</th><th>Version</th><th>Uptime</th><th>Boot</th></tr>${rows}</table>
<p>Desk: run <code>pnpm desk</code> to open it signed in.</p>
<p><a style="color:#93c5fd" href="/health">/health</a> · <a style="color:#93c5fd" href="/openapi.json">/openapi.json</a></p></body></html>`;
}

let hub: MarketHub | undefined;
/** The broker simulator (0.16.0, ADR-0023), DEV and TEST only: fills against the replay. */
let sim: Simulator | undefined;
const deskHtml = readFileSync(new URL('./desk/desk.html', import.meta.url), 'utf8').replace('</title>', `</title>\n${iconLink('desk')}`);

await runAsMain({
  service: 'master',
  version: VERSION,
  channels: ['market', 'record'],
  routes: (ctx) => {
    hub = new MarketHub(ctx);
    // The record (R1): the narrow token apps append with, kept in the OS credential store like every token.
    ensureToken(ctx.store, 'token.record');
    const record = new RecordStore(recordRoot(ctx.mode, ctx.root));
    if (replayAllowed(ctx.mode)) {
      const s = new Simulator({ secret: () => ctx.store.get('token.record'), root: ctx.root, log: ctx.log });
      sim = s;
      hub.tapReplay({ quote: (q) => s.quote(q), trade: (t) => s.trade(t), status: (st) => s.status(st) });
    }
    return [
      { method: 'GET', path: '/v1/sim', auth: true, handler: () => (sim ? { status: 200, body: sim.view() } : { status: 404, body: { error: 'not_found', detail: 'The simulator runs in DEV and TEST, and on the hosted platform.' } }) },
      ...recordRoutes(ctx, record),
      ...statRoutes(ctx, record),
      // A person's own strategies, and testing them on the stored days (0.28.0, ADR-0029).
      ...strategyRoutes(ctx.root, storeRoot, ctx.log),
      // Practice from one's own days (0.20.3, ADR-0027 §3c): what this cell's store holds, in the community's steps.
      // The person's own browser carries the steps to the community; the community never reaches a cell.
      { method: 'GET', path: '/v1/practice/days', auth: true, handler: () => ({ status: 200, body: { days: storedDays() } }) },
      {
        method: 'GET',
        path: '/v1/practice/bars',
        auth: true,
        handler: async (req) => {
          const q = queryOf(req);
          const r = await storedBars(String(q.get('feed')), String(q.get('day')), String(q.get('symbol'))).catch(() => undefined);
          if (!r) throw new HttpError(404, 'nothing stored for that day');
          return { status: 200, body: r };
        },
      },
      {
        method: 'GET',
        path: '/v1/practice/steps',
        auth: true,
        handler: async (req) => {
          const q = queryOf(req);
          try {
            return { status: 200, body: await recordedSteps(String(q.get('feed')), String(q.get('day')), String(q.get('symbol')).toUpperCase(), String(q.get('from')), String(q.get('to'))) };
          } catch (e) {
            throw new HttpError(400, (e as Error).message);
          }
        },
      },
      { method: 'GET', path: '/v1/services', auth: true, handler: async () => ({ status: 200, body: await servicesView(ctx) }) },
      // Browsers ask every page's server for an icon; answer instead of logging a 404 on every page load.
      { method: 'GET', path: '/favicon.ico', auth: false, handler: () => ({ status: 204, body: '', contentType: 'image/x-icon' }) },
      { method: 'GET', path: '/', auth: false, handler: async () => ({ status: 200, body: statusPage(ctx, await servicesView(ctx)), contentType: 'text/html; charset=utf-8' }) },
      // The desk page carries no data; it reads the token from its URL fragment (pnpm desk) and calls /v1 like any client.
      { method: 'GET', path: '/desk', auth: false, handler: () => ({ status: 200, body: deskHtml, contentType: 'text/html; charset=utf-8' }) },
      // Trader's screens on the platform (0.15.0, ADR-0021): like the desk, the page carries no data and signs in from its URL fragment (pnpm trader).
      { method: 'GET', path: '/trader', auth: false, handler: () => ({ status: 200, body: traderHtml(), contentType: 'text/html; charset=utf-8' }) },
      { method: 'GET', path: '/trader/app.js', auth: false, handler: async () => ({ status: 200, body: (await buildTrader()).js, contentType: 'text/javascript; charset=utf-8' }) },
      { method: 'GET', path: '/trader/app.css', auth: false, handler: async () => ({ status: 200, body: (await buildTrader()).css, contentType: 'text/css; charset=utf-8' }) },
      // The tutor's screens (0.16.1): tradeTutor v01's, on the replay and the simulator account (pnpm tutor).
      { method: 'GET', path: '/tutor', auth: false, handler: () => ({ status: 200, body: tutorHtml(), contentType: 'text/html; charset=utf-8' }) },
      { method: 'GET', path: '/tutor/app.js', auth: false, handler: async () => ({ status: 200, body: (await buildTutor()).js, contentType: 'text/javascript; charset=utf-8' }) },
      { method: 'GET', path: '/tutor/app.css', auth: false, handler: async () => ({ status: 200, body: (await buildTutor()).css, contentType: 'text/css; charset=utf-8' }) },
      // Trade Agent (0.25.0, R3): tradeAgent v01's screens on the Tutor's replay and simulator account.
      { method: 'GET', path: '/agent', auth: false, handler: () => ({ status: 200, body: agentHtml(), contentType: 'text/html; charset=utf-8' }) },
      // The strategy editor alone, for the other tools to frame (0.39.0): the same page and script.
      { method: 'GET', path: '/agent/editor', auth: false, handler: () => ({ status: 200, body: agentHtml(), contentType: 'text/html; charset=utf-8' }) },
      { method: 'GET', path: '/agent/app.js', auth: false, handler: async () => ({ status: 200, body: (await buildAgent()).js, contentType: 'text/javascript; charset=utf-8' }) },
      { method: 'GET', path: '/agent/app.css', auth: false, handler: async () => ({ status: 200, body: (await buildAgent()).css, contentType: 'text/css; charset=utf-8' }) },
      // tradeStat (0.17.0): the stored days, the record's trades on their candles, and trendstat's studies (pnpm stat).
      { method: 'GET', path: '/stat', auth: false, handler: () => ({ status: 200, body: statHtml(), contentType: 'text/html; charset=utf-8' }) },
      { method: 'GET', path: '/stat/app.js', auth: false, handler: async () => ({ status: 200, body: (await buildStat()).js, contentType: 'text/javascript; charset=utf-8' }) },
      { method: 'GET', path: '/stat/app.css', auth: false, handler: async () => ({ status: 200, body: (await buildStat()).css, contentType: 'text/css; charset=utf-8' }) },
      ...hub.routes(),
      // Signed-in links for the owner's browser (0.18.5): the community's Tools menu opens these.
      ...sessionRoutes({ root: ctx.root, secret: (name) => ctx.store.get(name) }),
      {
        method: 'GET',
        path: '/openapi.json',
        auth: false,
        handler: async () => ({ status: 200, body: (await import('@tp/contracts/specs')).openApi('master', VERSION) }),
      },
    ];
  },
  raw: () => ({
    http: async (req, res) => (await hub?.share?.http(req, res)) || (sim ? sim.http(req, res) : false),
    upgrade: (req, socket, head) => hub?.share?.upgrade(req, socket, head) || (sim?.upgrade(req, socket, head) ?? false),
  }),
  onStart: async () => {
    const stopHub = await hub?.start();
    return async () => {
      sim?.stop();
      if (typeof stopHub === 'function') await stopHub();
    };
  },
});
