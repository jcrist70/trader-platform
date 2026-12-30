/**
 * @tp/instance — where an instance lives and what it may use.
 *
 * PROD, DEV, and TEST are isolated instances of the same code (ADR-0002, P3): each has its own
 * root folder, port block, credential namespace, run records, and lock files.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { homedir, hostname, networkInterfaces, platform, tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join, posix, sep, win32 } from 'node:path';
import { Mode, ServiceName, ServiceRecord, type Mode as ModeT, type ServiceName as ServiceNameT, type ServiceRecord as ServiceRecordT } from '@tp/contracts';

export const PLATFORM_ID = 'trader-platform';

// ---------------------------------------------------------------- mode

export function resolveMode(env: NodeJS.ProcessEnv = process.env): ModeT {
  const raw = (env.TP_MODE ?? 'dev').toLowerCase();
  const parsed = Mode.safeParse(raw);
  if (!parsed.success) throw new Error(`TP_MODE must be prod, dev, or test (got "${env.TP_MODE}")`);
  return parsed.data;
}

/**
 * Practice (replay and the simulator account) where it may run (0.21.1). DEV and TEST always. PROD only where
 * TP_PRACTICE=1: the hosted platform (ADR-0028) runs as PROD alone, so the tutor must be there; the owner's Mac
 * PROD, where live trading happens, keeps practice off. While a replay plays, the Trader screen refuses entries.
 */
export function practiceAllowed(mode: ModeT, env: NodeJS.ProcessEnv = process.env): boolean {
  return mode !== 'prod' || env.TP_PRACTICE === '1';
}

// ---------------------------------------------------------------- root folder

/** True on Windows. POSIX file modes and signals do not exist there (ADR-0009). */
export const IS_WINDOWS = platform() === 'win32';

/** The per-user application-data folder for this platform (ADR-0009). */
export function platformDataDir(plat: NodeJS.Platform = platform(), env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  const p = plat === 'win32' ? win32 : posix;
  if (plat === 'win32') return p.join(env.LOCALAPPDATA ?? p.join(home, 'AppData', 'Local'), PLATFORM_ID);
  if (plat === 'darwin') return p.join(home, 'Library', 'Application Support', PLATFORM_ID);
  return p.join(env.XDG_DATA_HOME ?? p.join(home, '.local', 'share'), PLATFORM_ID);
}

/**
 * Instance root. Override with TP_HOME (the mode is always appended, so PROD and DEV can never share a root).
 * Without TP_HOME: macOS ~/Library/Application Support/trader-platform/<mode>; Windows
 * %LOCALAPPDATA%\trader-platform\<mode>; Linux $XDG_DATA_HOME or ~/.local/share. TEST without TP_HOME gets a
 * fresh temporary folder.
 */
export function instanceRoot(mode: ModeT, env: NodeJS.ProcessEnv = process.env): string {
  const user = cellUser(env);
  if (env.TP_HOME) return user ? cellRoot(join(env.TP_HOME, mode), user) : join(env.TP_HOME, mode);
  if (mode === 'test') return mkdtempSync(join(tmpdir(), `${PLATFORM_ID}-test-`));
  const owner = join(platformDataDir(platform(), env), mode);
  return user ? cellRoot(owner, user) : owner;
}

// ---------------------------------------------------------------- cells (ADR-0027)

const USER_ID = /^[a-z0-9][a-z0-9-]{0,39}$/i;

/**
 * The user whose cell this process belongs to (TP_USER), or undefined for the owner's cell. A cell is a whole
 * instance of its own: root, credential namespace, data folders, run records and ports.
 */
export function cellUser(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const u = env.TP_USER?.trim();
  if (!u) return undefined;
  if (!USER_ID.test(u)) throw new Error(`TP_USER must be a user id (letters, digits, dashes; got "${u}")`);
  return u;
}

/** A user's cell inside the owner's instance root: <owner root>/users/<id>. */
export function cellRoot(ownerRoot: string, user: string): string {
  if (!USER_ID.test(user)) throw new Error(`not a user id: "${user}"`);
  return join(ownerRoot, 'users', user);
}

/** The user ids that have a cell under this owner root. */
export function cellUsers(ownerRoot: string): string[] {
  try {
    return readdirSync(join(ownerRoot, 'users')).filter((n) => USER_ID.test(n));
  } catch {
    return [];
  }
}

