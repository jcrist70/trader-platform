/**
 * `pnpm profiles` — the broker accounts an instance's order engine may trade (ADR-0002, ADR-0010).
 * Writes `<instance>/config/profiles.json`; the order engine reads it on every status request, so no
 * restart is needed.
 *
 *   pnpm profiles list   [--mode dev|prod]
 *   pnpm profiles add    <id> --account paper|live [--mode dev|prod]
 *   pnpm profiles remove <id> [--mode dev|prod]
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BrokerProfile, type Mode, z } from '@tp/contracts';
import { ensureLayout, instanceRoot, openSecretStore, replaceFile, resolveMode } from '@tp/instance';
import { guardProfiles } from '../services/order-engine/src/profiles.ts';

const argv = process.argv.slice(2);
const flag = (name: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const positional = argv.filter((a, i) => !a.startsWith('--') && !argv[i - 1]?.startsWith('--'));
const [command, id] = positional;
function fail(msg: string, code = 1): never {
  console.error(msg);
  process.exit(code);
}

const mode: Mode = resolveMode({ TP_MODE: flag('mode') ?? 'dev' });
if (mode === 'test' && !process.env.TP_HOME) fail('TEST instances are temporary; set TP_HOME to manage one.');
const root = instanceRoot(mode, process.env);
ensureLayout(root);
const file = join(root, 'config', 'profiles.json');
const read = (): BrokerProfile[] => (existsSync(file) ? z.array(BrokerProfile).parse(JSON.parse(readFileSync(file, 'utf8'))) : []);
const write = (all: BrokerProfile[]) => {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(all, null, 2) + '\n');
  replaceFile(tmp, file);
};

function show(): void {
  const profiles = read();
  console.log(`${mode.toUpperCase()} · ${file}`);
  if (!profiles.length) return console.log('  no profiles yet: pnpm profiles add <id> --account paper');
  let store: ReturnType<typeof openSecretStore> | undefined;
  try {
    store = openSecretStore(mode, root, process.env);
  } catch {
    store = undefined;
  }
  const status = guardProfiles(mode, profiles, (ref) => store?.get(ref) !== undefined);
  for (const s of status) {
    const p = profiles.find((x) => x.id === s.id)!;
    console.log(`  ${s.id.padEnd(14)} ${s.account.padEnd(6)} ${s.accepted ? 'accepted' : 'refused '}  keys ${s.keys.padEnd(8)} ${p.credentialRef}${s.reason ? `  (${s.reason})` : ''}`);
  }
}

switch (command) {
  case 'list':
    show();
    break;
  case 'add': {
    const account = flag('account');
    if (!id || (account !== 'paper' && account !== 'live')) fail('usage: pnpm profiles add <id> --account paper|live [--mode dev|prod]', 2);
    if (id === 'sim') fail('"sim" is the simulator\'s account, built into DEV and TEST; choose another id', 2);
    const parsed = BrokerProfile.safeParse({ id, broker: 'alpaca', account, credentialRef: `broker.${id}` });
    if (!parsed.success) fail(`"${id}" is not a valid profile id (lowercase letters, digits, dashes)`, 2);
    const all = read();
    if (all.some((p) => p.id === id)) fail(`profile "${id}" already exists; remove it first to change it`);
    write([...all, parsed.data]);
    console.log(`added ${id} (${account})`);
    if (account === 'live' && mode !== 'prod') console.log(`note: ${mode.toUpperCase()} always refuses live accounts; the profile is kept but will show as refused`);
    show();
    break;
  }
  case 'remove': {
    if (!id) fail('usage: pnpm profiles remove <id> [--mode dev|prod]', 2);
    const all = read();
    if (!all.some((p) => p.id === id)) fail(`no profile "${id}"`);
    write(all.filter((p) => p.id !== id));
    console.log(`removed ${id} (its keys stay in the credential store: pnpm secrets delete broker.${id})`);
    show();
    break;
  }
  default:
    fail(['usage:', '  pnpm profiles list   [--mode dev|prod]', '  pnpm profiles add    <id> --account paper|live [--mode dev|prod]', '  pnpm profiles remove <id> [--mode dev|prod]'].join('\n'), 2);
}
