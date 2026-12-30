# Deployment: AWS (ADR-0028)

`infra/aws/README.md` is the full runbook, including the everyday commands table. This file holds the facts and the history a new chat needs.

## Shape

```
browser ─https─▶ WEB1 (nginx + Let's Encrypt; also CORE1's way out) ─http, private─▶ CORE1 :47445 (gateway → community + cells)
                                                                                     data: S3 · keys: SSM
```

| What | Value |
|---|---|
| Site | https://trader.coindrivendev.com (certificate valid until 2027-03-28) |
| Account / region | 450518238070 / us-east-1 |
| VPC | vpc-057b3c24d92cc4aaf. Its 192.168.0.0/16 is full, so CORE1 is on a second block. |
| WEB1 | EC2 t4g.micro i-033f38916f828cd3f. Public 98.82.87.246, private 192.168.36.44, subnet subnet-0bba53cefb81e390d. Runs nginx and the systemd unit `trader-forward`; source/dest check is off. |
| CORE1 | t4g.small i-0a7f1c991c1ffeba0, private 100.64.40.45, subnet 100.64.40.0/24 (DEV would use 100.64.41.0/24). The gateway listens on :47445 with `TP_GATEWAY_PROXY_FROM` set to WEB1. |
| CORE1 env (`/etc/trader-platform.env`) | `TP_PRACTICE=1` (Tutor in PROD), `TP_PUBLIC_URL`, `TP_MFA=required` |
| Data | S3 `trader-platform-450518238070-prod`. Pulled at boot, pushed every 15 min and at shutdown, with 14 days of versions. S3 goes through a free VPC endpoint. |
| Keys | SSM `/trader-platform/prod/...` (SecureString, `aws/ssm` key). Only CORE1's role can read them. |
| Schedule | EventBridge Scheduler: on at 06:00 ET and off at 18:00 ET, every day. Off hours show "The platform is asleep". |
| Terraform | State bucket made by `infra/aws/bootstrap`; workspace `prod`; profile `tf` |
| Node on CORE1 | `node_version` in variables.tf (22.23.5). The ship preamble upgrades it. |
| Cost | About $15/mo before CORE1. CORE1 adds about $6.13 compute + $1.60 EBS + about $0.2 S3 at the 50% schedule. KMS calls are kept down by the 5-minute key cache. |

## The owner's CLI

- **Signed in as the IAM user `jcrist`** (with AdministratorAccess and SignInLocalDevelopmentAccess), not root. Switched on 2026-12-29. Root has its own MFA and no access keys.
- **Profiles:**
  - `default` comes from `aws login --profile default`. It's short-lived and rotates itself.
  - `tf` has `credential_process = aws configure export-credentials --profile default --format process` and region us-east-1.
  - Terraform and ship need `export AWS_PROFILE=tf`.
- **When sign-in expires:** run `aws login --profile default`. A plain `aws login` with `AWS_PROFILE=tf` set fails, because tf is a credential_process profile.
- **Console sign-in:** https://450518238070.signin.aws.amazon.com/console (the account ID is 450518238070; the username is jcrist).

## Shipping

- **`pnpm ship --env prod`, from the Mac.** This is the usual path. It:
  1. Puts `git archive HEAD` in S3 `releases/`.
  2. Uploads `update.sh` and `data.sh`.
  3. Runs an SSM preamble on CORE1 (a base64 bash script) that sets the env lines, upgrades Node and corepack when needed, and runs `update.sh <commit>`.
  4. Runs the health check. If the new release doesn't answer within 90 s, CORE1 goes back to the previous one.

  It ships **HEAD**, so the change has to be committed. It turns CORE1 on if it's off, and warns after 18:00 ET.
- **GitHub Actions** (`.github/workflows/ship-prod.yml`; a copy is kept at `infra/aws/ship-prod.yml`). On merge to `main`, the `test` job runs typecheck and tests, then the `ship` job assumes `arn:aws:iam::450518238070:role/trader-prod-deploy` through OIDC.
  - The repository variable `AWS_DEPLOY_ROLE_ARN` is set, and the job runs in the GitHub environment `prod`.
  - **The trust policy accepts both subject forms** (0.24.4). The repository was created on 2026-12-21, after 2026-07-15, so GitHub signs its jobs with its fixed ids: `repo:jcrist70@10572785/trader-platform@1505856874:environment:prod`. The trust also keeps the plain `repo:jcrist70/trader-platform:environment:prod` form. The ids are in the variable `github_repo_ids`.
  - `terraform apply` showed no changes, so the trust is in place. A successful GitHub ship has not been seen yet; the owner has been using `pnpm ship`.
- **Checking a ship:** `pnpm core1 status` only says whether the machine is running. The version answering is in the ship output's health line, and in each screen's title.

## CORE1 commands (all from the repository on the Mac)

```
pnpm core1 status | start | stop | restart
pnpm core1 journal [lines]
pnpm core1 logs [name] [service] [lines]
pnpm core1 <any pnpm script and arguments>
```

- **`journal`** shows `free -m`, any kernel out-of-memory lines and `journalctl -u tp-platform`.
- **`logs`** takes a person's name as shown in Family, or `owner`; the service is one of master, order-engine, stats, community or gateway.
- **Any pnpm script** runs on CORE1 as the `trader` user, with `/etc/trader-platform.env`. For example: `pnpm core1 community reset --mode prod --print` resets the owner's passcode.
- **A shell:** `aws ssm start-session --target i-0a7f1c991c1ffeba0` (needs the session-manager-plugin).

## Lessons from the setup (don't repeat them)

- **Terraform:** Homebrew's own `terraform` formula is gone, so use `brew tap hashicorp/tap`. `aws configure` prompts for keys, so use `aws login`. Terraform can't read login credentials directly, which is why the `tf` profile exists.
- **SG descriptions:** an apostrophe broke one, so keep them plain ASCII.
- **Forwarding on WEB1:** iptables-persistent would have removed ufw, so a systemd unit is used instead.
- **Shipping:**
  - The preamble runs under bash (via base64), not sh.
  - Corepack needed updating for its new signing keys.
  - Node 22.12 lacks zstd, hence the Node upgrade.
  - The lockfile must have an importer for every workspace package, and any package a root file imports must be a root dependency (0.24.2).
  - In CI, a test that depends on the time of day fails between 16:00 and 16:15 ET (fixed in 0.24.8). Watch for others like it.
- **Memory:** the tradeStat catalog once ran the master out of memory ("Reached heap limit"). Fixed by the summaries in 0.24.0 and the auto-restart in 0.23.1.
