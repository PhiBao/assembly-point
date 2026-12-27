import { Db, nowIso } from "../db";
import { DRILLS, getDrill } from "../../../shared/src/drills";
import { THRESHOLDS } from "../../../shared/src/constants";
import type {
  DeterministicCheck,
  DrillKey,
  DrillSpec,
  RequirementSpec,
  Role,
  VerdictCitation,
  VerdictEvidence,
  VerdictStatus,
  VerdictView,
} from "../../../shared/src/types";
import { containsAllKeywords, quoteIsSubstring } from "../../../shared/src/text";
import {
  ConflictRow,
  DocumentRow,
  FactRow,
  PersonRow,
  getHousehold,
  listDocuments,
  listFacts,
  listOpenConflicts,
  listPeople,
  normalizeSubjectKey,
} from "./facts";
import { EvidenceRetriever, SearchContext, buildJevEvidenceState, searchVisibleEvidence } from "./retrieval";
import type { JevQuestionInput } from "./jev";
import type { PineconeMatch } from "./pinecone";
import { logAudit } from "./audit";
import { buildHandoffFromParts, deriveHouseholdProfile, findInsuranceCard, helperNameFromPeople, resolveProfileTokens, type HouseholdProfile } from "./handoff";

export interface DecisionModel {
  ask(state: string, questions: Record<string, JevQuestionInput>): Promise<{ model?: string; answers: Record<string, number>; ms?: number }>;
}

const JEV_SATISFIES_CRITERIA = {
  true: "The evidence explicitly states this, including the exact names, dates and numbers.",
  false: "The evidence does not state it, is missing a required detail, or states the opposite.",
};
const JEV_CONTRADICTION_CRITERIA = {
  true: "The evidence explicitly shows a required fact is missing, wrong, or the opposite.",
  false: "The evidence supports it or says nothing against it.",
};

/**
 * Requirements fixed by creating a generated current-state record (conflict resolution, role access,
 * contact verification, and voice/text answers recorded as facts). For these, a generated record near the
 * top supersedes older source-document text. Document-upload requirements stay document-backed; records
 * never override their documents.
 */
const RECORD_AUTHORITATIVE_FIX_KINDS: ReadonlySet<string> = new Set([
  "resolve-conflict",
  "invite-helper",
  "verify-contact",
  "answer-voice",
  "add-fact",
]);

export interface DrillEngineDeps {
  db: Db;
  retriever?: EvidenceRetriever | null;
  decision?: DecisionModel | null;
  namespaces: { docs: string; facts: string; answers: string; drills: string };
  now?: () => Date;
}

export interface CheckContext {
  docs: DocumentRow[];
  facts: FactRow[];
  people: PersonRow[];
  conflicts: ConflictRow[];
  now: Date;
}

export interface DeterministicResult {
  outcome: "pass" | "unmet" | "unknown";
  hits: string[];
  failures: string[];
}

const DAY_MS = 86400000;

function addMonthsIso(dateStr: string, months: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const base = new Date(Date.UTC(y, m - 1, d));
  const targetMonth = base.getUTCMonth() + months;
  const target = new Date(Date.UTC(base.getUTCFullYear(), targetMonth, base.getUTCDate()));
  // Clamp end-of-month overflow (e.g., Jan 31 + 1 month)
  if (target.getUTCDate() !== base.getUTCDate()) {
    target.setUTCDate(0);
  }
  return target.toISOString().slice(0, 10);
}

function daysSince(iso: string | null, now: Date): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  return (now.getTime() - t) / DAY_MS;
}

function isVerifiedWithin(iso: string | null, days: number, now: Date): boolean {
  const diff = daysSince(iso, now);
  if (diff === null) return false;
  return diff >= -0.01 && diff <= days;
}

function corpusText(ctx: CheckContext, opts: { docNameIncludes?: string; factPredicate?: string }): string {
  const parts: string[] = [];
  for (const d of ctx.docs) {
    if (opts.docNameIncludes && !d.name.toLowerCase().includes(opts.docNameIncludes.toLowerCase())) continue;
    if (d.extracted_text) parts.push(d.extracted_text);
  }
  for (const f of ctx.facts) {
    if (opts.factPredicate && f.predicate !== opts.factPredicate) continue;
    parts.push([f.subject, f.predicate, f.value, f.quote ?? ""].join(" "));
  }
  return parts.join("\n");
}

