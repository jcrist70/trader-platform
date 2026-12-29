/**
 * Stats service (0.9.0, ADR-0008): trendstat's whole harness, reachable by every app. From 0.9.1 it builds
 * trendstat's bars from the platform's recordings (the `tapes` job) instead of trendstat pulling its own. A service like the
 * master and the order engine (modes, ports, run records, token, REST, WSS, clean stop); it runs
 * trendstat's Python code as jobs with the Python found on this machine. It holds no market-data or
 * trading keys: inside the platform, trendstat's data comes from the store.
 */
import { fileURLToPath } from 'node:url';
import { StatsBars, StatsRunRequest, StatsStatus, type PythonRuntime } from '@tp/contracts';
import { readServiceRecord, statsRoot, storeRoot } from '@tp/instance';
import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { HttpError, PLATFORM_VERSION, queryOf, readJson, runAsMain } from '@tp/service-kit';
import { Jobs, listFiles, refuse } from './jobs.ts';
import { findPython, type Interpreter } from './python.ts';

const VERSION = PLATFORM_VERSION;
const REPO = fileURLToPath(new URL('../../..', import.meta.url));
const CODE = join(REPO, 'python', 'stats');
/** The trendstat commit carried in python/stats (python/stats/SOURCE.md). */
export const TRENDSTAT_COMMIT = 'f4425f0';

let jobs: Jobs | undefined;
let modules: { at: number; body: unknown } | undefined;

const TYPES: Record<string, string> = { '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.csv': 'text/csv; charset=utf-8', '.json': 'application/json', '.log': 'text/plain; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.html': 'text/plain; charset=utf-8', '.pine': 'text/plain; charset=utf-8' };
const DOCS = join(CODE, 'docs');
let python: (PythonRuntime & { interpreter?: Interpreter }) | undefined;

await runAsMain({
  service: 'stats',
  version: VERSION,
  channels: ['stats'],
  // tradeStat (0.17.0) is served by the master and calls this service directly, like Live Trader calls the order engine.
  allowOrigin: (origin, ctx) => {
    const master = readServiceRecord(ctx.root, 'master');
    return !!master && (origin === `http://127.0.0.1:${master.port}` || origin === `http://localhost:${master.port}`);
  },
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
        // tradeStat's Studies page (0.17.0): every trendstat module with its options, read from the source.
        method: 'GET',
        path: '/v1/stats/modules',
        auth: true,
        handler: async () => {
          if (modules && Date.now() - modules.at < 60_000) return { status: 200, body: modules.body };
          const py = python?.ok ? python.interpreter : look().ok ? python!.interpreter : undefined;
          if (!py) throw new HttpError(409, python?.message ?? 'no usable Python');
          const out = await new Promise<string>((res, rej) =>
            execFile(py.command, [...py.prefix, '-m', 'tpstats.modules'], { cwd: CODE, timeout: 30_000, maxBuffer: 16 * 1024 * 1024, env: { PATH: process.env.PATH ?? '', PYTHONDONTWRITEBYTECODE: '1' } }, (err, stdout, stderr) => (err ? rej(new Error(stderr || err.message)) : res(stdout))),
          );
          const body = { commit: TRENDSTAT_COMMIT, ...(JSON.parse(out) as object) };
          modules = { at: Date.now(), body };
          return { status: 200, body };
        },
      },
      {
        // trendstat's own documents (findings, claims, preregistration, review), as text.
        method: 'GET',
        path: '/v1/stats/docs',
        auth: true,
        handler: (req) => {
          const name = queryOf(req).get('name');
          const list = existsSync(DOCS) ? readdirSync(DOCS).filter((f) => f.endsWith('.md')).sort() : [];
          if (!name) return { status: 200, body: { docs: list.map((f) => ({ name: f, title: (/^#\s+(.+)$/m.exec(readFileSync(join(DOCS, f), 'utf8'))?.[1] ?? f).trim(), bytes: statSync(join(DOCS, f)).size })) } };
          if (!list.includes(name)) throw new HttpError(404, `no document ${name}`);
          return { status: 200, body: readFileSync(join(DOCS, name), 'utf8'), contentType: 'text/markdown; charset=utf-8' };
        },
      },
      {
        // A report a run wrote (0.17.0): only inside the reports folder.
        method: 'GET',
        path: '/v1/stats/report',
        auth: true,
        handler: (req) => {
          const rel = queryOf(req).get('path') ?? '';
          const root = resolve(jobs!.reportsDir);
          const f = resolve(root, rel);
          if (!rel || !(f + sep).startsWith(root + sep) || f === root) throw new HttpError(400, 'path is a file inside the reports folder');
          if (!existsSync(f) || !statSync(f).isFile()) throw new HttpError(404, `no report ${rel}`);
          if (statSync(f).size > 20 * 1024 * 1024) throw new HttpError(413, `${rel} is over 20 MB; open it from the reports folder: ${root}`);
          const type = TYPES[extname(f).toLowerCase()] ?? 'application/octet-stream';
          const buf = readFileSync(f);
          return { status: 200, body: type.startsWith('image/png') ? buf : buf.toString('utf8'), contentType: type };
        },
      },
      {
        method: 'GET',
        path: '/v1/stats/reports',
        auth: true,
        handler: () => ({ status: 200, body: { dir: jobs!.reportsDir, files: [...listFiles(jobs!.reportsDir)].map(([path, mtimeMs]) => ({ path, mtimeMs, bytes: statSync(join(jobs!.reportsDir, path)).size })).sort((a, b) => b.mtimeMs - a.mtimeMs) } }),
      },
      {
        method: 'GET',
        path: '/v1/stats/output',
        auth: true,
        handler: (req) => {
          const id = queryOf(req).get('id') ?? '';
          const out = jobs!.output(id);
          if (out === undefined) throw new HttpError(404, `no job ${id}`);
          return { status: 200, body: out, contentType: 'text/plain; charset=utf-8' };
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
