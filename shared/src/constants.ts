// Shared constants for Assembly Point (D10 thresholds fixed before held-out runs).
export const ROLES = ["owner", "family", "sitter"] as const;
export type Role = (typeof ROLES)[number];

/** Sensitivity levels. Mapping to roles: household = owner+family+sitter (Ask only), family = owner+family, owner_only = owner. */
export const SENSITIVITIES = ["household", "family", "owner_only"] as const;
export type Sensitivity = (typeof SENSITIVITIES)[number];

export const CAN_READ_SENSITIVITY: Record<Role, readonly Sensitivity[]> = {
  owner: ["household", "family", "owner_only"],
  family: ["household", "family"],
  sitter: ["household"],
};

export const THRESHOLDS = {
  /** Jev `satisfies` must be >= this to allow MET. */
  jevSatisfiesMet: 0.85,
  /** Jev `contradiction` must be <= this to allow MET. */
  jevContradictionMax: 0.1,
  /** Jev `satisfies` <= this marks UNMET (when deterministic checks passed). */
  jevSatisfiesUnmetMax: 0.2,
  /** Ask: Jev `supported` must be >= this. */
  askSupportedMin: 0.85,
  /** Ask: Jev `answers_question` must be >= this. */
  askAnswersQuestionMin: 0.8,
  /** Ask: minimum Pinecone match score for a chunk to be considered. */
  askRetrievalMinScore: 0.35,
  /** Contacts must be verified within this many days. */
  contactVerifiedDays: 365,
  /** Watch warns when a document expires within this many days. */
  docExpiryWarnDays: 60,
  /** Passport must be valid at least this many months after return date. */
  passportMonthsAfterReturn: 6,
} as const;

export const RATE_LIMIT_DEFAULTS = {
  voicePerHourPerIp: 20,
  voiceGlobalPerDay: 300,
  speakPerHourPerIp: 60,
  speakGlobalPerDay: 600,
  askPerHourPerIp: 20,
  askGlobalPerDay: 300,
  drillPerHourPerIp: 30,
  drillGlobalPerDay: 400,
  uploadPerHourPerIp: 10,
  uploadGlobalPerDay: 100,
  llmGlobalPerDay: 400,
} as const;

export const DEMO_HOUSEHOLD_NAME = "The Alvarez House";
export const DEMO_OWNER_NAME = "Maya";
export const DEMO_SITTER_NAME = "Jules";

export const MAX_DOC_BYTES = 1024 * 1024; // 1 MB
export const MAX_AUDIO_BYTES = 2 * 1024 * 1024; // 2 MB
export const MAX_AUDIO_SECONDS = 60;
export const ALLOWED_DOC_EXTENSIONS = [".txt", ".md", ".html", ".htm", ".json", ".csv"] as const;
export const UNPARSED_DOC_EXTENSIONS = [".pdf", ".png", ".jpg", ".jpeg", ".webp"] as const;

export const APP_NAME = "Assembly Point";
export const APP_IDENTITY =
  "Assembly Point runs fire drills for your family's worst days — the hospital week, the power cut, the sitter locked out — and fixes what would fail before it happens.";
export const APP_SHORT_LINE = "It's the fire drill your family never runs.";

export const BOX_FOLDERS = {
  rootName: "Assembly Point",
  vault: "Vault",
  records: "Records",
  drills: "Drills",
  cards: "Cards",
} as const;

export const SAFE_REFUSAL_MEDICAL_LEGAL =
  "I only repeat what's in the house's book. For an emergency call 911; for medical or legal advice, call a clinician or a professional.";

/** Box-backed access record created when the sitter role is activated (cited as evidence by access requirements). */
export const ACCESS_RECORD_TEXT =
  "Active roles: sitter (Jules), family (Dev), owner (Maya). Access record: Jules has active sitter access to the house plan and emergency card, and can ask the house questions about the home, pets and emergency information. Dev has active family access to the house plan.";
