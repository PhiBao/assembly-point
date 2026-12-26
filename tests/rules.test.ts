import { describe, expect, it } from "vitest";
import { openDb } from "../server/src/db";
import {
  ConflictRow,
  DocumentRow,
  FactRow,
  PersonRow,
  detectConflicts,
  extractFactsWithModel,
  insertDocument,
  insertFact,
  listOpenConflicts,
  resolveConflict,
  listFacts,
  verifyFact,
} from "../server/src/services/facts";
import { CheckContext, evaluateDeterministicCheck, evaluateDeterministicChecks } from "../server/src/services/drills";
import type { DeterministicCheck } from "../shared/src/types";

const NOW = new Date("2026-12-26T22:00:00.000Z");

function doc(partial: Partial<DocumentRow> & { id: number; name: string }): DocumentRow {
  return {
    household_id: 1,
    box_file_id: `box-${partial.id}`,
    category: "home",
    sensitivity: "household",
    mime: "text/markdown",
    sha256: null,
    extracted_text: "",
    expires_on: null,
    status: "parsed",
    source: "fixture",
    uploaded_by: null,
    created_at: NOW.toISOString(),
    updated_at: NOW.toISOString(),
    ...partial,
  } as DocumentRow;
}

function fact(partial: Partial<FactRow> & { id: number; subject: string; predicate: string; value: string }): FactRow {
  return {
    household_id: 1,
    category: "contacts",
    sensitivity: "household",
    source_kind: "document",
    source_document_id: null,
    box_file_id: "box-1",
    quote: null,
    verified_at: null,
    expires_on: null,
    status: "active",
    created_at: NOW.toISOString(),
    updated_at: NOW.toISOString(),
    ...partial,
  } as FactRow;
}

function person(partial: Partial<PersonRow> & { id: number; display_name: string; role: PersonRow["role"] }): PersonRow {
  return {
    household_id: 1,
    workos_user_id: null,
    email: null,
    active: 0,
    verified_at: null,
    created_at: NOW.toISOString(),
    ...partial,
  } as PersonRow;
}

function ctx(partial: Partial<CheckContext>): CheckContext {
  return { docs: [], facts: [], people: [], conflicts: [], now: NOW, ...partial };
}

