# ADR-0028: The first AWS deployment: trader.coindrivendev.com

- **Status:** Accepted (0.21.0 builds §1–3 and §6), revised for cost (owner, 2026-12-28: "move the platform onto AWS now"; address `trader.coindrivendev.com`; "2-step code, live from anywhere"; an admin interface for the owner and an account page for every user; then: no NAT Gateway, the least EC2 that runs, grow only if needed, down at night, S3 for data, Terraform and Kubernetes, PROD deploys on merge to main, DEV limited to the owner's own network, the 2-step code refreshed at sign-in or market open, never at an order)
- **Date:** 2026-12-28
- **Implements, in part:** ADR-0025 (hosted), ADR-0027 (users and cells). **Elements:** cap.hosted, svc.gateway, cap.cells, cap.keychain, cap.tls

## Context

The platform runs on the owner's Mac. Family devices reach it over the home Wi-Fi through the gateway (ADR-0027), whose home certificate each device must install. The owner wants it hosted, on a real name with a public certificate, reachable from anywhere.

What exists on AWS (us-east-1): **WEB1**, a t4g.micro with a public address (98.82.87.246), running nginx in front of several sites, each with its own Let's Encrypt certificate. The owner's own architecture (ctools `docs/fe-be-core-architecture.md`) keeps that box to nginx and a small Node edge process. The applications run on private **CORE** hosts with no public address, which only the edge reaches. `trader.coindrivendev.com` resolves to WEB1, and its certificate was issued on 2026-12-28 (expires 2027-03-28, renewed by certbot).

The owner's data today is 1.2 GB (store 1.2 GB, record 80 KB, stats 348 KB).

## Decision

### 1. Where things run, at the least cost

```
browser ──https──▶ WEB1 (edge: nginx, Let's Encrypt; also CORE1's way out) ──http, private──▶ CORE1:47445 (gateway)
                                                                                    ├─ community (loopback)
                                                                                    ├─ owner's cell
                                                                                    └─ members' cells, on use
CORE1 ──outbound via WEB1──▶ Alpaca, Anthropic / OpenAI, GitHub, S3 (gateway endpoint, free)
```

- **Decided (owner, 2026-12-28):** 7 days a week, 06:00–18:00 ET; WEB1 forwards CORE1's traffic ("let's try that first to see how it performs"); k3s, not EKS, once there is room (§7).
- **CORE1 starts at t4g.small** (2 vCPU burst, 2 GB, arm64), with a 2 GB swap file. Its type is one Terraform variable, so it can be raised to t4g.medium after measuring, or lowered to t4g.micro if it fits. It has no public address. Its security group lets in only port 47445, and SSH, from WEB1's security group.
- **Off when not used.** EventBridge Scheduler (within its free tier) starts and stops CORE1 on the owner's hours (06:00–18:00 ET every day; `start_cron`, `stop_cron` in Terraform). While it is stopped, nginx on WEB1 shows "the platform is asleep" instead of an error.
- **No NAT Gateway.** A machine without a public address cannot reach the internet by itself; WEB1 already has one and forwards CORE1's outbound traffic (IP forwarding and one masquerade rule on WEB1, with its source/destination check off). It costs nothing more. S3 is reached through a free VPC gateway endpoint, not the internet.
- **Data.** The working copy is on CORE1's own root disk (gp3, 20 GB). The lasting copy is in **S3**: the store, records, stats and the instance folder, pushed every 15 minutes, at shutdown, and pulled at boot (`aws s3 sync`). If CORE1 is replaced, nothing is lost. The owner's 1.2 GB costs cents a month in S3; versioning keeps 14 days of changes. There is no separate data volume.
- **WEB1** keeps nginx and its certificate. Its `trader.conf` gets the https block (from the 2026-12-28 notes), with CORE1's private address as the upstream, plus the sleeping page.

### 2. Keys on AWS: SSM Parameter Store, encrypted with KMS

- A third credential-store backend, `aws`, beside `os` (macOS Keychain) and `file` (tests). Each item is a SecureString parameter `/trader-platform/<mode>/<namespace>/<name>` (the same namespaces as the Keychain: the owner's instance, `…/u/<id>` for each member's cell).
- **Encrypted with AWS's own SSM key (`aws/ssm`), which costs nothing.** A key of our own would have to be kept somewhere; on CORE1's disk, anyone with a copy of the disk would have every Alpaca and AI key. With `aws/ssm`, the key never leaves AWS's hardware, and only CORE1's instance role may decrypt the parameters. A customer-managed key ($1 a month) adds nothing needed here. Standard parameters are free.
- It is written with Node's own crypto (AWS Signature v4 and the instance role's credentials from the instance metadata service, IMDSv2 only), so it needs no new packages.
- Only CORE1's instance role can read or write that path. No key is ever in a file, an image, Terraform state or a log.
- Inside the instance, the scopes stay as in code today. The order engine alone reads broker keys, the master alone reads market-data keys, and the gateway may write members' keys but never read them (ADR-0027). That isolation is in the code, as it is on the Mac, because all processes share one instance role. Making it structural (an IAM role per service) comes with containers (§7).
- The owner enters keys again on AWS (`pnpm secrets` on CORE1, or the account page); nothing is copied out of the Mac's Keychain.

