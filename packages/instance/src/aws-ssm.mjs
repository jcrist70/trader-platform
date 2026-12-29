#!/usr/bin/env node
/**
 * AWS SSM Parameter Store, for the `aws` credential store (0.21.0, ADR-0028). Plain Node, no packages: AWS
 * Signature v4 with node:crypto, and credentials from the environment, the shared credentials file
 * (AWS_PROFILE), the AWS CLI (any sign-in it knows: aws login, SSO, credential_process), or the instance role
 * through the instance metadata service (IMDSv2 only).
 *
 * Run as a child process so the platform's credential store can stay synchronous:
 *   node aws-ssm.mjs list <path>                 → {"<name>": "<value>", ...} for the parameters directly under <path>
 *   node aws-ssm.mjs put <path>/<name>  (value on stdin)
 *   node aws-ssm.mjs delete <path>/<name>        → {"deleted": true|false}
 * Values go only to stdout for the parent; nothing is logged. SecureString with AWS's own key (aws/ssm).
 */
import { createHash, createHmac } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const region = process.env.TP_AWS_REGION ?? process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION ?? 'us-east-1';
const endpoint = process.env.TP_SSM_ENDPOINT ?? `https://ssm.${region}.amazonaws.com/`;

async function credentials() {
  const e = process.env;
  if (e.AWS_ACCESS_KEY_ID && e.AWS_SECRET_ACCESS_KEY) return { id: e.AWS_ACCESS_KEY_ID, secret: e.AWS_SECRET_ACCESS_KEY, token: e.AWS_SESSION_TOKEN };
  try {
    const profile = e.AWS_PROFILE ?? 'default';
    const text = readFileSync(e.AWS_SHARED_CREDENTIALS_FILE ?? join(homedir(), '.aws', 'credentials'), 'utf8');
    let current = '';
    const got = {};
    for (const line of text.split(/\r?\n/)) {
      const sec = /^\s*\[([^\]]+)\]\s*$/.exec(line);
      if (sec) current = sec[1].trim();
      else if (current === profile) {
        const kv = /^\s*([a-z_]+)\s*=\s*(.+?)\s*$/.exec(line);
        if (kv) got[kv[1]] = kv[2];
      }
    }
    if (got.aws_access_key_id && got.aws_secret_access_key) return { id: got.aws_access_key_id, secret: got.aws_secret_access_key, token: got.aws_session_token };
  } catch {
    /* no file */
  }
  // On a workstation (macOS, or a named profile), ask the AWS CLI first: aws login, SSO and credential_process
  // all resolve there, and nothing is written to disk. On the instance, its role comes first.
  const workstation = process.platform === 'darwin' || Boolean(e.AWS_PROFILE);
  if (workstation) {
    const c = fromCli();
    if (c) return c;
  }
  // The instance role (IMDSv2).
  const imds = e.TP_IMDS_ENDPOINT ?? 'http://169.254.169.254';
  const t = await fetch(`${imds}/latest/api/token`, { method: 'PUT', headers: { 'X-aws-ec2-metadata-token-ttl-seconds': '300' }, signal: AbortSignal.timeout(2000) }).then((r) => (r.ok ? r.text() : undefined), () => undefined);
  if (t) {
    const h = { 'X-aws-ec2-metadata-token': t };
    const role = (await fetch(`${imds}/latest/meta-data/iam/security-credentials/`, { headers: h, signal: AbortSignal.timeout(2000) }).then((r) => r.text())).split('\n')[0];
    const c = await fetch(`${imds}/latest/meta-data/iam/security-credentials/${role}`, { headers: h, signal: AbortSignal.timeout(2000) }).then((r) => r.json());
    return { id: c.AccessKeyId, secret: c.SecretAccessKey, token: c.Token };
  }
  if (!workstation) {
    const c = fromCli();
    if (c) return c;
  }
  throw new Error('No AWS credentials: set AWS_PROFILE (or AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY), sign in with aws login (or aws sso login), or run on the instance with its role.');
}

function fromCli() {
  try {
    const out = execFileSync(process.env.TP_AWS_CLI ?? 'aws', ['configure', 'export-credentials', '--format', 'process'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30_000 });
    const c = JSON.parse(out);
    if (c.AccessKeyId && c.SecretAccessKey) return { id: c.AccessKeyId, secret: c.SecretAccessKey, token: c.SessionToken };
  } catch {
    /* no CLI, or not signed in */
  }
  return undefined;
}

const sha = (s) => createHash('sha256').update(s).digest('hex');
const hmac = (k, s) => createHmac('sha256', k).update(s).digest();

async function call(target, body) {
  const c = await credentials();
  const url = new URL(endpoint);
  const payload = JSON.stringify(body);
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const day = amzDate.slice(0, 8);
  const headers = { 'content-type': 'application/x-amz-json-1.1', host: url.host, 'x-amz-date': amzDate, 'x-amz-target': `AmazonSSM.${target}`, ...(c.token ? { 'x-amz-security-token': c.token } : {}) };
  const names = Object.keys(headers).sort();
  const canonical = ['POST', url.pathname || '/', '', names.map((n) => `${n}:${headers[n]}`).join('\n') + '\n', names.join(';'), sha(payload)].join('\n');
  const scope = `${day}/${region}/ssm/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${c.secret}`, day), region), 'ssm'), 'aws4_request');
  const signature = createHmac('sha256', key).update(toSign).digest('hex');
  const { host: _h, ...send } = headers;
  const r = await fetch(url, { method: 'POST', headers: { ...send, authorization: `AWS4-HMAC-SHA256 Credential=${c.id}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}` }, body: payload, signal: AbortSignal.timeout(15000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const type = String(j.__type ?? '').split('#').pop();
    const err = new Error(`SSM ${target}: ${type || r.status} ${j.message ?? j.Message ?? ''}`.trim());
    err.type = type;
    throw err;
  }
  return j;
}

const [cmd, arg] = process.argv.slice(2);
try {
  if (cmd === 'list') {
    const out = {};
    let next;
    do {
      const j = await call('GetParametersByPath', { Path: arg, Recursive: false, WithDecryption: true, MaxResults: 10, ...(next ? { NextToken: next } : {}) });
      for (const p of j.Parameters ?? []) out[p.Name.slice(arg.length + 1)] = p.Value;
      next = j.NextToken;
    } while (next);
    process.stdout.write(JSON.stringify(out));
  } else if (cmd === 'put') {
    let value = '';
    for await (const c of process.stdin) value += c;
    await call('PutParameter', { Name: arg, Value: value, Type: 'SecureString', Overwrite: true, Tier: 'Standard' });
    process.stdout.write('{"ok":true}');
  } else if (cmd === 'delete') {
    try {
      await call('DeleteParameter', { Name: arg });
      process.stdout.write('{"deleted":true}');
    } catch (e) {
      if (e.type === 'ParameterNotFound') process.stdout.write('{"deleted":false}');
      else throw e;
    }
  } else throw new Error('usage: aws-ssm.mjs list|put|delete <path>');
} catch (e) {
  process.stderr.write(String(e.message ?? e));
  process.exit(1);
}