describe("deterministic checks", () => {
  it("activeRole requires an active person with that role and respects onFail", () => {
    const c: DeterministicCheck = { type: "activeRole", role: "sitter", onFail: "unmet" };
    expect(evaluateDeterministicCheck(c, ctx({ people: [person({ id: 1, display_name: "Jules", role: "sitter", active: 0 })] })).outcome).toBe("unmet");
    expect(evaluateDeterministicCheck(c, ctx({ people: [person({ id: 1, display_name: "Jules", role: "sitter", active: 1 })] })).outcome).toBe("pass");
    const unknownVariant: DeterministicCheck = { type: "activeRole", role: "sitter", onFail: "unknown" };
    expect(evaluateDeterministicCheck(unknownVariant, ctx({})).outcome).toBe("unknown");
  });

  it("contactVerifiedWithin uses a 365-day boundary inclusive", () => {
    const check: DeterministicCheck = { type: "contactVerifiedWithin", subjectIncludes: "henderson", days: 365, onFail: "unmet" };
    const base = fact({ id: 1, subject: "Henderson family", predicate: "emergency_contact", value: "(555) 010-6622" });
    expect(evaluateDeterministicCheck(check, ctx({ facts: [{ ...base, verified_at: "2026-11-30T00:00:00.000Z" }] })).outcome).toBe("pass");
    // exactly 365 days before NOW
    expect(evaluateDeterministicCheck(check, ctx({ facts: [{ ...base, verified_at: "2025-12-26T22:00:00.000Z" }] })).outcome).toBe("pass");
    // one second too old
    expect(evaluateDeterministicCheck(check, ctx({ facts: [{ ...base, verified_at: "2025-12-26T21:59:59.000Z" }] })).outcome).toBe("unmet");
    // unverified
    expect(evaluateDeterministicCheck(check, ctx({ facts: [{ ...base, verified_at: null }] })).outcome).toBe("unmet");
  });

  it("contactsVerifiedCount counts distinct verified subjects", () => {
    const check: DeterministicCheck = { type: "contactsVerifiedCount", predicate: "emergency_contact", minCount: 2, days: 365, onFail: "unmet" };
    const rosa = fact({ id: 1, subject: "Rosa Alvarez", predicate: "emergency_contact", value: "(555) 010-5501", verified_at: "2026-11-30T00:00:00Z" });
    const hendersonStale = fact({ id: 2, subject: "Henderson family", predicate: "emergency_contact", value: "(555) 010-6622", verified_at: "2024-09-10T00:00:00Z" });
    expect(evaluateDeterministicCheck(check, ctx({ facts: [rosa, hendersonStale] })).outcome).toBe("unmet");
    const dupRosa = fact({ id: 3, subject: "rosa alvarez", predicate: "emergency_contact", value: "(555) 010-5501", verified_at: "2026-11-30T00:00:00Z" });
    const r = evaluateDeterministicCheck(check, ctx({ facts: [rosa, hendersonStale, dupRosa] }));
    expect(r.outcome).toBe("unmet");
    expect(r.hit).toContain("1");
    const hendersonFresh = { ...hendersonStale, verified_at: "2026-12-20T00:00:00Z" };
    expect(evaluateDeterministicCheck(check, ctx({ facts: [rosa, hendersonFresh] })).outcome).toBe("pass");
  });

  it("docValidAfter checks passport validity six months after the return date", () => {
    const check: DeterministicCheck = { type: "docValidAfter", nameIncludes: "passport-maya", baseDate: "2027-03-01", minMonthsAfter: 6, onFail: "unmet" };
    const passport = (expires_on: string | null) => doc({ id: 1, name: "passport-maya.md", expires_on });
    expect(evaluateDeterministicCheck(check, ctx({ docs: [passport("2027-04-15")] })).outcome).toBe("unmet");
    expect(evaluateDeterministicCheck(check, ctx({ docs: [passport("2027-09-01")] })).outcome).toBe("pass");
    expect(evaluateDeterministicCheck(check, ctx({ docs: [passport("2027-08-31")] })).outcome).toBe("unmet");
    expect(evaluateDeterministicCheck(check, ctx({ docs: [passport(null)] })).outcome).toBe("unmet");
    const unknownVariant: DeterministicCheck = { ...check, onFail: "unknown" };
    expect(evaluateDeterministicCheck(unknownVariant, ctx({ docs: [passport("2027-04-15")] })).outcome).toBe("unknown");
  });

  it("noOpenConflict only fires for matching subject/predicate and honours onConflict", () => {
    const check: DeterministicCheck = { type: "noOpenConflict", subjectIncludes: "sam", predicate: "pediatrician_phone", onConflict: "unknown" };
    const conflict: ConflictRow = {
      id: 1,
      household_id: 1,
      subject_key: "sam",
      predicate: "pediatrician_phone",
      fact_ids_json: "[1,2]",
      status: "open",
      resolved_fact_id: null,
      resolved_by: null,
      resolved_at: null,
      created_at: NOW.toISOString(),
    };
    expect(evaluateDeterministicCheck(check, ctx({ conflicts: [conflict] })).outcome).toBe("unknown");
    expect(evaluateDeterministicCheck({ ...check, predicate: "other" }, ctx({ conflicts: [conflict] })).outcome).toBe("pass");
    expect(evaluateDeterministicCheck({ ...check, subjectIncludes: "dev" }, ctx({ conflicts: [conflict] })).outcome).toBe("pass");
    expect(evaluateDeterministicCheck({ ...check, onConflict: "unmet" }, ctx({ conflicts: [conflict] })).outcome).toBe("unmet");
  });

  it("knowledgeContainsAll respects docNameIncludes/factPredicate isolation and keyword normalization", () => {
    const check: DeterministicCheck = {
      type: "knowledgeContainsAll",
      keywords: ["jules"],
      docNameIncludes: "pickup-authorization",
      factPredicate: "pickup_authorized",
      onFail: "unmet",
    };
    const accessRecord = doc({ id: 2, name: "record-access-sitter.txt", extracted_text: "Jules has active sitter access." });
    const pickup = doc({ id: 1, name: "pickup-authorization.md", extracted_text: "Authorized: Maya, Dev, Rosa." });
    // access record mentions Jules but is not the pickup authorization -> must not pass D1.1
    expect(evaluateDeterministicCheck(check, ctx({ docs: [pickup, accessRecord] })).outcome).toBe("unmet");
    // adding a pickup_authorized fact passes
    const f = fact({ id: 9, subject: "Sam", predicate: "pickup_authorized", value: "Jules is authorized to collect Sam" });
    expect(evaluateDeterministicCheck(check, ctx({ docs: [pickup, accessRecord], facts: [f] })).outcome).toBe("pass");
  });

  it("docContains requires all tokens and ignores missing docs", () => {
    const check: DeterministicCheck = { type: "docContains", nameIncludes: "house-notes", contains: ["wi-fi", "alarm", "shutoff"], onFail: "unmet" };
    const d = doc({ id: 1, name: "house-notes.md", extracted_text: "Wi-Fi: Juniper\nAlarm code 0420\nShutoff: front yard" });
    expect(evaluateDeterministicCheck(check, ctx({ docs: [d] })).outcome).toBe("pass");
    expect(evaluateDeterministicCheck({ ...check, contains: ["wi-fi", "plumber"] }, ctx({ docs: [d] })).outcome).toBe("unmet");
    expect(evaluateDeterministicCheck(check, ctx({ docs: [] })).outcome).toBe("unmet");
  });

  it("unmet takes precedence over unknown across multiple checks", () => {
    const checks: DeterministicCheck[] = [
      { type: "knowledgeContainsAll", keywords: ["secondary"], onFail: "unknown" },
      { type: "activeRole", role: "sitter", onFail: "unmet" },
    ];
    const res = evaluateDeterministicChecks(checks, ctx({}));
    expect(res.outcome).toBe("unmet");
    expect(res.hits).toHaveLength(2);
    expect(res.failures.length).toBe(2);
  });
});

