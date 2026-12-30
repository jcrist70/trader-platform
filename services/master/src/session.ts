/**
 * Signed-in links for the owner's browser (0.18.5; kept across restarts and opened by the launcher in 0.18.9;
 * ADR-0026): the community's Tools menu opens Live Trader, the tutor, tradeStat and the desk, and the community
 * never holds a token.
 *
 * - `pnpm dev` / `pnpm start` (and `pnpm desk|trader|tutor|stat`) open /signin with the master's token in the
 *   URL fragment (never sent to a server by the browser). The page hands it to POST /v1/session, which sets an
 *   HttpOnly, SameSite=Strict cookie on the master's own origin (127.0.0.1) and goes on to the community (or the
 *   tool). Only the cookie's hash is kept, in the master's state, so a restart does not sign the browser out.
 * - /open?app=… (a link from the community, or a bookmark) asks GET /v1/session/tokens from the master's own
 *   page: the cookie, a custom header and a same-origin check must all hold. The master answers with its own
 *   token and, from the credential store, the order engine's and the stats service's tokens and ports (0.18.9:
 *   the master may read those two service tokens; never a broker or data key it does not already hold). The page
 *   then opens the tool with them in its fragment, exactly as pnpm would.
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { join } from 'node:path';
import { readServiceRecord, replaceFile } from '@tp/instance';
import type { Route } from '@tp/service-kit';
import { iconLink } from '@tp/service-kit/icons';

const COOKIE = 'tpm';
const MAX_AGE_S = 30 * 86_400;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const APPS = ['desk', 'trader', 'tutor', 'stat', 'agent'] as const;

function cookieOf(req: IncomingMessage): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === COOKIE) return v.join('=');
  }
  return undefined;
}

/** True only for the master's own pages: no other site, no form or image request. */
function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  const site = req.headers['sec-fetch-site'];
  const host = req.headers.host ?? '';
  if (req.headers['x-tp-session'] !== '1') return false;
  if (!/^(127\.0\.0\.1|localhost):\d+$/.test(host)) return false;
  if (origin && origin !== `http://${host}`) return false;
  if (typeof site === 'string' && site !== 'same-origin') return false;
  return true;
}

const page = (title: string, script: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="dark"><title>${title}</title>${iconLink('platform')}
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0f14;color:#e6edf3;font:16px/1.5 system-ui,-apple-system,Segoe UI,sans-serif}main{max-width:520px;padding:24px}code{background:#1c2530;padding:2px 6px;border-radius:6px}p{color:#9fb0c2}</style></head>
<body><main id="m"><p>Opening…</p></main><script>${script}</script></body></html>`;

export interface SessionDeps {
  root: string;
  /** Reads a credential from the master's scoped store. */
  secret: (name: 'token.master' | 'token.order-engine' | 'token.stats') => string | undefined;
}

/** Where the community answers on this Mac (from its run record), for /signin's next step. */
function communityUrls(root: string): string[] {
  const read = (f: string) => {
    try {
      return JSON.parse(readFileSync(join(root, 'run', f), 'utf8')) as { port: number; addresses?: string[] };
    } catch {
      return undefined;
    }
  };
  // The community is reached through the gateway since 0.20.0 (ADR-0027); its own listener is on loopback.
  const gw = read('gateway-lan.json');
  const lan = read('community-lan.json');
  const port = gw?.port ?? lan?.port;
  if (!port) return [];
  return [`http://127.0.0.1:${port}/`, `http://localhost:${port}/`, ...(lan?.addresses ?? []).map((a) => (a.endsWith('/') ? a : `${a}/`))];
}

