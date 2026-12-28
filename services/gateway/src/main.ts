/**
 * Gateway service (0.20.0, ADR-0027): the platform's front door on the home network, and on AWS its load
 * balancer and authorizer. It routes each signed-in person to their own cell (their own master, order engine and
 * stats service), starts members' cells when they need them and stops them when idle, and takes each person's
 * own Alpaca paper key into their own cell. Everything else goes to the community, which now listens on loopback.
 *
 * Network: TP_GATEWAY_HOST (default 0.0.0.0 in DEV and PROD, 127.0.0.1 in TEST) and TP_GATEWAY_PORT (default
 * DEV 47545, PROD 47445: the address the family already uses). Its loopback API: GET /v1/cells (pnpm user).
 */
import { X509Certificate } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { join } from 'node:path';
import { bonjourName, homeIPv4s, readServiceRecord, pidAlive, type SecretStore } from '@tp/instance';
import { PLATFORM_VERSION, runAsMain } from '@tp/service-kit';
import { accountApi } from './account.ts';
import { Cells } from './cells.ts';
import { Front, type TlsSetup } from './front.ts';
import { fingerprint, makeCa, makeServerCert, stillGood, type Pair } from './tls.ts';

let cells: Cells | undefined;
let front: Front | undefined;

/** The community's listener on loopback, from its run record (it moves behind the gateway in 0.20.0). */
function communityBase(root: string): string | undefined {
  const rec = readServiceRecord(root, 'community');
  if (!rec || !pidAlive(rec.pid)) return undefined;
  try {
    const lan = JSON.parse(readFileSync(join(root, 'run', 'community-lan.json'), 'utf8')) as { port: number };
    return `http://127.0.0.1:${lan.port}`;
  } catch {
    return undefined;
  }
}

/**
 * TLS (0.20.1): on by default in DEV and PROD (TP_GATEWAY_TLS=off turns it off; TEST: off unless =on). With
 * TP_TLS_CERT and TP_TLS_KEY (files), the gateway uses that certificate (say, one for a domain of your own from a
 * public CA): nothing to install on any device. Otherwise it uses the platform's home CA (tls.ts).
 */
function tlsSetup(store: SecretStore, log: (e: string, f?: Record<string, unknown>) => void): { setup: TlsSetup; names: string[]; ips: string[] } | undefined {
  const certFile = process.env.TP_TLS_CERT;
  const keyFile = process.env.TP_TLS_KEY;
  const names = [...(bonjourName() ? [`${bonjourName()}.local`] : []), 'localhost'];
  const ips = ['127.0.0.1', ...homeIPv4s().filter((ip) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip))];
  if (certFile && keyFile) return { setup: { cert: readFileSync(certFile, 'utf8'), key: readFileSync(keyFile, 'utf8') }, names, ips };
  let ca = parse(store.get('tls.ca'));
  if (!ca) {
    ca = makeCa(bonjourName() ?? 'home');
    store.set('tls.ca', JSON.stringify(ca));
    log('tls_ca_made', { fingerprint: fingerprint(ca.cert) });
  }
  let server = parse(store.get('tls.server'));
  if (!server || !stillGood(server.cert, names, ips)) {
    server = makeServerCert(ca, names, ips);
    store.set('tls.server', JSON.stringify(server));
    log('tls_cert_made', { names, ips });
  }
  return { setup: { cert: server.cert + ca.cert, key: server.key, ca: { der: new X509Certificate(ca.cert).raw, fingerprint: fingerprint(ca.cert) } }, names, ips };
}

function parse(raw: string | undefined): Pair | undefined {
  try {
    const p = raw ? (JSON.parse(raw) as Pair) : undefined;
    return p?.cert && p.key ? p : undefined;
  } catch {
    return undefined;
  }
}

await runAsMain({
  service: 'gateway',
  version: PLATFORM_VERSION,
  routes: (ctx) => {
    cells = new Cells(ctx.mode, ctx.root, ctx.store, ctx.log);
    const names = async (req: IncomingMessage): Promise<Map<string, string>> => {
      const base = communityBase(ctx.root);
      const token = /(?:^|;\s*)tpc=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
      if (!base || !token) return new Map();
      const r = await fetch(`${base}/api/members`, { headers: { cookie: `tpc=${token}` }, signal: AbortSignal.timeout(3000) }).catch(() => undefined);
      const b = r?.ok ? ((await r.json()) as { members: { id: string; name: string }[] }) : { members: [] };
      return new Map(b.members.map((m) => [m.id, m.name]));
    };
    front = new Front(cells, () => communityBase(ctx.root), accountApi(cells, () => front!, names, ctx.log), ctx.log);
    return [
      { method: 'GET', path: '/v1/cells', auth: true, handler: async () => ({ status: 200, body: { cells: await cells!.list() } }) },
    ];
  },
  onStart: async (ctx) => {
    const host = process.env.TP_GATEWAY_HOST ?? (ctx.mode === 'test' ? '127.0.0.1' : '0.0.0.0');
    const port = process.env.TP_GATEWAY_PORT ? Number(process.env.TP_GATEWAY_PORT) : ctx.mode === 'prod' ? 47445 : ctx.mode === 'dev' ? 47545 : 0;
    const tlsOn = (process.env.TP_GATEWAY_TLS ?? (ctx.mode === 'test' ? 'off' : 'on')) === 'on';
    let renew: NodeJS.Timeout | undefined;
    if (tlsOn) {
      const t = tlsSetup(ctx.store, ctx.log);
      if (t) front!.setTls(t.setup);
      // A new address from the router, or a certificate near its end: a new certificate, without a restart.
      renew = setInterval(() => {
        try {
          const n = tlsSetup(ctx.store, ctx.log);
          if (n) front!.setTls(n.setup);
        } catch (e) {
          ctx.log('tls_renew_failed', { message: (e as Error).message });
        }
      }, 10 * 60_000);
      renew.unref();
    }
    const got = await front!.listen(port, host);
    writeFileSync(join(ctx.root, 'run', 'gateway-lan.json'), JSON.stringify({ port: got, host, tls: tlsOn, startedAt: new Date().toISOString() }, null, 2));
    ctx.log('lan_listening', { port: got, host, tls: tlsOn });
    cells!.startSweeping();
    return async () => {
      if (renew) clearInterval(renew);
      cells!.stopAll();
      await front!.close();
    };
  },
});
