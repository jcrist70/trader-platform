/**
 * 2-step sign-in (0.23.0): authenticator-app codes (TOTP, RFC 6238: HMAC-SHA1, 6 digits, 30-second steps),
 * one-time recovery codes, and a QR code for the setup link, drawn here as SVG (no outside library).
 *
 * The TOTP secret is a credential: it lives in the credential store (`mfa.<member id>`), never in the
 * community's state. Recovery codes are kept only as hashes.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

// ---------------------------------------------------------------- TOTP

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function fromBase32(s: string): Buffer {
  const clean = s.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    value = (value << 5) | B32.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** A new secret: 20 random bytes, as base32 (what authenticator apps expect). */
export const newSecret = () => base32(randomBytes(20));

/** The code for one 30-second step. `digits` is 6 for the apps; the RFC's test vectors use 8. */
export function hotp(secret: Buffer, counter: number, digits = 6): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac('sha1', secret).update(msg).digest();
  const off = h[h.length - 1]! & 15;
  const n = ((h[off]! & 0x7f) << 24) | (h[off + 1]! << 16) | (h[off + 2]! << 8) | h[off + 3]!;
  return String(n % 10 ** digits).padStart(digits, '0');
}

export const step = (ms = Date.now()) => Math.floor(ms / 30_000);

/**
 * Check a code against the step before, now, and after (a phone's clock may be a little off). Returns the step
 * it matched, so the caller can refuse the same code twice (`after`: the last step used).
 */
export function checkTotp(secretB32: string, code: unknown, after = -1, ms = Date.now()): number | undefined {
  if (typeof code !== 'string') return undefined;
  const c = code.replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return undefined;
  const key = fromBase32(secretB32);
  const now = step(ms);
  for (const s of [now - 1, now, now + 1]) {
    if (s <= after) continue;
    const want = Buffer.from(hotp(key, s));
    if (timingSafeEqual(want, Buffer.from(c))) return s;
  }
  return undefined;
}

