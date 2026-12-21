/**
 * @tp/instance — where an instance lives and what it may use.
 *
 * PROD, DEV, and TEST are isolated instances of the same code (ADR-0002, P3): each has its own
 * root folder, port block, credential namespace, run records, and lock files.
 */
import { randomBytes } from 'node:crypto';
import { chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { homedir, platform, tmpdir } from 'node:os';
import { join, posix, win32 } from 'node:path';
import { Mode, ServiceName, ServiceRecord, type Mode as ModeT, type ServiceName as ServiceNameT, type ServiceRecord as ServiceRecordT } from '@tp/contracts';

export const PLATFORM_ID = 'trader-platform';

// ---------------------------------------------------------------- mode

export function resolveMode(env: NodeJS.ProcessEnv = process.env): ModeT {
  const raw = (env.TP_MODE ?? 'dev').toLowerCase();
  const parsed = Mode.safeParse(raw);
  if (!parsed.success) throw new Error(`TP_MODE must be prod, dev, or test (got "${env.TP_MODE}")`);
  return parsed.data;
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
  if (env.TP_HOME) return join(env.TP_HOME, mode);
  if (mode === 'test') return mkdtempSync(join(tmpdir(), `${PLATFORM_ID}-test-`));
  return join(platformDataDir(platform(), env), mode);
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
  prod: { master: 47410, 'order-engine': 47420 },
  dev: { master: 47510, 'order-engine': 47520 },
  test: { master: 0, 'order-engine': 0 },
};

/** TP_PORT_MASTER / TP_PORT_ORDER_ENGINE override the block (0 = ephemeral). */
export function resolvePort(mode: ModeT, service: ServiceNameT, env: NodeJS.ProcessEnv = process.env): number {
  const key = `TP_PORT_${service.toUpperCase().replace('-', '_')}`;
  const raw = env[key];
  if (raw !== undefined && raw !== '') {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0 || n > 65535) throw new Error(`${key} must be a port number`);
    return n;
  }
  return PORT_BLOCKS[mode][service];
}

// ---------------------------------------------------------------- credentials

export function keychainNamespace(mode: ModeT): string {
  return `${PLATFORM_ID}.${mode}`;
}

/** Where secrets live. The macOS Keychain implementation lands in a later rev behind this interface (ADR-0004). */
export interface SecretStore {
  readonly namespace: string;
  readonly kind: 'file' | 'keychain';
  get(name: string): string | undefined;
  set(name: string, value: string): void;
}

/** File-backed store: `<root>/secrets/store.json`, mode 0600. Used by every mode until the Keychain store lands. */
export class FileSecretStore implements SecretStore {
  readonly kind = 'file' as const;
  private readonly file: string;
  constructor(root: string, readonly namespace: string) {
    this.file = join(root, 'secrets', 'store.json');
  }
  private read(): Record<string, string> {
    if (!existsSync(this.file)) return {};
    return JSON.parse(readFileSync(this.file, 'utf8')) as Record<string, string>;
  }
  get(name: string): string | undefined {
    return this.read()[`${this.namespace}/${name}`];
  }
  set(name: string, value: string): void {
    const all = this.read();
    all[`${this.namespace}/${name}`] = value;
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(all, null, 2), { mode: 0o600 });
    replaceFile(tmp, this.file);
    restrict(this.file, 0o600);
  }
}

/** The token a client must present to a service. One per service per instance; generated on first start. */
export function ensureServiceToken(store: SecretStore, service: ServiceNameT): string {
  const name = `token.${service}`;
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

function pidAlive(pid: number): boolean {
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
