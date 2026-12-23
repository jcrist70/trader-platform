/**
 * trendstat runs (0.9.0, ADR-0008). One at a time, others queue: trendstat's training uses every core.
 * Each run gets a clean environment with no keys (the stats service holds none), QFLOW_DATA and
 * QFLOW_REPORTS pointing into the instance, and the trendstat code as its working directory.
 *
 * Kinds:
 *  - smoke: trendstat's own synthetic proof in a folder of its own: write bars with a planted signal,
 *    build, train (it must say "survives walk-forward"), train on shuffled labels (it must say
 *    "NOT AN EDGE").
 *  - tapes (0.9.1): build trendstat bars from the platform's recordings (python -m tpstats.tapes), one
 *    folder per feed so IEX and SIP results never mix.
 *  - module: any qflow module with arguments, except those that fetch data themselves (pull,
 *    diagnose): inside the platform, data comes from the store. It runs on one feed's bars.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SmokeVerdict, StatsJob, StatsRunRequest } from '@tp/contracts';
import type { Interpreter } from './python.ts';

export const DENIED_MODULES = new Set(['qflow.pull', 'qflow.diagnose']);
const TAIL = 40;

export function refuse(req: StatsRunRequest): string | undefined {
  if (req.kind === 'module') {
    if (!req.module) return 'module is required, e.g. "qflow.train"';
    if (req.module.startsWith('tpstats.') && req.module !== 'tpstats.marks') return `${req.module} is not a study: run tapes to build bars`;
    if (DENIED_MODULES.has(req.module)) return `${req.module} fetches market data itself; inside the platform the data comes from the store (ADR-0008)`;
    if (req.module === 'qflow.intrabar' && req.args?.[0] === 'pull') return 'qflow.intrabar pull fetches market data itself; inside the platform the data comes from the store (ADR-0008)';
  }
  return undefined;
}

type Step = { name: string; args: string[] };

/** Read trendstat's walk-forward summary in its own words. */
export function readTrain(out: string): SmokeVerdict['signal'] & { raw?: string } {
  const ev = /EXCESS EV:\s*([+-]?\d+(?:\.\d+)?) bps.*?folds positive (\d+\/\d+).*?mean AUC (\d+(?:\.\d+)?)/.exec(out);
  const verdict = /->\s*(NOT AN EDGE|survives walk-forward|marginal)[^\n]*/.exec(out);
  return {
    ...(ev ? { excessBps: Number(ev[1]), foldsPositive: ev[2]!, auc: Number(ev[3]) } : {}),
    ...(verdict ? { verdict: verdict[0].replace(/^->\s*/, '').trim() } : {}),
    passed: false,
  };
}

/** Files under a folder (relative paths) with their modification times. */
export function listFiles(dir: string, base = dir, out = new Map<string, number>()): Map<string, number> {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) listFiles(p, base, out);
    else out.set(p.slice(base.length + 1), statSync(p).mtimeMs);
  }
  return out;
}

export class Jobs {
  private readonly jobs: StatsJob[] = [];
  private child: ChildProcess | undefined;
  private stopping = false;
  private lastPublish = 0;
  private publishTimer: NodeJS.Timeout | undefined;

  constructor(
    private readonly dir: string,
    private readonly code: string,
    private readonly store: string,
    private readonly python: () => Interpreter | undefined,
    private readonly publish: (job: StatsJob) => void,
    private readonly log: (event: string, fields: Record<string, unknown>) => void,
  ) {
    mkdirSync(join(dir, 'jobs'), { recursive: true });
    for (const f of ['iex', 'sip']) mkdirSync(join(dir, 'data', f), { recursive: true });
    mkdirSync(join(dir, 'reports'), { recursive: true });
    // Earlier runs, newest last; a run that was going when the service stopped did not finish.
    const ids = readdirSync(join(dir, 'jobs')).sort().slice(-50);
    for (const id of ids) {
      try {
        const j = JSON.parse(readFileSync(join(dir, 'jobs', id, 'job.json'), 'utf8')) as StatsJob;
        if (j.state === 'running' || j.state === 'queued') Object.assign(j, { state: 'failed', error: 'the stats service stopped before this run finished', endedAt: new Date().toISOString() });
        this.jobs.push(j);
      } catch {
        /* a folder without a readable job */
      }
    }
  }

