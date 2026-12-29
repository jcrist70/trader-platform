/**
 * TLS for the home network (0.20.1, ADR-0027): the platform's own certificate authority and the gateway's
 * certificate, made with Node's crypto and a small DER writer (no packages, no openssl).
 *
 * - The home CA is made once per instance. Its key lives only in the OS credential store (`tls.ca`). It is
 *   **name-constrained**: it can only vouch for `.local` names, `localhost` and private addresses (10/8, 172.16/12,
 *   192.168/16, 127/8). So a device that trusts it trusts nothing else because of it, even if the key were taken.
 * - The gateway's certificate names the Mac's Bonjour name (`<name>.local`), `localhost`, 127.0.0.1 and the Mac's
 *   current home-network addresses. It is valid 397 days and is made again when the addresses change or it is
 *   within 30 days of expiry.
 * - ECDSA P-256 with SHA-256 throughout: what every current browser and phone accepts.
 */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, X509Certificate, type KeyObject } from 'node:crypto';
import { isIPv4 } from 'node:net';

// ------------------------------------------------------------ DER

const len = (n: number): Buffer => {
  if (n < 0x80) return Buffer.from([n]);
  const b: number[] = [];
  while (n > 0) {
    b.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | b.length, ...b]);
};
const tlv = (tag: number, content: Buffer): Buffer => Buffer.concat([Buffer.from([tag]), len(content.length), content]);
const seq = (...items: Buffer[]) => tlv(0x30, Buffer.concat(items));
const set = (...items: Buffer[]) => tlv(0x31, Buffer.concat(items));
const int = (b: Buffer | number): Buffer => {
  let v = typeof b === 'number' ? Buffer.from([b]) : b;
  while (v.length > 1 && v[0] === 0 && !(v[1]! & 0x80)) v = v.subarray(1);
  if (v[0]! & 0x80) v = Buffer.concat([Buffer.from([0]), v]);
  return tlv(0x02, v);
};
const oid = (s: string): Buffer => {
  const p = s.split('.').map(Number);
  const out = [40 * p[0]! + p[1]!];
  for (const n of p.slice(2)) {
    const b = [n & 0x7f];
    let x = n >> 7;
    while (x > 0) {
      b.unshift((x & 0x7f) | 0x80);
      x >>= 7;
    }
    out.push(...b);
  }
  return tlv(0x06, Buffer.from(out));
};
const utf8 = (s: string) => tlv(0x0c, Buffer.from(s, 'utf8'));
const bool = (v: boolean) => tlv(0x01, Buffer.from([v ? 0xff : 0]));
const octet = (b: Buffer) => tlv(0x04, b);
const bits = (b: Buffer, unused = 0) => tlv(0x03, Buffer.concat([Buffer.from([unused]), b]));
const explicit = (n: number, b: Buffer) => tlv(0xa0 + n, b);
const time = (d: Date): Buffer => {
  const z = (n: number, w = 2) => String(n).padStart(w, '0');
  const y = d.getUTCFullYear();
  const rest = `${z(d.getUTCMonth() + 1)}${z(d.getUTCDate())}${z(d.getUTCHours())}${z(d.getUTCMinutes())}${z(d.getUTCSeconds())}Z`;
  return y < 2050 ? tlv(0x17, Buffer.from(`${z(y % 100)}${rest}`)) : tlv(0x18, Buffer.from(`${y}${rest}`));
};

const ECDSA_SHA256 = seq(oid('1.2.840.10045.4.3.2'));
const name = (cn: string) => seq(set(seq(oid('2.5.4.3'), utf8(cn))), set(seq(oid('2.5.4.10'), utf8('trader-platform'))));
const ext = (id: string, critical: boolean, value: Buffer) => seq(oid(id), ...(critical ? [bool(true)] : []), octet(value));
const spki = (k: KeyObject): Buffer => (k.type === 'public' ? k : createPublicKey(k)).export({ type: 'spki', format: 'der' });
const keyId = (k: KeyObject) => createHash('sha1').update(spki(k)).digest();
const ipBytes = (ip: string) => Buffer.from(ip.split('.').map(Number));

/** The private ranges and names the home CA may vouch for (name constraints, RFC 5280 §4.2.1.10). */
const PERMITTED = (): Buffer[] => [
    seq(tlv(0x82, Buffer.from('local'))),
    seq(tlv(0x82, Buffer.from('localhost'))),
    ...[
      ['10.0.0.0', '255.0.0.0'],
      ['172.16.0.0', '255.240.0.0'],
      ['192.168.0.0', '255.255.0.0'],
      ['127.0.0.0', '255.0.0.0'],
    ].map(([a, m]) => seq(tlv(0x87, Buffer.concat([ipBytes(a!), ipBytes(m!)])))),
  ];

