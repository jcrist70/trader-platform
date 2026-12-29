/**
 * `pnpm tls` — the home network's encryption (0.20.1, ADR-0027).
 *
 *   pnpm tls                 the home CA (fingerprint) and the gateway's certificate (names, addresses, expiry)
 *   pnpm tls trust           macOS: trust the home CA on this Mac (asks for your password once)
 *   pnpm tls export [file]   write the home CA certificate to a file (default ~/Downloads), to AirDrop or mail
 *   --mode prod              the PROD instance (default DEV)
 *
 * Other devices install the home CA from the page they see the first time they open the platform's address.
 * The CA's key never leaves the OS credential store; this prints and writes only certificates.
 */
import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { homedir, platform, tmpdir } from 'node:os';
import { join } from 'node:path';
import { instanceRoot, openSecretStore, resolveMode } from '@tp/instance';

const argv = process.argv.slice(2);
const flag = (n: string) => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : undefined);
const positional = argv.filter((a, i) => !a.startsWith('--') && !argv[i - 1]?.startsWith('--mode'));
const [command, arg] = positional;
const mode = resolveMode({ TP_MODE: flag('mode') ?? 'dev' });
const root = instanceRoot(mode, { ...process.env, TP_USER: '' });
const store = openSecretStore(mode, root, process.env);
const read = (name: string) => {
  try {
    return (JSON.parse(store.get(name) ?? 'null') as { cert: string } | null)?.cert;
  } catch {
    return undefined;
  }
};
const ca = read('tls.ca');
if (!ca) {
  console.error(`No home CA yet in ${mode.toUpperCase()}: start the platform once (${mode === 'dev' ? 'pnpm dev' : 'pnpm start'}); the gateway makes it.`);
  process.exit(1);
}
const caX = new X509Certificate(ca);

if (!command) {
  console.log(`Home CA        ${caX.subject.replace(/\n/g, ', ')}`);
  console.log(`  fingerprint  ${caX.fingerprint256}`);
  console.log(`  valid until  ${caX.validTo}`);
  const srv = read('tls.server');
  if (srv) {
    const s = new X509Certificate(srv);
    console.log(`Gateway        ${s.subjectAltName}`);
    console.log(`  valid until  ${s.validTo} (made again by itself when the Mac's addresses change)`);
  }
  console.log('Devices install the home CA from the page they see the first time; on this Mac: pnpm tls trust');
} else if (command === 'export') {
  const file = arg ?? join(homedir(), 'Downloads', 'trader-platform-home.crt');
  writeFileSync(file, caX.raw);
  console.log(`Wrote ${file} (fingerprint ${caX.fingerprint256}).`);
} else if (command === 'trust') {
  if (platform() !== 'darwin') {
    console.error('On this system, export the certificate (pnpm tls export) and add it to the trusted root certificates.');
    process.exit(1);
  }
  const file = join(tmpdir(), 'trader-platform-home.crt');
  writeFileSync(file, caX.raw);
  execFileSync('security', ['add-trusted-cert', '-r', 'trustRoot', '-k', join(homedir(), 'Library', 'Keychains', 'login.keychain-db'), file], { stdio: 'inherit' });
  console.log('This Mac trusts the home CA. Reload the platform page; it moves to https by itself.');
} else {
  console.error('Usage: pnpm tls [trust | export [file]] [--mode prod]');
  process.exit(1);
}