### 3. The gateway behind nginx

- `TP_GATEWAY_TLS=off` (nginx terminates TLS). The gateway listens on CORE1's private address.
- `TP_GATEWAY_PROXY_FROM=<WEB1's private address>`: only for requests from that address does the gateway believe nginx's `X-Forwarded-Proto` and `X-Real-IP`. Cookies are then Secure, and the visitor's real address goes to the community. Any other source is refused.
- The community's "only on this Mac" rule (the owner's AI keys) no longer has a Mac. It becomes "the owner, signed in with a 2-step code" (§4).

### 4. Sign-in: passcode and a 2-step code; DEV only from the owner's network

- Codes from an authenticator app (TOTP, RFC 6238: 30-second, 6-digit, Node's crypto), with a QR code to scan. Each person enrolls at their next sign-in once it is switched on; 10 one-time recovery codes are shown once. Passcodes: at least 10 characters. Sign-in is also limited by nginx (10 a minute per address) and by the community's lockouts.
- **When the code is asked again: never at an order.** A session's code is good for 12 hours. When it has run out, the code is asked at the next page load or sign-in, and at the market's open (09:30 ET) on a screen that is open then, so it is fresh before trading starts. An order is never held up to ask for it.
- **PROD** (`trader.coindrivendev.com`): open to the internet, 2-step codes required for everyone.
- **DEV on AWS**: its own nginx name (e.g. `trader-dev.coindrivendev.com`), with `allow <your home address>; deny all;` in its nginx block. A security group cannot do this on WEB1, because WEB1 serves your other sites on the same port 443. 2-step codes are optional there. The Mac stays a DEV too.

### 5. The owner's Admin page, and everyone's My account page

- **My account** (everyone):
  - change passcode;
  - 2-step code (set up, replace, new recovery codes);
  - devices signed in, and sign out any of them;
  - own Alpaca keys (paper; live once the owner allows and the session has its 2-step code);
  - own Anthropic and OpenAI keys for their coach, with model and effort (used for their own questions; the owner's are used only if the owner shares them);
  - the owner's support visits.

  Keys are write-only from the page: stored, never shown again.
- **Admin** (owner):
  - members: invite, reset a passcode or a 2-step code, remove, paper or live;
  - everyone's devices and sessions, with revoke;
  - everyone's services (cells), with restart and stop;
  - market-data sharing;
  - the coach's AI for those without their own key;
  - the certificate: name, issuer, expiry, read from the live address; renewal and revocation are certbot's on WEB1, and the page shows the exact commands;
  - the audit of sign-ins, key changes, support visits and live switches.
- The home certificate (ADR-0027 §TLS) stays for the Mac's own home-network use. It is not used on AWS.

### 6. Moving in, and deploying

1. **Terraform** (`infra/aws/`, workspaces `prod` and `dev`) makes CORE1, its security group and instance role, the SSM path, the S3 bucket and endpoint, WEB1's forwarding route, and the start/stop schedules. State is kept in S3 with S3's native locking (no DynamoDB). Its first run is from your Mac (Cursor's terminal) with your AWS profile.
2. **PROD deploys on merge to `main`**, by GitHub Actions: rev; then `terraform plan` and `apply` when `infra/` changed; then CORE1 pulls the code, installs and restarts, through SSM Run Command (no SSH, no open port). GitHub signs in to AWS with OIDC: there are no AWS keys stored in GitHub. A failed health check rolls back to the previous version.
3. **DEV** deploys from Cursor's terminal: `pnpm deploy --dev` (the same steps, to the dev workspace).
4. **The data goes up once**: `aws s3 sync ~/trader-platform-data s3://…/prod/data`, plus the community's state (accounts, practice, coach threads, milestones). CORE1 pulls it at its first boot.
5. The owner enters keys on CORE1 (account page or `pnpm secrets`), turns on 2-step codes, and members enroll at their next sign-in.
6. WEB1's `trader.conf` gets the https block. `https://trader.coindrivendev.com` goes live.

### 7. Kubernetes: k3s, when there is room for it

Cost is controlled by the instance's size and its hours (§1), not by Kubernetes. EKS (about $73 a month for its control plane alone) is out. **k3s** (Kubernetes in one small binary) runs on CORE1 itself, but it uses about 500 MB of memory, a quarter of a t4g.small. So:

- **Now:** Terraform plus systemd on CORE1, and the k3s manifests written alongside (`infra/k8s/`: the platform as a Deployment with its config, a Secret from SSM, and the health probes).
- **Switched on** with one Terraform variable (`kubernetes = true`), once CORE1 runs at t4g.medium or more. Then each member's cell becomes a pod, started and stopped by the gateway through the Kubernetes API, and each service gets its own IAM role. The same manifests run on EKS if the platform ever outgrows one machine.

## Built in 0.21.0

- `infra/aws/`: Terraform (bootstrap state bucket; CORE1, its subnet, route through WEB1, S3 endpoint, security groups, S3 bucket, instance role, schedules, GitHub OIDC deploy role), CORE1's first-boot script and systemd units (`tp-data`, `tp-data-push.timer`, `tp-platform`), `update.sh` (install, switch, check, roll back), WEB1's `trader.conf` as a Terraform output (with the asleep page), `web1-forward.sh`, and a README with every step.
- The `aws` credential store (SSM, Signature v4 in plain Node), the gateway behind nginx (`TP_GATEWAY_PROXY_FROM`), `pnpm ship`, and `.github/workflows/ship-prod.yml`.
- 0.22.0–0.23.0: My account (paper accounts, passcode, devices, market data, the coach's key), 2-step sign-in required on AWS, and the owner's Admin page (§4, §5). Still to come: k3s (§7).

## Consequences

- The platform is on the internet. 2-step codes, nginx's limits, Secure cookies and the gateway's routing by session (ADR-0027) are what guard it.
- Keys live in AWS's parameter store, decrypted only by CORE1's role. The Mac no longer holds the hosted platform's keys.
- **Monthly cost, on-demand, us-east-1:** CORE1 t4g.small at about $0.0168 an hour: about $4.40 at 12 hours a weekday, $12.30 if always on. Its 20 GB disk about $1.60 (kept while stopped). S3 a few cents. SSM, `aws/ssm`, EventBridge Scheduler, the S3 endpoint and forwarding through WEB1: $0. Data out stays within AWS's free 100 GB a month. **About $6 a month at those hours.**
