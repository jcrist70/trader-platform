/**
 * The order scenarios every engine is run through (0.11.1, ADR-0017). Data only: the same scenario drives
 * Trader v01's order engine, the tutor's fill engine and the agent's fill engine through one scripted broker,
 * so any difference in what they send or record is a difference in their rules.
 *
 * Prices are dollars; a quote is [bid, ask]. Steps run in order after the entry is placed:
 *   { quote }      the book moves (engines with a tolerance watch may cancel)
 *   { fill }       the broker fills the entry up to this many shares in total, at its limit
 *   'exit'         the operator exits the position (Trader: Sell or Cover on the row; tutor, agent: Flatten)
 *   'exit twice'   two exit clicks at once
 */
export type Q = [bid: number, ask: number];
export type Step = { quote: Q } | { fill: number } | 'exit' | 'exit twice';

export interface Scenario {
  id: string;
  title: string;
  side: 'long' | 'short';
  qty: number;
  tol: number;
  allowPartialFill: boolean;
  /** The book the operator clicked on. */
  click: Q;
  /** The book when the engine prices the order, if it moved after the click. */
  atSubmit?: Q;
  /** Whether the session is open (the engine's clock port). */
  open?: boolean;
  steps: Step[];
  /** Shares the broker reports holding when an exit is priced, if not what was filled. */
  brokerHolds?: number;
}

export const SCENARIOS: Scenario[] = [
  {
    id: 'entry-fill-exit',
    title: 'Long entry fills; exit',
    side: 'long',
    qty: 100,
    tol: 0.02,
    allowPartialFill: false,
    click: [15.0, 15.01],
    steps: [{ fill: 100 }, 'exit'],
  },
  {
    id: 'short-fill-cover',
    title: 'Short entry fills; cover',
    side: 'short',
    qty: 100,
    tol: 0.02,
    allowPartialFill: false,
    click: [15.0, 15.01],
    steps: [{ fill: 100 }, 'exit'],
  },
  {
    id: 'closed',
    title: 'Click while the session is closed',
    side: 'long',
    qty: 100,
    tol: 0.02,
    allowPartialFill: false,
    open: false,
    click: [15.0, 15.01],
    steps: [],
  },
  {
    id: 'tol-two-ticks',
    title: 'Resting long, ask moves two ticks against a one-tick tolerance',
    side: 'long',
    qty: 100,
    tol: 0.01,
    allowPartialFill: true,
    click: [15.0, 15.01],
    steps: [{ quote: [15.01, 15.02] }, { quote: [15.02, 15.03] }],
  },
  {
    id: 'tol-sub-tick',
    title: 'Tolerance of half a cent; ask moves one tick',
    side: 'long',
    qty: 100,
    tol: 0.005,
    allowPartialFill: true,
    click: [15.0, 15.01],
    steps: [{ quote: [15.01, 15.02] }],
  },
  {
    id: 'tol-one-tick-float',
    title: 'Ask moves exactly one tick against a one-tick tolerance, at a price where cents do not add exactly in binary',
    side: 'long',
    qty: 100,
    tol: 0.01,
    allowPartialFill: true,
    click: [14.28, 14.29],
    steps: [{ quote: [14.29, 14.3] }],
  },
  {
    id: 'moved-one-tick-before-submit',
    title: 'Ask moves one tick between the click and the submit; then one more',
    side: 'long',
    qty: 100,
    tol: 0.01,
    allowPartialFill: true,
    click: [15.0, 15.01],
    atSubmit: [15.01, 15.02],
    steps: [{ quote: [15.02, 15.03] }],
  },
  {
    id: 'moved-two-ticks-before-submit',
    title: 'Ask moves two ticks between the click and the submit',
    side: 'long',
    qty: 100,
    tol: 0.01,
    allowPartialFill: true,
    click: [15.0, 15.01],
    atSubmit: [15.02, 15.03],
    steps: [],
  },
  {
    id: 'partial-then-tol',
    title: 'Partial fill of 40, then the ask moves past tolerance',
    side: 'long',
    qty: 100,
    tol: 0.01,
    allowPartialFill: true,
    click: [15.0, 15.01],
    steps: [{ fill: 40 }, { quote: [15.02, 15.03] }],
  },
  {
    id: 'partial-then-exit',
    title: 'Partial fill of 40, rest cancelled by tolerance, then exit',
    side: 'long',
    qty: 100,
    tol: 0.01,
    allowPartialFill: true,
    click: [15.0, 15.01],
    steps: [{ fill: 40 }, { quote: [15.02, 15.03] }, 'exit'],
  },
  {
    id: 'exit-broker-holds-less',
    title: 'Exit when the broker holds 60 of the ledger row’s 100 shares',
    side: 'long',
    qty: 100,
    tol: 0.02,
    allowPartialFill: false,
    click: [15.0, 15.01],
    brokerHolds: 60,
    steps: [{ fill: 100 }, 'exit'],
  },
  {
    id: 'double-exit',
    title: 'Two exit clicks at once',
    side: 'long',
    qty: 100,
    tol: 0.02,
    allowPartialFill: false,
    click: [15.0, 15.01],
    steps: [{ fill: 100 }, 'exit twice'],
  },
];