function failMessage(check: DeterministicCheck): string {
  switch (check.type) {
    case "docPresent":
      return `Missing a document matching “${check.nameIncludes}”.`;
    case "docContains":
      return `The document matching “${check.nameIncludes}” is missing or lacks required details.`;
    case "docValidAfter":
      return `The document matching “${check.nameIncludes}” is missing, has no expiry date, or expires before the required ${check.minMonthsAfter}-month window after ${check.baseDate}.`;
    case "activeRole":
      return `No active ${check.role} has access.`;
    case "noOpenConflict":
      return `Two records conflict for ${check.predicate} and need an owner decision.`;
    case "factValue":
      return `No unambiguous active record for ${check.predicate}.`;
    case "contactVerifiedWithin":
      return `The ${check.subjectIncludes} contact has not been verified within ${check.days} days.`;
    case "contactsVerifiedCount":
      return `Fewer than ${check.minCount} contacts have been verified within ${check.days} days.`;
    case "knowledgeContainsAll":
      return check.onFail === "unknown" ? "Not documented in the book yet." : "A required detail is missing from the book.";
    case "handoffField":
      if (check.field === "pickup_authorized") return "The signed pickup authorization does not name the sitter on duty.";
      if (check.field === "insurance_card") return "No health insurance member card with an insurer, member ID and the child as a dependent was found.";
      return "The sitter handoff is missing allergy or epinephrine location details.";
  }
}

/** Resolve {child}/{helper} tokens in wording using the household's derived profile. */
export function resolveRequirementForProfile(req: RequirementSpec, profile: HouseholdProfile): RequirementSpec {
  const r = (text: string) => resolveProfileTokens(text, profile);
  return {
    ...req,
    title: r(req.title),
    jevSatisfies: r(req.jevSatisfies),
    jevContradiction: r(req.jevContradiction),
    retrievalQuery: r(req.retrievalQuery),
    fixHint: r(req.fixHint),
    checks: req.checks.map((c) => {
      if ((c.type === "noOpenConflict" || c.type === "factValue") && c.subjectIncludes) {
        if (c.subjectIncludes.includes("{child}") && !profile.childName) {
          const { subjectIncludes: _drop, ...rest } = c;
          return rest;
        }
        return { ...c, subjectIncludes: r(c.subjectIncludes).toLowerCase() };
      }
      return c;
    }),
  };
}

export function resolveRequirementTitleForHousehold(db: Db, householdId: number, title: string): string {
  const profile = deriveHouseholdProfile({
    docs: listDocuments(db, householdId),
    people: listPeople(db, householdId),
  });
  return resolveProfileTokens(title, profile);
}

function checkWithProfile(check: DeterministicCheck, ctx: CheckContext): DeterministicCheck {
  if ((check.type === "noOpenConflict" || check.type === "factValue") && check.subjectIncludes?.includes("{")) {
    const profile = deriveHouseholdProfile(ctx);
    if (check.subjectIncludes.includes("{child}") && !profile.childName) {
      const { subjectIncludes: _drop, ...rest } = check;
      return rest;
    }
    return { ...check, subjectIncludes: resolveProfileTokens(check.subjectIncludes, profile).toLowerCase() };
  }
  return check;
}

