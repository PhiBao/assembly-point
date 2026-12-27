import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { Db, openDb } from "../server/src/db";
import { DRILLS, getAllRequirements, getDrill } from "../shared/src/drills";
import type { FixtureManifest, GroundTruthFile, VerdictStatus } from "../shared/src/types";
import { normalizeForQuote, quoteIsSubstring } from "../shared/src/text";
import {
  detectConflicts,
  insertDocument,
  insertFact,
  listDocuments,
  listFacts,
  listOpenConflicts,
  resolveConflict,
  updateDocument,
  verifyFact,
} from "../server/src/services/facts";
import { DrillEngineDeps, DecisionModel, getDrillRun, getLatestDrillRun, redactVerdictsForRole, runDrill } from "../server/src/services/drills";
import { EvidenceRetriever, chunkDocumentText } from "../server/src/services/retrieval";
import { contactVerificationRecordText } from "../server/src/services/records";
import { ACCESS_RECORD_TEXT } from "../shared/src/constants";
import type { PineconeMatch } from "../server/src/services/pinecone";

const ROOT = path.resolve(import.meta.dirname, "..");
const readJson = <T>(rel: string): T => JSON.parse(fs.readFileSync(path.join(ROOT, rel), "utf8")) as T;
const manifest = readJson<FixtureManifest>("fixtures/household-manifest.json");
const ground = readJson<GroundTruthFile>("fixtures/ground-truth.json");

const NOW = new Date("2026-12-26T22:00:00.000Z");
const GEN = "testgen";
const HOUSEHOLD_ID = 1;
const NAMESPACES = { docs: "docs", facts: "facts", answers: "answers", drills: "drills" };

const STOP = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "has", "are", "was", "have", "about", "after", "your", "you",
  "who", "what", "when", "where", "will", "not", "but", "can", "all", "any", "its", "his", "her", "their", "our", "out",
  "one", "two", "does", "did", "how", "why", "they", "them", "then", "than", "also", "should", "would", "could",
]);

function tokens(s: string): string[] {
  return [...new Set(s.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 2 && !STOP.has(t)))];
}

/** Deterministic in-memory stand-in for the Pinecone document index (same metadata contract). */
class MockRetriever implements EvidenceRetriever {
  calls = 0;
  constructor(private readonly db: Db, private readonly generation: string) {}
  async searchDocuments(namespace: string, query: string, opts?: any): Promise<PineconeMatch[]> {
    this.calls += 1;
    const qTokens = tokens(query);
    const hh = this.db.get<{ generation: string }>("SELECT generation FROM households WHERE id = ?", HOUSEHOLD_ID)!;
    const chunks: PineconeMatch[] = [];
    if (namespace === "docs") {
      for (const d of listDocuments(this.db, HOUSEHOLD_ID)) {
        const parts = chunkDocumentText(d.extracted_text ?? "");
        parts.forEach((text, i) => {
          chunks.push({
            id: `doc-${d.id}-${i}`,
            score: 0,
            text,
            metadata: {
              household_id: d.household_id,
              generation: hh.generation,
              sensitivity: d.sensitivity,
              doc_id: String(d.id),
              doc_name: d.name,
              category: d.category,
              kind: d.source === "record" ? "record" : "doc",
            },
          });
        });
      }
    } else if (namespace === "facts") {
      for (const f of listFacts(this.db, HOUSEHOLD_ID, { activeOnly: true })) {
        chunks.push({
          id: `fact-${f.id}`,
          score: 0,
          text: `${f.subject} ${f.predicate}: ${f.value}. ${f.quote ?? ""}`,
          metadata: {
            household_id: f.household_id,
            generation: hh.generation,
            sensitivity: f.sensitivity,
            fact_id: String(f.id),
            kind: "fact",
          },
        });
      }
    }
    const scored = chunks
      .map((c) => {
        const textLower = c.text.toLowerCase();
        const hits = qTokens.filter((t) => textLower.includes(t)).length;
        c.score = hits > 0 ? Number((0.35 + (0.55 * hits) / Math.max(qTokens.length, 1)).toFixed(4)) : 0;
        return c;
      })
      .filter((c) => c.score > 0 && (!opts?.postFilter || opts.postFilter(c)))
      .sort((a, b) => b.score - a.score)
      .slice(0, opts?.topK ?? 5);
    return scored;
  }
}