export function sessionRoutes(deps: SessionDeps): Route[] {
  const file = join(deps.root, 'state', 'sessions.json');
  const sessions = new Map<string, number>();
  try {
    if (existsSync(file)) for (const s of JSON.parse(readFileSync(file, 'utf8')) as { h: string; created: number }[]) if (Date.now() - s.created < MAX_AGE_S * 1000) sessions.set(s.h, s.created);
  } catch {
    /* an unreadable file: start with no sessions */
  }
  const save = () => {
    mkdirSync(join(deps.root, 'state'), { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify([...sessions].map(([h, created]) => ({ h, created }))));
    replaceFile(`${file}.tmp`, file);
  };
  return [
    {
      method: 'POST',
      path: '/v1/session',
      auth: true,
      handler: () => {
        const id = randomBytes(24).toString('base64url');
        for (const [h, c] of sessions) if (Date.now() - c > MAX_AGE_S * 1000) sessions.delete(h);
        sessions.set(sha(id), Date.now());
        save();
        const urls = communityUrls(deps.root);
        return { status: 200, body: { ok: true, community: urls[0] ?? null, allowed: urls }, headers: { 'set-cookie': `${COOKIE}=${id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${MAX_AGE_S}` } };
      },
    },
    {
      // Where the community answers on this Mac (0.19.0): the Tutor's Coach tab shows the community's coach.
      method: 'GET',
      path: '/v1/links',
      auth: true,
      handler: () => ({ status: 200, body: { community: communityUrls(deps.root)[0] ?? null } }),
    },
    {
      method: 'GET',
      path: '/v1/session/tokens',
      auth: false,
      handler: (req) => {
        if (!sameOrigin(req)) return { status: 403, body: { error: 'forbidden' } };
        const id = cookieOf(req);
        const created = id ? sessions.get(sha(id)) : undefined;
        const t = deps.secret('token.master');
        if (created === undefined || !t || Date.now() - created > MAX_AGE_S * 1000) return { status: 401, body: { error: 'signed_out' } };
        const engine = readServiceRecord(deps.root, 'order-engine');
        const stats = readServiceRecord(deps.root, 'stats');
        const ot = engine ? deps.secret('token.order-engine') : undefined;
        const st = stats ? deps.secret('token.stats') : undefined;
        return { status: 200, body: { t, ...(engine && ot ? { op: String(engine.port), ot } : {}), ...(stats && st ? { sp: String(stats.port), st } : {}) } };
      },
    },
    {
      // Signs this browser in (the token comes in the fragment from the launcher), then goes on: to the community
      // page the launcher names (checked against the community's own run record), or to a tool.
      method: 'GET',
      path: '/signin',
      auth: false,
      handler: () => ({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: page(
          'Signing in',
          `(async()=>{const h=new URLSearchParams(location.hash.slice(1));history.replaceState(null,'',location.pathname);const to=h.get('to');const next=h.get('next');const pg=h.get('page');
let r=null;try{r=await (await fetch('/v1/session',{method:'POST',headers:{authorization:'Bearer '+h.get('t'),'content-type':'application/json'},body:'{}'})).json();}catch(e){}
if(to==='community'&&r){const urls=r.allowed||[];if(next&&urls.some(u=>next.startsWith(u))){location.replace(next);return;}if(r.community){location.replace(r.community);return;}}
const app=${JSON.stringify(APPS)}.includes(to)?to:'desk';['to','next','page'].forEach(k=>h.delete(k));
location.replace('/'+app+'#'+h.toString()+(pg?'&page='+encodeURIComponent(pg):''));})();`,
        ),
      }),
    },
    {
      // Opens a tool signed in, when this browser has signed in (pnpm dev / pnpm start do that).
      method: 'GET',
      path: '/open',
      auth: false,
      handler: () => ({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: page(
          'Opening',
          `(async()=>{const q=new URLSearchParams(location.search);const app=${JSON.stringify(APPS)}.includes(q.get('app'))?q.get('app'):'desk';const pg=q.get('page');
const r=await fetch('/v1/session/tokens',{headers:{'x-tp-session':'1'}}).catch(()=>null);
if(r&&r.ok){const t=await r.json();const f=new URLSearchParams();for(const k of ['t','op','ot',...(app==='stat'?['sp','st']:[])])if(t[k])f.set(k,t[k]);if(pg)f.set('page',pg);location.replace('/'+app+'#'+f.toString());return;}
document.getElementById('m').innerHTML='<h2>This browser is not signed in to the platform</h2><p>Start the platform on this Mac with <code>pnpm dev</code> (or <code>pnpm start</code>): it opens the community signed in, and these links work from then on.</p>';})();`,
        ),
      }),
    },
  ];
}