export function evaluateDeterministicCheck(rawCheck: DeterministicCheck, ctx: CheckContext): { outcome: "pass" | "unmet" | "unknown"; hit: string; failure?: string } {
  const check = checkWithProfile(rawCheck, ctx);
  const fail = (outcome: "unmet" | "unknown"): { outcome: "unmet" | "unknown"; hit: string; failure: string } => ({
    outcome,
    hit: `${check.type}:fail:${outcome}`,
    failure: failMessage(check),
  });
  switch (check.type) {
    case "docPresent": {
      const found = ctx.docs.some((d) => d.name.toLowerCase().includes(check.nameIncludes.toLowerCase()) && (d.extracted_text ?? "").length > 0);
      return found ? { outcome: "pass", hit: `docPresent:${check.nameIncludes}:pass` } : fail(check.onFail);
    }
    case "docContains": {
      const docs = ctx.docs.filter((d) => d.name.toLowerCase().includes(check.nameIncludes.toLowerCase()));
      for (const d of docs) {
        const text = d.extracted_text ?? "";
        if (text && check.contains.every((token) => text.toLowerCase().includes(token.toLowerCase()))) {
          return { outcome: "pass", hit: `docContains:${check.nameIncludes}:pass` };
        }
      }
      return fail(check.onFail);
    }
    case "docValidAfter": {
      const doc = ctx.docs.find((d) => d.name.toLowerCase().includes(check.nameIncludes.toLowerCase()));
      if (!doc || !doc.expires_on) return fail(check.onFail);
      const required = addMonthsIso(check.baseDate, check.minMonthsAfter);
      if (doc.expires_on >= required) return { outcome: "pass", hit: `docValidAfter:${check.nameIncludes}:pass` };
      return fail(check.onFail);
    }
    case "activeRole": {
      const active = ctx.people.some((p) => p.role === check.role && p.active === 1);
      return active ? { outcome: "pass", hit: `activeRole:${check.role}:pass` } : fail(check.onFail);
    }
    case "noOpenConflict": {
      const needle = check.subjectIncludes?.toLowerCase();
      const conflict = ctx.conflicts.find(
        (c) => c.status === "open" && c.predicate === check.predicate && (!needle || c.subject_key.includes(needle)),
      );
      if (!conflict) return { outcome: "pass", hit: `noOpenConflict:${check.predicate}:pass` };
      return {
        outcome: check.onConflict,
        hit: `noOpenConflict:${check.predicate}:fail:${check.onConflict}`,
        failure: failMessage(check),
      };
    }
    case "factValue": {
      const needle = check.subjectIncludes?.toLowerCase();
      const found = ctx.facts.some(
        (f) =>
          f.status === "active" &&
          f.predicate === check.predicate &&
          (!needle || normalizeSubjectKey(f.subject).includes(needle)) &&
          (!check.valueIncludes || f.value.toLowerCase().includes(check.valueIncludes.toLowerCase())),
      );
      return found ? { outcome: "pass", hit: `factValue:${check.predicate}:pass` } : fail(check.onFail);
    }
    case "contactVerifiedWithin": {
      const needle = check.subjectIncludes.toLowerCase();
      const found = ctx.facts.some(
        (f) =>
          f.status === "active" &&
          f.predicate === "emergency_contact" &&
          normalizeSubjectKey(f.subject + " " + f.value).includes(needle) &&
          isVerifiedWithin(f.verified_at, check.days, ctx.now),
      );
      return found ? { outcome: "pass", hit: `contactVerifiedWithin:${check.subjectIncludes}:pass` } : fail(check.onFail);
    }
    case "contactsVerifiedCount": {
      const seen = new Set<string>();
      for (const f of ctx.facts) {
        if (f.status !== "active" || f.predicate !== check.predicate) continue;
        if (!isVerifiedWithin(f.verified_at, check.days, ctx.now)) continue;
        seen.add(normalizeSubjectKey(f.subject));
      }
      return seen.size >= check.minCount
        ? { outcome: "pass", hit: `contactsVerifiedCount:${seen.size}:pass` }
        : {
            outcome: check.onFail,
            hit: `contactsVerifiedCount:${seen.size}:fail:${check.onFail}`,
            failure: `Only ${seen.size} contact(s) verified within ${check.days} days (need ${check.minCount}).`,
          };
    }
    case "knowledgeContainsAll": {
      const text = corpusText(ctx, { docNameIncludes: check.docNameIncludes, factPredicate: check.factPredicate });
      const ok = containsAllKeywords(text, check.keywords);
      if (ok) return { outcome: "pass", hit: `knowledgeContainsAll:${check.keywords.join("+")}:pass` };
      const missing = check.keywords.filter((k) => !containsAllKeywords(text, [k]));
      return {
        ...fail(check.onFail),
        failure: `Missing from the book: ${missing.join(", ")}.`,
      };
    }
    case "handoffField": {
      // Reachability is tested through the same role-filtered handoff a sitter receives.
      const handoff = buildHandoffFromParts(
        { docs: ctx.docs, facts: ctx.facts, people: ctx.people, conflicts: ctx.conflicts },
        "sitter",
        ctx.now,
      );
      if (check.field === "pickup_authorized") {
        const ok = handoff.reachability.helperPickupAuthorized;
        return ok
          ? { outcome: "pass", hit: "handoffField:pickup_authorized:pass" }
          : {
              ...fail(check.onFail),
              failure: handoff.helperName
                ? `The signed pickup authorization does not name ${handoff.helperName[0].toUpperCase() + handoff.helperName.slice(1)}. An owner note alone is not authorization.`
                : "No signed pickup authorization naming the sitter was found.",
            };
      }
      if (check.field === "insurance_card") {
        // Structure-based, name-agnostic: insurer + member ID + child named as dependent.
        const childName = handoff.childName ?? deriveHouseholdProfile(ctx).childName;
        const ins = findInsuranceCard(ctx.docs, childName);
        // A child name can come from the card itself when no other doc names them.
        const effective =
          ins.present
            ? ins
            : (() => {
                const anyCard = findInsuranceCard(ctx.docs, null);
                return anyCard.present ? anyCard : ins;
              })();
        const ok = Boolean(effective.present && effective.memberId && effective.insurer && (effective.dependentName || !childName));
        return ok
          ? { outcome: "pass", hit: "handoffField:insurance_card:pass" }
          : {
              ...fail(check.onFail),
              failure: childName
                ? `No health insurance member card naming ${childName} with an insurer and member ID was found.`
                : "No health insurance member card with an insurer, member ID and dependent was found.",
            };
      }
      const ok = handoff.reachability.allergyInfo && handoff.reachability.epinephrineLocations;
      return ok
        ? { outcome: "pass", hit: "handoffField:allergy_epinephrine:pass" }
        : {
            ...fail(check.onFail),
            failure: !handoff.reachability.allergyInfo
              ? "The sitter handoff has no allergy information."
              : "The sitter handoff has no epinephrine storage locations.",
          };
    }
  }
}