class MockJev implements DecisionModel {
  calls = 0;
  constructor(private readonly answers = { satisfies: 0.93, contradiction: 0.03 }, private readonly fail = false) {}
  async ask(_state: string, _questions: Record<string, any>) {
    this.calls += 1;
    if (this.fail) throw new Error("jev down");
    return { model: "mock-jev", answers: { ...this.answers }, ms: 1 };
  }
}

function seedGolden(): { db: Db } {
  const db = openDb(":memory:");
  db.run("INSERT INTO households (name, is_demo, generation, created_at) VALUES (?, 1, ?, ?)", manifest.householdName, GEN, NOW.toISOString());
  for (const p of manifest.people) {
    db.run(
      "INSERT INTO people (household_id, display_name, email, role, active, verified_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      HOUSEHOLD_ID,
      p.name,
      p.email,
      p.role,
      p.active ? 1 : 0,
      p.verifiedAt ?? null,
      NOW.toISOString(),
    );
  }
  const docsByName = new Map<string, ReturnType<typeof insertDocument>>();
  for (const d of manifest.documents) {
    const text = fs.readFileSync(path.join(ROOT, d.sourcePath), "utf8");
    const row = insertDocument(db, {
      householdId: HOUSEHOLD_ID,
      boxFileId: `box-${d.name}`,
      name: d.name,
      category: d.category,
      sensitivity: d.sensitivity,
      mime: d.mime,
      extractedText: text,
      expiresOn: d.expiresOn ?? null,
      status: "parsed",
      source: "fixture",
      uploadedBy: "seed",
    });
    docsByName.set(d.name, row);
  }
  for (const f of manifest.facts) {
    const doc = docsByName.get(f.document);
    if (!doc) throw new Error(`missing doc ${f.document}`);
    insertFact(db, {
      householdId: HOUSEHOLD_ID,
      subject: f.subject,
      predicate: f.predicate,
      value: f.value,
      category: doc.category,
      sensitivity: f.sensitivity,
      sourceKind: "document",
      sourceDocumentId: doc.id,
      boxFileId: doc.box_file_id,
      quote: f.quote,
      verifiedAt: f.verifiedAt,
      expiresOn: f.expiresOn ?? null,
    });
  }
  detectConflicts(db, HOUSEHOLD_ID);
  return { db };
}

function deps(db: Db, overrides: Partial<DrillEngineDeps> = {}): DrillEngineDeps {
  return {
    db,
    retriever: new MockRetriever(db, GEN),
    decision: new MockJev(),
    namespaces: NAMESPACES,
    now: () => NOW,
    ...overrides,
  };
}

async function runAll(d: DrillEngineDeps): Promise<Map<string, VerdictStatus>> {
  const map = new Map<string, VerdictStatus>();
  for (const drill of DRILLS) {
    const res = await runDrill(d, { householdId: HOUSEHOLD_ID, drillKey: drill.key, actor: "Maya", actorRole: "owner" });
    for (const v of res.verdicts) map.set(v.requirementKey, v.status);
  }
  return map;
}

function diffStatuses(a: Map<string, VerdictStatus>, b: Map<string, VerdictStatus>): Record<string, [VerdictStatus, VerdictStatus]> {
  const out: Record<string, [VerdictStatus, VerdictStatus]> = {};
  for (const [k, v] of a) {
    const nv = b.get(k);
    if (nv && nv !== v) out[k] = [v, nv];
  }
  return out;
}

function addAccessRecord(db: Db) {
  return insertDocument(db, {
    householdId: HOUSEHOLD_ID,
    boxFileId: "box-record-access-jules",
    name: "record-access-sitter-jules.txt",
    category: "records",
    sensitivity: "household",
    mime: "text/plain",
    extractedText: ACCESS_RECORD_TEXT,
    status: "parsed",
    source: "record",
    uploadedBy: "Maya",
  });
}

