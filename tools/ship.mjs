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
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const argv = process.argv.slice(2);
const env = argv.includes('--env') ? argv[argv.indexOf('--env') + 1] : 'dev';
if (!['dev', 'prod'].includes(env)) throw new Error('--env dev|prod');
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

// CORE1's own scripts (update.sh, data.sh) come with each release, so a fix to them ships like any other code.
function refresh(rel) {
  return [
    'set -euo pipefail',
    '. /etc/trader-platform.env',
    'T="$(mktemp -d)"',
    `aws s3 cp "$TP_S3/releases/${rel}.tgz" "$T/r.tgz" --only-show-errors`,
    'tar -xzf "$T/r.tgz" -C "$T" --wildcards "*infra/aws/files/*" 2>/dev/null || true',
    'for f in update.sh data.sh; do if [ -f "$T/infra/aws/files/$f" ]; then install -m 755 "$T/infra/aws/files/$f" "/opt/trader-platform/bin/$f"; fi; done',
    'rm -rf "$T"',
    `/opt/trader-platform/bin/update.sh ${rel}`,
  ];
}

// The SSM agent takes a moment after boot; try for up to 3 minutes.
let cmdId;
for (let i = 0; i < 36 && !cmdId; i++) {
  try {
    cmdId = JSON.parse(aws('ssm', 'send-command', '--instance-ids', inst.InstanceId, '--document-name', 'AWS-RunShellScript', '--comment', `ship ${commit}`, '--parameters', JSON.stringify({ commands: refresh(commit), executionTimeout: ['900'] }))).Command.CommandId;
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
    console.error(`Ship failed (${inv.Status}). CORE1 is back on its previous release.`);
    process.exit(1);
  }
  console.log(`Shipped ${commit} to ${env}.`);
  break;
}
