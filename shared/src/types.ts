// Shared types for Assembly Point.
export type Role = "owner" | "family" | "sitter";
export type Sensitivity = "household" | "family" | "owner_only";
export type VerdictStatus = "met" | "unmet" | "unknown";

export type DrillKey =
  | "hospital-overnight"
  | "power-cut"
  | "sitter-locked-out"
  | "phone-stolen"
  | "pipe-burst"
  | "storm-evacuation";

export type RequirementKey = string; // e.g. "D1.1"

export type CheckOutcome = "pass" | "unmet" | "unknown";

export type FixKind =
  | "resolve-conflict"
  | "invite-helper"
  | "verify-contact"
  | "answer-voice"
  | "upload-document"
  | "add-fact";

/**
 * Deterministic checks. "unmet" means a required piece of household readiness is missing/invalid;
 * "unknown" means the book cannot yet tell. MET requires every deterministic check to pass plus
 * retrieval/Jev gates.
 */
export type DeterministicCheck =
  | { type: "docPresent"; nameIncludes: string; onFail: "unmet" | "unknown" }
  | { type: "docContains"; nameIncludes: string; contains: string[]; onFail: "unmet" | "unknown" }
  | {
      type: "docValidAfter";
      nameIncludes: string;
      baseDate: string; // YYYY-MM-DD
      minMonthsAfter: number;
      onFail: "unmet" | "unknown";
    }
  | { type: "activeRole"; role: Role; onFail: "unmet" | "unknown" }
  | {
      type: "noOpenConflict";
      subjectIncludes?: string;
      predicate: string;
      onConflict: "unmet" | "unknown";
    }
  | {
      type: "factValue";
      predicate: string;
      subjectIncludes?: string;
      valueIncludes?: string;
      onFail: "unmet" | "unknown";
    }
  | {
      type: "contactVerifiedWithin";
      subjectIncludes: string;
      days: number;
      onFail: "unmet" | "unknown";
    }
  | {
      type: "contactsVerifiedCount";
      predicate: string;
      minCount: number;
      days: number;
      onFail: "unmet" | "unknown";
    }
  | {
      type: "knowledgeContainsAll";
      keywords: string[];
      docNameIncludes?: string;
      factPredicate?: string;
      onFail: "unmet" | "unknown";
    }
  | {
      type: "handoffField";
      field: "pickup_authorized" | "allergy_epinephrine" | "insurance_card";
      onFail: "unmet" | "unknown";
    };

export interface RequirementSpec {
  key: RequirementKey;
  title: string;
  /** Jev yes/no question: does the evidence satisfy this requirement? */
  jevSatisfies: string;
  /** Jev yes/no question: does the evidence contradict or weaken this requirement? */
  jevContradiction: string;
  /** Pinecone retrieval query for supporting evidence. */
  retrievalQuery: string;
  checks: DeterministicCheck[];
  /** How the owner can close this gap. */
  fixKind: FixKind;
  fixHint: string;
  /** Source guidance citation shown in the UI. */
  source: string;
}

export interface DrillSpec {
  key: DrillKey;
  code: string; // D1..D6
  title: string;
  scenario: string;
  split: "tuning" | "heldout";
  /** True when checks are derived from household/document profile fields rather than fixture-specific literals. */
  portable: boolean;
  requirements: RequirementSpec[];
}

export interface GroundTruthEntry {
  truth: VerdictStatus;
  evidenceDoc: string; // fixture file name in Box (or "none")
  quote?: string;
  reason: string;
  expectedFix?: string;
}

export interface GroundTruthFile {
  version: string;
  household: string;
  splits: { tuning: string[]; heldout: string[] };
  counts: { total: number; met: number; unmet: number; unknown: number };
  requirements: Record<RequirementKey, GroundTruthEntry>;
}

export interface FixtureDocument {
  name: string; // Box file name
  sourcePath: string; // relative to repo root
  category: string;
  sensitivity: Sensitivity;
  expiresOn?: string; // YYYY-MM-DD
  mime: string;
}

