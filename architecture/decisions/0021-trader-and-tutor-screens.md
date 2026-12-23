# ADR-0021: Trader's and the tutor's screens in the platform, rewired

- **Status:** Accepted (owner: "i want the trader and tutor UI/UX added to the platform … completely isolated from the original code bases"; "Rewire from the start")
- **Date:** 2026-12-22
- **Elements:** app.trader, app.tutor, svc.master, svc.order-engine

## Context

The owner tests Trader v01 and tradeTutor v01 daily and wants to test them on the platform directly, with no question of which code is running. Both are Electron apps whose screens (React renderers) talk to their own main process through one preload API (`window.api`), and whose main process talks to Alpaca itself. The platform fetches market data once, in the master, and sends orders only through the order engine.

## Decision

- **Copies, never the originals.** Each app's renderer, and the shared code it imports, is copied unchanged into `apps/<app>/src` from the folder the owner runs (Trader: `~/Downloads/CURSOR-2026/TRADER-v01`; tutor: `~/Downloads/CURSOR-2026-B/tradeTutor-v01`), with the commit and each file's SHA-256 in `apps/<app>/SOURCE.json`. From then on the copies are the platform's own code; Trader v01 and tradeTutor v01 are only ever read.
- **Rewired, not wrapped.** No Electron and no Alpaca connection in the apps. The same `window.api` the screens were written against is implemented in the browser (`apps/<app>/src/platform/api.ts`) on the platform's services: market data from the master (its market stream, bars, and Trader's buy/sell volume split computed in the master from the day's recording with Trader's own code), account, market clock, lots, pairs and P/L from the order engine. Mapping to the screens' shapes is in pure functions, tested on their own.
- **Served by the master** at `/<app>`, like the desk: the page carries no data and signs in from its URL fragment; `pnpm trader` (and later `pnpm tutor`) opens it. The bundle is built with esbuild (already in the repo through tsx) on first request and again when a source file changes.
- **Orders through the platform's own path first (owner, 0.15.1: "before we replace any rules lets get it working with the simpler platform version and then scrutinize each and every rule from the original before adopting them").** The platform's order engine is the engine from here on. Trader's buttons send through its existing order path, the one the desk uses, with its risk gate and lots: Long and Short as a limit at the price on the button (day order when partial fills are allowed, fill-or-kill when Full only), Sell, Cover and Flatten as the order engine's whole-lot exit at market. None of Trader v01's order rules is applied yet: tolerance on the click and its watch, smart entry, advantage pricing, touch re-pricing, the exit clamp, the double-exit block, and stop loss / take profit (refused, nothing sent) are each reviewed one by one against v01's code and the drift scenarios, and adopted into the order engine only when the owner accepts them. Ledger editing, import and Sync Alpaca have no platform counterpart yet and say so; indicator sets export and import as files in the browser.
- **Extras removed, then reviewed one at a time (owner, 0.15.2: "what we have is working much better than the original trader! Remove the IMM buttons, and the extra features … catalog these so we can work through them one at a time to decide to re-add or not, but with better ui/ux").** IMM, Smart entry (A/B) with 1¢ advantage, Stop / Take profit and Arm exit (with chart exit stamping) are taken out of the screens; they and the order rules not yet applied are listed in `apps/trader/REVIEW.md`, where each decision is recorded before anything is re-added.
- **Named for the platform.** The header and page title read TRADER PLATFORM, so it is never mistaken for Trader v01. Changes to the copied files are listed in `SOURCE.json` (`changedOnPlatform`).
- **The tutor follows the same way (0.16.1)**, on the master's replay and the order engine's `sim` account (ADR-0023): tradeTutor v01's renderer and `@tt/shared`, `@tt/csip` copied from `~/Downloads/CURSOR-2026-B/tradeTutor-v01` (53d3fca) into `apps/tutor`, served at `/tutor` (`pnpm tutor`, DEV). Its controls the platform does not honour yet are in `apps/tutor/REVIEW.md`.

## Consequences

- One codebase to test: the screens the owner knows, on the platform's data and orders.
- Each difference from the original (the ledger is lots and pairs; the account panel's profile is the order engine's) is a visible, tracked step toward parity, not a silent fork.
