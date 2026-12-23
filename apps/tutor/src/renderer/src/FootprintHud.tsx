import type { FootprintBar } from "@tt/shared";

function fmtVol(v: number): string {
  const a = Math.abs(v);
  if (a >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (a >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return String(Math.round(v));
}

export type FootprintHudProps = {
  fp: FootprintBar | null;
  visible: boolean;
};

/** Elegant FP–style HUD (last bar). Data is SIP tick-rule — not TV Premium request.footprint. */
export function FootprintHud({ fp, visible }: FootprintHudProps) {
  if (!visible) return null;
  return (
    <div className="fpHud" aria-live="polite">
      {!fp ? (
        <div className="fpHud__row">
          <span className="fpHud__k">No FP data</span>
          <span className="fpHud__v muted">no SIP prints this bar</span>
        </div>
      ) : (
        <>
          <div className="fpHud__row">
            <span className="fpHud__k">Footprint</span>
            <span className="fpHud__v">CLEAN · tick-rule</span>
          </div>
          <div className="fpHud__row">
            <span className="fpHud__k">Buy</span>
            <span className="fpHud__v fpHud__buy">{fmtVol(fp.buyVol)}</span>
          </div>
          <div className="fpHud__row">
            <span className="fpHud__k">Sell</span>
            <span className="fpHud__v fpHud__sell">{fmtVol(fp.sellVol)}</span>
          </div>
          <div className="fpHud__row fpHud__delta">
            <span className="fpHud__k">Δ</span>
            <span className="fpHud__v">
              {fmtVol(fp.delta)}{" "}
              <small>({fp.deltaPct.toFixed(0)}%)</small>
            </span>
          </div>
          <div className="fpHud__row">
            <span className="fpHud__k">Tot</span>
            <span className="fpHud__v">{fmtVol(fp.totVol)}</span>
          </div>
          <div className="fpHud__row">
            <span className="fpHud__k">Read</span>
            <span className="fpHud__v">
              {fp.absorbLong
                ? "absorb (green/−Δ)"
                : fp.absorbShort
                  ? "absorb (red/+Δ)"
                  : "aligned"}
            </span>
          </div>
        </>
      )}
    </div>
  );
}

export { fmtVol };