export function evaluateDeterministicChecks(checks: DeterministicCheck[], ctx: CheckContext): DeterministicResult {
  const hits: string[] = [];
  const failures: string[] = [];
  let outcome: "pass" | "unmet" | "unknown" = "pass";
  for (const check of checks) {
    const r = evaluateDeterministicCheck(check, ctx);
    hits.push(r.hit);
    if (r.outcome !== "pass") {
      failures.push(r.failure ?? "check failed");
      if (r.outcome === "unmet") outcome = "unmet";
      else if (outcome !== "unmet") outcome = "unknown";
    }
  }
  return { outcome, hits, failures };
}

function shortQuote(q: string): string {
  const t = q.replace(/\s+/g, " ").trim();
  return t.length > 140 ? `${t.slice(0, 137)}…` : t;
}

export interface EvaluatedRequirement {
  requirement: RequirementSpec;
  status: VerdictStatus;
  rationale: string;
  evidence: VerdictEvidence;
  jevModel?: string;
  ruleHits: string[];
}

type DocCheck = Extract<DeterministicCheck, { type: "docPresent" | "docContains" | "docValidAfter" }>;

function isDocCheck(c: DeterministicCheck): c is DocCheck {
  return c.type === "docPresent" || c.type === "docContains" || c.type === "docValidAfter";
}

/** The document that satisfied a deterministic document check (checks already passed). */
function docForCheck(check: DocCheck, ctx: CheckContext): DocumentRow | undefined {
  const docs = ctx.docs.filter((d) => d.name.toLowerCase().includes(check.nameIncludes.toLowerCase()));
  if (check.type === "docPresent") return docs.find((d) => (d.extracted_text ?? "").length > 0);
  if (check.type === "docContains") {
    return docs.find((d) => {
      const text = d.extracted_text ?? "";
      return text && check.contains.every((token) => text.toLowerCase().includes(token.toLowerCase()));
    });
  }
  return docs.find((d) => d.expires_on && d.expires_on >= addMonthsIso(check.baseDate, check.minMonthsAfter)) ?? docs[0];
}

function syntheticDocMatch(doc: DocumentRow, searchCtx: SearchContext, idPrefix: string, score = 0): PineconeMatch {
  return {
    id: `${idPrefix}-${doc.id}`,
    score,
    text: (doc.extracted_text ?? "").trim(),
    metadata: {
      household_id: doc.household_id,
      generation: searchCtx.generation,
      sensitivity: doc.sensitivity,
      doc_id: String(doc.id),
      doc_name: doc.name,
      category: doc.category,
      kind: doc.source === "record" ? "record" : "doc",
    },
  };
}

