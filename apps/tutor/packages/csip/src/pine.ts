import type { CsipIndicatorFile } from "./tradetutor.js";
import { CSIP_KIND_INDICATOR } from "./kinds.js";
import { pineParityFor } from "./registry.js";

const CSIP_PINE_PREFIX = "// csip:indicator v1 base64=";

export function indicatorToPine(file: CsipIndicatorFile): string {
  const payload = JSON.stringify({
    kind: CSIP_KIND_INDICATOR,
    version: 1,
    indicator: file.indicator,
  });
  const b64 =
    typeof Buffer !== "undefined"
      ? Buffer.from(payload, "utf8").toString("base64")
      : btoa(unescape(encodeURIComponent(payload)));
  const title = file.indicator.displayName ?? file.indicator.id;
  const parity = pineParityFor(file.indicator.id);
  return [
    "//@version=6",
    `${CSIP_PINE_PREFIX}${b64}`,
    `indicator("CSIP ${title}", overlay=true)`,
    `// parity=${parity} id=${file.indicator.id}`,
    "// Add the matching TradingView script from the repo manifest when parity is partial/none.",
  ].join("\n");
}

export function pineToIndicatorJson(source: string): CsipIndicatorFile | null {
  const line = source
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.startsWith(CSIP_PINE_PREFIX));
  if (!line) return null;
  const b64 = line.slice(CSIP_PINE_PREFIX.length).trim();
  try {
    const json =
      typeof Buffer !== "undefined"
        ? Buffer.from(b64, "base64").toString("utf8")
        : decodeURIComponent(escape(atob(b64)));
    const parsed = JSON.parse(json) as CsipIndicatorFile;
    if (parsed.kind !== CSIP_KIND_INDICATOR || !parsed.indicator?.id) return null;
    return parsed;
  } catch {
    return null;
  }
}
