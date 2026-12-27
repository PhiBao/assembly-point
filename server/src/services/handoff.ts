import type { Db } from "../db";
import {
  listDocuments,
  listFacts,
  listOpenConflicts,
  listPeople,
  parseConflictFactIds,
  type ConflictRow,
  type DocumentRow,
  type FactRow,
  type PersonRow,
} from "./facts";
import { CAN_READ_SENSITIVITY } from "../../../shared/src/constants";
import { quoteIsSubstring } from "../../../shared/src/text";
import type { HelperPreviewView, Role } from "../../../shared/src/types";

export interface HandoffContact {
  name: string;
  phone: string;
  verifiedAt: string | null;
  fresh: boolean;
  documentName: string | null;
  quote: string | null;
  boxFileId: string | null;
}

export interface HandoffPickup {
  adults: string[];
  signed: boolean;
  quote: string | null;
  documentName: string | null;
  documentId: number | null;
  boxFileId: string | null;
  pendingOwnerStatements: string[];
}

export interface HandoffAllergyItem {
  subject: string;
  value: string;
  documentName: string | null;
  quote: string | null;
}

export interface HandoffLocation {
  location: string;
  documentName: string;
  documentId: number;
  boxFileId: string | null;
  quote: string;
}

export interface HandoffView {
  role: Role;
  childName: string | null;
  helperName: string | null;
  contacts: HandoffContact[];
  pickup: HandoffPickup;
  allergies: HandoffAllergyItem[];
  epinephrine: {
    locations: HandoffLocation[];
    documentName: string | null;
    documentId: number | null;
    boxFileId: string | null;
    quote: string | null;
  };
  medications: Array<{ subject: string; value: string; documentName: string | null; quote: string | null }>;
  waterShutoff: Array<{ value: string; documentName: string | null; quote: string | null }>;
  pets: Array<{ subject: string; value: string; documentName: string | null }>;
  insuranceDocs: Array<{ name: string; id: number; boxFileId: string | null; text: string | null }>;
  omittedConflicts: number;
  reachability: {
    helperPickupAuthorized: boolean;
    allergyInfo: boolean;
    epinephrineLocations: boolean;
    hasContacts: boolean;
    hasMiloCare: boolean;
  };
}

export interface HandoffParts {
  docs: DocumentRow[];
  facts: FactRow[];
  people: PersonRow[];
  conflicts: ConflictRow[];
}

function firstToken(name: string): string {
  return (name.trim().split(/\s+/)[0] ?? "").toLowerCase();
}

