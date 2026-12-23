/**
 * `pnpm specs` — write the API contracts to `specs/`: one JSON Schema per contract type, and an
 * OpenAPI 3.1 (REST) and AsyncAPI 3.0 (WSS) document per service. Generated from the zod
 * contracts, so the documents cannot drift from the code. `--out <dir>` writes elsewhere.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ServiceName } from '@tp/contracts';
import { asyncApi, jsonSchemas, openApi } from '@tp/contracts/specs';
import { PLATFORM_VERSION } from '@tp/service-kit';

const outIdx = process.argv.indexOf('--out');
const out = outIdx > 0 ? process.argv[outIdx + 1]! : 'specs';
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'schemas'), { recursive: true });

const write = (file: string, doc: unknown) => writeFileSync(join(out, file), JSON.stringify(doc, null, 2) + '\n');
const written: string[] = [];
for (const [name, schema] of Object.entries(jsonSchemas())) {
  write(`schemas/${name}.json`, schema);
  written.push(`schemas/${name}.json`);
}
for (const svc of ['master', 'order-engine', 'stats'] as ServiceName[]) {
  write(`openapi.${svc}.json`, openApi(svc, PLATFORM_VERSION));
  write(`asyncapi.${svc}.json`, asyncApi(svc, PLATFORM_VERSION));
  written.push(`openapi.${svc}.json`, `asyncapi.${svc}.json`);
}
console.log(JSON.stringify({ out, version: PLATFORM_VERSION, files: written }));
