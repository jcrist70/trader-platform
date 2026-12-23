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
- Browsers: a service accepts cross-origin requests and WebSocket connections only from origins it names. The order engine names its own instance's master, so the desk page served by the master can trade directly while the master never relays an order (from 0.5.0).
- Each service has its own 256-bit token in its instance's credential namespace; one service's token does not open the other, and DEV tokens do not open PROD.
- Tokens are stored behind a `SecretStore` interface: a 0600 file in revs 0.1.0–0.2.0, the OS credential store from 0.3.0.
- Credentials (from 0.3.0): the OS credential store, per-instance namespaces, and per-service scopes (ADR-0010). TLS on loopback with a per-instance local CA moves to R2 with the apps (decided 2026-12-22): a browser does not trust a local CA without changing the system trust store, which would break the quick-dev desk in a browser; the apps can pin the CA themselves.
- Later: per-client tokens with scopes; only the app's Live workspace and tradeAgent's broker mode get `orders:write`.

## Consequences

- Any tool, script, or model client can use the platform through the published documents.
- The specs cannot drift from the code because both come from the same schemas, and a test checks that every reference in them resolves.