  get reportsDir(): string {
    return join(this.dir, 'reports');
  }

  /** The whole output of a run (the job keeps only its last lines). */
  output(id: string): string | undefined {
    const f = join(this.dir, 'jobs', id, 'output.log');
    return existsSync(f) ? readFileSync(f, 'utf8') : this.get(id) ? '' : undefined;
  }

  get dataDir(): string {
    return join(this.dir, 'data');
  }

  /** The feed a module run reads when none is named: SIP if any SIP bars are built, else IEX. */
  defaultFeed(): 'iex' | 'sip' {
    const bars = join(this.dir, 'data', 'sip', 'bars');
    return existsSync(bars) && readdirSync(bars).length ? 'sip' : 'iex';
  }

  /** trendstat bar files per feed and symbol, with where they came from. */
  bars(): Record<string, Record<string, { day: string; bars?: number; complete?: boolean; coverage?: string; gapSeconds?: number; fromStore: boolean }[]>> {
    const out: Record<string, Record<string, { day: string; bars?: number; complete?: boolean; coverage?: string; gapSeconds?: number; fromStore: boolean }[]>> = {};
    const golden = existsSync(join(this.dir, 'data', 'golden')) ? readdirSync(join(this.dir, 'data', 'golden')).sort().map((id) => `golden:${id}`) : [];
    for (const feed of ['iex', 'sip', ...golden]) {
      const root = feed.startsWith('golden:') ? join(this.dir, 'data', 'golden', feed.slice(7), 'bars') : join(this.dir, 'data', feed, 'bars');
      out[feed] = {};
      if (!existsSync(root)) continue;
      for (const sym of readdirSync(root).sort()) {
        const days = new Map<string, { day: string; bars?: number; complete?: boolean; coverage?: string; gapSeconds?: number; fromStore: boolean }>();
        let files: string[] = [];
        try {
          files = readdirSync(join(root, sym));
        } catch {
          continue;
        }
        for (const f of files) {
          const m = /^(\d{4}-\d{2}-\d{2})\.(parquet|pkl\.gz)$/.exec(f);
          if (m) days.set(m[1]!, days.get(m[1]!) ?? { day: m[1]!, fromStore: false });
        }
        for (const f of files) {
          const m = /^(\d{4}-\d{2}-\d{2})\.source\.json$/.exec(f);
          if (!m || !days.has(m[1]!)) continue;
          try {
            const src = JSON.parse(readFileSync(join(root, sym, f), 'utf8')) as { bars: number; coverage: { complete: boolean; gap_seconds?: number; segments: { et: string }[] } };
            Object.assign(days.get(m[1]!)!, { bars: src.bars, complete: src.coverage.complete, coverage: src.coverage.segments.map((x) => x.et).join(', '), ...(src.coverage.gap_seconds != null ? { gapSeconds: src.coverage.gap_seconds } : {}), fromStore: true });
          } catch {
            /* unreadable sidecar */
          }
        }
        if (days.size) out[feed]![sym] = [...days.values()].sort((a, b) => a.day.localeCompare(b.day));
      }
    }
    return out;
  }

  list(): StatsJob[] {
    return [...this.jobs].reverse();
  }

  get(id: string): StatsJob | undefined {
    return this.jobs.find((j) => j.id === id);
  }

  counts() {
    return { running: this.jobs.filter((j) => j.state === 'running').length, queued: this.jobs.filter((j) => j.state === 'queued').length, total: this.jobs.length };
  }

