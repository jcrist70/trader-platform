/// <reference types="vite/client" />
import type { TradeTutorApi } from "@ta/shared";

declare global {
  interface Window {
    tt: TradeTutorApi;
  }
}

export {};