function certificate(o: { subject: string; issuer: string; subjectKey: KeyObject; issuerKey: KeyObject; days: number; extensions: Buffer[] }): string {
  const now = new Date(Date.now() - 60 * 60_000);
  const tbs = seq(
    explicit(0, int(2)),
    int(Buffer.concat([Buffer.from([0x01]), randomBytes(15)])),
    ECDSA_SHA256,
    name(o.issuer),
    seq(time(now), time(new Date(now.getTime() + o.days * 86400_000))),
    name(o.subject),
    spki(o.subjectKey),
    explicit(3, seq(...o.extensions)),
  );
  const signature = sign('sha256', tbs, { key: o.issuerKey, dsaEncoding: 'der' });
  return pem('CERTIFICATE', seq(tbs, ECDSA_SHA256, bits(signature)));
}

const pem = (label: string, der: Buffer) => `-----BEGIN ${label}-----\n${der.toString('base64').replace(/(.{64})/g, '$1\n').replace(/\n$/, '')}\n-----END ${label}-----\n`;

// ------------------------------------------------------------ the home CA and the server certificate

export interface Pair {
  cert: string;
  key: string;
}

/** A new home CA, valid ten years, name-constrained to .local, localhost and private addresses. */
export function makeCa(label: string): Pair {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const cn = `trader-platform home CA (${label})`;
  const cert = certificate({
    subject: cn,
    issuer: cn,
    subjectKey: publicKey,
    issuerKey: privateKey,
    days: 3650,
    extensions: [
      ext('2.5.29.19', true, seq(bool(true), int(0))),
      // keyCertSign and cRLSign (and digitalSignature): bits 0, 5, 6.
      ext('2.5.29.15', true, bits(Buffer.from([0x86]), 1)),
      // permittedSubtrees [0] IMPLICIT GeneralSubtrees: the subtrees directly inside the [0].
      ext('2.5.29.30', true, seq(tlv(0xa0, Buffer.concat(PERMITTED())))),
      ext('2.5.29.14', false, octet(keyId(publicKey))),
    ],
  });
  return { cert, key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string };
}

/** The gateway's certificate for these names and addresses, signed by the home CA; 397 days. */
export function makeServerCert(ca: Pair, names: string[], ips: string[]): Pair {
  const caKey = createPrivateKey(ca.key);
  const caPub = createPublicKey(caKey);
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const san = seq(...names.map((n) => tlv(0x82, Buffer.from(n))), ...ips.filter((i) => isIPv4(i)).map((i) => tlv(0x87, ipBytes(i))));
  const cert = certificate({
    subject: names[0] ?? 'localhost',
    issuer: new X509Certificate(ca.cert).subject.split('\n').find((l) => l.startsWith('CN='))!.slice(3),
    subjectKey: publicKey,
    issuerKey: caKey,
    days: 397,
    extensions: [
      ext('2.5.29.19', true, seq()),
      ext('2.5.29.15', true, bits(Buffer.from([0x80]), 7)),
      ext('2.5.29.37', false, seq(oid('1.3.6.1.5.5.7.3.1'))),
      ext('2.5.29.17', false, san),
      ext('2.5.29.14', false, octet(keyId(publicKey))),
      ext('2.5.29.35', false, seq(tlv(0x80, keyId(caPub)))),
    ],
  });
  return { cert, key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string };
}

/** Does this certificate still fit: the same names and addresses, and more than 30 days left? */
export function stillGood(cert: string, names: string[], ips: string[]): boolean {
  try {
    const x = new X509Certificate(cert);
    if (Date.parse(x.validTo) - Date.now() < 30 * 86400_000) return false;
    const want = [...names.map((n) => `DNS:${n}`), ...ips.filter((i) => isIPv4(i)).map((i) => `IP Address:${i}`)].sort();
    const have = (x.subjectAltName ?? '').split(', ').filter(Boolean).sort();
    return want.join('|') === have.join('|');
  } catch {
    return false;
  }
}

/** The SHA-256 fingerprint people can compare on their device before trusting the CA. */
export const fingerprint = (cert: string) => new X509Certificate(cert).fingerprint256;
