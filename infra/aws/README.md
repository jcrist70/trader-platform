# The platform on AWS (ADR-0028)

```
browser ─https─▶ WEB1 (nginx, Let's Encrypt; CORE1's way out) ─http, private─▶ CORE1 (the platform, PROD)
                                                                              data: S3 · keys: SSM (aws/ssm)
```

- **CORE1**: t4g.small (`instance_type`), private subnet, no public address. It runs 06:00–18:00 ET every day (`start_cron`, `stop_cron`); while it is off, nginx shows "the platform is asleep".
- **Data**: S3 keeps the lasting copy (pulled at boot, pushed every 15 minutes and at shutdown, 14 days of versions). CORE1's own 20 GB disk is the working copy.
- **Keys**: SSM Parameter Store, SecureString with AWS's own `aws/ssm` key (free). Only CORE1's role can read `/trader-platform/<mode>/*`.
- **Way out**: WEB1 forwards CORE1's traffic (no NAT Gateway). S3 goes through a free VPC endpoint.
- **Shipping**: PROD on merge to `main` (GitHub Actions, OIDC, no stored AWS keys); DEV with `pnpm ship` from your terminal.

Everything below runs from the repository folder on your Mac (Cursor's terminal), with your AWS profile, except step 2b, which runs on WEB1.

## 1. Tools, and your sign-in

```
brew tap hashicorp/tap
brew install hashicorp/tap/terraform awscli
aws configure set region us-east-1
aws login
aws sts get-caller-identity
```

`aws login` uses your console sign-in in the browser and gives the CLI short-lived credentials; no access key is stored.

CORE1's subnet: WEB1's subnet fills the VPC's whole `192.168.0.0/16`, so Terraform adds a second block to the VPC from `100.64.0.0/10` (the range AWS allows beside `192.168/16`; free) and puts CORE1 there: `100.64.40.0/24` for prod, `100.64.41.0/24` for dev. Nothing to choose.

## 2. WEB1 forwards CORE1's traffic

a. On your Mac, let WEB1 forward packets that are not its own:

```
aws ec2 modify-instance-attribute --instance-id i-033f38916f828cd3f --no-source-dest-check
```

b. On WEB1: create `~/web1-forward.sh` with the contents of `infra/aws/files/web1-forward.sh`, then:

```
sudo bash ~/web1-forward.sh 100.64.40.0/24
```

Only traffic from that block is forwarded; WEB1's own rules and ufw are left as they are. A small systemd unit (`trader-forward`) puts the rules back at every boot.

## 3. Terraform's own bucket (once)

```
cd infra/aws/bootstrap
terraform init
terraform apply
terraform output -raw backend_hcl > ../backend.hcl
cd ..
```

## 4. CORE1

```
terraform init -backend-config=backend.hcl
terraform workspace new prod
terraform apply
```

CORE1's first boot takes about 10 minutes (Node, the AWS CLI, Python for the studies). It then waits for its first release.

## 5. Your data and your community, once

```
aws s3 sync ~/trader-platform-data "s3://$(terraform output -raw bucket)/data/"
aws s3 sync "$HOME/Library/Application Support/trader-platform/dev/" "s3://$(terraform output -raw bucket)/instance/" --exclude 'run/*' --exclude 'logs/*' --exclude '*.lock' --exclude 'secrets/*'
```

The second line takes the DEV instance's community (accounts, practice, coach threads, milestones), its settings and its members' folders. No keys go with it: they are in your Mac's Keychain.

## 6. Keys, into SSM (you run these; nothing is printed)

```
TP_SECRET_STORE=aws pnpm secrets import <path to your .env> --mode prod
TP_SECRET_STORE=aws pnpm secrets set ai.anthropic --mode prod
TP_SECRET_STORE=aws pnpm secrets list --mode prod
```

With an SSO profile, first: `eval "$(aws configure export-credentials --format env)"`.

## 7. The first release, then nginx

```
pnpm ship --env prod
terraform output -raw nginx_trader_conf
```

On WEB1, replace `/etc/nginx/conf.d/trader.conf` with that output, then:

```
sudo nginx -t && sudo systemctl reload nginx
```

`https://trader.coindrivendev.com` is the platform.

## 8. Shipping from now on

- GitHub → Settings → Secrets and variables → Actions → Variables: `AWS_DEPLOY_ROLE_ARN` = `terraform output -raw deploy_role_arn`. Settings → Environments: add `prod`, and under Deployment branches allow only `main` (you can also require your approval there). AWS only trusts jobs in that environment.
- Merge to `main`: tests, then CORE1 installs the commit. If the new release does not answer within 90 seconds, CORE1 goes back to the previous one.
- DEV on AWS (optional): `terraform workspace new dev`, `terraform apply`, `sudo bash ~/web1-forward.sh 100.64.41.0/24` on WEB1, then `pnpm ship`.

## Everyday commands

From the repository folder on your Mac. First, in each new terminal:

```
export AWS_PROFILE=tf
aws login
```

`aws login` only when the commands say your sign-in has expired; Terraform and `pnpm ship` need `AWS_PROFILE=tf`.

| What | Command |
| --- | --- |
| Is CORE1 on? | `pnpm core1 status` |
| Turn it on now | `pnpm core1 start` (the site answers about a minute later) |
| Turn it off now | `pnpm core1 stop` (pushes the day's data to S3 first; the site shows "asleep") |
| Ship the last commit | `pnpm ship --env prod` (turns CORE1 on if it is off; after 18:00 ET, `pnpm core1 stop` when done) |
| Logs, everyone's | `pnpm core1 logs` |
| Logs, one person, one service | `pnpm core1 logs JC-TestMac-1 master 80` (name as in Family; `owner` for yours; services: master, order-engine, stats, community, gateway) |
| Your own passcode, forgotten | `pnpm core1 community reset --mode prod --print`, then open `https://trader.coindrivendev.com/setup?code=<code>` (also clears your 2-step: you set it up again) |
| Your phone lost (2-step) | Sign in with one of your recovery codes; or the reset above |
| A member's passcode | Admin → Members → New passcode (a one-time link; their 2-step stays) |
| A member's phone lost | Admin → Members → Reset 2-step (they set it up again at their next sign-in) |
| Everyone's services on CORE1 | `pnpm core1 user --mode prod` |
| Crashes, out of memory, memory now | `pnpm core1 journal 80` |
| Restart the platform's services | `pnpm core1 restart` (about half a minute of "asleep") |
| Keys in SSM (names only) | `TP_SECRET_STORE=aws pnpm secrets list --mode prod` |
| Add a key to SSM | `TP_SECRET_STORE=aws pnpm secrets set ai.anthropic --mode prod` (or `broker.<id>`, `data.alpaca`). A new key counts at once; a replaced or removed one within 5 minutes, or at once after `pnpm core1 restart` |
| Terraform's outputs (ids, bucket, nginx file) | `terraform -chdir=infra/aws output` |
| A shell on CORE1 | `aws ssm start-session --target i-0a7f1c991c1ffeba0` (needs `brew install --cask session-manager-plugin`) |

CORE1 runs 06:00–18:00 ET every day by itself (EventBridge Scheduler). Outside those hours the site shows "The platform is asleep" and checks every minute.

On WEB1, if nginx's file for the site changes (`terraform -chdir=infra/aws output -raw nginx_trader_conf`): `sudo tee /etc/nginx/conf.d/trader.conf > /dev/null`, paste, Ctrl-D, then `sudo nginx -t && sudo systemctl reload nginx`.

## Size and hours

- `terraform apply -var instance_type=t4g.medium`: CORE1 restarts on the new size (about a minute).
- Hours: `start_cron`, `stop_cron` (in `timezone`), or `schedule_enabled = false` to leave it on.
