#!/usr/bin/env node
/**
 * `pnpm ship` — put the committed code on CORE1 (ADR-0028). PROD ships from GitHub Actions on merge to main;
 * DEV from your own terminal (Cursor's), with your AWS profile:
 *
 *   pnpm ship                 the dev workspace's CORE1
 *   pnpm ship --env prod      PROD (normally GitHub Actions does this)
 *
 * 1. the committed tree (git archive HEAD; uncommitted changes are not shipped, and it says so)
 * 2. to s3://trader-platform-<account>-<env>/releases/<commit>.tgz, and as current.tgz
 * 3. CORE1 started if it is asleep, then SSM Run Command: update.sh <commit> (install, switch, check it
 *    answers, else back to the previous release)
 * Uses the AWS CLI; no keys or tokens are printed.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
// CORE1's Node: one version, kept in Terraform's variables (node_version), brought up to it on each ship.
const NODE = /variable "node_version" \{[^}]*default\s*=\s*"([0-9.]+)"/.exec(readFileSync(join(ROOT, 'infra', 'aws', 'variables.tf'), 'utf8'))?.[1];
if (!NODE) throw new Error('infra/aws/variables.tf: no node_version default');

const argv = process.argv.slice(2);
const env = argv.includes('--env') ? argv[argv.indexOf('--env') + 1] : 'dev';
if (!['dev', 'prod'].includes(env)) throw new Error('--env dev|prod');
// The address people open (WEB1's nginx, outputs.tf), and practice on (the hosted platform runs as PROD alone).
const PUBLIC_URL = env === 'prod' ? 'https://trader.coindrivendev.com' : 'https://trader-dev.coindrivendev.com';
const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], ...opts }).trim();
const aws = (...args) => sh('aws', [...args, '--output', 'json']);

const commit = sh('git', ['rev-parse', '--short=12', 'HEAD']);
if (sh('git', ['status', '--porcelain'])) console.log('Note: uncommitted changes are not shipped; only the last commit is.');
const account = JSON.parse(aws('sts', 'get-caller-identity')).Account;
const bucket = `trader-platform-${account}-${env}`;

const dir = mkdtempSync(join(tmpdir(), 'tp-ship-'));
const tgz = join(dir, `${commit}.tgz`);
try {
  sh('git', ['archive', '--format=tar.gz', '-o', tgz, 'HEAD']);
  aws('s3', 'cp', tgz, `s3://${bucket}/releases/${commit}.tgz`, '--only-show-errors');
  aws('s3', 'cp', tgz, `s3://${bucket}/releases/current.tgz`, '--only-show-errors');
  // CORE1's install scripts go from this copy (the GitHub job's checkout is the commit itself).
  for (const f of ['update.sh', 'data.sh']) aws('s3', 'cp', join(ROOT, 'infra', 'aws', 'files', f), `s3://${bucket}/releases/bin/${f}`, '--only-show-errors');
  console.log(`Release ${commit} is in s3://${bucket}/releases/.`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

const found = JSON.parse(aws('ec2', 'describe-instances', '--filters', `Name=tag:Name,Values=CORE1-trader-${env}`, 'Name=instance-state-name,Values=pending,running,stopping,stopped'));
const inst = found.Reservations.flatMap((r) => r.Instances)[0];
if (!inst) throw new Error(`No CORE1-trader-${env}: run terraform apply in infra/aws (workspace ${env}) first.`);
if (inst.State.Name !== 'running') {
  console.log(`CORE1 is ${inst.State.Name}; starting it.`);
  if (inst.State.Name === 'stopped') aws('ec2', 'start-instances', '--instance-ids', inst.InstanceId);
  sh('aws', ['ec2', 'wait', 'instance-running', '--instance-ids', inst.InstanceId]);
}

// SSM runs its commands with /bin/sh (dash on Ubuntu), so the script goes to bash whole, base64-encoded (no quoting).
// CORE1's install scripts come from this copy each time, so a fix to them ships like any other code.
function refresh(rel) {
  return [
    'set -euo pipefail',
    'trap \'echo "ship: failed at: $BASH_COMMAND" >&2\' ERR',
    // Settings added since CORE1 was built (0.21.1): set once, kept.
    `grep -q '^TP_PRACTICE=' /etc/trader-platform.env || echo 'TP_PRACTICE=1' >> /etc/trader-platform.env`,
    `grep -q '^TP_PUBLIC_URL=' /etc/trader-platform.env || echo 'TP_PUBLIC_URL=${PUBLIC_URL}' >> /etc/trader-platform.env`,
    // 2-step sign-in for everyone on the hosted platform (0.23.0).
    `grep -q '^TP_MFA=' /etc/trader-platform.env || echo 'TP_MFA=required' >> /etc/trader-platform.env`,
    '. /etc/trader-platform.env',
    'for f in update.sh data.sh; do aws s3 cp "$TP_S3/releases/bin/$f" "/opt/trader-platform/bin/$f" --only-show-errors; chmod 755 "/opt/trader-platform/bin/$f"; done',
    `if [ "$(node -v)" != "v${NODE}" ]; then curl -fsSL "https://nodejs.org/dist/v${NODE}/node-v${NODE}-linux-arm64.tar.xz" | tar -xJ -C /opt; for b in node npm npx corepack; do ln -sf /opt/node-v${NODE}-linux-arm64/bin/$b /usr/local/bin/$b; done; corepack enable --install-directory /usr/local/bin; fi`,
    'echo "node $(node -v)"',
    // Corepack before 0.31 (Node 22.12) cannot check npm's current signing keys, so it cannot fetch pnpm.
    'if ! corepack --version | grep -Eq "^0\\.(3[1-9]|[4-9][0-9])\\.|^[1-9]"; then npm install -g corepack@latest 2>&1 | tail -n 5; corepack enable --install-directory /usr/local/bin; fi',
    'echo "corepack $(corepack --version)"',
    `/opt/trader-platform/bin/update.sh ${rel}`,
  ];
}

// The SSM agent takes a moment after boot; try for up to 3 minutes.
let cmdId;
for (let i = 0; i < 36 && !cmdId; i++) {
  try {
    cmdId = JSON.parse(aws('ssm', 'send-command', '--instance-ids', inst.InstanceId, '--document-name', 'AWS-RunShellScript', '--comment', `ship ${commit}`, '--parameters', JSON.stringify({ commands: [`echo ${Buffer.from(refresh(commit).join('\n') + '\n').toString('base64')} | base64 -d | bash`], executionTimeout: ['900'] }))).Command.CommandId;
  } catch {
    await new Promise((r) => setTimeout(r, 5000));
  }
}
if (!cmdId) throw new Error('CORE1 does not take commands yet (its SSM agent is not online). Try again in a minute.');
console.log(`Installing ${commit} on ${inst.InstanceId}…`);
for (;;) {
  await new Promise((r) => setTimeout(r, 5000));
  let inv;
  try {
    inv = JSON.parse(aws('ssm', 'get-command-invocation', '--command-id', cmdId, '--instance-id', inst.InstanceId));
  } catch {
    continue;
  }
  if (['Pending', 'InProgress', 'Delayed'].includes(inv.Status)) continue;
  if (inv.StandardOutputContent) console.log(inv.StandardOutputContent.trim());
  if (inv.Status !== 'Success') {
    console.error(inv.StandardErrorContent?.trim() ?? '');
    console.error(`Ship failed (${inv.Status}). CORE1 keeps the release it had (if any).`);
    process.exit(1);
  }
  console.log(`Shipped ${commit} to ${env}.`);
  // After hours, a ship turned CORE1 on: say so, since the schedule only turns it off at 18:00 ET (0.22.4).
  const etHour = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
  if (inst.State.Name !== 'running' && (etHour >= 18 || etHour < 6)) console.log(`CORE1 was off and this ship turned it on; it stays on until you run: pnpm core1${env === 'prod' ? '' : ' --env ' + env} stop`);
  break;
}