describe("golden household drill engine", () => {
  it("reproduces the ground truth for all 29 requirements on all six drills", async () => {
    const { db } = seedGolden();
    const d = deps(db);
    const tally: Record<VerdictStatus, number> = { met: 0, unmet: 0, unknown: 0 };
    const seen = new Set<string>();
    const allText = new Map<string, string>();
    for (const dr of listDocuments(db, HOUSEHOLD_ID)) allText.set(dr.name, dr.extracted_text ?? "");
    for (const drill of DRILLS) {
      const res = await runDrill(d, { householdId: HOUSEHOLD_ID, drillKey: drill.key, actor: "Maya", actorRole: "owner" });
      expect(res.verdicts).toHaveLength(drill.requirements.length);
      for (const v of res.verdicts) {
        seen.add(v.requirementKey);
        tally[v.status] += 1;
        const expected = ground.requirements[v.requirementKey];
        expect(expected, v.requirementKey).toBeTruthy();
        expect(v.status, `${v.requirementKey}: ${v.rationale}`).toBe(expected.truth);
        if (v.status === "met") {
          expect(v.evidence.documentName, v.requirementKey).toBeTruthy();
          expect(v.evidence.boxFileId, v.requirementKey).toMatch(/^box-/);
          expect(v.evidence.quoteVerified, v.requirementKey).toBe(true);
          expect(v.evidence.quote, v.requirementKey).toBeTruthy();
          expect(v.evidence.jev!.satisfies!, v.requirementKey).toBeGreaterThanOrEqual(0.85);
          expect(v.evidence.jev!.contradiction!, v.requirementKey).toBeLessThanOrEqual(0.1);
          // Met verdict citation is a real Box copy of a fixture document containing the quote.
          const doc = listDocuments(db, HOUSEHOLD_ID).find((x) => x.name === v.evidence.documentName);
          expect(doc, v.requirementKey).toBeTruthy();
          expect(doc!.box_file_id).toBe(v.evidence.boxFileId);
          expect(quoteIsSubstring(v.evidence.quote!, doc!.extracted_text ?? ""), v.requirementKey).toBe(true);
        }
      }
      expect(res.summary.total).toBe(drill.requirements.length);
      expect(res.summary.met + res.summary.unmet + res.summary.unknown).toBe(drill.requirements.length);
    }
    expect(seen.size).toBe(29);
    expect(tally).toEqual({ met: 9, unmet: 14, unknown: 6 });
    expect([...seen].sort()).toEqual(getAllRequirements().map((r) => r.key).sort());
  });

  it("never returns MET when Jev is low, ambiguous, contradictory, unavailable or invalid", async () => {
    const { db } = seedGolden();
    const query = async (decision: any) => {
      const res = await runDrill(deps(db, { decision }), { householdId: HOUSEHOLD_ID, drillKey: "hospital-overnight", actor: "Maya" });
      return res.verdicts.find((v) => v.requirementKey === "D1.3")!;
    };
    const low = await query(new MockJev({ satisfies: 0.1, contradiction: 0.05 }));
    expect(low.status).toBe("unmet");
    expect(low.rationale).toMatch(/does not satisfy/);

    const ambiguous = await query(new MockJev({ satisfies: 0.55, contradiction: 0.05 }));
    expect(ambiguous.status).toBe("unknown");

    const contradictory = await query(new MockJev({ satisfies: 0.95, contradiction: 0.4 }));
    expect(contradictory.status).toBe("unknown");

    const failing = await query(new MockJev({ satisfies: 0.95, contradiction: 0.02 }, true));
    expect(failing.status).toBe("unknown");
    expect(failing.rationale).toMatch(/decision check failed/i);

    const invalid = await query({ ask: async () => ({ model: "bad", answers: { satisfies: Number.NaN, contradiction: 0.01 } }) });
    expect(invalid.status).toBe("unknown");

    const midSatisfies = await query(new MockJev({ satisfies: 0.84, contradiction: 0.05 }));
    expect(midSatisfies.status).toBe("unknown");

    const edgeMet = await query(new MockJev({ satisfies: 0.85, contradiction: 0.1 }));
    expect(edgeMet.status).toBe("met");
  });

  it("never returns MET when retrieval fails, returns nothing, or the citation is unverified", async () => {
    const { db } = seedGolden();
    const run = async (retriever: any, drillKey = "hospital-overnight") =>
      runDrill(deps(db, { retriever }), { householdId: HOUSEHOLD_ID, drillKey, actor: "Maya" });

    const noRetriever = await run(null);
    const d13 = noRetriever.verdicts.find((v) => v.requirementKey === "D1.3")!;
    expect(d13.status).toBe("unknown");
    expect(d13.rationale).toMatch(/search is unavailable/i);

    const throwing: EvidenceRetriever = {
      searchDocuments: async () => {
        throw new Error("pinecone down");
      },
    };
    expect((await run(throwing)).verdicts.find((v) => v.requirementKey === "D1.3")!.status).toBe("unknown");

    const empty: EvidenceRetriever = { searchDocuments: async () => [] };
    const noMatch = await run(empty);
    expect(noMatch.verdicts.find((v) => v.requirementKey === "D1.3")!.status).toBe("unknown");

    const docs = listDocuments(db, HOUSEHOLD_ID);
    const insurance = docs.find((d) => d.name === "health-insurance-card.md")!;
    const bogus: EvidenceRetriever = {
      searchDocuments: async () => [
        {
          id: "fake",
          score: 0.99,
          text: "This sentence does not appear in any Box document at all.",
          metadata: { household_id: 1, generation: GEN, sensitivity: "household", doc_id: String(insurance.id), doc_name: insurance.name, kind: "doc" },
        },
      ],
    };
    const bogusVerdict = (await run(bogus)).verdicts.find((v) => v.requirementKey === "D1.3")!;
    expect(bogusVerdict.status).toBe("unknown");
    expect(bogusVerdict.rationale).toMatch(/verify a Box citation/i);
    expect(bogusVerdict.evidence.ruleHits).toContain("citation:unverified");
    expect(bogusVerdict.evidence.quoteVerified).toBeUndefined();

    // A missing Box file id must block MET even if the text matches.
    updateDocument(db, HOUSEHOLD_ID, insurance.id, { box_file_id: null });
    const noBox = await run(new MockRetriever(db, GEN));
    expect(noBox.verdicts.find((v) => v.requirementKey === "D1.3")!.status).toBe("unknown");
  });

  it("fix-flip sequence changes exactly the expected requirements and never regresses a MET", async () => {
    const { db } = seedGolden();
    const d = deps(db, { now: () => new Date() });
    const s0 = await runAll(d);
    expect(s0.get("D1.4")).toBe("unknown");

    // Fix 1 — resolve the pediatrician conflict in favour of (555) 010-2233
    const conflict = listOpenConflicts(db, HOUSEHOLD_ID).find((c) => c.predicate === "pediatrician_phone")!;
    const activeFacts = listFacts(db, HOUSEHOLD_ID, { activeOnly: true });
    const winner = activeFacts.find((f) => f.predicate === "pediatrician_phone" && f.value.includes("2233"))!;
    resolveConflict(db, HOUSEHOLD_ID, conflict.id, winner.id, "Maya");
    const s1 = await runAll(d);
    expect(diffStatuses(s0, s1)).toEqual({ "D1.4": ["unknown", "met"] });

    // Fix 2 — activate the sitter (with a Box-backed access record)
    db.run("UPDATE people SET active = 1 WHERE role = 'sitter'");
    addAccessRecord(db);
    const s2 = await runAll(d);
    expect(diffStatuses(s1, s2)).toEqual({
      "D1.2": ["unmet", "met"],
      "D3.2": ["unmet", "met"],
      "D6.5": ["unmet", "met"],
    });

    // Fix 3 — verify the Henderson contact
    const henderson = listFacts(db, HOUSEHOLD_ID, { activeOnly: true }).find(
      (f) => f.predicate === "emergency_contact" && f.subject.toLowerCase().includes("henderson"),
    )!;
    verifyFact(db, HOUSEHOLD_ID, henderson.id);
    const s3 = await runAll(d);
    expect(diffStatuses(s2, s3)).toEqual({
      "D2.4": ["unmet", "met"],
      "D3.1": ["unmet", "met"],
      "D5.3": ["unmet", "met"],
    });

    // Fix 4a (extra) — an owner-stated pickup claim is pending and does NOT flip D1.1
    const pickupNote = insertDocument(db, {
      householdId: HOUSEHOLD_ID,
      boxFileId: "box-record-pickup-note",
      name: "record-pickup-note.txt",
      category: "records",
      sensitivity: "household",
      mime: "text/plain",
      extractedText: "Fact added by Maya via voice: Sam pickup_authorized — Jules is authorized to collect Sam from school.",
      source: "record",
    });
    insertFact(db, {
      householdId: HOUSEHOLD_ID,
      subject: "Sam",
      predicate: "pickup_authorized",
      value: "Jules is authorized to collect Sam from school",
      category: "school",
      sensitivity: "household",
      sourceKind: "voice",
      sourceDocumentId: pickupNote.id,
      boxFileId: pickupNote.box_file_id,
      quote: "Jules is authorized to collect Sam from school",
      verifiedAt: NOW.toISOString(),
    });
    const s4a = await runAll(d);
    expect(diffStatuses(s3, s4a)).toEqual({});
    expect(s4a.get("D1.1")).toBe("unmet");

    // Fix 4b — a signed school pickup authorization naming the sitter flips only D1.1
    insertDocument(db, {
      householdId: HOUSEHOLD_ID,
      boxFileId: "box-signed-pickup",
      name: "signed-pickup-authorization.md",
      category: "school",
      sensitivity: "household",
      mime: "text/markdown",
      extractedText:
        "Riverbend Elementary — Authorized Pickup Form\nDate signed: 2026-12-01\nAuthorized adults:\n- Maya Alvarez (mother)\n- Dev Alvarez (father)\n- Rosa Alvarez (grandmother)\n- Jules (sitter)",
      source: "upload",
    });
    const s4 = await runAll(d);
    expect(diffStatuses(s3, s4)).toEqual({ "D1.1": ["unmet", "met"] });

    // No MET ever regressed across the whole sequence.
    for (const [label, before, after] of [
      ["s0→s1", s0, s1],
      ["s1→s2", s1, s2],
      ["s2→s3", s2, s3],
      ["s3→s4", s3, s4],
    ] as const) {
      for (const [k, v] of before) {
        if (v === "met") expect(after.get(k), `${label} regressed ${k}`).toBe("met");
      }
    }
  });

  it("treats a generated fix record near the top as authoritative over a stale source document (state + citation)", async () => {
    const { db } = seedGolden();
    const henderson = listFacts(db, HOUSEHOLD_ID, { activeOnly: true }).find(
      (f) => f.predicate === "emergency_contact" && f.subject.toLowerCase().includes("henderson"),
    )!;
    const verifiedAt = "2026-12-26T23:03:56.000Z";
    db.run("UPDATE facts SET verified_at = ? WHERE id = ?", verifiedAt, henderson.id);
    const recText = contactVerificationRecordText({
      subject: "Henderson family",
      predicate: "emergency_contact",
      value: "(555) 010-6622",
      day: "2026-12-26",
      verifiedContacts: [
        { subject: "Rosa Alvarez", value: "(555) 010-5501", verifiedAt: "2026-11-30T00:00:00Z" },
        { subject: "Henderson family", value: "(555) 010-6622", verifiedAt },
      ],
    });
    const recDoc = insertDocument(db, {
      householdId: HOUSEHOLD_ID,
      boxFileId: "box-record-verify-henderson",
      name: "record-verify-henderson.txt",
      category: "records",
      sensitivity: "household",
      mime: "text/plain",
      extractedText: recText,
      source: "record",
      uploadedBy: "Maya",
    });
    const staleDoc = listDocuments(db, HOUSEHOLD_ID).find((d) => d.name === "neighbor-key-note.md")!;
    const base = new MockRetriever(db, GEN);
    const retriever: EvidenceRetriever = {
      async searchDocuments(namespace, query, opts) {
        if (namespace === "docs" && query.includes("Henderson spare key contact last verified")) {
          // Stale source doc ranks slightly above the new record; both are inside the 95% relative floor.
          return [
            {
              id: "stale-doc",
              score: 0.868,
              text: staleDoc.extracted_text ?? "",
              metadata: { household_id: HOUSEHOLD_ID, generation: GEN, sensitivity: "household", doc_id: String(staleDoc.id), doc_name: staleDoc.name, kind: "doc" },
            },
            {
              id: "verify-record",
              score: 0.866,
              text: recText,
              metadata: { household_id: HOUSEHOLD_ID, generation: GEN, sensitivity: "household", doc_id: String(recDoc.id), doc_name: recDoc.name, kind: "record" },
            },
          ];
        }
        return base.searchDocuments(namespace, query, opts);
      },
    };
    const states: string[] = [];
    const decision: DecisionModel = {
      async ask(state) {
        states.push(state);
        return { model: "mock-jev", answers: { satisfies: 0.95, contradiction: 0.02 }, ms: 1 };
      },
    };
    const res = await runDrill(deps(db, { retriever, decision, now: () => new Date("2026-12-26T23:10:00Z") }), {
      householdId: HOUSEHOLD_ID,
      drillKey: "sitter-locked-out",
      actor: "Maya",
      actorRole: "owner",
    });
    const d31 = res.verdicts.find((v) => v.requirementKey === "D3.1")!;
    expect(d31.status).toBe("met");
    expect(d31.evidence.documentName).toBe(recDoc.name);
    expect(d31.evidence.boxFileId).toBe("box-record-verify-henderson");
    expect(d31.evidence.quote).toContain("Contact verification record");
    expect(d31.evidence.pineconeScore).toBeCloseTo(0.866);
    const d31State = states.find((s) => s.includes("spare-key holder's contact"))!;
    expect(d31State).toContain("Contact verification record");
    expect(d31State).not.toContain("Last verified: 2024-09-10");
  });

  it("keeps upload-document requirements document-backed when a generated record is near the top", async () => {
    const { db } = seedGolden();
    const access = addAccessRecord(db);
    const docs = listDocuments(db, HOUSEHOLD_ID);
    const passport = docs.find((d) => d.name === "passport-maya.md")!;
    const insurance = docs.find((d) => d.name === "health-insurance-card.md")!;
    const base = new MockRetriever(db, GEN);
    const retriever: EvidenceRetriever = {
      async searchDocuments(namespace, query, opts) {
        if (namespace === "docs" && query.includes("passport copy and health insurance card")) {
          // A high-scoring record must not change the relative floor or displace the documents.
          return [
            { id: "r", score: 0.9, text: ACCESS_RECORD_TEXT, metadata: { household_id: HOUSEHOLD_ID, generation: GEN, sensitivity: "household", doc_id: String(access.id), doc_name: access.name, kind: "record" } },
            { id: "p", score: 0.799, text: passport.extracted_text ?? "", metadata: { household_id: HOUSEHOLD_ID, generation: GEN, sensitivity: "owner_only", doc_id: String(passport.id), doc_name: passport.name, kind: "doc" } },
            { id: "i", score: 0.778, text: insurance.extracted_text ?? "", metadata: { household_id: HOUSEHOLD_ID, generation: GEN, sensitivity: "household", doc_id: String(insurance.id), doc_name: insurance.name, kind: "doc" } },
            { id: "n", score: 0.74, text: "unrelated low chunk", metadata: { household_id: HOUSEHOLD_ID, generation: GEN, sensitivity: "household", doc_id: "999", doc_name: "other.md", kind: "doc" } },
          ];
        }
        return base.searchDocuments(namespace, query, opts);
      },
    };
    const states: string[] = [];
    const decision: DecisionModel = {
      async ask(state) {
        states.push(state);
        return { model: "mock-jev", answers: { satisfies: 0.95, contradiction: 0.02 }, ms: 1 };
      },
    };
    const res = await runDrill(deps(db, { retriever, decision }), { householdId: HOUSEHOLD_ID, drillKey: "phone-stolen", actor: "Maya", actorRole: "owner" });
    const d42 = res.verdicts.find((v) => v.requirementKey === "D4.2")!;
    expect(d42.status).toBe("met");
    expect(d42.evidence.documentName).toBe("passport-maya.md");
    expect(d42.evidence.pineconeScore).toBeCloseTo(0.799);
    expect(d42.evidence.citations).toHaveLength(2);
    expect(d42.evidence.citations!.map((c) => c.documentName).sort()).toEqual(["health-insurance-card.md", "passport-maya.md"]);
    for (const cit of d42.evidence.citations!) {
      expect(cit.quoteVerified).toBe(true);
      const srcDoc = listDocuments(db, HOUSEHOLD_ID).find((d) => d.name === cit.documentName)!;
      expect(cit.boxFileId).toBe(srcDoc.box_file_id);
      expect(quoteIsSubstring(cit.quote!, srcDoc.extracted_text ?? "")).toBe(true);
    }
    const d42State = states.find((s) => s.includes("passport and insurance"))!;
    expect(d42State).toContain("passport");
    expect(d42State).toContain("Pinewood Health — Member Card");
    expect(d42State).not.toContain("Active roles");
  });

  it("D4.2 fails when either required source document is missing", async () => {
    for (const missing of ["passport-maya.md", "health-insurance-card.md"]) {
      const { db } = seedGolden();
      db.run("UPDATE documents SET extracted_text = '' WHERE household_id = ? AND name = ?", HOUSEHOLD_ID, missing);
      const res = await runDrill(deps(db), { householdId: HOUSEHOLD_ID, drillKey: "phone-stolen", actor: "Maya", actorRole: "owner" });
      const d42 = res.verdicts.find((v) => v.requirementKey === "D4.2")!;
      expect(d42.status, missing).toBe("unmet");
      expect(d42.rationale, missing).toMatch(/missing|required details/i);
      expect(d42.evidence.citations, missing).toBeUndefined();
      expect(res.verdicts.find((v) => v.requirementKey === "D4.1")?.status).not.toBe("met");
    }
  });

  it("redacts owner-only citations for family viewers without changing the verdict", async () => {
    const { db } = seedGolden();
    const res = await runDrill(deps(db), { householdId: HOUSEHOLD_ID, drillKey: "phone-stolen", actor: "Maya" });
    const ownerRun = getDrillRun(db, HOUSEHOLD_ID, res.runId, "owner")!;
    const familyRun = getDrillRun(db, HOUSEHOLD_ID, res.runId, "family")!;
    const ownerD42 = ownerRun.verdicts.find((v) => v.requirementKey === "D4.2")!;
    const familyD42 = familyRun.verdicts.find((v) => v.requirementKey === "D4.2")!;
    expect(ownerD42.status).toBe("met");
    expect(familyD42.status).toBe("met");
    expect(ownerD42.evidence.documentName).toMatch(/passport|insurance/);
    // No owner-only data may appear in a family view.
    const familyJson = JSON.stringify(familyRun.verdicts.filter((v) => v.requirementKey.startsWith("D4")));
    expect(familyJson).not.toContain("2027-04-15");
    expect(familyJson).not.toContain("X00000000");
    const docs = listDocuments(db, HOUSEHOLD_ID);
    const passport = docs.find((d) => d.name === "passport-maya.md")!;
    // Direct redaction check: an owner-only citation must be stripped for family, kept for owner.
    const withPassport = {
      ...ownerD42,
      evidence: {
        ...ownerD42.evidence,
        documentId: passport.id,
        documentName: passport.name,
        boxFileId: passport.box_file_id ?? undefined,
        quote: "Expires: 2027-04-15",
        quoteVerified: true,
      },
    };
    const redacted = redactVerdictsForRole([withPassport], docs, "family")[0];
    expect(redacted.status).toBe("met");
    expect(redacted.evidence.redacted).toBe(true);
    expect(redacted.evidence.documentName).toBe("Owner-only document");
    expect(redacted.evidence.quote).toBeUndefined();
    expect(redacted.evidence.boxFileId).toBeUndefined();
    expect(redacted.rationale).toMatch(/owner-only document/i);
    expect(JSON.stringify(redacted)).not.toContain("2027-04-15");
    expect(JSON.stringify(redacted)).not.toContain("passport-maya.md");
    expect(redactVerdictsForRole([withPassport], docs, "owner")[0].evidence.quote).toBe("Expires: 2027-04-15");
    expect(redactVerdictsForRole([withPassport], docs, "sitter")[0].evidence.redacted).toBe(true);
  });

  it("latest-run lookup returns the newest run and unknown drill keys are rejected", async () => {
    const { db } = seedGolden();
    const d = deps(db);
    await runDrill(d, { householdId: HOUSEHOLD_ID, drillKey: "power-cut", actor: "Maya" });
    await runDrill(d, { householdId: HOUSEHOLD_ID, drillKey: "power-cut", actor: "Maya" });
    const latest = getLatestDrillRun(db, HOUSEHOLD_ID, "power-cut", "owner")!;
    expect(latest.drillKey).toBe("power-cut");
    expect(latest.verdicts).toHaveLength(5);
    await expect(runDrill(d, { householdId: HOUSEHOLD_ID, drillKey: "nope", actor: "Maya" })).rejects.toThrow(/unknown drill/);
    expect(getDrill("hospital-overnight")!.code).toBe("D1");
  });
});
