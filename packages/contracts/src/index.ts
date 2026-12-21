/**
 * @tp/contracts — every boundary in the platform, defined once.
 *
 * Services and apps depend on these schemas, never on each other's code (ADR-0005, P5).
 * The same schemas generate OpenAPI, AsyncAPI, and JSON Schema (tools/gen-specs.ts).
 */
import { z } from 'zod/v4';

/** Version of the contract set. Bumped when any schema changes shape. */
export const CONTRACTS_VERSION = '0.1.0';

// ---------------------------------------------------------------- identity

export const Mode = z.enum(['prod', 'dev', 'test']).meta({
  id: 'Mode',
  description: 'Instance mode. PROD, DEV, and TEST run side by side without sharing ports, credentials, journals, records, or configuration (ADR-0002).',
});
export type Mode = z.infer<typeof Mode>;

export const ServiceName = z.enum(['master', 'order-engine']).meta({
  id: 'ServiceName',
  description: 'The two services (ADR-0001). The order engine alone touches money.',
});
export type ServiceName = z.infer<typeof ServiceName>;

export const Source = z
  .object({ service: ServiceName, mode: Mode })
  .meta({ id: 'Source', description: 'Who produced an event. Every event carries its source (P6).' });
export type Source = z.infer<typeof Source>;

// ---------------------------------------------------------------- health and instance

export const Health = z
  .object({
    ok: z.boolean(),
    service: ServiceName,
    mode: Mode,
    version: z.string(),
    contracts: z.string(),
    bootId: z.string().describe('Changes on every start; clients use it to detect a restart.'),
    startedAt: z.string().describe('ISO time of this boot.'),
    uptimeMs: z.number().int().nonnegative(),
    pid: z.number().int().positive(),
  })
  .meta({ id: 'Health', description: 'Liveness of one service instance. Open on loopback without a token.' });
export type Health = z.infer<typeof Health>;

export const InstanceInfo = z
  .object({
    service: ServiceName,
    mode: Mode,
    root: z.string().describe('Instance root folder.'),
    port: z.number().int().nonnegative(),
    keychainNamespace: z.string(),
    bootId: z.string(),
    version: z.string(),
  })
  .meta({ id: 'InstanceInfo', description: 'Where this instance lives. Requires a token.' });
export type InstanceInfo = z.infer<typeof InstanceInfo>;

/** Written to `<root>/run/<service>.json` after listen, so clients and the status page can find a service. */
export const ServiceRecord = z
  .object({
    service: ServiceName,
    mode: Mode,
    pid: z.number().int().positive(),
    port: z.number().int().positive(),
    bootId: z.string(),
    startedAt: z.string(),
    version: z.string(),
  })
  .meta({ id: 'ServiceRecord', description: 'Discovery record for a running service.' });
export type ServiceRecord = z.infer<typeof ServiceRecord>;

export const ServicesView = z
  .object({
    mode: Mode,
    services: z.array(
      z.object({
        service: ServiceName,
        running: z.boolean(),
        health: Health.optional(),
        error: z.string().optional(),
      }),
    ),
  })
  .meta({ id: 'ServicesView', description: 'The master’s view of every service in its instance.' });
export type ServicesView = z.infer<typeof ServicesView>;

// ---------------------------------------------------------------- broker profiles (order engine)

export const AccountKind = z.enum(['paper', 'live']).meta({ id: 'AccountKind' });
export type AccountKind = z.infer<typeof AccountKind>;

export const BrokerProfile = z
  .strictObject({
    id: z.string().min(1),
    broker: z.literal('alpaca'),
    account: AccountKind,
    keychainRef: z.string().describe('Reference to the Keychain item holding the trading keys. Never the key itself.'),
  })
  .meta({ id: 'BrokerProfile', description: 'A broker account the order engine may trade (configuration object).' });
export type BrokerProfile = z.infer<typeof BrokerProfile>;

export const ProfileStatus = z
  .object({
    id: z.string(),
    account: AccountKind,
    accepted: z.boolean(),
    reason: z.string().optional(),
  })
  .meta({ id: 'ProfileStatus', description: 'Whether this instance accepts a profile. DEV and TEST refuse live accounts (ADR-0002).' });
export type ProfileStatus = z.infer<typeof ProfileStatus>;

export const OrderEngineStatus = z
  .object({ profiles: z.array(ProfileStatus) })
  .meta({ id: 'OrderEngineStatus' });
export type OrderEngineStatus = z.infer<typeof OrderEngineStatus>;

// ---------------------------------------------------------------- streams (WSS)

export const Heartbeat = z
  .object({ uptimeMs: z.number().int().nonnegative() })
  .meta({ id: 'Heartbeat', description: 'Payload of the health channel.' });
export type Heartbeat = z.infer<typeof Heartbeat>;

export const StreamEvent = z
  .object({
    kind: z.literal('event'),
    channel: z.string(),
    seq: z.number().int().positive().describe('Monotonic within one boot of the producing service.'),
    bootId: z.string(),
    ts: z.string(),
    source: Source,
    data: z.unknown(),
  })
  .meta({ id: 'StreamEvent', description: 'One event on a channel. Reconnecting clients resume from their last seq (P2).' });
export type StreamEvent = z.infer<typeof StreamEvent>;

export const StreamReset = z
  .object({
    kind: z.literal('reset'),
    channel: z.string(),
    bootId: z.string(),
    reason: z.enum(['new-boot', 'gap']),
    firstSeq: z.number().int().nonnegative().describe('Lowest seq still available; 0 if none yet.'),
    source: Source,
  })
  .meta({ id: 'StreamReset', description: 'Sent when a client cannot resume (the service restarted, or the requested seq fell out of the buffer).' });
export type StreamReset = z.infer<typeof StreamReset>;

export const StreamMessage = z.discriminatedUnion('kind', [StreamEvent, StreamReset]).meta({ id: 'StreamMessage' });
export type StreamMessage = z.infer<typeof StreamMessage>;

// ---------------------------------------------------------------- errors

export const ApiError = z
  .object({ error: z.string(), detail: z.string().optional() })
  .meta({ id: 'ApiError' });
export type ApiError = z.infer<typeof ApiError>;

/** Every named schema, for spec generation. */
export const SCHEMAS = {
  Mode,
  ServiceName,
  Source,
  Health,
  InstanceInfo,
  ServiceRecord,
  ServicesView,
  AccountKind,
  BrokerProfile,
  ProfileStatus,
  OrderEngineStatus,
  Heartbeat,
  StreamEvent,
  StreamReset,
  StreamMessage,
  ApiError,
} as const;

export { z };