export interface FixtureFact {
  document: string; // Box file name (or "hardcoded" for contacts not stored in docs? keep doc-backed)
  subject: string;
  predicate: string;
  value: string;
  quote: string;
  sensitivity: Sensitivity;
  verifiedAt: string; // ISO timestamp
  expiresOn?: string;
}

export interface FixturePeople {
  name: string;
  email: string;
  role: Role;
  active: boolean;
  verifiedAt?: string;
}

export interface FixtureManifest {
  householdName: string;
  people: FixturePeople[];
  documents: FixtureDocument[];
  facts: FixtureFact[];
}

// ---------- API/domain shapes (concrete DB schema lives in server/src/schema.sql) ----------
export interface HelperPreviewView {
  generatedAt: string;
  helperName: string | null;
  helperActive: boolean;
  helperRole: "sitter";
  childName: string | null;
  reachable: {
    contacts: Array<{
      name: string;
      phone: string;
      verifiedAt: string | null;
      fresh: boolean;
      documentName: string | null;
      quote: string | null;
      boxFileId: string | null;
    }>;
    pickup: {
      signed: boolean;
      adults: string[];
      quote: string | null;
      documentName: string | null;
      boxFileId: string | null;
    };
    allergies: Array<{ subject: string; value: string; documentName: string | null; quote: string | null }>;
    epinephrine: {
      locations: Array<{ location: string; documentName: string; boxFileId: string | null; quote: string }>;
      documentName: string | null;
      boxFileId: string | null;
      quote: string | null;
    };
  };
  gated: {
    pickupAuthorization: boolean;
    allergyInfo: boolean;
    epinephrineLocations: boolean;
    hiddenFamilyFacts: number;
    hiddenOwnerOnlyFacts: number;
    hiddenFamilyDocs: number;
    hiddenOwnerOnlyDocs: number;
    omittedConflicts: number;
    pendingPickupClaims: number;
    notes: string[];
  };
  checks: Array<{ key: string; label: string; pass: boolean; detail: string }>;
  sources: string[];
  evaluationNote: string;
  disclosure: string;
}

export interface RecordView {
  documentId: number;
  name: string;
  boxFileId: string | null;
  searchable?: boolean;
  indexed?: boolean;
  reused?: boolean;
  indexingNote?: string;
}

export interface VerdictCitation {
  documentId?: string | number;
  documentName?: string;
  boxFileId?: string;
  quote?: string;
  quoteVerified?: boolean;
  redacted?: boolean;
}

export interface VerdictEvidence {
  documentId?: string | number;
  documentName?: string;
  boxFileId?: string;
  quote?: string;
  quoteVerified?: boolean;
  /** All verified Box citations for multi-source requirements (e.g. D4.2 two required documents). */
  citations?: VerdictCitation[];
  pineconeScore?: number;
  jev?: { satisfies?: number; contradiction?: number };
  ruleHits?: string[];
  redacted?: boolean;
}

export interface VerdictView {
  requirementKey: string;
  title: string;
  status: VerdictStatus;
  rationale: string;
  evidence: VerdictEvidence;
  fixKind?: FixKind;
  fixHint?: string;
  source: string;
}

// ---------- API view shapes shared with the web client ----------
export interface DrillRunSummaryView {
  met: number;
  unmet: number;
  unknown: number;
  total: number;
}

export interface DrillChange {
  requirementKey: string;
  title: string;
  from: VerdictStatus;
  to: VerdictStatus;
}

export interface DrillRunView {
  runId: number;
  drillKey: string;
  title: string;
  startedAt: string;
  finishedAt: string;
  summary: DrillRunSummaryView;
  verdicts: VerdictView[];
  /** Populated by the API: previous run of the same drill (null on first run) and changed verdicts. */
  previousRunId?: number | null;
  changes?: DrillChange[];
}

