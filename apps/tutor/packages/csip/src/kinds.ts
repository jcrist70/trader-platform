export const CSIP_KIND_INDICATOR = "csip.indicator" as const;
export const CSIP_KIND_SET = "csip.indicator-set" as const;
export const CSIP_KIND_PACKAGE = "csip.indicator-package" as const;

/** Legacy read aliases */
export const CSIP_KIND_INDICATOR_LEGACY = "csip.indicator-study" as const;
export const CSIP_KIND_SET_LEGACY = "csip.indicator-bundle" as const;

export type CsipKind =
  | typeof CSIP_KIND_INDICATOR
  | typeof CSIP_KIND_SET
  | typeof CSIP_KIND_PACKAGE;
