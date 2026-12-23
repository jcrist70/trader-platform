/** Mark-to-market each open leg and sum (multi-fill book). */
export function unrealizedPlAllOpens(
  opens: Array<{ side: "long" | "short"; qty: number; entryAvg: number }>,
  quote: { bid: number; ask: number } | null,
): number {
  if (!quote || opens.length === 0) return 0;
  let total = 0;
  for (const leg of opens) {
    const mark = leg.side === "long" ? quote.bid : quote.ask;
    const dir = leg.side === "long" ? 1 : -1;
    total += dir * (mark - leg.entryAvg) * leg.qty;
  }
  return total;
}

export function aggregateOpenPos(
  opens: Array<{ side: "long" | "short"; qty: number; entryAvg: number }>,
): { label: string; totalQty: number } | null {
  if (opens.length === 0) return null;
  const totalQty = opens.reduce((s, r) => s + r.qty, 0);
  const sides = new Set(opens.map((r) => r.side));
  if (sides.size === 1) {
    const side = opens[0]!.side;
    const wavg = opens.reduce((s, r) => s + r.entryAvg * r.qty, 0) / totalQty;
    const legs = opens.length > 1 ? ` · ${opens.length} legs` : "";
    return {
      totalQty,
      label: `Open ${side.toUpperCase()} ${totalQty} · avg ${wavg.toFixed(4)}${legs}`,
    };
  }
  return {
    totalQty,
    label: `Open mixed ${opens.length} legs · qty ${totalQty}`,
  };
}