export async function evaluateRequirement(
  requirement: RequirementSpec,
  ctx: CheckContext,
  deps: DrillEngineDeps,
  searchCtx: SearchContext,
): Promise<EvaluatedRequirement> {
  const det = evaluateDeterministicChecks(requirement.checks, ctx);
  if (det.outcome !== "pass") {
    return {
      requirement,
      status: det.outcome,
      rationale: det.failures.join(" ") || "Not enough evidence.",
      evidence: { ruleHits: det.hits },
      ruleHits: det.hits,
    };
  }

  // Multi-document requirements (e.g. D4.2 passport + insurance card) need every required source in the
  // decision context and a verified Box citation for each; one top chunk can never satisfy both.
  const requiredDocs: DocumentRow[] = [];
  for (const c of requirement.checks) {
    if (!isDocCheck(c)) continue;
    const doc = docForCheck(c, ctx);
    if (doc && !requiredDocs.some((d) => d.id === doc.id)) requiredDocs.push(doc);
  }
  const multiSource = requiredDocs.length >= 2;

  // Handoff pickup requirements cite the signed authorization document itself (not an older unsigned list).
  let handoffMatch: PineconeMatch | null = null;
  if (requirement.checks.some((c) => c.type === "handoffField" && c.field === "pickup_authorized")) {
    const handoff = buildHandoffFromParts(ctx, "sitter", ctx.now);
    const doc = handoff.pickup.documentId ? ctx.docs.find((d) => d.id === handoff.pickup.documentId) : undefined;
    if (doc && (doc.extracted_text ?? "").trim()) {
      handoffMatch = {
        id: `handoff-doc-${doc.id}`,
        score: 0.99,
        text: (doc.extracted_text ?? "").trim(),
        metadata: {
          household_id: doc.household_id,
          generation: searchCtx.generation,
          sensitivity: doc.sensitivity,
          doc_id: String(doc.id),
          doc_name: doc.name,
          category: doc.category,
          kind: "doc",
        },
      };
    }
  }
  let matches: PineconeMatch[];
  try {
    matches = handoffMatch
      ? [handoffMatch]
      : await searchVisibleEvidence(deps.retriever ?? null, [deps.namespaces.docs], requirement.retrievalQuery, searchCtx, 5);
  } catch {
    return {
      requirement,
      status: "unknown",
      rationale: "The book's search is unavailable right now — I can't call this ready.",
      evidence: { ruleHits: [...det.hits, "retrieval:unavailable"] },
      ruleHits: [...det.hits, "retrieval:unavailable"],
    };
  }
  if (matches.length === 0 && !multiSource) {
    return {
      requirement,
      status: "unknown",
      rationale: "No matching evidence was found in the book — I can't call this ready.",
      evidence: { ruleHits: [...det.hits, "retrieval:no_matches"] },
      ruleHits: [...det.hits, "retrieval:no_matches"],
    };
  }
  if (!deps.decision) {
    return {
      requirement,
      status: "unknown",
      rationale: "The decision check is unavailable — I won't call this ready without it.",
      evidence: { ruleHits: [...det.hits, "decision:unavailable"] },
      ruleHits: [...det.hits, "decision:unavailable"],
    };
  }
  // Keep only evidence close to the top match (relative relevance floor) so unrelated nearest neighbours
  // do not muddy the decision. For record-based requirements (conflict resolution, role access, contact
  // verification), generated records state the current truth and supersede older source-document text when
  // they appear near the top. Document-upload requirements ignore generated records entirely (they are
  // removed before the relative floor is computed) so records can never displace their documents.
  const recordsAllowed = RECORD_AUTHORITATIVE_FIX_KINDS.has(requirement.fixKind);
  const eligibleMatches = recordsAllowed ? matches : matches.filter((m) => m.metadata?.kind !== "record");
  const topScore = eligibleMatches[0]?.score ?? 0;
  const nearTop = eligibleMatches.filter((m, i) => i === 0 || m.score >= topScore * 0.95).slice(0, 3);
  const recordsNearTop = recordsAllowed ? nearTop.filter((m) => m.metadata?.kind === "record") : [];
  let stateMatches: PineconeMatch[];
  if (multiSource) {
    stateMatches = requiredDocs.map((doc) => {
      const found = matches.find((m) => Number(m.metadata?.doc_id) === doc.id);
      return found ?? syntheticDocMatch(doc, searchCtx, "required-doc");
    });
  } else {
    stateMatches = recordsNearTop.length > 0 ? recordsNearTop.slice(0, 2) : nearTop;
  }
  const authoritativeMatch = stateMatches[0] ?? eligibleMatches[0];
  if (stateMatches.length === 0 || !authoritativeMatch) {
    return {
      requirement,
      status: "unknown",
      rationale: "No matching evidence was found in the book — I can't call this ready.",
      evidence: { ruleHits: [...det.hits, "retrieval:no_matches"] },
      ruleHits: [...det.hits, "retrieval:no_matches"],
    };
  }
  const state = buildJevEvidenceState(requirement.title, stateMatches, stateMatches.length);
  let jev: { answers: Record<string, number>; model?: string };
  try {
    jev = await deps.decision.ask(state, {
      satisfies: { instructions: requirement.jevSatisfies, criteria: JEV_SATISFIES_CRITERIA },
      contradiction: { instructions: requirement.jevContradiction, criteria: JEV_CONTRADICTION_CRITERIA },
    });
  } catch {
    return {
      requirement,
      status: "unknown",
      rationale: "The decision check failed — I won't call this ready without it.",
      evidence: { ruleHits: [...det.hits, "decision:unavailable"] },
      ruleHits: [...det.hits, "decision:unavailable"],
    };
  }
  const satisfies = Number(jev.answers.satisfies);
  const contradiction = Number(jev.answers.contradiction);
  if (!Number.isFinite(satisfies) || !Number.isFinite(contradiction)) {
    return {
      requirement,
      status: "unknown",
      rationale: "The decision check returned an unusable answer — not calling this ready.",
      evidence: { ruleHits: [...det.hits, "decision:invalid"] },
      ruleHits: [...det.hits, "decision:invalid"],
    };
  }

  // Citation: every required evidence chunk must be backed by a Box document and verify against its text.
  // Multi-document requirements need one verified citation per required document (all-or-nothing).
  const verified: Array<{ match: PineconeMatch; doc: DocumentRow; quote: string }> = [];
  if (multiSource) {
    for (const doc of requiredDocs) {
      const m = stateMatches.find((x) => Number(x.metadata?.doc_id) === doc.id);
      const raw = (m?.text ?? "").replace(/\s+/g, " ").trim();
      if (!m || !doc.box_file_id || !raw) continue;
      const quote = raw.slice(0, Math.min(240, raw.length));
      if (quoteIsSubstring(quote, doc.extracted_text ?? "")) verified.push({ match: m, doc, quote });
    }
  } else {
    const docId = Number(authoritativeMatch?.metadata?.doc_id);
    const doc = Number.isFinite(docId) ? ctx.docs.find((d) => d.id === docId) : undefined;
    const raw = (authoritativeMatch?.text ?? "").replace(/\s+/g, " ").trim();
    if (doc && doc.box_file_id && raw) {
      const quote = raw.slice(0, Math.min(240, raw.length));
      if (quoteIsSubstring(quote, doc.extracted_text ?? "")) verified.push({ match: authoritativeMatch, doc, quote });
    }
  }
  const citationsOk = multiSource ? verified.length === requiredDocs.length : verified.length >= 1;

  const jevJson = { model: jev.model, answers: { satisfies, contradiction } };
  const evidence: VerdictEvidence = {
    pineconeScore: authoritativeMatch?.score,
    jev: { satisfies, contradiction },
    ruleHits: det.hits,
  };
  if (verified.length > 0) {
    const first = verified[0];
    evidence.documentId = first.doc.id;
    evidence.documentName = first.doc.name;
    evidence.boxFileId = first.doc.box_file_id ?? undefined;
    evidence.quote = first.quote;
    evidence.quoteVerified = true;
    if (multiSource) {
      evidence.citations = verified.map((c) => ({
        documentId: c.doc.id,
        documentName: c.doc.name,
        boxFileId: c.doc.box_file_id ?? undefined,
        quote: c.quote,
        quoteVerified: true,
      }));
    }
  }

  let status: VerdictStatus;
  let rationale: string;
  if (satisfies <= THRESHOLDS.jevSatisfiesUnmetMax) {
    status = "unmet";
    rationale = `The evidence found does not satisfy this requirement (satisfies ${satisfies.toFixed(2)}, contradiction ${contradiction.toFixed(2)}).`;
  } else if (satisfies >= THRESHOLDS.jevSatisfiesMet && contradiction <= THRESHOLDS.jevContradictionMax) {
    if (citationsOk) {
      status = "met";
      if (multiSource) {
        rationale = `Evidence from ${verified.length} Box sources: ${verified
          .map((c) => `“${shortQuote(c.quote)}” — ${c.doc.name}`)
          .join("; ")}. Jev satisfies ${satisfies.toFixed(2)}, contradiction ${contradiction.toFixed(2)}.`;
      } else {
        rationale = `Evidence: “${shortQuote(verified[0].quote)}” — ${verified[0].doc.name}. Jev satisfies ${satisfies.toFixed(2)}, contradiction ${contradiction.toFixed(2)}.`;
      }
    } else {
      status = "unknown";
      rationale = `The decision check was positive, but I couldn't verify a Box citation${
        multiSource ? ` for all ${requiredDocs.length} required sources` : ""
      } — not calling this ready (satisfies ${satisfies.toFixed(2)}, contradiction ${contradiction.toFixed(2)}).`;
      evidence.ruleHits = [...det.hits, "citation:unverified"];
    }
  } else {
    status = "unknown";
    rationale = `Not enough evidence to call this ready (satisfies ${satisfies.toFixed(2)}, contradiction ${contradiction.toFixed(2)}).`;
  }
  return { requirement, status, rationale, evidence, jevModel: jev.model, ruleHits: evidence.ruleHits ?? det.hits };
}

