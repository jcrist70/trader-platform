/**
 * A stand-in for AWS SSM Parameter Store (0.21.0), run as its own process: it checks every request's Signature v4
 * against CREDS, and keeps parameters in memory. Prints its port; GET /__state shows what it holds.
 */
import { createHash, createHmac } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';

export const CREDS = { AWS_ACCESS_KEY_ID: 'AKIDEXAMPLE', AWS_SECRET_ACCESS_KEY: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', AWS_REGION: 'us-east-1' };

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop()!)) {
  const params = new Map<string, { value: string; type: string }>();
  const server = createServer((req: IncomingMessage, res) => {
    if (req.url === '/__state') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(Object.fromEntries(params)));
    }
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const h = req.headers;
      const auth = String(h.authorization ?? '');
      const m = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/ssm\/aws4_request, SignedHeaders=([^,]+), Signature=([0-9a-f]{64})$/.exec(auth);
      const fail = (status: number, type: string) => {
        res.writeHead(status, { 'content-type': 'application/x-amz-json-1.1' });
        res.end(JSON.stringify({ __type: type, message: type }));
      };
      if (!m || m[1] !== CREDS.AWS_ACCESS_KEY_ID) return fail(403, 'UnrecognizedClientException');
      const names = m[4]!.split(';');
      const canonical = ['POST', '/', '', names.map((n) => `${n}:${h[n]}`).join('\n') + '\n', names.join(';'), createHash('sha256').update(raw).digest('hex')].join('\n');
      const scope = `${m[2]}/${m[3]}/ssm/aws4_request`;
      const toSign = ['AWS4-HMAC-SHA256', h['x-amz-date'], scope, createHash('sha256').update(canonical).digest('hex')].join('\n');
      const k = [m[2]!, m[3]!, 'ssm', 'aws4_request'].reduce<Buffer | string>((key, part) => createHmac('sha256', key).update(part).digest(), `AWS4${CREDS.AWS_SECRET_ACCESS_KEY}`);
      if (createHmac('sha256', k).update(toSign).digest('hex') !== m[5]) return fail(403, 'SignatureDoesNotMatch');
      const target = String(h['x-amz-target']).replace('AmazonSSM.', '');
      const body = JSON.parse(raw) as Record<string, unknown>;
      if (target === 'PutParameter') {
        params.set(String(body.Name), { value: String(body.Value), type: String(body.Type) });
        res.writeHead(200, { 'content-type': 'application/x-amz-json-1.1' });
        return res.end(JSON.stringify({ Version: 1 }));
      }
      if (target === 'DeleteParameter') {
        if (!params.delete(String(body.Name))) return fail(400, 'ParameterNotFound');
        res.writeHead(200, { 'content-type': 'application/x-amz-json-1.1' });
        return res.end('{}');
      }
      if (target === 'GetParametersByPath') {
        const path = String(body.Path);
        const all = [...params.entries()].filter(([n]) => n.startsWith(`${path}/`) && !n.slice(path.length + 1).includes('/'));
        const start = Number(body.NextToken ?? 0);
        const page = all.slice(start, start + 10);
        res.writeHead(200, { 'content-type': 'application/x-amz-json-1.1' });
        return res.end(JSON.stringify({ Parameters: page.map(([Name, p]) => ({ Name, Value: p.value, Type: p.type })), ...(start + 10 < all.length ? { NextToken: String(start + 10) } : {}) }));
      }
      fail(400, 'InvalidAction');
    });
  });
  server.listen(0, '127.0.0.1', () => process.stdout.write(`${(server.address() as { port: number }).port}\n`));
}