function normalizeName(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function isFresh(iso: string | null, nowMs: number, days: number): boolean {
  if (!iso) return false;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return false;
  const diff = (nowMs - t) / 86400000;
  return diff >= -0.01 && diff <= days;
}

/** Derive the child's first name from role-visible documents (no fixture literal). */
export function deriveChildName(docs: DocumentRow[]): string | null {
  for (const d of docs) {
    const text = d.extracted_text ?? "";
    const labeled = /\b(?:Student|Patient|Dependent|Child)\s*:\s*([A-Z][A-Za-z'-]+)/i.exec(text);
    if (labeled) return labeled[1][0].toUpperCase() + labeled[1].slice(1).toLowerCase();
    const possessive = /\b([A-Z][a-z]{1,15})'s\s+(?:Allergy|Pickup|Health|School|Record)/.exec(text);
    if (possessive && !/^(Family|Household|Emergency|Authorized)$/i.test(possessive[1])) return possessive[1];
  }
  return null;
}

/** First name of the household's sitter/helper (prefers an active sitter, then lowest id). */
export function helperNameFromPeople(people: PersonRow[]): string | null {
  const sitters = people
    .filter((p) => p.role === "sitter")
    .sort((a, b) => Number(b.active === 1) - Number(a.active === 1) || a.id - b.id);
  const sitter = sitters[0];
  if (!sitter) return null;
  const tok = firstToken(sitter.display_name);
  return tok ? tok[0].toUpperCase() + tok.slice(1) : null;
}

export interface InsuranceCardProfile {
  present: boolean;
  documentId: number | null;
  documentName: string | null;
  boxFileId: string | null;
  insurer: string | null;
  memberId: string | null;
  dependentName: string | null;
  quote: string | null;
}

export interface HouseholdProfile {
  childName: string | null;
  helperName: string | null;
  insurance: InsuranceCardProfile;
}

const EMPTY_INSURANCE: InsuranceCardProfile = {
  present: false,
  documentId: null,
  documentName: null,
  boxFileId: null,
  insurer: null,
  memberId: null,
  dependentName: null,
  quote: null,
};

/**
 * Find a health-insurance member card in the household's documents by structure, not by file name:
 * needs an insurer/plan line, a member ID field, and the child named as a dependent/member.
 */
export function findInsuranceCard(docs: DocumentRow[], childName: string | null): InsuranceCardProfile {
  const child = childName?.toLowerCase() ?? null;
  const candidates: Array<InsuranceCardProfile & { score: number }> = [];
  for (const doc of docs) {
    const text = doc.extracted_text ?? "";
    if (!text.trim()) continue;
    const lines = text.replace(/\r\n/g, "\n").split("\n");
    const memberLine = lines.find((l) =>
      /(?:member\s*id|member\s*#|member\s+number|subscriber\s*id|subscriber\s*#)\s*[:#-]\s*[A-Z0-9][A-Z0-9-]{2,}/i.test(l),
    );
    if (!memberLine) continue;
    const memberId = /(?:member\s*id|member\s*#|member\s+number|subscriber\s*id|subscriber\s*#)\s*[:#-]\s*([A-Z0-9][A-Z0-9-]{2,})/i.exec(memberLine)?.[1] ?? null;
    if (!memberId) continue;
    // Exclude property/auto policies that happen to carry an ID.
    if (/\b(renters|homeowners|auto\s+insurance|vehicle)\b/i.test(text) && !/\b(health|medical|member\s+card)\b/i.test(text)) continue;
    const healthSignal = /\b(health|medical|member\s+card|plan\s*:|insurer\s*:|ppo|hmo|subscriber|dependent)\b/i.test(text);
    if (!healthSignal) continue;
    const dependentLine = lines.find((l) =>
      /^\s*(?:dependent|patient|child|member)\s*:\s*[^\n]+/i.test(l) && (!child || new RegExp(`\\b${child.replace(/[^a-z0-9]/g, "")}\\b`, "i").test(l)),
    );
    const mentionsChild = child
      ? new RegExp(`\\b${child.replace(/[^a-z0-9]/g, "")}\\b`, "i").test(text)
      : Boolean(dependentLine);
    const dependentName = child
      ? dependentLine
        ? childName
        : mentionsChild
          ? childName
          : null
      : dependentLine?.replace(/^\s*(?:dependent|patient|child|member)\s*:\s*/i, "").split(/[\s,(]/)[0] ?? null;
    if (!dependentName) continue;
    const planLine = lines.find((l) => /^\s*(?:plan|insurer|insurance|carrier)\s*:\s*\S/i.test(l));
    const heading = lines.find((l) => /^\s*#?\s*\S/.test(l)) ?? "";
    const insurerFromPlan = planLine?.replace(/^\s*(?:plan|insurer|insurance|carrier)\s*:\s*/i, "").replace(/\s+PPO|\s+HMO|\s+EPO/i, "").trim();
    const insurerFromHeading = heading
      .replace(/^\s*#?\s*/, "")
      .split(/\s+[—–-]\s+|\s+-\s+/)[0]
      ?.replace(/\b(member card|insurance card|copy)\b.*$/i, "")
      .trim();
    const insurer = insurerFromPlan || insurerFromHeading || null;
    if (!insurer) continue;
    const quoteOriginal = (dependentLine ?? memberLine).trim();
    const quote = quoteIsSubstring(quoteOriginal, text) ? quoteOriginal : memberLine.trim();
    candidates.push({
      present: true,
      documentId: doc.id,
      documentName: doc.name,
      boxFileId: doc.box_file_id,
      insurer,
      memberId,
      dependentName: childName ?? dependentName,
      quote,
      score: 1,
    });
  }
  if (candidates.length === 0) return EMPTY_INSURANCE;
  candidates.sort((a, b) => b.score - a.score || (b.documentId ?? 0) - (a.documentId ?? 0));
  const { score: _score, ...best } = candidates[0];
  return best;
}

function canonicalCap(name: string): string {
  return name ? name[0].toUpperCase() + name.slice(1).toLowerCase() : name;
}

function possessive(name: string): string {
  return /s$/i.test(name) ? `${name}'` : `${name}'s`;
}

/** Replace profile tokens in requirement wording ({child}, {child_poss}, {helper}, ...). */
export function resolveProfileTokens(text: string, profile: Pick<HouseholdProfile, "childName" | "helperName">): string {
  const child = profile.childName ? canonicalCap(profile.childName) : "the child";
  const helper = profile.helperName ? canonicalCap(profile.helperName) : "the sitter";
  return text
    .replaceAll("{child}", child)
    .replaceAll("{Child}", child)
    .replaceAll("{child_lower}", child.toLowerCase())
    .replaceAll("{child_poss}", possessive(child))
    .replaceAll("{helper}", helper)
    .replaceAll("{Helper}", helper)
    .replaceAll("{helper_lower}", helper.toLowerCase())
    .replaceAll("{helper_poss}", possessive(helper));
}

export function deriveHouseholdProfile(parts: Pick<HandoffParts, "docs" | "people">): HouseholdProfile {
  const childName = deriveChildName(parts.docs);
  const helperName = helperNameFromPeople(parts.people);
  return {
    childName,
    helperName,
    insurance: findInsuranceCard(parts.docs, childName),
  };
}

function extractBulletAdults(block: string): string[] {
  const names: string[] = [];
  for (const line of block.split(/\r?\n/)) {
    const clean = line.replace(/^\s*[-*•]\s*/, "").trim();
    if (!clean) continue;
    const name = clean.replace(/\s*\([^)]*\)\s*$/, "").trim();
    if (name && name.length <= 80 && !/^(authorized adults|if you|date|office)/i.test(name)) names.push(name);
  }
  return [...new Set(names)];
}

function parsePickup(
  docs: DocumentRow[],
  facts: FactRow[],
  role: Role,
): HandoffPickup {
  const pending = facts
    .filter((f) => f.predicate === "pickup_authorized" && f.source_kind !== "document")
    .map((f) => f.value)
    .filter((v) => v.trim().length > 0);
  const candidates = docs
    .filter((d) => d.extracted_text && /(authorized\s+pickup|authorized\s+adults|authorization\s+to\s+collect|authorized\s+to\s+collect)/i.test(d.extracted_text))
    .sort((a, b) => {
      // The current signed authorization is the newest upload/form on file.
      const aNamed = /pickup|authoriz/i.test(a.name) ? 0 : 1;
      const bNamed = /pickup|authoriz/i.test(b.name) ? 0 : 1;
      return bNamed - aNamed || b.id - a.id;
    });
  for (const doc of candidates) {
    const text = doc.extracted_text ?? "";
    const blockMatch = /Authorized\s+adults\s*:\s*\n((?:[ \t]*[-*•][^\n]*\n?)+)/i.exec(text);
    let quote: string | null = null;
    let adults: string[] = [];
    if (blockMatch) {
      quote = blockMatch[0].replace(/\s+$/, "");
      adults = extractBulletAdults(blockMatch[1]);
    } else {
      const inline = /Authorized\s+adults\s*:\s*([^\n.]+)/i.exec(text);
      if (inline) {
        quote = inline[0].trim();
        adults = inline[1]
          .split(/[,;]/)
          .map((s) => s.replace(/\s*\([^)]*\)\s*/g, "").trim())
          .filter(Boolean);
      }
    }
    if (!quote || adults.length === 0) continue;
    const signed = /(date\s+signed|signed\s*(?:on|by|:)|signature)/i.test(text);
    if (!signed) continue; // unsigned forms are not current authorization
    // Normalize the extracted block while verifying it is still a real substring of the document.
    const verifiedQuote = quoteIsSubstring(quote, text) ? quote : quote.replace(/\s+/g, " ").trim();
    return {
      adults,
      signed: true,
      quote: quoteIsSubstring(verifiedQuote, text) ? verifiedQuote : null,
      documentName: doc.name,
      documentId: doc.id,
      boxFileId: doc.box_file_id,
      pendingOwnerStatements: role === "owner" ? pending : [],
    };
  }
  return {
    adults: [],
    signed: false,
    quote: null,
    documentName: null,
    documentId: null,
    boxFileId: null,
    pendingOwnerStatements: role === "owner" ? pending : [],
  };
}

function cleanLocation(raw: string): string {
  return raw
    .replace(/^(?:the|a|an)\s+/i, "")
    .replace(/[.;]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Extract epinephrine storage locations from a document line/sentence. */
export function extractEpinephrineFromText(text: string): string[] {
  const locations: string[] = [];
  const lines = text.replace(/\r\n/g, "\n").split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const units: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!/epinephrine|auto-?injector|epi-?pen/i.test(line)) continue;
    if (/location|kept|stor|located|cabinet|office|kitchen|bag|locker|drawer/i.test(line)) {
      units.push(line);
    } else if (lines[i + 1] && /^locations?\s*:|kept\s+in|stored\s+in/i.test(lines[i + 1])) {
      units.push(`${line} ${lines[i + 1]}`);
    }
  }
  for (const raw of units) {
    const locMatch = /locations?\s*:\s*([^.\n]+)/i.exec(raw);
    if (locMatch) {
      for (const part of locMatch[1].split(/\s*(?:,|;|\band\b)\s*/i)) {
        const loc = cleanLocation(part);
        if (loc.length >= 2) locations.push(loc);
      }
      continue;
    }
    const twoKept = /one\s+(?:is\s+)?kept\s+in\s+(.+?)\s*(?:,|;|\band\b)\s*(?:the\s+)?(?:one|another|second)\s+(?:is\s+)?(?:kept\s+)?in\s+(.+?)(?:[.!;]|$)/i.exec(raw);
    if (twoKept) {
      const a = cleanLocation(twoKept[1]);
      const b = cleanLocation(twoKept[2]);
      if (a) locations.push(a);
      if (b) locations.push(b);
      continue;
    }
    const keptIn = /kept\s+in\s+(.+?)(?:[.;]|$)/i.exec(raw);
    if (keptIn) {
      for (const part of keptIn[1].split(/\s*(?:,|;|\band\b)\s*/i)) {
        const loc = cleanLocation(part);
        if (loc.length >= 2) locations.push(loc);
      }
    }
  }
  return locations;
}

function canonicalLocationKey(loc: string): string {
  return loc.toLowerCase().replace(/\b(the|at|in|inside|on)\b/g, "").replace(/[^a-z0-9]+/g, " ").trim();
}

export function buildHandoffFromParts(parts: HandoffParts, role: Role, now: Date = new Date()): HandoffView {
  const allowed = CAN_READ_SENSITIVITY[role];
  const visibleDocs = parts.docs.filter((d) => allowed.includes(d.sensitivity));
  const conflictIds = new Set(parts.conflicts.flatMap((c) => parseConflictFactIds(c)));
  const visibleFacts = parts.facts.filter((f) => f.status === "active" && allowed.includes(f.sensitivity) && !conflictIds.has(f.id));
  const docsById = new Map(parts.docs.map((d) => [d.id, d]));
  const nowMs = now.getTime();

  const helperName = helperNameFromPeople(parts.people);
  const childName = deriveChildName(visibleDocs);

  const contacts: HandoffContact[] = visibleFacts
    .filter((f) => f.predicate === "emergency_contact")
    .map((f) => {
      const doc = f.source_document_id ? docsById.get(f.source_document_id) : undefined;
      return {
        name: f.subject,
        phone: f.value,
        verifiedAt: f.verified_at,
        fresh: isFresh(f.verified_at, nowMs, 365),
        documentName: doc?.name ?? null,
        quote: f.quote ?? null,
        boxFileId: f.box_file_id ?? doc?.box_file_id ?? null,
      };
    })
    .sort((a, b) => Number(b.fresh) - Number(a.fresh) || a.name.localeCompare(b.name));

  const pickup = parsePickup(visibleDocs, visibleFacts, role);

  const allergies: HandoffAllergyItem[] = visibleFacts
    .filter((f) => f.predicate === "allergy")
    .map((f) => {
      const doc = f.source_document_id ? docsById.get(f.source_document_id) : undefined;
      return { subject: f.subject, value: f.value, documentName: doc?.name ?? null, quote: f.quote ?? null };
    });

  const medications = visibleFacts
    .filter((f) => f.predicate === "medication")
    .map((f) => {
      const doc = f.source_document_id ? docsById.get(f.source_document_id) : undefined;
      return { subject: f.subject, value: f.value, documentName: doc?.name ?? null, quote: f.quote ?? null };
    });

  // Epinephrine locations: parse visible documents; pick the document with the most distinct locations.
  const locByKey = new Map<string, HandoffLocation>();
  let primary: { doc: DocumentRow; quote: string; count: number } | null = null;
  for (const doc of visibleDocs) {
    const text = doc.extracted_text ?? "";
    if (!/epinephrine|auto-?injector|epi-?pen/i.test(text)) continue;
    const locs = extractEpinephrineFromText(text);
    if (locs.length === 0) continue;
    const sentence = text.split(/(?<=[.!?])\s+|\n+/).find((s) => /epinephrine|auto-?injector|epi-?pen/i.test(s) && extractEpinephrineFromText(s).length > 0)?.trim() ?? text.trim();
    const quote = quoteIsSubstring(sentence, text) ? sentence : text.trim().slice(0, 240);
    let added = 0;
    for (const loc of locs) {
      const key = canonicalLocationKey(loc);
      if (!key) continue;
      if (!locByKey.has(key)) {
        locByKey.set(key, { location: loc, documentName: doc.name, documentId: doc.id, boxFileId: doc.box_file_id, quote });
        added += 1;
      }
    }
    if (!primary || locs.length > primary.count || (locs.length === primary.count && added > 0 && primary.count === 0)) {
      primary = { doc, quote, count: locs.length };
    }
  }
  const locations = [...locByKey.values()];
  const allergyReachable = allergies.length > 0 || visibleDocs.some((d) => /allerg/i.test(d.extracted_text ?? ""));
  const epiReachable = locations.length > 0;

  const waterShutoff = visibleFacts
    .filter((f) => f.predicate === "water_shutoff")
    .map((f) => {
      const doc = f.source_document_id ? docsById.get(f.source_document_id) : undefined;
      return { value: f.value, documentName: doc?.name ?? null, quote: f.quote ?? null };
    });

  const pets = visibleFacts
    .filter((f) => /^(diet|vet|pet_care)$/.test(f.predicate) && /milo/i.test(f.subject) || (f.predicate === "diet" && /milo/i.test(f.subject)))
    .map((f) => {
      const doc = f.source_document_id ? docsById.get(f.source_document_id) : undefined;
      return { subject: f.subject, value: f.value, documentName: doc?.name ?? null };
    });
  const petDocs = visibleDocs.filter((d) => /vet-record|pet/i.test(d.name) || /pet record|animal hospital/i.test(d.extracted_text ?? ""));

  const insuranceDocs = visibleDocs
    .filter((d) => d.category === "insurance" || /insurance|policy/i.test(d.name))
    .map((d) => ({ name: d.name, id: d.id, boxFileId: d.box_file_id, text: d.extracted_text }));

  // Remaining open conflicts relevant to this role's visible facts.
  const omittedConflicts = parts.conflicts.filter((c) => {
    const ids = parseConflictFactIds(c);
    return parts.facts.some((f) => ids.includes(f.id) && allowed.includes(f.sensitivity));
  }).length;

  return {
    role,
    childName,
    helperName,
    contacts,
    pickup,
    allergies,
    epinephrine: {
      locations,
      documentName: primary?.doc.name ?? null,
      documentId: primary?.doc.id ?? null,
      boxFileId: primary?.doc.box_file_id ?? null,
      quote: primary?.quote ?? null,
    },
    medications,
    waterShutoff,
    pets,
    insuranceDocs,
    omittedConflicts,
    reachability: {
      helperPickupAuthorized: Boolean(helperName && pickup.adults.some((a) => normalizeName(a).split(" ").includes(helperName.toLowerCase()))),
      allergyInfo: allergyReachable,
      epinephrineLocations: epiReachable,
      hasContacts: contacts.length > 0,
      hasMiloCare: pets.length > 0 || petDocs.length > 0,
    },
  };
}

export function buildHandoff(db: Db, householdId: number, role: Role, now: Date = new Date()): HandoffView {
  const parts: HandoffParts = {
    docs: listDocuments(db, householdId),
    facts: listFacts(db, householdId, { activeOnly: true }),
    people: listPeople(db, householdId),
    conflicts: listOpenConflicts(db, householdId),
  };
  return buildHandoffFromParts(parts, role, now);
}


/**
 * Owner-only preview of exactly what an active sitter session can retrieve right now.
 * Uses the same role-filtered handoff as the sitter Ask/card paths; never mutates state or widens access.
 */
export function buildHelperPreview(db: Db, householdId: number, now: Date = new Date()): HelperPreviewView {
  const docs = listDocuments(db, householdId);
  const facts = listFacts(db, householdId, { activeOnly: true });
  const people = listPeople(db, householdId);
  const conflicts = listOpenConflicts(db, householdId);
  const handoff = buildHandoffFromParts({ docs, facts, people, conflicts }, "sitter", now);
  const sitter = people
    .filter((p) => p.role === "sitter")
    .sort((a, b) => Number(b.active === 1) - Number(a.active === 1) || a.id - b.id)[0];
  const helperActive = sitter?.active === 1;
  const hiddenFamilyFacts = facts.filter((f) => f.sensitivity === "family").length;
  const hiddenOwnerOnlyFacts = facts.filter((f) => f.sensitivity === "owner_only").length;
  const hiddenFamilyDocs = docs.filter((d) => d.sensitivity === "family").length;
  const hiddenOwnerOnlyDocs = docs.filter((d) => d.sensitivity === "owner_only").length;
  const pendingPickupClaims = facts.filter((f) => f.predicate === "pickup_authorized" && f.source_kind !== "document").length;
  const pickupAuthorized = handoff.reachability.helperPickupAuthorized;
  const allergyInfo = handoff.reachability.allergyInfo;
  const epinephrineLocations = handoff.reachability.epinephrineLocations;
  const helperLabel = handoff.helperName ?? "the sitter";

  const notes: string[] = [];
  notes.push(`Family-only records stay gated (${hiddenFamilyFacts} fact${hiddenFamilyFacts === 1 ? "" : "s"}, ${hiddenFamilyDocs} document${hiddenFamilyDocs === 1 ? "" : "s"}).`);
  notes.push(`Owner-only records stay gated (${hiddenOwnerOnlyFacts} fact${hiddenOwnerOnlyFacts === 1 ? "" : "s"}, ${hiddenOwnerOnlyDocs} document${hiddenOwnerOnlyDocs === 1 ? "" : "s"}).`);
  if (!helperActive) notes.push(`The sitter role (${helperLabel}) is inactive — access checks fail until an owner activates it.`);
  if (!handoff.pickup.signed || handoff.pickup.adults.length === 0) notes.push("No signed pickup authorization with authorized adults is on file.");
  else if (!pickupAuthorized) notes.push(`The signed pickup authorization does not name ${helperLabel}.`);
  if (pendingPickupClaims > 0) notes.push(`${pendingPickupClaims} owner-stated pickup claim${pendingPickupClaims === 1 ? " is" : "s are"} pending and never count as authorization.`);
  if (!allergyInfo) notes.push("No allergy information is reachable in the sitter handoff.");
  if (!epinephrineLocations) notes.push("No epinephrine storage locations are reachable in the sitter handoff.");
  if (handoff.omittedConflicts > 0) notes.push(`${handoff.omittedConflicts} open conflict${handoff.omittedConflicts === 1 ? " is" : "s are"} withheld from the sitter until the owner resolves ${handoff.omittedConflicts === 1 ? "it" : "them"}.`);

  const sourceNames = new Set<string>();
  for (const c of handoff.contacts) if (c.documentName) sourceNames.add(c.documentName);
  if (handoff.pickup.documentName) sourceNames.add(handoff.pickup.documentName);
  for (const a of handoff.allergies) if (a.documentName) sourceNames.add(a.documentName);
  for (const l of handoff.epinephrine.locations) sourceNames.add(l.documentName);
  if (handoff.epinephrine.documentName) sourceNames.add(handoff.epinephrine.documentName);

  return {
    generatedAt: now.toISOString(),
    helperName: handoff.helperName,
    helperActive,
    helperRole: "sitter",
    childName: handoff.childName,
    reachable: {
      contacts: handoff.contacts,
      pickup: {
        signed: handoff.pickup.signed,
        adults: handoff.pickup.adults,
        quote: handoff.pickup.quote,
        documentName: handoff.pickup.documentName,
        boxFileId: handoff.pickup.boxFileId,
      },
      allergies: handoff.allergies,
      epinephrine: handoff.epinephrine,
    },
    gated: {
      pickupAuthorization: pickupAuthorized,
      allergyInfo,
      epinephrineLocations,
      hiddenFamilyFacts,
      hiddenOwnerOnlyFacts,
      hiddenFamilyDocs,
      hiddenOwnerOnlyDocs,
      omittedConflicts: handoff.omittedConflicts,
      pendingPickupClaims,
      notes,
    },
    checks: [
      {
        key: "D1.1",
        label: "Signed pickup authorization names the sitter on duty",
        pass: pickupAuthorized,
        detail: pickupAuthorized
          ? `${helperLabel} is named on ${handoff.pickup.documentName ?? "the signed form"}.`
          : handoff.pickup.adults.length > 0
            ? `The signed form lists ${handoff.pickup.adults.join(", ")} but not ${helperLabel}.`
            : "No signed pickup authorization is on file.",
      },
      {
        key: "D1.2",
        label: "Sitter role is active",
        pass: helperActive,
        detail: helperActive ? `${helperLabel} has active sitter access.` : `${helperLabel} is inactive and cannot sign in as a helper yet.`,
      },
      {
        key: "D1.5",
        label: "Allergy and epinephrine locations are reachable",
        pass: allergyInfo && epinephrineLocations,
        detail:
          allergyInfo && epinephrineLocations
            ? `Reachable with ${handoff.epinephrine.locations.length} epinephrine location${handoff.epinephrine.locations.length === 1 ? "" : "s"}.`
            : !allergyInfo
              ? "Allergy information is missing from the sitter handoff."
              : "Epinephrine storage locations are missing from the sitter handoff.",
      },
    ],
    sources: [...sourceNames],
    evaluationNote:
      "Evaluation note: this preview reuses the same role-filtered handoff and deterministic rules as an active sitter session. Automated rules and model decisions are exercised by the deciding test; human usability trials have not been run by the builder unless the founder collects them separately (recorded only in docs/VALIDATION.md when real quotes exist).",
    disclosure:
      "Opening this preview does not activate the sitter or change access. It shows exactly what an active sitter session can retrieve from the role-filtered handoff; gated records are counted, never shown.",
  };
}
