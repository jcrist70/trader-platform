/** Said the same everywhere a test is shown. On its own: the community page shows tests and carries no strategy code. */
import type { StrategyResult } from "@tp/contracts";

/** What the fills of a test were (0.42.0), in a sentence. Before that, every one was a candle's open less a cent. */
export const fillsOf = (r: StrategyResult): string => {
  const f = r.fills;
  const open = `the candle's open less $${r.cost} a share, half an assumed spread of $${r.cost * 2}`;
  if (!f) return `filled at the next candle's open less $${r.cost} a share each way, before 0.42.0: test it again for the recorded bid and ask`;
  const how = f.quoted === f.of ? "filled when the next candle opened, buys at the recorded ask and sales at the recorded bid" : f.quoted ? `filled when the next candle opened, ${f.quoted} of ${f.of} at the recorded bid or ask, the others at ${open}` : `filled at ${open}: no quotes are stored for these days`;
  return `${how}. No fees are counted`;
};
