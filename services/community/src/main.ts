/**
 * Community service (0.18.0, ADR-0026): the family and friends side of the platform. Like the other services
 * it has a loopback API with its own token (status, the owner's setup code, invitations from the command line);
 * unlike them it also answers on the home network (lan.ts), where members sign in from their own devices.
 * It holds no trading or market-data keys and never calls the order engine or the master.
 *
 * Network: TP_COMMUNITY_ADDRESS (the address put first in invitation links, 0.19.4), TP_COMMUNITY_HOST (default 0.0.0.0 in DEV and PROD, 127.0.0.1 in TEST) and TP_COMMUNITY_PORT (default
 * 47545 in DEV, 47445 in PROD, any free port in TEST). The address members use is written to run/community-lan.json.
 */
import type { IncomingMessage } from 'node:http';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HttpError, PLATFORM_VERSION, readJson, runAsMain } from '@tp/service-kit';
import { readServiceRecord } from '@tp/instance';
import { communityHtml, buildCommunity } from '../../../apps/community/build.ts';
import { newCode, sha256, validName } from './auth.ts';
import { Lan, lanAddresses } from './lan.ts';
import { Practice } from './practice.ts';
import { toolRoutes } from './tools.ts';
import { Coach } from './coach.ts';
import { Store } from './store.ts';

let store: Store | undefined;
let lan: Lan | undefined;
let practice: Practice | undefined;

await runAsMain({
  service: 'community',
  version: PLATFORM_VERSION,
  routes: (ctx) => {
    store = new Store(join(ctx.root, 'state', 'community.json'));
    lan = new Lan(
      store,
      {
        html: () => communityHtml(),
        asset: async (name) => {
          const b = await buildCommunity();
          return name === 'app.js' ? { body: b.js, type: 'text/javascript; charset=utf-8' } : { body: b.css, type: 'text/css; charset=utf-8' };
        },
      },
      (event, fields) => ctx.log(event, fields),
      (l) => {
        practice = new Practice(l, store!, (event, fields) => ctx.log(event, fields), ctx.mode === 'test' && process.env.TP_PRACTICE_CLOCK === 'manual');
        practice.resume();
        l.framers = () => {
          const m = readServiceRecord(ctx.root, 'master');
          return m ? [`http://127.0.0.1:${m.port}`, `http://localhost:${m.port}`] : [];
        };
        const coach = new Coach(
          l,
          store!,
          practice,
          (name) => ctx.store.get(name),
          (name, value) => (value === undefined ? void ctx.store.delete(name) : ctx.store.set(name, value)),
          (event, fields) => ctx.log(event, fields),
        );
        return [...practice.routes(), ...coach.routes(), ...toolRoutes(ctx.root, ctx.mode)];
      },
    );
    const owner = () => store!.state.members.find((m) => m.role === 'owner');
    const testRoutes =
      ctx.mode === 'test'
        ? [
            {
              // TEST only: move a practice session's clock by n minutes.
              method: 'POST' as const,
              path: '/v1/community/practice/tick',
              auth: true,
              handler: async (req: IncomingMessage) => {
                const b = await readJson<{ id?: string; n?: number }>(req);
                for (let k = 0; k < Number(b.n ?? 1); k++) practice!.tick(String(b.id));
                return { status: 200, body: { ok: true } };
              },
            },
          ]
        : [];
    return [
      ...testRoutes,
      {
        method: 'GET',
        path: '/v1/community',
        auth: true,
        handler: () => ({
          status: 200,
          body: { lan: { port: lan!.port, addresses: lanAddresses(lan!.port), local: `http://127.0.0.1:${lan!.port}` }, owner: owner()?.name ?? null, members: store!.state.members.length, online: lan!.online().length },
        }),
      },
      {
        // pnpm community: a one-time code for the owner's first sign-in, or to set a new passcode. Valid 15 minutes.
        method: 'POST',
        path: '/v1/community/setup',
        auth: true,
        handler: () => {
          const code = newCode();
          store!.state.setup = { hash: sha256(code), expiresAt: new Date(Date.now() + 15 * 60_000).toISOString() };
          store!.flush();
          ctx.log('setup_code', { forOwner: owner()?.id ?? null });
          return { status: 201, body: { code, owner: owner()?.name ?? null, url: `http://127.0.0.1:${lan!.port}/setup?code=${code}` } };
        },
      },
      {
        // pnpm community invite <name>: an invitation from the command line (also in the app, under Family).
        method: 'POST',
        path: '/v1/community/invites',
        auth: true,
        handler: async (req) => {
          const o = owner();
          if (!o) throw new HttpError(409, 'Set up the owner first: pnpm community');
          const body = await readJson<{ forName?: string }>(req);
          let forName: string | undefined;
          try {
            forName = body.forName ? validName(body.forName) : undefined;
          } catch (e) {
            throw new HttpError(400, (e as Error).message);
          }
          const inv = { code: newCode(), ...(forName ? { forName } : {}), createdBy: o.id, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 7 * 86400_000).toISOString() };
          store!.state.invites.push(inv);
          store!.flush();
          return { status: 201, body: { invite: inv, links: lanAddresses(lan!.port).map((a) => `${a}/join?code=${inv.code}`) } };
        },
      },
    ];
  },
  onStart: async (ctx) => {
    const host = process.env.TP_COMMUNITY_HOST ?? (ctx.mode === 'test' ? '127.0.0.1' : '0.0.0.0');
    const port = process.env.TP_COMMUNITY_PORT ? Number(process.env.TP_COMMUNITY_PORT) : ctx.mode === 'prod' ? 47445 : ctx.mode === 'dev' ? 47545 : 0;
    const got = await lan!.listen(port, host);
    writeFileSync(join(ctx.root, 'run', 'community-lan.json'), JSON.stringify({ port: got, host, addresses: lanAddresses(got), startedAt: new Date().toISOString() }, null, 2));
    ctx.log('lan_listening', { port: got, host });
    return async () => {
      practice?.stop();
      store!.flush();
      await lan!.close();
    };
  },
});
