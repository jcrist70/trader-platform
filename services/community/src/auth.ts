/**
 * Sign-in for the community (0.18.0, ADR-0026). Members sign in with their name and a passcode of their own;
 * the passcode is kept only as a salted scrypt hash. A signed-in browser holds a random session token in an
 * HttpOnly, SameSite=Strict cookie; the service keeps only the token's SHA-256. Invitations and the owner's
 * setup code are single-use and expire. Repeated wrong passcodes lock that name for a minute.
 */
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

export const COOKIE = 'tpc';
export const SESSION_DAYS = 30;

export function hashPasscode(passcode: string, salt = randomBytes(16).toString('base64url')): { salt: string; hash: string } {
  return { salt, hash: scryptSync(passcode, salt, 32).toString('base64url') };
}

export function checkPasscode(passcode: string, salt: string, hash: string): boolean {
  const got = scryptSync(passcode, salt, 32);
  const want = Buffer.from(hash, 'base64url');
  return got.length === want.length && timingSafeEqual(got, want);
}

export const sha256 = (s: string) => createHash('sha256').update(s).digest('base64url');
export const newToken = () => randomBytes(32).toString('base64url');

/** Easy to read aloud and type on a phone: 8 letters and digits, no look-alikes (0/O, 1/l/I). */
export function newCode(): string {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(8);
  return [...bytes].map((b) => alphabet[b % alphabet.length]).join('');
}

export function cookieOf(req: IncomingMessage): string | undefined {
  const raw = req.headers.cookie ?? '';
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === COOKIE) return decodeURIComponent(v.join('='));
  }
  return undefined;
}

export const sessionCookie = (token: string) => `${COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_DAYS * 86400}`;
export const clearCookie = () => `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`;

export const NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,23}$/;

export function validName(name: unknown): string {
  const n = typeof name === 'string' ? name.trim() : '';
  if (!NAME.test(n)) throw Object.assign(new Error('A name is 1 to 24 letters, digits, spaces, dots, dashes or underscores, starting with a letter or digit.'), { status: 400 });
  return n;
}

export function validPasscode(p: unknown): string {
  if (typeof p !== 'string' || p.length < 6 || p.length > 128) throw Object.assign(new Error('A passcode is at least 6 characters.'), { status: 400 });
  return p;
}

/** Wrong passcodes: five in a row lock that name for a minute. */
export class Throttle {
  private fails = new Map<string, { n: number; until: number }>();
  check(key: string, now = Date.now()): number {
    const f = this.fails.get(key);
    return f && f.until > now ? Math.ceil((f.until - now) / 1000) : 0;
  }
  fail(key: string, now = Date.now()): void {
    const f = this.fails.get(key) ?? { n: 0, until: 0 };
    f.n++;
    if (f.n >= 5) {
      f.until = now + 60_000;
      f.n = 0;
    }
    this.fails.set(key, f);
  }
  ok(key: string): void {
    this.fails.delete(key);
  }
}