  add(req: StatsRunRequest): StatsJob {
    const id = `${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${randomUUID().slice(0, 8)}`;
    const job: StatsJob = {
      id,
      kind: req.kind,
      ...(req.kind === 'module' ? { module: req.module!, args: req.args ?? [], ...(req.golden ? { golden: req.golden } : { feed: req.feed ?? this.defaultFeed() }) } : {}),
      ...(req.kind === 'tapes'
        ? {
            ...(req.golden ? { golden: req.golden } : { feed: req.feed! }),
            args: [
              ...(req.days?.length ? ['--days', ...req.days] : []),
              ...(req.symbols?.length ? ['--symbols', ...req.symbols.map((x) => x.toUpperCase())] : []),
              ...(req.partial ? ['--partial'] : []),
              ...(req.force ? ['--force'] : []),
            ],
          }
        : {}),
      state: 'queued',
      createdAt: new Date().toISOString(),
      tail: [],
    };
    this.jobs.push(job);
    mkdirSync(join(this.dir, 'jobs', id), { recursive: true });
    this.save(job);
    this.publish(job);
    this.next();
    return job;
  }

  stop(): void {
    this.stopping = true;
    this.child?.kill();
  }

  private save(job: StatsJob): void {
    writeFileSync(join(this.dir, 'jobs', job.id, 'job.json'), JSON.stringify(job, null, 2) + '\n');
  }

  private changed(job: StatsJob, force = false): void {
    this.save(job);
    // Output can be fast: publish at most twice a second, always on a state or step change.
    const now = Date.now();
    clearTimeout(this.publishTimer);
    if (force || now - this.lastPublish > 500) {
      this.lastPublish = now;
      this.publish(job);
    } else this.publishTimer = setTimeout(() => this.changed(job, true), 500);
  }

  private next(): void {
    if (this.child || this.stopping) return;
    const job = this.jobs.find((j) => j.state === 'queued');
    if (!job) return;
    void this.run(job);
  }

