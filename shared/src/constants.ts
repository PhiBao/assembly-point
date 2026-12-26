// Shared constants for Assembly Point (filled out in T07/T08).
export const ROLES = ["owner", "family", "sitter"] as const;
export type Role = (typeof ROLES)[number];

export const SENSITIVITIES = ["household", "family", "owner_only", "sitter"] as const;
export type Sensitivity = (typeof SENSITIVITIES)[number];

export const APP_NAME = "Assembly Point";
export const APP_IDENTITY =
  "Assembly Point runs fire drills for your family's worst days — the hospital week, the power cut, the sitter locked out — and fixes what would fail before it happens.";
export const APP_SHORT_LINE = "It's the fire drill your family never runs.";
