/**
 * Cells (0.20.0, ADR-0027): each person's own master, order engine and stats service, as processes of their own,
 * under `<owner root>/users/<id>`. The owner's cell is the owner's instance itself, started by `pnpm dev`. The
 * gateway starts a member's cell when they first need it and stops it when nobody has used it for a while.
 *
 * A cell is found only through its run records; the gateway reads each service's token from the cell's own
 * credential namespace (read only) to route a signed-in person to it.
 */
import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Mode } from '@tp/contracts';
import { cellRoot, cellUsers, ensureLayout, openSecretStore, pidAlive, readServiceRecord, scopedStore, type SecretStore } from '@tp/instance';

export const CELL_SERVICES = ['master', 'order-engine', 'stats'] as const;
export type CellService = (typeof CELL_SERVICES)[number];

const REPO = fileURLToPath(new URL('../../../', import.meta.url));

export interface CellView {
  user: string | null;
  running: boolean;
  services: Record<CellService, { running: boolean; port?: number; version?: string }>;
  lastUsed?: string;
}

export class Cells {
  private starting = new Map<string, Promise<void>>();
  private lastUsed = new Map<string, number>();
  private stores = new Map<string, SecretStore>();
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly mode: Mode,
    /** The owner's instance root; members' cells live under it. */
    private readonly ownerRoot: string,
    /** The owner's credential store, already limited to the gateway's scope. */
    private readonly ownerStore: SecretStore,
    private readonly log: (event: string, fields?: Record<string, unknown>) => void,
    private readonly idleMin = Number(process.env.TP_CELL_IDLE_MIN ?? 30),
  ) {}

  /** The root of a person's cell: the owner's instance for the owner (user null), else users/<id>. */
  root(user: string | null): string {
    return user ? cellRoot(this.ownerRoot, user) : this.ownerRoot;
  }

  /** The gateway's view of a cell's credential store: the services' tokens to read, the Alpaca keys to write. */
  store(user: string | null): SecretStore {
    if (!user) return this.ownerStore;
    let s = this.stores.get(user);
    if (!s) {
      s = scopedStore(openSecretStore(this.mode, this.root(user)), 'gateway');
      this.stores.set(user, s);
    }
    return s;
  }

  /** Where a cell's service answers on loopback, and the token it wants; undefined while it is not running. */
  target(user: string | null, service: CellService): { base: string; token: string } | undefined {
    const rec = readServiceRecord(this.root(user), service);
    if (!rec || !pidAlive(rec.pid)) return undefined;
    const token = this.store(user).get(`token.${service}`);
    return token ? { base: `http://127.0.0.1:${rec.port}`, token } : undefined;
  }

  running(user: string | null): boolean {
    return CELL_SERVICES.every((s) => {
      const rec = readServiceRecord(this.root(user), s);
      return !!rec && pidAlive(rec.pid);
    });
  }

  touch(user: string | null): void {
    if (user) this.lastUsed.set(user, Date.now());
  }

  /**
   * Make sure a member's cell runs. The first time, its folder and its policy are made: paper only
   * ("paper first, live later"). The owner's cell is never started here; `pnpm dev` runs it.
   */
  async ensure(user: string): Promise<void> {
    this.touch(user);
    if (this.running(user)) return;
    const pending = this.starting.get(user);
    if (pending) return pending;
    const p = this.start(user).finally(() => this.starting.delete(user));
    this.starting.set(user, p);
    return p;
  }

  /** A member's folder and policy, made before anything is written there ("paper first, live later"). */
  ensureFolder(user: string): void {
    const root = this.root(user);
    ensureLayout(root);
    const policy = join(root, 'config', 'policy.json');
    if (!existsSync(policy)) writeFileSync(policy, JSON.stringify({ live: false }, null, 2) + '\n');
  }

  private async start(user: string): Promise<void> {
    const root = this.root(user);
    this.ensureFolder(user);
    this.log('cell_start', { user });
    for (const service of CELL_SERVICES) {
      const rec = readServiceRecord(root, service);
      if (rec && pidAlive(rec.pid)) continue;
      mkdirSync(join(root, 'logs'), { recursive: true });
      const out = openSync(join(root, 'logs', `${service}.out`), 'a');
      // Detached, so a cell outlives a gateway restart (code reload) and is found again by its run records.
      const child = spawn(process.execPath, ['--import', 'tsx', join('services', service, 'src', 'main.ts')], {
        cwd: REPO,
        env: { ...cellEnv(process.env), ...this.dataEnv(user), TP_MODE: this.mode, TP_USER: user },
        stdio: ['ignore', out, out],
        detached: true,
      });
      child.unref();
      closeSync(out);
    }
    const until = Date.now() + Number(process.env.TP_CELL_START_MS ?? 45_000);
    while (Date.now() < until) {
      if (CELL_SERVICES.every((s) => this.target(user, s))) {
        const ok = await Promise.all(CELL_SERVICES.map((s) => fetch(`${this.target(user, s)!.base}/health`, { signal: AbortSignal.timeout(1000) }).then((r) => r.ok, () => false)));
        if (ok.every(Boolean)) {
          this.log('cell_started', { user });
          return;
        }
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error('Your services did not start in time. Try again in a moment.');
  }

  /**
   * Where a member's market data comes from (0.20.2, ADR-0027 §3a): their own key with SIP; else the owner's data
   * when the owner shares it with them (no own key, or their own key's plan has no SIP); else their own IEX.
   */
  usesShare(user: string): boolean {
    const share = this.readConfig<{ on: boolean }>(user, 'share.json')?.on === true;
    if (!share) return false;
    const ownKey = !!this.readConfig<{ paper?: unknown }>(user, 'keys.json')?.paper;
    const ownNoSip = this.readConfig<{ fallback?: { from: string } }>(user, 'market.json')?.fallback?.from === 'sip';
    return !ownKey || ownNoSip;
  }

  private dataEnv(user: string): Record<string, string> {
    if (!this.usesShare(user)) return {};
    const owner = readServiceRecord(this.ownerRoot, 'master');
    if (!owner) return {};
    return { TP_DATA_SHARE: '1', TP_ALPACA_DATA_URL: `http://127.0.0.1:${owner.port}/share`, TP_ALPACA_STREAM_BASE: `ws://127.0.0.1:${owner.port}/share/stream` };
  }

  /** Stop a member's cell (SIGTERM to each service; each stops cleanly and clears its run record). */
  stop(user: string): void {
    for (const service of CELL_SERVICES) {
      const rec = readServiceRecord(this.root(user), service);
      if (rec && pidAlive(rec.pid)) {
        try {
          process.kill(rec.pid, 'SIGTERM');
        } catch {
          // already gone
        }
      }
    }
    this.lastUsed.delete(user);
    this.log('cell_stop', { user });
  }

  async restart(user: string): Promise<void> {
    // A start still going on ends first (0.28.0). Stopped under it, it went on waiting for services that were gone,
    // and the restart waited with it: 45 seconds, then "did not start in time".
    await this.starting.get(user)?.catch(() => undefined);
    this.stop(user);
    const until = Date.now() + 10_000;
    while (Date.now() < until && CELL_SERVICES.some((s) => {
      const rec = readServiceRecord(this.root(user), s);
      return !!rec && pidAlive(rec.pid);
    })) await new Promise((r) => setTimeout(r, 100));
    await this.ensure(user);
  }

  /** Every cell: the owner's and each member's that has a folder. */
  async list(): Promise<CellView[]> {
    const users: (string | null)[] = [null, ...cellUsers(this.ownerRoot)];
    return Promise.all(users.map((u) => this.view(u)));
  }

  async view(user: string | null): Promise<CellView> {
    const services = {} as CellView['services'];
    for (const s of CELL_SERVICES) {
      const t = this.target(user, s);
      let version: string | undefined;
      if (t) version = await fetch(`${t.base}/health`, { signal: AbortSignal.timeout(800) }).then((r) => r.json() as Promise<{ version: string }>).then((h) => h.version, () => undefined);
      services[s] = { running: !!t && !!version, ...(t ? { port: Number(new URL(t.base).port) } : {}), ...(version ? { version } : {}) };
    }
    const last = user ? this.lastUsed.get(user) : undefined;
    return { user, running: CELL_SERVICES.every((s) => services[s].running), services, ...(last ? { lastUsed: new Date(last).toISOString() } : {}) };
  }

  /** Every minute: stop members' cells nobody has used for `idleMin` minutes. The owner's cell is never stopped. */
  startSweeping(): void {
    this.timer = setInterval(() => {
      for (const user of cellUsers(this.ownerRoot)) {
        const last = this.lastUsed.get(user) ?? 0;
        if (this.running(user) && Date.now() - last > this.idleMin * 60_000) this.stop(user);
      }
    }, 60_000);
    this.timer.unref();
  }

  /** On the gateway's stop: members' cells stop with it, so nothing keeps running after `pnpm dev` ends. */
  stopAll(): void {
    if (this.timer) clearInterval(this.timer);
    for (const user of cellUsers(this.ownerRoot)) if (this.running(user)) this.stop(user);
  }

  /** The cell's own config file, read (for the account page). */
  readConfig<T>(user: string | null, name: string): T | undefined {
    try {
      return JSON.parse(readFileSync(join(this.root(user), 'config', name), 'utf8')) as T;
    } catch {
      return undefined;
    }
  }
}

/** A cell's environment: the owner's own data paths and fixed ports are dropped, so a cell can never use them. */
export function cellEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) {
    if (/^TP_(PORT_|STORE$|STATS_ROOT$|RECORD_ROOT$|USER$|COMMUNITY_|GATEWAY_|STOP_ON_STDIN_CLOSE$)/.test(k)) continue;
    out[k] = v;
  }
  return out;
}
