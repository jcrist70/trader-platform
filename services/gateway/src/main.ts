/**
 * Gateway service (0.20.0, ADR-0027): the platform's front door on the home network, and on AWS its load
 * balancer and authorizer. It routes each signed-in person to their own cell (their own master, order engine and
 * stats service), starts members' cells when they need them and stops them when idle, and takes each person's
 * own Alpaca paper key into their own cell. Everything else goes to the community, which now listens on loopback.
 *
 * Network: TP_GATEWAY_HOST (default 0.0.0.0 in DEV and PROD, 127.0.0.1 in TEST) and TP_GATEWAY_PORT (default
 * DEV 47545, PROD 47445: the address the family already uses). Its loopback API: GET /v1/cells (pnpm user).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { join } from 'node:path';
import { readServiceRecord, pidAlive } from '@tp/instance';
import { PLATFORM_VERSION, runAsMain } from '@tp/service-kit';
import { accountApi } from './account.ts';
import { Cells } from './cells.ts';
import { Front } from './front.ts';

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
    const got = await front!.listen(port, host);
    writeFileSync(join(ctx.root, 'run', 'gateway-lan.json'), JSON.stringify({ port: got, host, startedAt: new Date().toISOString() }, null, 2));
    ctx.log('lan_listening', { port: got, host });
    cells!.startSweeping();
    return async () => {
      cells!.stopAll();
      await front!.close();
    };
  },
});
