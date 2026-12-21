/**
 * OpenAPI 3.1 and AsyncAPI 3.0 documents generated from the zod contracts.
 * Services serve their own document at /openapi.json; tools/gen-specs.ts writes all of them to disk.
 */
import { z } from 'zod/v4';
import { CONTRACTS_VERSION, SCHEMAS, type ServiceName } from './index.ts';

type JsonObject = Record<string, unknown>;

export function jsonSchemas(): Record<string, JsonObject> {
  const out: Record<string, JsonObject> = {};
  for (const [name, schema] of Object.entries(SCHEMAS)) {
    out[name] = z.toJSONSchema(schema as z.ZodType, { target: 'draft-2020-12', unrepresentable: 'any' }) as JsonObject;
  }
  return out;
}

const ref = (name: keyof typeof SCHEMAS) => ({ $ref: `#/components/schemas/${name}` });
const okJson = (name: keyof typeof SCHEMAS, description: string) => ({
  description,
  content: { 'application/json': { schema: ref(name) } },
});
const unauthorized = { description: 'Missing or wrong bearer token', content: { 'application/json': { schema: ref('ApiError') } } };

/** Every contract as an OpenAPI component; cross-references point at #/components/schemas/<id>. */
function componentSchemas(): Record<string, JsonObject> {
  const reg = z.toJSONSchema(z.globalRegistry, { uri: (id) => `#/components/schemas/${id}`, unrepresentable: 'any' }) as {
    schemas: Record<string, JsonObject>;
  };
  const out: Record<string, JsonObject> = {};
  for (const name of Object.keys(SCHEMAS)) {
    const { $schema: _s, $id: _i, ...rest } = (reg.schemas[name] ?? {}) as JsonObject & { $schema?: string; $id?: string };
    out[name] = rest;
  }
  return out;
}

function components(): JsonObject {
  return {
    schemas: componentSchemas(),
    securitySchemes: { bearer: { type: 'http', scheme: 'bearer', description: 'Per-service token from the instance credential store (ADR-0004).' } },
  };
}

export function openApi(service: ServiceName, version: string): JsonObject {
  const common: JsonObject = {
    '/health': { get: { summary: 'Liveness of this instance', security: [], responses: { 200: okJson('Health', 'Healthy') } } },
    '/v1/instance': { get: { summary: 'Where this instance lives', responses: { 200: okJson('InstanceInfo', 'Instance'), 401: unauthorized } } },
    '/openapi.json': { get: { summary: 'This document', security: [], responses: { 200: { description: 'OpenAPI 3.1' } } } },
  };
  const own: JsonObject =
    service === 'master'
      ? {
          '/': { get: { summary: 'Status page (web URL)', security: [], responses: { 200: { description: 'HTML', content: { 'text/html': {} } } } } },
          '/v1/services': { get: { summary: 'Health of every service in this instance', responses: { 200: okJson('ServicesView', 'Services'), 401: unauthorized } } },
        }
      : {
          '/v1/status': { get: { summary: 'Broker profiles and whether this instance accepts them', responses: { 200: okJson('OrderEngineStatus', 'Status'), 401: unauthorized } } },
        };
  return {
    openapi: '3.1.0',
    info: { title: `trader-platform ${service}`, version, 'x-contracts-version': CONTRACTS_VERSION },
    servers: [{ url: 'http://127.0.0.1:{port}', variables: { port: { default: service === 'master' ? '47510' : '47520', description: 'DEV block; PROD uses 47410/47420' } } }],
    security: [{ bearer: [] }],
    paths: { ...common, ...own },
    components: components(),
  };
}

export function asyncApi(service: ServiceName, version: string): JsonObject {
  return {
    asyncapi: '3.0.0',
    info: { title: `trader-platform ${service} streams`, version, 'x-contracts-version': CONTRACTS_VERSION },
    servers: { local: { host: '127.0.0.1', protocol: 'ws', pathname: '/ws', description: 'Query: channel, token, from (seq), boot (bootId)' } },
    channels: {
      health: {
        address: 'health',
        description: 'Heartbeat every TP_HEARTBEAT_MS (default 1000 ms). Payload: Heartbeat.',
        messages: { event: { payload: ref('StreamEvent') }, reset: { payload: ref('StreamReset') } },
      },
      ...(service === 'master'
        ? {
            market: {
              address: 'market',
              description: 'Live market data for the watch list: trades, coalesced quotes, 1-minute bars, and hub status. Payload: MarketEvent.',
              messages: { event: { payload: ref('StreamEvent') }, reset: { payload: ref('StreamReset') }, data: { payload: ref('MarketEvent') } },
            },
          }
        : {
            orders: {
              address: 'orders',
              description: 'Order updates, fills, positions, account, and broker connection state. Payload: OrdersEvent.',
              messages: { event: { payload: ref('StreamEvent') }, reset: { payload: ref('StreamReset') }, data: { payload: ref('OrdersEvent') } },
            },
          }),
    },
    operations: {
      receiveHealth: { action: 'receive', channel: { $ref: '#/channels/health' } },
      ...(service === 'master'
        ? { receiveMarket: { action: 'receive', channel: { $ref: '#/channels/market' } } }
        : { receiveOrders: { action: 'receive', channel: { $ref: '#/channels/orders' } } }),
    },
    components: { schemas: componentSchemas() },
  };
}
