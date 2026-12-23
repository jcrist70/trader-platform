/**
 * Terminal output for the Electron **main** process ([1] in `npm run dev`).
 *
 * TERMINAL_VERBOSITY=ERRORS_ONLY — suppress console.log/info/debug/warn (REST
 * poll traces, ws:data stale/reconnect, quote flow). console.error remains for
 * broker rejections, parse failures, and other hard failures.
 *
 * TERMINAL_VERBOSITY=DEBUG (or unset) — current behavior; all console methods.
 *
 * Vite dev-server lines ([0] HMR) are not gated here.
 */
import dotenv from 'dotenv';
import { app } from 'electron';
import path from 'path';

export type TerminalVerbosity = 'DEBUG' | 'ERRORS_ONLY';

let installed = false;
let activeMode: TerminalVerbosity = 'DEBUG';

/** Native methods captured before ERRORS_ONLY may patch `console.*`. */
const nativeLog = console.log.bind(console);
const nativeWarn = console.warn.bind(console);
const nativeError = console.error.bind(console);

/** Feed health, quote flow, REST traces — silent when TERMINAL_VERBOSITY=ERRORS_ONLY. */
export function mainTrace(...args: unknown[]): void {
  if (activeMode !== 'DEBUG') return;
  nativeLog(...args);
}

export function mainWarn(...args: unknown[]): void {
  if (activeMode !== 'DEBUG') return;
  nativeWarn(...args);
}

/** Real failures — always printed. */
export function mainError(...args: unknown[]): void {
  nativeError(...args);
}

export function getTerminalVerbosity(): TerminalVerbosity {
  return activeMode;
}

export function parseTerminalVerbosity(raw: string | undefined): TerminalVerbosity {
  const v = raw?.trim().toUpperCase();
  if (v == null || v === '') return 'DEBUG';
  if (v === 'DEBUG') return 'DEBUG';
  if (v === 'ERRORS_ONLY' || v === 'ERRORS') return 'ERRORS_ONLY';
  throw new Error(
    `Invalid TERMINAL_VERBOSITY in .env: ${raw}. Use DEBUG or ERRORS_ONLY.`,
  );
}

export function installTerminalVerbosityFromEnv(): void {
  if (installed) return;
  installed = true;

  const envPaths = [
    path.join(process.cwd(), '.env'),
    path.join(__dirname, '..', '..', '.env'),
  ];
  try {
    envPaths.unshift(path.join(app.getAppPath(), '.env'));
  } catch {
    /* vitest / non-electron */
  }
  for (const envPath of envPaths) {
    dotenv.config({ path: envPath });
  }
  activeMode = parseTerminalVerbosity(process.env.TERMINAL_VERBOSITY);

  if (activeMode !== 'ERRORS_ONLY') return;

  const suppress = (): void => {};
  const origError = console.error.bind(console);
  console.log = suppress as typeof console.log;
  console.info = suppress as typeof console.info;
  console.debug = suppress as typeof console.debug;
  console.warn = suppress as typeof console.warn;
  /** Operational feed health — not terminal errors under ERRORS_ONLY. */
  const operationalErrorPrefixes = [
    '[ws:data] quote stream STALE',
    '[ws:data] forcing reconnect',
  ];
  console.error = (...args: unknown[]): void => {
    const first = args[0];
    if (
      typeof first === 'string' &&
      operationalErrorPrefixes.some((p) => first.startsWith(p))
    ) {
      return;
    }
    origError(...args);
  };
}
