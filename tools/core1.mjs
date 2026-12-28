#!/usr/bin/env node
/**
 * `pnpm core1 <pnpm script and arguments>` — run one of the platform's own commands on CORE1, as the platform's
 * user, with CORE1's settings (keys from SSM), and print what it prints. Through SSM Run Command: no SSH, no
 * open port. Uses your AWS CLI sign-in (aws login).
 *
 *   pnpm core1 community reset --mode prod --print     a one-time code to set a new owner passcode
 *   pnpm core1 user --mode prod                         everyone's cells on CORE1
 *   pnpm core1 secrets list --mode prod                 names only, never values
 *   pnpm core1 --env dev …                              CORE1 of the dev workspace
 */
import { execFileSync } from 'node:child_process';

let argv = process.argv.slice(2);
let env = 'prod';
if (argv[0] === '--env') {
  env = argv[1];
  argv = argv.slice(2);
}
if (!['dev', 'prod'].includes(env) || !argv.length) {
  console.error('usage: pnpm core1 [--env dev|prod] <pnpm script> [arguments]   e.g. pnpm core1 community reset --mode prod --print');
  process.exit(2);
}
const aws = (...args) => execFileSync('aws', [...args, '--output', 'json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });

const found = JSON.parse(aws('ec2', 'describe-instances', '--filters', `Name=tag:Name,Values=CORE1-trader-${env}`, 'Name=instance-state-name,Values=running'));
const inst = found.Reservations.flatMap((r) => r.Instances)[0];
if (!inst) {
  console.error(`CORE1-trader-${env} is not running (it runs 06:00–18:00 ET; pnpm ship --env ${env} starts it).`);
  process.exit(1);
}

const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const script = [
  'set -euo pipefail',
  'set -a; . /etc/trader-platform.env; set +a',
  'cd /home/trader/app',
  `exec sudo -u trader --preserve-env env HOME=/home/trader PATH=/usr/local/bin:/usr/bin:/bin COREPACK_ENABLE_DOWNLOAD_PROMPT=0 pnpm --silent ${argv.map(q).join(' ')}`,
].join('\n');
const command = `echo ${Buffer.from(script + '\n').toString('base64')} | base64 -d | bash`;
const id = JSON.parse(aws('ssm', 'send-command', '--instance-ids', inst.InstanceId, '--document-name', 'AWS-RunShellScript', '--comment', `core1 ${argv[0]}`, '--parameters', JSON.stringify({ commands: [command], executionTimeout: ['300'] }))).Command.CommandId;

for (;;) {
  await new Promise((r) => setTimeout(r, 2000));
  let inv;
  try {
    inv = JSON.parse(aws('ssm', 'get-command-invocation', '--command-id', id, '--instance-id', inst.InstanceId));
  } catch {
    continue;
  }
  if (['Pending', 'InProgress', 'Delayed'].includes(inv.Status)) continue;
  if (inv.StandardOutputContent) console.log(inv.StandardOutputContent.trimEnd());
  if (inv.StandardErrorContent) console.error(inv.StandardErrorContent.trimEnd());
  process.exit(inv.Status === 'Success' ? 0 : 1);
}
