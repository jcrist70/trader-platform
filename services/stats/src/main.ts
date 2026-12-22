/**
 * Stats service (0.9.0, ADR-0008): trendstat's whole harness, reachable by every app. From 0.9.1 it builds
 * trendstat's bars from the platform's recordings (the `tapes` job) instead of trendstat pulling its own. A service like the
 * master and the order engine (modes, ports, run records, token, REST, WSS, clean stop); it runs
 * trendstat's Python code as jobs with the Python found on this machine. It holds no market-data or
 * trading keys: inside the platform, trendstat's data comes from the store.
 */
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { StatsBars, StatsRunRequest, StatsStatus, type PythonRuntime } from '@tp/contracts';
import { statsRoot, storeRoot } from '@tp/instance';
import { existsSync } from 'node:fs';
import { HttpError, PLATFORM_VERSION, queryOf, readJson, runAsMain } from '@tp/service-kit';
import { Jobs, refuse } from './jobs.ts';
import { findPython, type Interpreter } from './python.ts';

const VERSION = PLATFORM_VERSION;
const REPO = fileURLToPath(new URL('../../..', import.meta.url));
const CODE = join(REPO, 'python', 'stats');
/** The trendstat commit carried in python/stats (python/stats/SOURCE.md). */
export const TRENDSTAT_COMMIT = 'f4425f0';

let jobs: Jobs | undefined;
let python: (PythonRuntime & { interpreter?: Interpreter }) | undefined;

await runAsMain({
  service: 'stats',
  version: VERSION,
  channels: ['stats'],
  routes: (ctx) => {
    const look = () => (python = findPython(REPO, ctx.root));
    look();
    jobs = new Jobs(
      statsRoot(ctx.mode, ctx.root),
      CODE,
      storeRoot(),
      () => (python?.ok ? python.interpreter : look().ok ? python!.interpreter : undefined),
      (job) => ctx.publish('stats', { type: 'job', job }),
      (event, fields) => ctx.log(event, fields),
    );
    const status = () => {
      const { interpreter: _i, ...runtime } = python!;
      return StatsStatus.parse({ python: runtime, source: { repo: 'trendstat', commit: TRENDSTAT_COMMIT }, dataDir: jobs!.dataDir, store: storeRoot(), jobs: jobs!.counts() });
    };
    return [
      {
        method: 'GET',
        path: '/v1/stats',
        auth: true,
        handler: (req) => {
          if (queryOf(req).get('refresh') === '1') look();
          return { status: 200, body: status() };
        },
      },
      {
        method: 'GET',
        path: '/v1/stats/bars',
        auth: true,
        handler: () => ({ status: 200, body: StatsBars.parse({ feeds: jobs!.bars() }) }),
      },
      {
        method: 'GET',
        path: '/v1/stats/jobs',
        auth: true,
        handler: (req) => {
          const id = queryOf(req).get('id');
          if (!id) return { status: 200, body: { jobs: jobs!.list() } };
          const job = jobs!.get(id);
          if (!job) throw new HttpError(404, `no job ${id}`);
          return { status: 200, body: job };
        },
      },
      {
        method: 'POST',
        path: '/v1/stats/jobs',
        auth: true,
        handler: async (req) => {
          const parsed = StatsRunRequest.safeParse(await readJson(req));
          if (!parsed.success) throw new HttpError(400, parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
          if (parsed.data.kind === 'tapes' && !parsed.data.feed && !parsed.data.golden) throw new HttpError(400, 'feed (or golden) is required for tapes: "iex" or "sip"');
          if (parsed.data.golden && parsed.data.kind === 'tapes' && !existsSync(join(storeRoot(), 'golden', parsed.data.golden, 'manifest.json'))) throw new HttpError(404, `no golden tape ${parsed.data.golden}`);
          const why = refuse(parsed.data);
          if (why) throw new HttpError(403, why);
          if (!python?.ok && !look().ok) throw new HttpError(409, python!.message ?? 'no usable Python');
          return { status: 201, body: jobs!.add(parsed.data) };
        },
      },
      {
        method: 'GET',
        path: '/openapi.json',
        auth: false,
        handler: async () => ({ status: 200, body: (await import('@tp/contracts/specs')).openApi('stats', VERSION) }),
      },
    ];
  },
  onStart: () => () => jobs?.stop(),
});
