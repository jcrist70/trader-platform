import type { SessionAssistView } from "./sessionAssist";
import { formatSignedPp } from "./sessionAssist";
import { RECLAIM_PRIOR_SOURCE } from "./sessionAssistPrior";

export type SessionAssistHudProps = {
  assist: SessionAssistView | null;
  visible: boolean;
};

function fmtVol(n: number): string {
  const a = Math.abs(n);
  if (a >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (a >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

function fmtPx(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return n >= 1 ? n.toFixed(2) : n.toFixed(4);
}

function fmtDelta(row: { delta: number } | null | undefined): string {
  if (!row) return "—";
  return `Δ ${fmtVol(row.delta)}`;
}

function levelKey(id: string, retired: boolean): string {
  const base = id === "open" ? "open" : id === "ovnVwap" ? "ovnVWAP" : "EMA100";
  return retired ? `${base}†` : base;
}

/**
 * Compact session-assist tape. Width is capped so it does not eat the open.
 */
export function SessionAssistHud({ assist, visible }: SessionAssistHudProps) {
  if (!visible) return null;
  if (!assist || !assist.ready) {
    return (
      <div className="assistHud" data-testid="tr-session-assist" aria-live="polite">
        <div className="assistHud__row">
          <span className="assistHud__k">assist</span>
          <span className="assistHud__v muted">{assist?.reason ?? "Waiting for closed RTH bars"}</span>
        </div>
      </div>
    );
  }

  const validClass =
    assist.invalidationState === "valid"
      ? "isValid"
      : assist.invalidationState === "invalid"
        ? "isInvalid"
        : "isPending";

  const liveFail = assist.pullbackFails.find((f) => f.live) ?? assist.pullbackFails.at(-1) ?? null;
  const takenCount = assist.pullbackFails.filter((f) => f.realized === "taken").length;
  const header = assist.priorLabel.includes("not ")
    ? assist.priorLabel
    : `${RECLAIM_PRIOR_SOURCE.symbol} ${RECLAIM_PRIOR_SOURCE.nSessions}s`;

  return (
    <div className="assistHud" data-testid="tr-session-assist" aria-live="polite">
      <div className="assistHud__row">
        <span className="assistHud__k">assist</span>
        <span className="assistHud__v muted">{header}</span>
      </div>

      {assist.levels.map((lv) => (
        <div className="assistHud__row" key={lv.id}>
          <span className="assistHud__k">{levelKey(lv.id, lv.retired)}</span>
          <span className="assistHud__v">
            {lv.price == null ? "n/a" : fmtPx(lv.price)} #{lv.failCount} {lv.odds.nextFailPct.toFixed(0)}%
            {lv.odds.deltaPp != null ? ` ${formatSignedPp(lv.odds.deltaPp)}` : ""}
          </span>
        </div>
      ))}

      {assist.openRetired && assist.liveMagnet ? (
        <div className="assistHud__row assistHud__retire">
          <span className="assistHud__k">fight</span>
          <span className="assistHud__v">{fmtPx(assist.liveMagnet.price)}</span>
        </div>
      ) : null}

      {liveFail ? (
        <div className="assistHud__row">
          <span className="assistHud__k">PB</span>
          <span className="assistHud__v">
            #{liveFail.n}/{assist.pullbackFails.length} {fmtPx(liveFail.price)}
            {liveFail.leftoverP50 != null ? ` p50+${liveFail.leftoverP50.toFixed(1)}%` : ""}
            {takenCount ? ` ${takenCount}×TAKEN` : ""}
          </span>
        </div>
      ) : null}

      <div className="assistHud__row">
        <span className="assistHud__k">OTF</span>
        <span className="assistHud__v">
          {assist.otf.state === "none"
            ? "none"
            : assist.otf.state === "broken"
              ? "broke"
              : `${assist.otf.state}×${assist.otf.k} ${fmtPx(assist.otf.trail)}${
                  assist.otf.pNextPct != null ? ` P${assist.otf.pNextPct.toFixed(0)}%` : ""
                }`}
        </span>
      </div>

      {assist.remaining ? (
        <div className="assistHud__row">
          <span className="assistHud__k">ext</span>
          <span className="assistHud__v">
            {assist.remaining.p25.toFixed(1)}/{assist.remaining.p50.toFixed(1)}/
            {assist.remaining.p75.toFixed(1)}%
          </span>
        </div>
      ) : (
        <div className="assistHud__row">
          <span className="assistHud__k">ext</span>
          <span className="assistHud__v muted">off side</span>
        </div>
      )}

      <div className="assistHud__row">
        <span className="assistHud__k">DV</span>
        <span className="assistHud__v">
          {fmtDelta(assist.dualVol.open)}
          {assist.dualVol.bounce ? ` / ${fmtDelta(assist.dualVol.bounce)}` : ""}
        </span>
      </div>

      <div className={`assistHud__inv ${validClass}`}>
        <div className="assistHud__invRule">{assist.invalidationState.toUpperCase()}</div>
        <div className="assistHud__invWhy">{assist.invalidationWhy}</div>
      </div>
    </div>
  );
}
