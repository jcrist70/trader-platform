/**
 * Order engine service (ADR-0001): the only process that places, changes, or cancels orders, and the
 * only one holding trading keys. Health, instance, broker profiles and the mode guard (0.1.0–0.3.1), and
 * from 0.5.0 trading: the rules and risk gate, Alpaca orders, the `orders` channel, and the execution
 * journal. Runs as its own process; the master never supervises it.
 */
import { OrderEngineStatus } from '@tp/contracts';
import { readServiceRecord } from '@tp/instance';
import { PLATFORM_VERSION, runAsMain } from '@tp/service-kit';
import { guardProfiles, loadPolicy, loadProfiles, withSim } from './profiles.ts';
import { Accounts } from './trading.ts';

const VERSION = PLATFORM_VERSION;
let trading: Accounts | undefined;

await runAsMain({
  service: 'order-engine',
  version: VERSION,
  channels: ['orders'],
  // The desk page is served by this instance's master and calls the order engine directly.
  allowOrigin: (origin, ctx) => {
    const master = readServiceRecord(ctx.root, 'master');
    return !!master && (origin === `http://127.0.0.1:${master.port}` || origin === `http://localhost:${master.port}`);
  },
  routes: (ctx) => {
    trading = new Accounts(ctx);
    return [
      {
        method: 'GET',
        path: '/v1/status',
        auth: true,
        handler: () => ({ status: 200, body: OrderEngineStatus.parse({ profiles: guardProfiles(ctx.mode, withSim(ctx.mode, loadProfiles(ctx.root)), (ref) => ctx.store.get(ref) !== undefined, loadPolicy(ctx.root)) }) }),
      },
      ...trading.routes(),
      {
        method: 'GET',
        path: '/openapi.json',
        auth: false,
        handler: async () => ({ status: 200, body: (await import('@tp/contracts/specs')).openApi('order-engine', VERSION) }),
      },
    ];
  },
  onStart: () => trading?.start(),
});
