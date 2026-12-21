# ADR-0004: Four API surfaces — REST, WSS, web URLs, callbacks — on loopback with per-service tokens

- **Status:** Accepted (owner direction: "REST api is not sufficient WSS, weburls and callbacks must also must be made available"; plan-of-action-r01 §2.5)
- **Date:** 2026-12-21
- **Elements:** if.rest, if.wss, if.web-urls, if.callbacks, if.webhooks, cap.keychain, cap.tls, pkg.contracts, pkg.client

## Decision

Every surface is defined once in `packages/contracts` (zod) and published from it as JSON Schema, OpenAPI 3.1, and AsyncAPI 3.0 (`pnpm specs`).

**REST.** JSON over HTTP. `/health` is open on loopback; everything under `/v1` needs a bearer token. Each service serves its own `/openapi.json`.

**WSS.** `/ws?channel=…&token=…&from=…&boot=…`. Every event carries `channel`, `seq` (per channel, per boot), `bootId`, `ts`, and `source` (service and mode). A client that reconnects with `from` and `boot`:

- same boot, nothing missed from the buffer: gets exactly the events after `from`;
- same boot, events no longer buffered: gets `reset` with reason `gap`, then what is buffered;
- different boot: gets `reset` with reason `new-boot`, then the new boot's events.

**Web URLs.** Each service serves pages for people. The master's status page at `/` is the first. Object views follow under `/v/{trade|finding|segment|run|order|anchor}/{id}`, and the same paths open in the app through a `trader://` scheme.

**Callbacks.** Client handlers in `@tp/client` (`onEvent`, `onReset`, `onState`, and typed handlers such as `onFill` as channels arrive). The client reconnects and resumes by itself. Later in R2: signed outbound webhooks (HMAC, filters, retries, delivery log) and an inbound webhook, off by default, that can only propose an order to the order engine.

**Security.**

- Services bind to 127.0.0.1 only.
- Each service has its own 256-bit token in its instance's credential namespace; one service's token does not open the other, and DEV tokens do not open PROD.
- Rev 0.1.0 keeps tokens in a 0600 file inside a 0700 folder in the instance root, behind a `SecretStore` interface.
- Next in A0: the OS credential store behind the same interface (Keychain on macOS, Credential Manager on Windows; ADR-0009), with trading keys and market-data keys in separate items, each read only by its own service's code; whether the OS also enforces that split is decided with PROD packaging. Then TLS on loopback with a per-instance local CA.
- Later: per-client tokens with scopes; only the app's Live workspace and tradeAgent's broker mode get `orders:write`.

## Consequences

- Any tool, script, or model client can use the platform through the published documents.
- The specs cannot drift from the code because both come from the same schemas, and a test checks that every reference in them resolves.
