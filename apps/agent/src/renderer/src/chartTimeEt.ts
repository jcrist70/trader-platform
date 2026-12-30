import { TickMarkType, type Time } from "lightweight-charts";

/** US equities session clock — EDT in summer, EST in winter. */
export const CHART_TIME_ZONE = "America/New_York";

function unixSecFromTime(time: Time): number | null {
  if (typeof time === "number" && Number.isFinite(time)) return time;
  if (typeof time === "string") {
    const ms = Date.parse(time);
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
  }
  if (time && typeof time === "object" && "year" in time) {
    return Math.floor(Date.UTC(time.year, time.month - 1, time.day, 12) / 1000);
  }
  return null;
}

/** Crosshair time label — America/New_York. */
export function formatChartCrosshairEt(time: Time): string {
  const sec = unixSecFromTime(time);
  if (sec == null) return "";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: CHART_TIME_ZONE,
    day: "2-digit",
    month: "short",
    year: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(sec * 1000));
}

/** Axis tick marks — America/New_York (keep ≤8 chars for Time). */
export function formatChartTickMarkEt(
  time: Time,
  tickMarkType: TickMarkType,
  _locale: string,
): string | null {
  const sec = unixSecFromTime(time);
  if (sec == null) return null;
  const d = new Date(sec * 1000);
  switch (tickMarkType) {
    case TickMarkType.Year:
      return new Intl.DateTimeFormat("en-US", {
        timeZone: CHART_TIME_ZONE,
        year: "numeric",
      }).format(d);
    case TickMarkType.Month:
      return new Intl.DateTimeFormat("en-US", {
        timeZone: CHART_TIME_ZONE,
        month: "short",
      }).format(d);
    case TickMarkType.DayOfMonth:
      return new Intl.DateTimeFormat("en-US", {
        timeZone: CHART_TIME_ZONE,
        day: "numeric",
      }).format(d);
    case TickMarkType.TimeWithSeconds:
      return new Intl.DateTimeFormat("en-US", {
        timeZone: CHART_TIME_ZONE,
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
      }).format(d);
    case TickMarkType.Time:
    default:
      return new Intl.DateTimeFormat("en-US", {
        timeZone: CHART_TIME_ZONE,
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).format(d);
  }
}