export interface DrillRunSummary {
  met: number;
  unmet: number;
  unknown: number;
  total: number;
}

export interface DrillRunResult {
  runId: number;
  drillKey: DrillKey;
  title: string;
  startedAt: string;
  finishedAt: string;
  summary: DrillRunSummary;
  verdicts: VerdictView[];
}

export interface RunDrillInput {
  householdId: number;
  drillKey: string;
  actor?: string;
  actorRole?: string;
}

export async function runDrill(deps: DrillEngineDeps, input: RunDrillInput): Promise<DrillRunResult> {
  const drill = getDrill(input.drillKey);
  if (!drill) throw new Error(`unknown drill: ${input.drillKey}`);
  const db = deps.db;
  const household = getHousehold(db, input.householdId);
  if (!household) throw new Error("household not found");
  const nowFn = deps.now ?? (() => new Date());
  const started = nowFn();
  const run = db.run("INSERT INTO drill_runs (household_id, drill_key, started_by, started_at) VALUES (?, ?, ?, ?)", input.householdId, drill.key, input.actor ?? null, started.toISOString());
  const runId = run.lastInsertRowid;
  const ctx: CheckContext = {
    docs: listDocuments(db, input.householdId),
    facts: listFacts(db, input.householdId, { activeOnly: true }),
    people: listPeople(db, input.householdId),
    conflicts: listOpenConflicts(db, input.householdId),
    now: started,
  };
  const searchCtx: SearchContext = { householdId: input.householdId, generation: household.generation, role: "owner" };
  const profile = deriveHouseholdProfile(ctx);
  const summary: DrillRunSummary = { met: 0, unmet: 0, unknown: 0, total: drill.requirements.length };
  const verdicts: VerdictView[] = [];
  for (const baseReq of drill.requirements) {
    const req = resolveRequirementForProfile(baseReq, profile);
    const result = await evaluateRequirement(req, ctx, deps, searchCtx);
    summary[result.status] += 1;
    db.run(
      `INSERT INTO verdicts (run_id, household_id, requirement_key, status, rationale, evidence_json, jev_json, rule_hits_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      runId,
      input.householdId,
      req.key,
      result.status,
      result.rationale,
      JSON.stringify(result.evidence),
      JSON.stringify({ model: result.jevModel ?? null, ...(result.evidence.jev ?? {}) }),
      JSON.stringify(result.ruleHits),
    );
    verdicts.push({
      requirementKey: req.key,
      title: req.title,
      status: result.status,
      rationale: result.rationale,
      evidence: result.evidence,
      fixKind: req.fixKind,
      fixHint: req.fixHint,
      source: req.source,
    });
  }
  const finished = nowFn();
  db.run("UPDATE drill_runs SET finished_at = ?, summary_json = ? WHERE id = ?", finished.toISOString(), JSON.stringify(summary), runId);
  logAudit(db, {
    householdId: input.householdId,
    actorKind: "person",
    actorRole: input.actorRole,
    action: "drill.run",
    target: drill.key,
    meta: { runId, ...summary },
  });
  return {
    runId,
    drillKey: drill.key,
    title: drill.title,
    startedAt: started.toISOString(),
    finishedAt: finished.toISOString(),
    summary,
    verdicts,
  };
}

interface VerdictRow {
  id: number;
  run_id: number;
  requirement_key: string;
  status: VerdictStatus;
  rationale: string;
  evidence_json: string;
  jev_json: string | null;
  rule_hits_json: string | null;
}

export function redactVerdictsForRole(verdicts: VerdictView[], docs: DocumentRow[], role: Role): VerdictView[] {
  if (role === "owner") return verdicts;
  const docById = new Map(docs.map((d) => [d.id, d]));
  return verdicts.map((v) => {
    const primaryDoc = v.evidence.documentId !== undefined ? docById.get(Number(v.evidence.documentId)) : undefined;
    const citations = v.evidence.citations ?? [];
    const hasOwnerOnlyCitation = citations.some((c) => {
      const d = c.documentId !== undefined ? docById.get(Number(c.documentId)) : undefined;
      return d?.sensitivity === "owner_only";
    });
    const primaryOwnerOnly = primaryDoc?.sensitivity === "owner_only";
    if (!primaryOwnerOnly && !hasOwnerOnlyCitation) return v;
    const s = v.evidence.jev?.satisfies;
    const c = v.evidence.jev?.contradiction;
    const rationale =
      typeof s === "number" && typeof c === "number"
        ? `Evidence verified in an owner-only document (details visible to the owner). Jev satisfies ${s.toFixed(2)}, contradiction ${c.toFixed(2)}.`
        : "Evidence verified in an owner-only document (details visible to the owner).";
    const redactCitation = (cit: VerdictCitation): VerdictCitation => {
      const d = cit.documentId !== undefined ? docById.get(Number(cit.documentId)) : undefined;
      if (d?.sensitivity !== "owner_only") return cit;
      const { quote, documentName, boxFileId, ...rest } = cit;
      return { ...rest, documentName: "Owner-only document", redacted: true, quoteVerified: true };
    };
    if (primaryOwnerOnly) {
      const { quote, documentName, boxFileId, ...rest } = v.evidence;
      return {
        ...v,
        rationale,
        evidence: {
          ...rest,
          documentName: "Owner-only document",
          redacted: true,
          quoteVerified: true,
          ...(v.evidence.citations ? { citations: v.evidence.citations.map(redactCitation) } : {}),
        },
      };
    }
    return {
      ...v,
      rationale,
      evidence: { ...v.evidence, citations: citations.map(redactCitation) },
    };
  });
}

export function getDrillRun(db: Db, householdId: number, runId: number, viewerRole: Role = "owner"): DrillRunResult | null {
  const row = db.get<{ id: number; drill_key: string; started_at: string; finished_at: string | null; summary_json: string | null }>(
    "SELECT * FROM drill_runs WHERE household_id = ? AND id = ?",
    householdId,
    runId,
  );
  if (!row) return null;
  const drill = getDrill(row.drill_key);
  const verdictRows = db.all<VerdictRow>("SELECT * FROM verdicts WHERE run_id = ? ORDER BY id", runId);
  const profile = deriveHouseholdProfile({ docs: listDocuments(db, householdId), people: listPeople(db, householdId) });
  const byKey = new Map((drill?.requirements ?? []).map((r) => [r.key, resolveRequirementForProfile(r, profile)]));
  let verdicts: VerdictView[] = verdictRows.map((v) => {
    const req = byKey.get(v.requirement_key);
    return {
      requirementKey: v.requirement_key,
      title: req?.title ?? v.requirement_key,
      status: v.status,
      rationale: v.rationale,
      evidence: JSON.parse(v.evidence_json),
      fixKind: req?.fixKind,
      fixHint: req?.fixHint,
      source: req?.source ?? "",
    };
  });
  verdicts = redactVerdictsForRole(verdicts, listDocuments(db, householdId), viewerRole);
  let summary: DrillRunSummary = { met: 0, unmet: 0, unknown: 0, total: verdicts.length };
  try {
    if (row.summary_json) summary = JSON.parse(row.summary_json);
  } catch {
    /* use computed defaults */
  }
  return {
    runId: row.id,
    drillKey: row.drill_key as DrillKey,
    title: drill?.title ?? row.drill_key,
    startedAt: row.started_at,
    finishedAt: row.finished_at ?? row.started_at,
    summary,
    verdicts,
  };
}

export function getLatestDrillRun(db: Db, householdId: number, drillKey: string, viewerRole: Role = "owner"): DrillRunResult | null {
  const row = db.get<{ id: number }>(
    "SELECT id FROM drill_runs WHERE household_id = ? AND drill_key = ? ORDER BY id DESC LIMIT 1",
    householdId,
    drillKey,
  );
  if (!row) return null;
  return getDrillRun(db, householdId, row.id, viewerRole);
}

export function listDrillCatalog(): DrillSpec[] {
  return DRILLS;
}