export interface ArtifactView {
  id: number;
  kind: "ice_card" | "drill_report";
  name: string;
  boxFileId: string | null;
  createdAt: string;
  meta: Record<string, any>;
}

export interface AskCitation {
  documentId: number;
  documentName: string;
  boxFileId: string | null;
  quote: string;
  quoteVerified: boolean;
  pineconeScore: number;
  jev: { supported: number; answers_question: number };
  /** Present for structured handoff answers (deterministic document-field extraction, no model score). */
  extraction?: "structured";
}

export interface AskConflictOption {
  value: string;
  documentName: string | null;
  quote: string | null;
}

export interface AskConflict {
  subject: string;
  predicate: string;
  options: AskConflictOption[];
}

export interface AskResponse {
  status: "answered" | "refused";
  kind?: "unknown" | "safety" | "degraded" | "conflict";
  question: string;
  answer: string;
  refusal?: string;
  citation?: AskCitation | null;
  conflicts?: AskConflict[];
  questionId?: number | null;
  audio?: { contentType: string; base64: string };
  ttsError?: string;
  ms?: number;
  timings?: { retrievalMs?: number; jevMs?: number; ttsMs?: number };
  transcript?: string;
}

export interface QuestionView {
  id: number;
  text: string;
  askedByRole: string;
  askedByName: string | null;
  status: "open" | "answered" | "refused";
  answerText: string | null;
  answerFactId: number | null;
  createdAt: string;
  answeredAt: string | null;
}

export interface DrillCatalogEntry {
  key: string;
  code: string;
  title: string;
  scenario: string;
  split: "tuning" | "heldout";
  portable: boolean;
  requirementCount: number;
  latest: { runId: number; finishedAt: string; summary: DrillRunSummaryView } | null;
}

export type WatchFindingKind = "document_expiring" | "passport_expiry" | "contact_stale" | "open_conflict" | "open_question";
export type WatchSeverity = "urgent" | "warning";

export interface WatchFinding {
  id: string;
  kind: WatchFindingKind;
  severity: WatchSeverity;
  title: string;
  detail: string;
  refId: number;
  daysLeft?: number;
  daysStale?: number;
  hoursOpen?: number;
}

export interface WatchSummary {
  lastRunAt: string | null;
  findingsCount: number | null;
  findings: WatchFinding[];
  lastError: { startedAt: string; message: string } | null;
}

export interface WatchRunView {
  id: number;
  startedAt: string;
  findings: WatchFinding[];
  findingsCount: number;
  emailed: boolean;
  error: string | null;
}

export interface WatchView {
  householdId: number;
  schedule: { cron: string; timezone: string; description: string };
  latest: WatchSummary;
  runs: WatchRunView[];
}

export interface HouseholdView {
  id: number;
  name: string;
  isDemo: boolean;
  viewerRole: Role;
  isDemoSession: boolean;
  people: Array<{ id: number; name: string; role: Role; active: boolean }>;
  counts: { documents: number; facts: number; openQuestions: number };
  demoMode: boolean;
  watch: WatchSummary;
  degraded: Array<{ service: string; detail: string }>;
}

export interface CardSection {
  key: string;
  title: string;
  lines: string[];
  sources: string[];
}

export interface CardView {
  householdName: string;
  generatedAt: string;
  viewerRole: Role;
  viewerName: string;
  isDemoSession: boolean;
  scopeNote: string;
  contacts: Array<{ name: string; phone: string; verifiedAt: string | null; fresh: boolean }>;
  reachUs: string[];
  sections: CardSection[];
  askUrl: string;
  footer: string;
}

export interface ProofMetricRow {
  metric: string;
  assemblyPoint: string;
  staticBaseline: string;
  llmBaseline: string;
  pass: boolean | null;
}

