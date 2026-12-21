/**
 * Order engine service (ADR-0001). Rev 0.1.0: the shell only — health, instance, profiles and the
 * mode guard. The live runtime (Trader's engine behind BrokerPort) moves in at a later rev.
 * It runs as its own process with its own port, token, and lock; the master never supervises it.
 */
import { OrderEngineStatus } from '@tp/contracts';
import { PLATFORM_VERSION, runAsMain } from '@tp/service-kit';
import { guardProfiles, loadProfiles } from './profiles.ts';

const VERSION = PLATFORM_VERSION;

await runAsMain({
  service: 'order-engine',
  version: VERSION,
  routes: (ctx) => [
    {
      method: 'GET',
      path: '/v1/status',
      auth: true,
      handler: () => ({ status: 200, body: OrderEngineStatus.parse({ profiles: guardProfiles(ctx.mode, loadProfiles(ctx.root)) }) }),
    },
    {
      method: 'GET',
      path: '/openapi.json',
      auth: false,
      handler: async () => ({ status: 200, body: (await import('@tp/contracts/specs')).openApi('order-engine', VERSION) }),
    },
  ],
});