/** The setup link authenticator apps read (from the QR code, or tapped on the phone itself). */
export function otpauthUri(issuer: string, account: string, secretB32: string): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  return `otpauth://totp/${label}?secret=${secretB32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

// ---------------------------------------------------------------- recovery codes

/** Ten one-time codes like `k4p9-2mqx`, shown once; only their hashes are kept. */
export function newRecoveryCodes(n = 10): string[] {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  return Array.from({ length: n }, () => {
    const b = randomBytes(8);
    const s = [...b].map((x) => alphabet[x % alphabet.length]).join('');
    return `${s.slice(0, 4)}-${s.slice(4)}`;
  });
}

export const hashRecovery = (code: string) => createHash('sha256').update(code.trim().toLowerCase().replace(/[^a-z0-9]/g, '')).digest('hex');

// ---------------------------------------------------------------- the market's day

/**
 * The latest US market open (09:30 New York time, Monday to Friday) at or before `ms`. A 2-step check older
 * than this is asked again at the next page load: each trading day starts with a fresh one.
 */
export function lastMarketOpen(ms = Date.now()): number {
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  for (let back = 0; back < 8; back++) {
    const probe = ms - back * 86400_000;
    const p = Object.fromEntries(fmt.formatToParts(new Date(probe)).map((x) => [x.type, x.value]));
    if (p.weekday === 'Sat' || p.weekday === 'Sun') continue;
    // 09:30 in New York on that date, found by its offset from UTC that day.
    const guess = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), 9, 30);
    const shown = Object.fromEntries(fmt.formatToParts(new Date(guess)).map((x) => [x.type, x.value]));
    const offsetMin = (Number(shown.hour) * 60 + Number(shown.minute)) - (9 * 60 + 30);
    const open = guess - offsetMin * 60_000;
    if (open <= ms) return open;
  }
  return 0;
}

// ---------------------------------------------------------------- QR code (byte mode, level M, versions 1–10)

/** [total codewords, error-correction codewords per block, [blocks, data codewords per block][]] at level M. */
const M_TABLE: [number, number, [number, number][]][] = [
  [26, 10, [[1, 16]]],
  [44, 16, [[1, 28]]],
  [70, 26, [[1, 44]]],
  [100, 18, [[2, 32]]],
  [134, 24, [[2, 43]]],
  [172, 16, [[4, 27]]],
  [196, 18, [[4, 31]]],
  [242, 22, [[2, 38], [2, 39]]],
  [292, 22, [[3, 36], [2, 37]]],
  [346, 26, [[4, 43], [1, 44]]],
];
const ALIGN: number[][] = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];

const EXP = new Array<number>(512);
const LOG = new Array<number>(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]!;
}
const gmul = (a: number, b: number) => (a === 0 || b === 0 ? 0 : EXP[LOG[a]! + LOG[b]!]!);

function rsRemainder(data: number[], ecLen: number): number[] {
  let gen = [1];
  for (let i = 0; i < ecLen; i++) {
    const next = new Array<number>(gen.length + 1).fill(0);
    for (let j = 0; j < gen.length; j++) {
      next[j] = next[j]! ^ gen[j]!;
      next[j + 1] = next[j + 1]! ^ gmul(gen[j]!, EXP[i]!);
    }
    gen = next;
  }
  const rem = new Array<number>(ecLen).fill(0);
  for (const d of data) {
    const factor = d ^ rem.shift()!;
    rem.push(0);
    for (let j = 0; j < ecLen; j++) rem[j] = rem[j]! ^ gmul(gen[j + 1]!, factor);
  }
  return rem;
}

function bchBits(value: number, poly: number, polyDeg: number): number {
  let v = value << polyDeg;
  const top = (p: number) => 31 - Math.clz32(p);
  while (v !== 0 && top(v) >= polyDeg) v ^= poly << (top(v) - polyDeg);
  return (value << polyDeg) | v;
}

/** The QR matrix for `text` (true = dark), the smallest version 1–10 at level M that holds it. */
export function qrMatrix(text: string): boolean[][] {
  const bytes = Buffer.from(text, 'utf8');
  let version = 0;
  for (let v = 1; v <= 10; v++) {
    const dataCw = M_TABLE[v - 1]![2].reduce((s, [b, d]) => s + b * d, 0);
    if (4 + (v < 10 ? 8 : 16) + 8 * bytes.length <= dataCw * 8) {
      version = v;
      break;
    }
  }
  if (!version) throw new Error('too long for a QR code here');
  const [, ecLen, groups] = M_TABLE[version - 1]!;
  const dataCw = groups.reduce((s, [b, d]) => s + b * d, 0);

  // Data bits: byte mode, count, the bytes, terminator, padding.
  const bits: number[] = [];
  const put = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  put(0b0100, 4);
  put(bytes.length, version < 10 ? 8 : 16);
  for (const b of bytes) put(b, 8);
  put(0, Math.min(4, dataCw * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  for (let pad = 0; bits.length < dataCw * 8; pad ^= 1) put(pad ? 0x11 : 0xec, 8);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));

  // Blocks, error correction, interleaving.
  const blocks: number[][] = [];
  let at = 0;
  for (const [count, len] of groups) for (let i = 0; i < count; i++) blocks.push(data.slice(at, (at += len)));
  const ecs = blocks.map((b) => rsRemainder(b, ecLen));
  const out: number[] = [];
  const maxData = Math.max(...blocks.map((b) => b.length));
  for (let i = 0; i < maxData; i++) for (const b of blocks) if (i < b.length) out.push(b[i]!);
  for (let i = 0; i < ecLen; i++) for (const e of ecs) out.push(e[i]!);

  // The matrix: function patterns first (reserved), then the data in the zigzag.
  const size = version * 4 + 17;
  const dark: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const fixed: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const set = (r: number, c: number, d: boolean) => {
    dark[r]![c] = d;
    fixed[r]![c] = true;
  };
  const finder = (r0: number, c0: number) => {
    for (let r = -1; r <= 7; r++)
      for (let c = -1; c <= 7; c++) {
        const rr = r0 + r;
        const cc = c0 + c;
        if (rr < 0 || cc < 0 || rr >= size || cc >= size) continue;
        const ring = Math.max(Math.abs(r - 3), Math.abs(c - 3));
        set(rr, cc, ring !== 2 && ring !== 4);
      }
  };
  finder(0, 0);
  finder(0, size - 7);
  finder(size - 7, 0);
  for (let i = 8; i < size - 8; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  const al = ALIGN[version - 1]!;
  for (const [i, r] of al.entries())
    for (const [j, c] of al.entries()) {
      const last = al.length - 1;
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) continue; // the finders' corners
      for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) set(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
    }
  // Format areas (reserved now, written per mask) and the dark module.
  for (let i = 0; i < 9; i++) {
    if (!fixed[8]![i]) set(8, i, false);
    if (!fixed[i]![8]) set(i, 8, false);
  }
  for (let i = 0; i < 8; i++) {
    set(8, size - 1 - i, false);
    set(size - 1 - i, 8, false);
  }
  set(size - 8, 8, true);
  // Version information (7 and up).
  if (version >= 7) {
    const vb = bchBits(version, 0x1f25, 12);
    for (let i = 0; i < 18; i++) {
      const bit = ((vb >>> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = (i % 3) + size - 11;
      set(a, b, bit);
      set(b, a, bit);
    }
  }

  // Place the data bits.
  const stream: number[] = [];
  for (const cw of out) for (let i = 7; i >= 0; i--) stream.push((cw >>> i) & 1);
  let k = 0;
  let upward = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (let n = 0; n < size; n++) {
      const row = upward ? size - 1 - n : n;
      for (const c of [col, col - 1]) {
        if (fixed[row]![c]) continue;
        dark[row]![c] = (stream[k++] ?? 0) === 1;
      }
    }
    upward = !upward;
  }

  // Try the eight masks; keep the one with the lowest penalty.
  const MASKS: ((r: number, c: number) => boolean)[] = [
    (r, c) => (r + c) % 2 === 0,
    (r) => r % 2 === 0,
    (_r, c) => c % 3 === 0,
    (r, c) => (r + c) % 3 === 0,
    (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
    (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
    (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
    (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
  ];
  let best: boolean[][] | undefined;
  let bestScore = Infinity;
  for (let m = 0; m < 8; m++) {
    const g = dark.map((row, r) => row.map((d, c) => (fixed[r]![c] ? d : d !== MASKS[m]!(r, c))));
    const fb = bchBits((0b00 << 3) | m, 0x537, 10) ^ 0x5412; // level M is 00
    const bit = (i: number) => ((fb >>> i) & 1) === 1;
    // Around the top-left finder.
    for (let i = 0; i <= 5; i++) g[i]![8] = bit(i);
    g[7]![8] = bit(6);
    g[8]![8] = bit(7);
    g[8]![7] = bit(8);
    for (let i = 9; i < 15; i++) g[8]![14 - i] = bit(i);
    // Under the top-right finder and beside the bottom-left one.
    for (let i = 0; i < 8; i++) g[8]![size - 1 - i] = bit(i);
    for (let i = 8; i < 15; i++) g[size - 15 + i]![8] = bit(i);
    const score = penalty(g);
    if (score < bestScore) {
      bestScore = score;
      best = g;
    }
  }
  return best!;
}

function penalty(g: boolean[][]): number {
  const n = g.length;
  let p = 0;
  for (let pass = 0; pass < 2; pass++)
    for (let a = 0; a < n; a++) {
      let run = 1;
      for (let b = 1; b < n; b++) {
        const cur = pass ? g[b]![a] : g[a]![b];
        const prev = pass ? g[b - 1]![a] : g[a]![b - 1];
        if (cur === prev) run++;
        else {
          if (run >= 5) p += run - 2;
          run = 1;
        }
      }
      if (run >= 5) p += run - 2;
    }
  for (let r = 0; r < n - 1; r++) for (let c = 0; c < n - 1; c++) if (g[r]![c] === g[r]![c + 1] && g[r]![c] === g[r + 1]![c] && g[r]![c] === g[r + 1]![c + 1]) p += 3;
  let darkCount = 0;
  for (const row of g) for (const d of row) if (d) darkCount++;
  p += Math.floor(Math.abs((darkCount * 100) / (n * n) - 50) / 5) * 10;
  return p;
}

/** The QR code as an SVG (dark squares on white, with the quiet zone). */
export function qrSvg(text: string, scale = 5): string {
  const g = qrMatrix(text);
  const n = g.length + 8;
  let path = '';
  g.forEach((row, r) => row.forEach((d, c) => d && (path += `M${c + 4} ${r + 4}h1v1h-1z`)));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" width="${n * scale}" height="${n * scale}" shape-rendering="crispEdges"><rect width="${n}" height="${n}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
}
