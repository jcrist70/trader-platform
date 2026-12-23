import path from 'path';
import dotenv from 'dotenv';
import { app } from 'electron';
import {
  accentColorForProfile,
  envSuffix,
  headerBgColorForProfile,
  ledgerDbFileName,
  parseAccountProfileId,
} from '../shared/accountProfile';
import { parseTerminalVerbosity } from './terminalVerbosity';

let envLoaded = false;

function ensureEnvLoaded(): void {
  if (envLoaded) return;
  dotenv.config({ path: path.join(app.getAppPath(), '.env') });
  envLoaded = true;
}


export interface AppConfig {
  alpacaKey: string;
  alpacaSecret: string;
  baseUrl: string;
  dataRestUrl: string;
  dataFeed: string;
  wsTradeUrl: string;
  wsDataUrl: string;
  defaultSymbol: string;
  defaultQty: number;
  defaultTol: number;
  defaultAllowPartialFill: boolean;
  inflightLock: boolean;
  defaultSmartEntryPricing: boolean;
  defaultEntrySampleMs: number;
  defaultAdvantageEntry: boolean;
  defaultAdvantageTimeoutMs: number;
  dbPath: string;
  isPaper: boolean;
  /** Optional friendly label; falls back to Alpaca account_number in REST. */
  accountName: string | null;
  /** 1 = ALPACA_KEY; 2+ = ALPACA_KEY_N (see TRADER_ACCOUNT_PROFILE). */
  accountProfile: number;
  /** Header / badge accent for this profile. */
  accountAccentColor: string;
  /** Header bar background for this profile. */
  accountHeaderBgColor: string;
  /**
   * Skip SIP quote WebSocket; poll REST instead. Default true for profile 2+
   * so two instances can run without Alpaca "connection limit exceeded".
   */
  quoteRestOnly: boolean;
  /** Dev only: auto-open detached Chromium DevTools when the window loads. */
  openDevTools: boolean;
}

function resolveWsDataUrl(dataFeed: string): string {
  if (process.env.ALPACA_WS_DATA_URL) return process.env.ALPACA_WS_DATA_URL;
  const dataUrl = process.env.ALPACA_DATA_URL;
  if (dataUrl?.startsWith('wss://')) return dataUrl;
  return `wss://stream.data.alpaca.markets/v2/${dataFeed}`;
}

/** T5: derive trade_updates stream from REST base when ALPACA_WS_TRADE_URL is unset. */
function resolveWsTradeUrl(baseUrl: string): string {
  if (process.env.ALPACA_WS_TRADE_URL) return process.env.ALPACA_WS_TRADE_URL;
  if (baseUrl.includes('paper')) return 'wss://paper-api.alpaca.markets/stream';
  return 'wss://api.alpaca.markets/stream';
}

function parseEnvNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw == null || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`Invalid ${name} in .env: ${raw}`);
  }
  return value;
}

/** Non-negative number (0 allowed) — e.g. sample window ms. */
function parseEnvNonNegInt(name: string, fallback: number, max: number): number {
  const raw = process.env[name];
  if (raw == null || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0 || value > max || !Number.isInteger(value)) {
    throw new Error(`Invalid ${name} in .env: ${raw}. Use integer 0..${max}.`);
  }
  return value;
}

function parseDefaultFill(name: string, fallback: boolean): boolean {
  const raw = process.env[name]?.trim().toUpperCase();
  if (!raw) return fallback;
  if (raw === 'FULL') return false;
  if (raw === 'PARTIAL' || raw === 'ALLOW') return true;
  throw new Error(`Invalid ${name} in .env: ${raw}. Use FULL or PARTIAL.`);
}

function parseEnvBool(name: string, fallback: boolean): boolean {
  const raw = process.env[name]?.trim().toUpperCase();
  if (!raw) return fallback;
  if (raw === 'TRUE' || raw === '1' || raw === 'YES') return true;
  if (raw === 'FALSE' || raw === '0' || raw === 'NO') return false;
  throw new Error(`Invalid ${name} in .env: ${raw}. Use true or false.`);
}

function requireEnvForProfile(name: string, profileId: number): string {
  const suffix = envSuffix(profileId);
  const keyName = suffix ? `${name}${suffix}` : name;
  const value = process.env[keyName];
  if (!value) {
    throw new Error(
      `Missing required env var: ${keyName} (TRADER_ACCOUNT_PROFILE=${profileId}). See .env.example.`,
    );
  }
  return value;
}

function accountNameForProfile(profileId: number): string | null {
  const suffix = envSuffix(profileId);
  const keyName = suffix ? `ALPACA_ACCOUNT_NAME${suffix}` : 'ALPACA_ACCOUNT_NAME';
  return process.env[keyName]?.trim() || null;
}