  private env(data: string, reports: string): NodeJS.ProcessEnv {
    // Only what Python needs to run; no keys, nothing else from the service's environment.
    const keep = ['PATH', 'HOME', 'USERPROFILE', 'SYSTEMROOT', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL'];
    const env: NodeJS.ProcessEnv = {};
    for (const k of keep) if (process.env[k]) env[k] = process.env[k];
    return { ...env, QFLOW_DATA: data, QFLOW_REPORTS: reports, PYTHONDONTWRITEBYTECODE: '1', PYTHONUNBUFFERED: '1', MPLBACKEND: 'Agg' };
  }

  private async run(job: StatsJob): Promise<void> {
    const py = this.python();
    if (!py) {
      Object.assign(job, { state: 'failed', error: 'No usable Python: see GET /v1/stats', endedAt: new Date().toISOString() });
      this.changed(job, true);
      return this.next();
    }
    const own = join(this.dir, 'jobs', job.id);
    const smoke = job.kind === 'smoke';
    const data = smoke ? join(own, 'data') : job.golden ? join(this.dataDir, 'golden', job.golden) : join(this.dataDir, job.feed ?? 'iex');
    const reports = smoke ? join(own, 'reports') : join(this.dir, 'reports');
    mkdirSync(data, { recursive: true });
    mkdirSync(reports, { recursive: true });
    const steps: Step[] = smoke
      ? [
          { name: 'data', args: ['smoke.py'] },
          { name: 'build', args: ['-m', 'qflow.build'] },
          { name: 'train', args: ['-m', 'qflow.train'] },
          { name: 'null', args: ['-m', 'qflow.train', '--shuffle'] },
        ]
      : job.kind === 'tapes'
        ? [{ name: 'bars', args: ['-m', 'tpstats.tapes', ...(job.golden ? ['--golden', join(this.store, 'golden', job.golden)] : ['--store', this.store, '--feed', job.feed!]), ...(job.args ?? [])] }]
        : [{ name: job.module!, args: ['-m', job.module!, ...(job.args ?? [])] }];
    Object.assign(job, { state: 'running', startedAt: new Date().toISOString() });
    const before = smoke ? new Map<string, number>() : listFiles(reports);
    this.log('stats_job_start', { id: job.id, kind: job.kind, module: job.module });
    const outputs: Record<string, string> = {};
    for (const step of steps) {
      job.step = step.name;
      this.changed(job, true);
      const { code, out } = await this.exec(py, step.args, own, data, reports, job);
      outputs[step.name] = out;
      if (code !== 0 || this.stopping) {
        this.collect(job, outputs, before, reports, smoke);
        Object.assign(job, { state: 'failed', exitCode: code ?? -1, error: this.stopping ? 'the stats service stopped' : `${step.name} exited with ${code}`, endedAt: new Date().toISOString() });
        this.changed(job, true);
        this.log('stats_job_end', { id: job.id, state: job.state, error: job.error });
        return this.next();
      }
    }
    this.collect(job, outputs, before, reports, smoke);
    if (smoke) {
      const signal = readTrain(outputs.train ?? '');
      const nul = readTrain(outputs.null ?? '');
      signal.passed = (signal.verdict ?? '').startsWith('survives walk-forward');
      nul.passed = (nul.verdict ?? '').startsWith('NOT AN EDGE');
      job.smoke = { passed: signal.passed && nul.passed, signal, null: nul };
    }
    delete job.step;
    Object.assign(job, { state: smoke && !job.smoke!.passed ? 'failed' : 'done', exitCode: 0, endedAt: new Date().toISOString(), ...(smoke && !job.smoke!.passed ? { error: 'trendstat did not find the planted signal, or did not reject the shuffled null' } : {}) });
    this.changed(job, true);
    this.log('stats_job_end', { id: job.id, state: job.state, smoke: job.smoke });
    this.next();
  }

  /** What a run leaves besides its output: its RESULT line, trendstat's train verdict, the reports it wrote. */
  private collect(job: StatsJob, outputs: Record<string, string>, before: Map<string, number>, reports: string, smoke: boolean): void {
    // A run may end with one `RESULT {json}` line (tpstats.tapes, tpstats.marks): kept as the job's result.
    const all = Object.values(outputs).join('\n');
    const line = all.split(/\r?\n/).reverse().find((l) => l.startsWith('RESULT '));
    if (line) {
      try {
        job.result = JSON.parse(line.slice(7)) as Record<string, unknown>;
      } catch {
        /* no result line */
      }
    }
    job.tail = job.tail.filter((l) => !l.startsWith('RESULT '));
    if (job.module === 'qflow.train') {
      const t = readTrain(all);
      delete t.raw;
      job.result = { ...(job.result ?? {}), train: { ...t, passed: (t.verdict ?? '').startsWith('survives walk-forward'), noFolds: /no usable folds/.test(all) } };
    }
    if (!smoke) {
      const after = listFiles(reports);
      const changed = [...after].filter(([f, m]) => before.get(f) !== m).map(([f]) => f).sort();
      if (changed.length) job.reports = changed;
    }
  }

  private exec(py: Interpreter, args: string[], own: string, data: string, reports: string, job: StatsJob): Promise<{ code: number | null; out: string }> {
    return new Promise((resolve) => {
      let out = '';
      let partial = '';
      const child = spawn(py.command, [...py.prefix, ...args], { cwd: this.code, env: this.env(data, reports), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      this.child = child;
      const onData = (d: Buffer) => {
        const text = d.toString();
        out += text;
        appendFileSync(join(own, 'output.log'), text);
        const lines = (partial + text).split(/\r?\n/);
        partial = lines.pop() ?? '';
        if (lines.length) {
          job.tail = [...job.tail, ...lines].slice(-TAIL);
          this.changed(job);
        }
      };
      child.stdout!.on('data', onData);
      child.stderr!.on('data', onData);
      child.on('error', (err) => {
        out += `\n${err.message}`;
      });
      child.on('close', (code) => {
        this.child = undefined;
        if (partial) job.tail = [...job.tail, partial].slice(-TAIL);
        resolve({ code, out });
      });
    });
  }
}