/** chmod where POSIX modes exist; on Windows the per-user profile folder already limits access to the user. */
function restrict(path: string, mode: number): void {
  if (!IS_WINDOWS) chmodSync(path, mode);
}

/**
 * Replace `to` with `from` atomically. On Windows a rename fails with EPERM, EACCES, or EBUSY while another
 * process (a reader, an indexer, antivirus) briefly holds the target open, so retry for up to ~1 s.
 */
export function replaceFile(from: string, to: string): void {
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (attempt >= 20 || !['EPERM', 'EACCES', 'EBUSY'].includes(code ?? '')) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}

export function ensureLayout(root: string): void {
  for (const d of ['run', 'secrets', 'config', 'logs']) mkdirSync(join(root, d), { recursive: true });
  restrict(join(root, 'secrets'), 0o700);
}

// ---------------------------------------------------------------- ports

/** Fixed port blocks per mode so PROD and DEV never collide. TEST uses ephemeral ports (0). */
export const PORT_BLOCKS: Record<ModeT, Record<ServiceNameT, number>> = {
  prod: { master: 47410, 'order-engine': 47420, stats: 47430, community: 47440, gateway: 47450 },
  dev: { master: 47510, 'order-engine': 47520, stats: 47530, community: 47540, gateway: 47550 },
  test: { master: 0, 'order-engine': 0, stats: 0, community: 0, gateway: 0 },
};

/**
 * Where the platform keeps its data, in a folder the owner can open (ADR-0018): TP_DATA, else
 * ~/trader-platform-data (Windows: %USERPROFILE%\trader-platform-data). Configuration, logs and service records
 * stay in the instance root; recordings and what is built from them live here.
 */
export function dataHome(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  const base = env.TP_DATA ?? join(home, `${PLATFORM_ID}-data`);
  // Each user's data apart from the owner's (ADR-0027): <data home>/users/<id>.
  const user = cellUser(env);
  return user ? join(base, 'users', user) : base;
}

/**
 * The one market-data store per machine (ADR-0011), shared by every instance and service: TP_STORE, else
 * <TP_HOME>/store, else <data home>/store. The master's recorder writes it; the stats service reads it.
 */
export function storeRoot(env: NodeJS.ProcessEnv = process.env): string {
  const user = cellUser(env);
  // A user's cell has its own store (ADR-0025 §4, ADR-0027); TP_STORE names the owner's.
  if (user) return env.TP_HOME ? join(env.TP_HOME, 'users', user, 'store') : join(dataHome(env), 'store');
  if (env.TP_STORE) return env.TP_STORE;
  if (env.TP_HOME) return join(env.TP_HOME, 'store');
  return stillLegacy(join(dataHome(env), 'store'), legacyDataPaths(platform(), env).store);
}

/**
 * Until `pnpm data move` has run, data recorded before 0.12.0 stays where it was and keeps being used, so a
 * restart never splits a day between two folders.
 */
function stillLegacy(fresh: string, old: string): string {
  const has = (p: string) => {
    try {
      return readdirSync(p).length > 0;
    } catch {
      return false;
    }
  };
  return !has(fresh) && has(old) ? old : fresh;
}

/**
 * Where the stats service keeps its runs and what trendstat builds, per mode: <data home>/stats/<mode>; under
 * TP_HOME, and in TEST, inside the instance root (`root`) so a test never touches the owner's data.
 */
export function statsRoot(mode: ModeT, root: string, env: NodeJS.ProcessEnv = process.env): string {
  if (env.TP_HOME || mode === 'test') return join(root, 'stats');
  if (cellUser(env)) return join(dataHome(env), 'stats', mode);
  return stillLegacy(join(dataHome(env), 'stats', mode), join(platformDataDir(platform(), env), mode, 'stats'));
}

/** Where the record (R1) is kept, per mode: <data home>/record/<mode>; under TP_HOME, and in TEST, inside the instance root. */
export function recordRoot(mode: ModeT, root: string, env: NodeJS.ProcessEnv = process.env): string {
  if (env.TP_HOME || mode === 'test') return join(root, 'record');
  return join(dataHome(env), 'record', mode);
}