describe("facts and conflicts", () => {
  function seed() {
    const db = openDb(":memory:");
    db.run("INSERT INTO households (name, is_demo, generation, created_at) VALUES ('Test House', 1, 'g1', ?)", NOW.toISOString());
    const d1 = insertDocument(db, { householdId: 1, name: "pediatric-record.md", category: "medical", sensitivity: "household", extractedText: "Pediatrician: Dr. Priya Shah — (555) 010-2233", boxFileId: "box-d1" });
    const d2 = insertDocument(db, { householdId: 1, name: "allergy-plan.md", category: "medical", sensitivity: "household", extractedText: "Contact: Dr. Priya Shah at (555) 010-2299", boxFileId: "box-d2" });
    return { db, d1, d2 };
  }

  it("detects and resolves a conflict, superseding only the other facts in that group", () => {
    const { db, d1, d2 } = seed();
    const a1 = insertFact(db, { householdId: 1, subject: "Sam", predicate: "pediatrician_phone", value: "(555) 010-2233", sensitivity: "household", sourceKind: "document", sourceDocumentId: d1.id, boxFileId: "box-d1", quote: "Dr. Priya Shah — (555) 010-2233", verifiedAt: NOW.toISOString(   ) });
    const a2 = insertFact(db, { householdId: 1, subject: "sam", predicate: "pediatrician_phone", value: "(555) 010-2299", sensitivity: "household", sourceKind: "document", sourceDocumentId: d2.id, boxFileId: "box-d2", quote: "Dr. Priya Shah at (555) 010-2299", verifiedAt: NOW.toISOString() });
    const unrelated = insertFact(db, { householdId: 1, subject: "Milo", predicate: "diet", value: "no dairy", sensitivity: "household", sourceKind: "document", boxFileId: "box-x", verifiedAt: NOW.toISOString() });
    expect(listOpenConflicts(db, 1)).toHaveLength(0);
    const open = detectConflicts(db, 1);
    expect(open).toHaveLength(1);
    expect(open[0].predicate).toBe("pediatrician_phone");
    expect(open[0].subject_key).toBe("sam");
    // duplicate detection does not create another conflict
    expect(detectConflicts(db, 1)).toHaveLength(1);
    const res = resolveConflict(db, 1, open[0].id, a1.id, "Maya");
    expect(res.conflict.status).toBe("resolved");
    expect(res.supersededIds).toEqual([a2.id]);
    const active = listFacts(db, 1, { activeOnly: true });
    expect(active.find((f) => f.id === a1.id)?.status).toBe("active");
    expect(active.find((f) => f.id === a2.id)).toBeUndefined();
    expect(active.find((f) => f.id === unrelated.id)?.status).toBe("active");
    expect(listOpenConflicts(db, 1)).toHaveLength(0);
    expect(() => resolveConflict(db, 1, open[0].id, a2.id, "Maya")).toThrow();
  });

  it("verifyFact updates verified_at without changing status", () => {
    const { db } = seed();
    const f = insertFact(db, { householdId: 1, subject: "Henderson", predicate: "emergency_contact", value: "(555) 010-6622", sensitivity: "household", sourceKind: "document", verifiedAt: "2024-09-10T00:00:00Z" });
    const v = verifyFact(db, 1, f.id);
    expect(Date.parse(v.verified_at!)).toBeGreaterThan(Date.parse("2026-12-20T00:00:00Z"));
  });

  it("extraction accepts only quotes that appear verbatim and drops invalid items", async () => {
    const docText = "Vet record: Milo cannot have dairy. Rabies expires 2027-08-14.";
    const fakeChat = {
      async chatJson<T>(_messages: unknown, validate: (v: unknown) => T): Promise<{ value: T; result: { modelUsed: string; ms: number } }> {
        const raw = {
          facts: [
            { subject: "Milo", predicate: "diet", value: "no dairy", quote: "Milo cannot have dairy." },
            { subject: "Milo", predicate: "rabies_expiry", value: "2027-08-14", quote: "Rabies expires 2027-08-14" },
            { subject: "Milo", predicate: "invented", value: "loves cheese", quote: "Milo loves cheese" },
          ],
        };
        return { value: validate(raw), result: { modelUsed: "test-model", ms: 5 } };
      },
    };
    const out = await extractFactsWithModel(fakeChat as any, docText);
    expect(out.accepted.map((f) => f.predicate)).toEqual(["diet", "rabies_expiry"]);
    expect(out.rejected).toHaveLength(1);
    expect(out.rejected[0].reason).toBe("quote_not_in_document");
    expect(out.modelUsed).toBe("test-model");
  });
});