function accentOverrideForProfile(profileId: number): string | null {
  const suffix = envSuffix(profileId);
  const keyName = suffix ? `ALPACA_ACCOUNT_COLOR${suffix}` : 'ALPACA_ACCOUNT_COLOR';
  return process.env[keyName]?.trim() || null;
}

function headerBgOverrideForProfile(profileId: number): string | null {
  const suffix = envSuffix(profileId);
  const keyName = suffix ? `ALPACA_ACCOUNT_BG${suffix}` : 'ALPACA_ACCOUNT_BG';
  return process.env[keyName]?.trim() || null;
}

function hasCredentialsForProfile(profileId: number): boolean {
  const suffix = envSuffix(profileId);
  const keyName = suffix ? `ALPACA_KEY${suffix}` : 'ALPACA_KEY';
  const secretName = suffix ? `ALPACA_SECRET${suffix}` : 'ALPACA_SECRET';
  return Boolean(process.env[keyName]?.trim() && process.env[secretName]?.trim());
}

/** Build config for a profile; null when API keys for that profile are absent. */
export function tryLoadConfigForProfile(
  profileId: number,
  opts?: { quoteRestOnly?: boolean },
): AppConfig | null {
  ensureEnvLoaded();
  if (!hasCredentialsForProfile(profileId)) return null;
  const baseUrl = process.env.ALPACA_BASE_URL ?? 'https://paper-api.alpaca.markets';
  const dataFeed = process.env.ALPACA_DATA_FEED ?? 'sip';
  const dataRestUrl =
    process.env.ALPACA_DATA_REST_URL ??
    (process.env.ALPACA_DATA_URL?.startsWith('https://')
      ? process.env.ALPACA_DATA_URL
      : 'https://data.alpaca.markets');
  const accountName = accountNameForProfile(profileId);
  const quoteRestOnly =
    opts?.quoteRestOnly ??
    (process.env.TRADER_QUOTE_REST_ONLY != null
      ? parseEnvBool('TRADER_QUOTE_REST_ONLY', false)
      : profileId > 1);

  return {
    alpacaKey: requireEnvForProfile('ALPACA_KEY', profileId),
    alpacaSecret: requireEnvForProfile('ALPACA_SECRET', profileId),
    baseUrl,
    dataRestUrl,
    dataFeed,
    wsTradeUrl: resolveWsTradeUrl(baseUrl),
    wsDataUrl: resolveWsDataUrl(dataFeed),
    defaultSymbol: process.env.DEFAULT_SYMBOL ?? 'RGTI',
    defaultQty: parseEnvNumber('DEFAULT_QTY', 1000),
    defaultTol: parseEnvNumber('DEFAULT_TOL', 0.005),
    defaultAllowPartialFill: parseDefaultFill('DEFAULT_FILL', true),
    inflightLock: parseEnvBool('INFLIGHT_LOCK', false),
    defaultSmartEntryPricing: parseEnvBool('SMART_ENTRY_PRICING', false),
    defaultEntrySampleMs: parseEnvNonNegInt('ENTRY_SAMPLE_MS', 250, 5_000),
    defaultAdvantageEntry: parseEnvBool('ADVANTAGE_ENTRY', false),
    defaultAdvantageTimeoutMs: parseEnvNonNegInt('ADVANTAGE_TIMEOUT_MS', 250, 5_000),
    dbPath: path.join(app.getPath('userData'), ledgerDbFileName(profileId)),
    isPaper: baseUrl.includes('paper'),
    accountName,
    accountProfile: profileId,
    accountAccentColor: accentColorForProfile(
      profileId,
      accentOverrideForProfile(profileId),
    ),
    accountHeaderBgColor: headerBgColorForProfile(
      profileId,
      headerBgOverrideForProfile(profileId),
    ),
    quoteRestOnly,
    openDevTools: parseEnvBool('OPEN_DEV_TOOLS', true),
  };
}

export function loadConfig(): AppConfig {
  ensureEnvLoaded();
  parseTerminalVerbosity(process.env.TERMINAL_VERBOSITY);
  const accountProfile = parseAccountProfileId(process.env.TRADER_ACCOUNT_PROFILE);
  const cfg = tryLoadConfigForProfile(accountProfile);
  if (!cfg) {
    throw new Error(
      `Missing credentials for TRADER_ACCOUNT_PROFILE=${accountProfile}. See .env.example.`,
    );
  }
  console.log('[config] account profile', {
    accountProfile,
    accountName: cfg.accountName ?? '(Alpaca account_number)',
    dbFile: ledgerDbFileName(accountProfile),
    isPaper: cfg.isPaper,
    quoteRestOnly: cfg.quoteRestOnly,
  });
  return cfg;
}