/** Where these lived before 0.12.0 (the platform data dir), for `pnpm data move`. */
export function legacyDataPaths(plat: NodeJS.Platform = platform(), env: NodeJS.ProcessEnv = process.env, home: string = homedir()): { store: string; stats: Record<'prod' | 'dev', string> } {
  const base = platformDataDir(plat, env, home);
  const p = plat === 'win32' ? win32 : posix;
  return { store: p.join(base, 'store'), stats: { prod: p.join(base, 'prod', 'stats'), dev: p.join(base, 'dev', 'stats') } };
}

/** TP_PORT_MASTER / TP_PORT_ORDER_ENGINE / TP_PORT_STATS override the block (0 = ephemeral). */
export function resolvePort(mode: ModeT, service: ServiceNameT, env: NodeJS.ProcessEnv = process.env): number {
  // A user's cell takes ports the system picks (ADR-0027); the gateway finds them in the cell's run records.
  if (cellUser(env)) return 0;
  const key = `TP_PORT_${service.toUpperCase().replace('-', '_')}`;
  const raw = env[key];
  if (raw !== undefined && raw !== '') {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0 || n > 65535) throw new Error(`${key} must be a port number`);
    return n;
  }
  return PORT_BLOCKS[mode][service];
}

// ---------------------------------------------------------------- credentials (ADR-0010)

/**
 * The credential namespace of an instance. Instances in the standard folders use `trader-platform.<mode>`.
 * An instance anywhere else (TP_HOME: tests, the rev smoke run, a second copy) gets a namespace tied to its
 * folder, so it can never read or overwrite the credentials of the standard PROD or DEV instance.
 */
export function credentialNamespace(mode: ModeT, root: string): string {
  const standard = join(platformDataDir(), mode);
  if (root === standard) return `${PLATFORM_ID}.${mode}`;
  // A user's cell in the standard folder (ADR-0027): trader-platform.<mode>.u.<id>.
  const users = join(standard, 'users') + sep;
  if (root.startsWith(users) && USER_ID.test(root.slice(users.length))) return `${PLATFORM_ID}.${mode}.u.${root.slice(users.length)}`;
  return `${PLATFORM_ID}.${mode}.${createHash('sha256').update(root).digest('hex').slice(0, 8)}`;
}

/** Where secrets live. Never logged, never returned by an API, never written to a proof (ADR-0010). */
export interface SecretStore {
  readonly namespace: string;
  /** `os` = the OS credential store; `file` = `<root>/secrets/store.json` (TEST, or by explicit choice); `aws` = AWS SSM Parameter Store (hosted, ADR-0028). */
  readonly backend: 'os' | 'file' | 'aws';
  /** Human name of the backend, e.g. "macOS Keychain". */
  readonly description: string;
  get(name: string): string | undefined;
  set(name: string, value: string): void;
  /** Returns true if something was deleted. */
  delete(name: string): boolean;
}