export interface ProofView {
  generatedAt: string;
  commit: string;
  connectors: Array<{ service: string; job: string; configured: boolean; statusNote: string; keyLocation: string }>;
  metrics: ProofMetricRow[];
  decidingTest: {
    tuningPass: boolean;
    heldoutPass: boolean;
    fixflipPass: boolean;
    overallPass: boolean;
    checkedAt: string | null;
    heldoutCommit: string | null;
    missedKeys: string[];
    historyCount: number;
  } | null;
  scope: { summary: string | null; leaks: number | null; attempts: number | null; passed: boolean | null };
  zeroKeys: { forbiddenEnvVars: number; envClean: boolean; fileSummary: string | null; passed: boolean | null };
  voice: { passed: boolean; recordedAt: string; summary: Record<string, any> } | null;
  watch: { lastRunAt: string | null; findingsCount: number | null };
  pins: Record<string, string>;
  thresholds: Record<string, number>;
  spend: { spriteSpendLimitUsd: number; guardrailUsd: number; note: string };
  evidenceLinks: Array<{ label: string; path: string; url: string }>;
  sources: string[];
}

export interface MeView {
  kind: "demo" | "workos";
  role: Role;
  isDemo: boolean;
  demoMode: boolean;
  household: { id: number; name: string; isDemo: boolean };
  person: { id: number | null; name: string; email: string | null };
  expiresAt?: string;
}

export interface PersonView {
  id: number;
  name: string;
  role: Role;
  active: boolean;
  verifiedAt: string | null;
  linked: boolean;
  access: string;
  email?: string | null;
}

export type VaultCategory = "insurance" | "medical" | "school" | "pets" | "identity" | "contacts" | "utilities" | "home" | "other";

export interface DocumentView {
  id: number;
  name: string;
  category: VaultCategory;
  sensitivity: Sensitivity;
  mime: string;
  status: "parsed" | "needs_facts";
  source: "fixture" | "upload" | "record";
  uploadedBy: string | null;
  boxFileId: string | null;
  sha256: string | null;
  hasText: boolean;
  factCount: number;
  expiresOn: string | null;
  expiryState: "none" | "ok" | "soon" | "expired";
  canReprocess: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentsView {
  documents: DocumentView[];
  categories: string[];
  limits: { maxBytes: number; textExtensions: string[]; unparsedExtensions: string[] };
}

export interface FactView {
  id: number;
  subject: string;
  predicate: string;
  value: string;
  category: string | null;
  sensitivity: Sensitivity;
  sourceKind: "document" | "voice" | "text" | "owner" | "seed";
  verifiedAt: string | null;
  expiresOn: string | null;
  expiryState: "none" | "ok" | "soon" | "expired";
  staleness: "verified" | "stale" | "unverified";
  conflict: boolean;
  conflictId: number | null;
  createdAt: string;
  updatedAt: string;
  /** Provenance fields are present for owner/family and omitted for sitter responses. */
  quote?: string | null;
  documentName?: string | null;
  boxFileId?: string | null;
}

export interface ConflictFactView {
  id: number;
  subject: string;
  predicate: string;
  value: string;
  sourceKind: string;
  sensitivity: Sensitivity;
  verifiedAt: string | null;
  createdAt: string;
  quote?: string | null;
  documentName?: string | null;
  boxFileId?: string | null;
}

export interface ConflictView {
  id: number;
  subjectKey: string;
  predicate: string;
  facts: ConflictFactView[];
  createdAt: string;
}

export interface FactsView {
  facts: FactView[];
  conflicts: ConflictView[];
  counts: { active: number; conflicts: number; stale: number };
  canManage: boolean;
  note?: string;
}

export interface UploadExtraction {
  status: "extracted" | "no_facts" | "failed" | "not_text";
  modelUsed?: string;
  ms?: number;
  accepted: number;
  rejected: number;
  warning?: string;
}

export interface UploadResult {
  document: DocumentView;
  extraction: UploadExtraction;
}

export interface PeopleView {
  people: PersonView[];
  roleMatrix: Array<{ role: Role; label: string; can: string[] }>;
  canManage: boolean;
  demo: boolean;
  invitationsEnabled: boolean;
  note?: string;
}
