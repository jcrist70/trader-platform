#!/usr/bin/env node
/**
 * `pnpm core1 <pnpm script and arguments>` — run one of the platform's own commands on CORE1, as the platform's
 * user, with CORE1's settings (keys from SSM), and print what it prints. Through SSM Run Command: no SSH, no
 * open port. Uses your AWS CLI sign-in (aws login).
 *
 *   pnpm core1 community reset --mode prod --print     a one-time code to set a new owner passcode
 *   pnpm core1 user --mode prod                         everyone's cells on CORE1
 *   pnpm core1 secrets list --mode prod                 names only, never values
 *   pnpm core1 status | start | stop                    is CORE1 on; turn it on or off now (it also runs 06:00–18:00 ET by itself)
 *   pnpm core1 journal [lines]                          the platform's own output on CORE1 (crashes, out of memory) and memory now
 *   pnpm core1 restart                                  restart the platform's services (a replaced key counts at once)
 *   pnpm core1 logs [name] [service] [lines]            the last log lines, everyone's or one person's
 *                                                       (e.g. pnpm core1 logs Anna master 80); values are never logged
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

// status, start, stop: the machine itself (0.22.4). Stopping pushes the day's data to S3 first (tp-data.service).
if (['status', 'start', 'stop'].includes(argv[0])) {
  const all = JSON.parse(aws('ec2', 'describe-instances', '--filters', `Name=tag:Name,Values=CORE1-trader-${env}`, 'Name=instance-state-name,Values=pending,running,stopping,stopped'));
  const one = all.Reservations.flatMap((r) => r.Instances)[0];
  if (!one) {
    console.error(`No CORE1-trader-${env}: run terraform apply in infra/aws (workspace ${env}) first.`);
    process.exit(1);
  }
  if (argv[0] === 'start' && one.State.Name === 'stopped') aws('ec2', 'start-instances', '--instance-ids', one.InstanceId);
  if (argv[0] === 'stop' && ['running', 'pending'].includes(one.State.Name)) aws('ec2', 'stop-instances', '--instance-ids', one.InstanceId);
  const now = JSON.parse(aws('ec2', 'describe-instances', '--instance-ids', one.InstanceId)).Reservations[0].Instances[0].State.Name;
  console.log(`CORE1-trader-${env} (${one.InstanceId}): ${now}${argv[0] === 'start' && now !== 'running' ? ' (the platform answers about a minute after it is running)' : ''}${argv[0] === 'stop' ? ' (the site shows "asleep" until it starts again)' : ''}`);
  process.exit(0);
}

const found = JSON.parse(aws('ec2', 'describe-instances', '--filters', `Name=tag:Name,Values=CORE1-trader-${env}`, 'Name=instance-state-name,Values=running'));
const inst = found.Reservations.flatMap((r) => r.Instances)[0];
if (!inst) {
  console.error(`CORE1-trader-${env} is not running (it runs 06:00–18:00 ET; pnpm core1 start turns it on now).`);
  process.exit(1);
}

const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
// `logs`: the services' own log files (JSON lines), the owner's and each person's, named; read on CORE1 by Node.
const LOGS = `
const fs = require('fs'), path = require('path');
const [who, svc, n] = process.argv.slice(1);
const root = path.join(process.env.HOME, '.local/share/trader-platform', process.env.TP_MODE);
let names = {};
try { for (const m of JSON.parse(fs.readFileSync(path.join(root, 'state/community.json'), 'utf8')).members) names[m.id] = m.name; } catch {}
const places = [['owner', root]];
try { for (const id of fs.readdirSync(path.join(root, 'users'))) places.push([names[id] || id, path.join(root, 'users', id)]); } catch {}
for (const [name, dir] of places) {
  if (who && who !== '-' && name.toLowerCase() !== who.toLowerCase()) continue;
  let files = [];
  try { files = fs.readdirSync(path.join(dir, 'logs')).filter((f) => /\\.(log|out)$/.test(f) && (!svc || svc === '-' || f.startsWith(svc))); } catch {}
  for (const f of files) {
    const lines = fs.readFileSync(path.join(dir, 'logs', f), 'utf8').trimEnd().split('\\n').slice(-(Number(n) || 25));
    console.log('==== ' + name + ' · ' + f);
    console.log(lines.join('\\n'));
  }
}`;
const logs = argv[0] === 'logs';
const restart = argv[0] === 'restart';
const journal = argv[0] === 'journal';
const script = [
  'set -euo pipefail',
  'set -a; . /etc/trader-platform.env; set +a',
  'cd /home/trader/app',
  journal
    ? `free -m; echo; echo "Out-of-memory kills (kernel):"; (journalctl -k --no-pager -n 2000 | grep -i -E 'out of memory|oom-kill|killed process' | tail -n 5) || echo "  none"; echo; journalctl -u tp-platform --no-pager -o cat -n ${Number(argv[1]) || 60}`
    : restart
    ? 'systemctl restart tp-platform && echo "The platform restarted; it answers again in about half a minute."'
    : logs
    ? `exec sudo -u trader --preserve-env env HOME=/home/trader PATH=/usr/local/bin:/usr/bin:/bin node -e ${q(LOGS)} ${argv.slice(1).map(q).join(' ')}`
    : `exec sudo -u trader --preserve-env env HOME=/home/trader PATH=/usr/local/bin:/usr/bin:/bin COREPACK_ENABLE_DOWNLOAD_PROMPT=0 pnpm --silent ${argv.map(q).join(' ')}`,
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
