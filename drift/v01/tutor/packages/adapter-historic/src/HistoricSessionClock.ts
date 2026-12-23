import type { SessionClock } from "@tt/fill-engine";

/** Historic practice: session always open (practice anytime). */
export class HistoricSessionClock implements SessionClock {
  async isSessionOpen(): Promise<boolean> {
    return true;
  }
}