/** File-backed store: `<root>/secrets/store.json`, 0600 where POSIX modes exist. The default only in TEST. */
export class FileSecretStore implements SecretStore {
  readonly backend = 'file' as const;
  readonly description = 'file in the instance folder';
  private readonly file: string;
  constructor(root: string, readonly namespace: string) {
    this.file = join(root, 'secrets', 'store.json');
  }
  private read(): Record<string, string> {
    if (!existsSync(this.file)) return {};
    return JSON.parse(readFileSync(this.file, 'utf8')) as Record<string, string>;
  }
  /**
   * One process at a time reads, changes and writes (0.33.1). Two services of a new cell make their tokens at the same
   * moment; without this the later write put back a file without the other's token. A lock left by a process that died
   * is taken over after two seconds: the work under it takes milliseconds.
   */
  private change(f: (all: Record<string, string>) => boolean): boolean {
    const lock = `${this.file}.lock`;
    mkdirSync(join(this.file, '..'), { recursive: true });
    for (;;) {
      try {
        closeSync(openSync(lock, 'wx', 0o600));
        break;
      } catch (err) {
        if (!['EEXIST', 'EPERM', 'EACCES', 'EBUSY'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err;
        const age = (() => {
          try {
            return Date.now() - statSync(lock).mtimeMs;
          } catch {
            return 0;
          }
        })();
        if (age > 2000) rmSync(lock, { force: true });
        else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
      }
    }
    try {
      const all = this.read();
      const changed = f(all);
      if (changed) this.write(all);
      return changed;
    } finally {
      rmSync(lock, { force: true });
    }
  }
  private write(all: Record<string, string>): void {
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(all, null, 2), { mode: 0o600 });
    replaceFile(tmp, this.file);
    restrict(this.file, 0o600);
  }
  get(name: string): string | undefined {
    return this.read()[`${this.namespace}/${name}`];
  }
  set(name: string, value: string): void {
    this.change((all) => {
      all[`${this.namespace}/${name}`] = value;
      return true;
    });
  }
  delete(name: string): boolean {
    const key = `${this.namespace}/${name}`;
    return this.change((all) => key in all && delete all[key]);
  }
}

/** The OS credential store, as the platform sees it: one item per (service, account). */
export interface Keyring {
  readonly description: string;
  get(service: string, account: string): string | undefined;
  set(service: string, account: string, value: string): void;
  delete(service: string, account: string): boolean;
}

export function osStoreName(plat: NodeJS.Platform = platform()): string {
  return plat === 'darwin' ? 'macOS Keychain' : plat === 'win32' ? 'Windows Credential Manager' : 'Secret Service';
}

const isMissing = (err: unknown) => /no (matching )?(entry|password|credential|item)|not found|could not be found/i.test(String((err as Error)?.message ?? err));

/**
 * The real OS store through @napi-rs/keyring (Keychain on macOS, Credential Manager on Windows).
 * Loaded at run time so the rest of the platform works where the package is absent; returns the load
 * error instead of throwing so callers can say plainly what to do.
 */
export function loadOsKeyring(): Keyring | Error {
  type EntryT = { getPassword(): string | null | undefined; setPassword(v: string): void; deletePassword(): boolean | void };
  let Entry: new (service: string, account: string) => EntryT;
  try {
    ({ Entry } = createRequire(import.meta.url)('@napi-rs/keyring') as { Entry: typeof Entry });
  } catch (err) {
    return new Error(`the OS credential store module (@napi-rs/keyring) could not be loaded: ${(err as Error).message.split('\n')[0]}`);
  }
  return {
    description: osStoreName(),
    get(service, account) {
      try {
        return new Entry(service, account).getPassword() ?? undefined;
      } catch (err) {
        if (isMissing(err)) return undefined;
        throw err;
      }
    },
    set(service, account, value) {
      new Entry(service, account).setPassword(value);
    },
    delete(service, account) {
      try {
        const r = new Entry(service, account).deletePassword();
        return r !== false;
      } catch (err) {
        if (isMissing(err)) return false;
        throw err;
      }
    },
  };
}

/** An in-memory keyring with the same contract as the OS store, for tests. */
export class MemoryKeyring implements Keyring {
  readonly description = 'memory';
  readonly items = new Map<string, string>();
  get(service: string, account: string) {
    return this.items.get(`${service}\u0000${account}`);
  }
  set(service: string, account: string, value: string) {
    this.items.set(`${service}\u0000${account}`, value);
  }
  delete(service: string, account: string) {
    return this.items.delete(`${service}\u0000${account}`);
  }
}

export class OsSecretStore implements SecretStore {
  readonly backend = 'os' as const;
  readonly description: string;
  constructor(readonly namespace: string, private readonly keyring: Keyring) {
    this.description = keyring.description;
  }
  get(name: string) {
    return this.keyring.get(this.namespace, name);
  }
  set(name: string, value: string) {
    this.keyring.set(this.namespace, name, value);
  }
  delete(name: string) {
    return this.keyring.delete(this.namespace, name);
  }
}

/**
 * AWS SSM Parameter Store (0.21.0, ADR-0028): each item a SecureString `/trader-platform/<mode>/<…>/<name>`,
 * encrypted with AWS's own SSM key; only the instance's role may read or write that path. Calls go through a
 * child process (aws-ssm.mjs) so the store stays synchronous like the OS one.
 *
 * Reads are kept for 5 minutes (0.22.5; 5 seconds before). Each read decrypts every key under the path with KMS,
 * which is charged per request, and costs a child process. A name not found is asked for again, at most every
 * 30 seconds, so a key added elsewhere (another service, the gateway, pnpm secrets) is seen at once. A changed
 * or removed key reaches other services within 5 minutes; the gateway restarts a person's services when they
 * change theirs.
 */
export class AwsSecretStore implements SecretStore {
  readonly backend = 'aws' as const;
  readonly description = 'AWS SSM Parameter Store';
  readonly path: string;
  private cache?: { at: number; items: Record<string, string> };
  private static readonly HELPER = fileURLToPath(new URL('./aws-ssm.mjs', import.meta.url));
  constructor(
    readonly namespace: string,
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly ttlMs = Number(env.TP_SSM_CACHE_MS ?? 300_000),
    private readonly missMs = Number(env.TP_SSM_MISS_MS ?? 30_000),
  ) {
    this.path = '/' + namespace.split('.').join('/');
  }
  private run(args: string[], input?: string): string {
    try {
      return execFileSync(process.execPath, [AwsSecretStore.HELPER, ...args], { input, encoding: 'utf8', env: this.env, timeout: 30_000, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      const err = e as { stderr?: string; message: string };
      throw new SecretStoreUnavailableError(`AWS SSM: ${(err.stderr || err.message).trim().slice(0, 300)}`);
    }
  }
  private items(): Record<string, string> {
    if (!this.cache || Date.now() - this.cache.at > this.ttlMs) this.cache = { at: Date.now(), items: JSON.parse(this.run(['list', this.path])) as Record<string, string> };
    return this.cache.items;
  }
  get(name: string): string | undefined {
    const v = this.items()[name];
    if (v !== undefined || !this.cache || Date.now() - this.cache.at < this.missMs) return v;
    this.cache = undefined;
    return this.items()[name];
  }
  set(name: string, value: string): void {
    this.run(['put', `${this.path}/${name}`], value);
    if (this.cache) this.cache.items[name] = value;
  }
  delete(name: string): boolean {
    const r = JSON.parse(this.run(['delete', `${this.path}/${name}`])) as { deleted: boolean };
    if (this.cache) delete this.cache.items[name];
    return r.deleted;
  }
}

export class SecretStoreUnavailableError extends Error {}

/**
 * Open an instance's credential store. PROD and DEV use the OS store; TEST uses the file store.
 * TP_SECRET_STORE=os|file overrides (CI on Linux uses file). If the OS store is wanted but cannot be
 * loaded, this refuses with a plain message rather than quietly writing secrets to a file.
 * Entries left in an old file store (revs before 0.3.0) are moved into the OS store and the file removed.
 */
export function openSecretStore(mode: ModeT, root: string, env: NodeJS.ProcessEnv = process.env, keyring?: Keyring): SecretStore {
  ensureLayout(root); // the importer may run before any service has created the instance
  const namespace = credentialNamespace(mode, root);
  const choice = env.TP_SECRET_STORE ?? (mode === 'test' ? 'file' : 'os');
  if (choice === 'file') return new FileSecretStore(root, namespace);
  if (choice === 'aws') return new AwsSecretStore(namespace, env);
  if (choice !== 'os') throw new SecretStoreUnavailableError(`TP_SECRET_STORE must be os, file or aws (got "${choice}")`);
  const kr = keyring ?? loadOsKeyring();
  if (kr instanceof Error) {
    throw new SecretStoreUnavailableError(
      `${kr.message}. Run "pnpm install" in the repository folder. To use a file in the instance folder instead (not for real keys), set TP_SECRET_STORE=file.`,
    );
  }
  const store = new OsSecretStore(namespace, kr);
  migrateFileStore(root, mode, store);
  return store;
}

function migrateFileStore(root: string, mode: ModeT, to: OsSecretStore): void {
  const file = join(root, 'secrets', 'store.json');
  if (!existsSync(file)) return;
  const all = JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>;
  for (const [key, value] of Object.entries(all)) {
    const slash = key.indexOf('/');
    const ns = key.slice(0, slash);
    // Old revs used `trader-platform.<mode>` for every instance; take what belongs to this mode.
    if (ns !== to.namespace && ns !== `${PLATFORM_ID}.${mode}`) continue;
    const name = key.slice(slash + 1);
    if (to.get(name) === undefined) to.set(name, value);
  }
  rmSync(file, { force: true });
}

/**
 * What each service may read and write (ADR-0010). The order engine holds the trading keys; the master
 * holds the market-data keys; each holds its own API token. Enforced in code for every service.
 */
export const SECRET_SCOPES: Record<ServiceNameT, readonly string[]> = {
  // token.record: the narrow token apps use to append to the record (R1); it opens nothing else.
  // token.order-engine and token.stats, read only (0.18.9, ADR-0026): so the owner's signed-in browser can open
  // the tools from the community's Tools menu after a restart; the master reads them only to answer its own pages.
  master: ['token.master', 'token.record', 'data.', 'token.order-engine', 'token.stats'],
  // token.record: the order engine writes the desk's decisions, order states and fills to the record (R1).
  'order-engine': ['token.order-engine', 'token.record', 'broker.'],
  // The stats service holds no market-data or trading keys: its data comes from the platform store.
  stats: ['token.stats'],
  // The community service (ADR-0026): its own token and the AI providers' keys; no trading or market-data keys.
  // mfa.<member id> (0.23.0): each person's authenticator secret for the 2-step sign-in.
  community: ['token.community', 'ai.', 'mfa.'],
  // gateway (0.20.0, ADR-0027): its own token; each cell's service tokens, read only, to route to it; and each
  // cell's Alpaca keys, write only, so a person can add theirs from their own device. It can never read a key.
  gateway: ['token.gateway', 'token.master', 'token.order-engine', 'token.stats', 'broker.', 'data.', 'tls.'],
};

/** Valid item names: `token.<service>`, `broker.<profile id>`, `data.<provider>`, `ai.<provider>` (0.18.0). */
export const SECRET_NAME = /^(token\.(master|order-engine|stats|community|gateway|record)|tls\.[a-z0-9][a-z0-9-]*|broker\.[a-z0-9][a-z0-9-]*|data\.[a-z0-9][a-z0-9-]*|ai\.[a-z0-9][a-z0-9-]*|mfa\.[a-z0-9][a-z0-9-]*)$/;

export function inScope(service: ServiceNameT, name: string): boolean {
  return SECRET_SCOPES[service].some((p) => (p.endsWith('.') ? name.startsWith(p) : name === p));
}

export class SecretScopeError extends Error {
  constructor(readonly service: ServiceNameT, readonly item: string) {
    super(`${service} may not use credential "${item}" (ADR-0010)`);
  }
}

/** Items a service may read but never set or delete (0.18.9): another service's token. */
export const SECRET_READ_ONLY: Partial<Record<ServiceNameT, readonly string[]>> = {
  master: ['token.order-engine', 'token.stats'],
  gateway: ['token.master', 'token.order-engine', 'token.stats'],
};

/** Prefixes a service may set or delete but never read (0.20.0, ADR-0027): the gateway's key drop. */
export const SECRET_WRITE_ONLY: Partial<Record<ServiceNameT, readonly string[]>> = {
  gateway: ['broker.', 'data.'],
};

/** A view of a store limited to one service's scope. Every service gets only this view. */
export function scopedStore(store: SecretStore, service: ServiceNameT): SecretStore {
  const check = (name: string) => {
    if (!inScope(service, name)) throw new SecretScopeError(service, name);
  };
  const write = (name: string) => {
    check(name);
    if (SECRET_READ_ONLY[service]?.includes(name)) throw new SecretScopeError(service, name);
  };
  return {
    namespace: store.namespace,
    backend: store.backend,
    description: store.description,
    get: (n) => {
      check(n);
      if (SECRET_WRITE_ONLY[service]?.some((p) => n.startsWith(p))) throw new SecretScopeError(service, n);
      return store.get(n);
    },
    set: (n, v) => (write(n), store.set(n, v)),
    delete: (n) => (write(n), store.delete(n)),
  };
}

/** The token a client must present to a service. One per service per instance; generated on first start. */
export function ensureServiceToken(store: SecretStore, service: ServiceNameT): string {
  return ensureToken(store, `token.${service}`);
}

/** A random token under `name`, made the first time it is asked for. */
export function ensureToken(store: SecretStore, name: string): string {
  const existing = store.get(name);
  if (existing) return existing;
  const token = randomBytes(32).toString('hex');
  store.set(name, token);
  return token;
}

// ---------------------------------------------------------------- single instance

export class AlreadyRunningError extends Error {
  constructor(readonly service: ServiceNameT, readonly pid: number) {
    super(`${service} is already running in this instance (pid ${pid})`);
  }
}

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** One process per service per instance. A lock left by a dead process is taken over. Returns a release function. */
export function acquireLock(root: string, service: ServiceNameT): () => void {
  const file = join(root, 'run', `${service}.lock`);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(file, 'wx');
      writeSync(fd, String(process.pid));
      closeSync(fd);
      return () => {
        try {
          if (readFileSync(file, 'utf8') === String(process.pid)) rmSync(file);
        } catch {
          /* already gone */
        }
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      let pid = Number(readFileSync(file, 'utf8'));
      if (!(Number.isInteger(pid) && pid > 0)) {
        // The owner may be between creating the file and writing its pid: look again before calling it stale.
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
        pid = Number(readFileSync(file, 'utf8'));
      }
      if (Number.isInteger(pid) && pid > 0 && pidAlive(pid)) throw new AlreadyRunningError(service, pid);
      rmSync(file, { force: true }); // stale lock from a process that died
    }
  }
  throw new Error(`could not acquire lock ${file}`);
}

// ---------------------------------------------------------------- discovery

export function serviceRecordPath(root: string, service: ServiceNameT): string {
  return join(root, 'run', `${service}.json`);
}

export function writeServiceRecord(root: string, record: ServiceRecordT): void {
  const file = serviceRecordPath(root, record.service);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(ServiceRecord.parse(record), null, 2));
  replaceFile(tmp, file);
}

export function readServiceRecord(root: string, service: ServiceNameT): ServiceRecordT | undefined {
  const file = serviceRecordPath(root, service);
  if (!existsSync(file)) return undefined;
  try {
    const parsed = ServiceRecord.safeParse(JSON.parse(readFileSync(file, 'utf8')));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined; // being replaced right now (Windows can refuse the read for a moment)
  }
}

export function clearServiceRecord(root: string, service: ServiceNameT, pid: number): void {
  const rec = readServiceRecord(root, service);
  if (rec && rec.pid === pid) rmSync(serviceRecordPath(root, service), { force: true });
}

export { ServiceName };

// ---------------------------------------------------------------- the home network (0.19.4–0.20.1)

let bonjour: string | null | undefined;
/** The Mac's Bonjour name (System Settings → General → Sharing → Local hostname), e.g. "Johns-Mac". */
export function bonjourName(): string | null {
  if (bonjour !== undefined) return bonjour;
  let n = '';
  if (platform() === 'darwin') {
    try {
      n = execFileSync('scutil', ['--get', 'LocalHostName'], { encoding: 'utf8', timeout: 2000 }).trim();
    } catch {
      n = '';
    }
  }
  if (!n) n = hostname().split('.')[0] ?? '';
  bonjour = /^[a-z0-9-]{1,63}$/i.test(n) ? n : null;
  return bonjour;
}

/**
 * This machine's addresses that family devices can reach, best first. A Mac has addresses no phone can reach: the
 * bridge a virtual machine makes (bridge100, Docker, UTM), VPN tunnels (utun), AirDrop's (awdl, llw) and
 * self-assigned 169.254 ones; those are left out. Wi-Fi or Ethernet (en0, en1…) on a home range comes first.
 */
export function homeIPv4s(): string[] {
  const rank = (iface: string, ip: string) => (/^(en|eth|wl)/.test(iface) ? 0 : 2) + (/^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip) ? 0 : 1);
  const found: { ip: string; r: number }[] = [];
  for (const [iface, list] of Object.entries(networkInterfaces()))
    for (const a of list ?? [])
      if (a.family === 'IPv4' && !a.internal && !/^(bridge|utun|vmnet|vboxnet|docker|br-|veth|llw|awdl|anpi|ap\d|gif|stf|tun|tap)/.test(iface) && !a.address.startsWith('169.254.'))
        found.push({ ip: a.address, r: rank(iface, a.address) });
  return [...new Set(found.sort((x, y) => x.r - y.r).map((f) => f.ip))];
}
