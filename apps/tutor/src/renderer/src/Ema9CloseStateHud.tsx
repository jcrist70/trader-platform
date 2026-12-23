import {
  formatEmaSlope,
  SLOPE_FONT_PX,
  type Ema9CloseStateView,
  type SlopeTone,
} from "./ema9CloseState";

export type Ema9CloseStateHudProps = {
  view: Ema9CloseStateView | null;
  visible: boolean;
};

function toneClass(tone: SlopeTone): string {
  return tone === "up" ? "isUp" : tone === "down" ? "isDown" : "isFlat";
}

/**
 * TradingView `EMA9 Close State Table` — top-right 2×5 HUD.
 * Colors and ON/— labels match the Pine overlay table.
 */
export function Ema9CloseStateHud({ view, visible }: Ema9CloseStateHudProps) {
  if (!visible) return null;
  if (!view || !view.ready) {
    return (
      <div
        className="ema9StateHud"
        data-testid="tt-ema9-close-state"
        aria-live="polite"
      >
        <div className="ema9StateHud__row">
          <span className="ema9StateHud__k">EMA9 STATE</span>
          <span className="ema9StateHud__v muted">{view?.reason ?? "Play to reveal"}</span>
        </div>
      </div>
    );
  }

  const slopePx = SLOPE_FONT_PX[view.settings.slopeFont];
  const longOn = view.longCondition;
  const shortOn = view.shortCondition;

  return (
    <div
      className="ema9StateHud"
      data-testid="tt-ema9-close-state"
      aria-live="polite"
    >
      <div className={`ema9StateHud__row ${longOn ? "isLong" : ""}`}>
        <span className="ema9StateHud__k">LONG</span>
        <span className="ema9StateHud__v">{longOn ? "ON" : "—"}</span>
      </div>
      <div className={`ema9StateHud__row ${shortOn ? "isShort" : ""}`}>
        <span className="ema9StateHud__k">SHORT</span>
        <span className="ema9StateHud__v">{shortOn ? "ON" : "—"}</span>
      </div>
      <div className="ema9StateHud__row">
        <span className="ema9StateHud__k">EMA9 SLOPE</span>
        <span
          className={`ema9StateHud__v ema9StateHud__slope ${toneClass(view.slopeTone)}`}
          style={{ fontSize: `${slopePx}px` }}
        >
          {view.ema9Slope == null ? "—" : formatEmaSlope(view.ema9Slope)}
        </span>
      </div>
      <div className="ema9StateHud__row">
        <span className="ema9StateHud__k">EMA20 SLOPE</span>
        <span
          className={`ema9StateHud__v ema9StateHud__slope ${toneClass(view.ema20SlopeTone)}`}
          style={{ fontSize: `${slopePx}px` }}
        >
          {view.ema20Slope == null ? "—" : formatEmaSlope(view.ema20Slope)}
        </span>
      </div>
      <div className={`ema9StateHud__row ${view.parallel ? "isParallel" : ""}`}>
        <span className="ema9StateHud__k">EMA9/20 PARALLEL</span>
        <span className="ema9StateHud__v">{view.parallel ? "YES" : "—"}</span>
      </div>
    </div>
  );
}
