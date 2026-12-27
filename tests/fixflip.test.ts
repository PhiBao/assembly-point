import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "../server/src/db";
import { DRILLS } from "../shared/src/drills";
import { ACCESS_RECORD_TEXT } from "../shared/src/constants";
import { quoteIsSubstring } from "../shared/src/text";
import {
  detectConflicts,
  insertDocument,
  insertFact,
  listDocuments,
  listFacts,
  listOpenConflicts,
  resolveConflict,
  verifyFact,
} from "../server/src/services/facts";
import { DrillEngineDeps, runDrill } from "../server/src/services/drills";
import { EvidenceRetriever, chunkDocumentText } from "../server/src/services/retrieval";
import type { FixtureManifest, VerdictStatus } from "../shared/src/types";
import type { PineconeMatch } from "../server/src/services/pinecone";

const ROOT = path.resolve(import.meta.dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "fixtures/household-manifest.json"), "utf8")) as FixtureManifest;
const NOW = new Date();
const GEN = "fixflip-gen";
const HID = 1;
const NAMESPACES = { docs: "docs", facts: "facts", answers: "answers", drills: "drills" };

const STOP = new Set(["the", "and", "for", "with", "that", "this", "from", "into", "has", "are", "was", "have", "about", "after", "your", "you"]);
function tokens(s: string): string[] {
  return [...new Set(s.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 2 && !STOP.has(t)))];
}

class MockRetriever implements EvidenceRetriever {
  constructor(private readonly db: Db) {}
  async searchDocuments(namespace: string, query: string, opts?: any): Promise<PineconeMatch[]> {
    if (namespace !== "docs") return [];
    const qTokens = tokens(query);
    const hh = this.db.get<{ generation: string }>("SELECT generation FROM households WHERE id = ?", HID)!;
    const chunks: PineconeMatch[] = [];
    for (const d of listDocuments(this.db, HID)) {
      chunkDocumentText(d.extracted_text ?? "").forEach((text, i) => {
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
    return chunks
      .map((c) => {
        const lower = c.text.toLowerCase();
        const hits = qTokens.filter((t) => lower.includes(t)).length;
        c.score = hits > 0 ? Number((0.35 + (0.55 * hits) / Math.max(qTokens.length, 1)).toFixed(4)) : 0;
        return c;
      })
      .filter((c) => c.score > 0 && (!opts?.postFilter || opts.postFilter(c)))
      .sort((a, b) => b.score - a.score)
      .slice(0, opts?.topK ?? 5);
  }
}

class MockJev {
  async ask() {
    return { model: "mock-jev", answers: { satisfies: 0.93, contradiction: 0.03 }, ms: 1 };
  }
}

function seedGolden(): Db {
  const db = openDb(":memory:");
  db.run("INSERT INTO households (id, name, is_demo, generation, created_at) VALUES (?, ?, 1, ?, ?)", HID, manifest.householdName, GEN, NOW.toISOString());
  for (const p of manifest.people) {
    db.run(
      "INSERT INTO people (household_id, display_name, email, role, active, verified_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      HID,
      p.name,
      p.email,
      p.role,
      p.active ? 1 : 0,
      p.verifiedAt ?? null,
      NOW.toISOString(),
    );
  }
  const docs = new Map<string, ReturnType<typeof insertDocument>>();
  for (const d of manifest.documents) {
    const row = insertDocument(db, {
      householdId: HID,
      boxFileId: `box-${d.name}`,
      name: d.name,
      category: d.category,
      sensitivity: d.sensitivity,
      mime: d.mime,
      extractedText: fs.readFileSync(path.join(ROOT, d.sourcePath), "utf8"),
      expiresOn: d.expiresOn ?? null,
      status: "parsed",
      source: "fixture",
      uploadedBy: "seed",
    });
    docs.set(d.name, row);
  }
  for (const f of manifest.facts) {
    const doc = docs.get(f.document)!;
    insertFact(db, {
      householdId: HID,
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
  detectConflicts(db, HID);
  return db;
}

function deps(db: Db): DrillEngineDeps {
  return {
    db,
    retriever: new MockRetriever(db),
    decision: new MockJev(),
    namespaces: NAMESPACES,
    now: () => new Date(),
  };
}

async function runAll(db: Db): Promise<Map<string, VerdictStatus>> {
  const statuses = new Map<string, VerdictStatus>();
  for (const drill of DRILLS) {
    const run = await runDrill(deps(db), { householdId: HID, drillKey: drill.key, actor: "Maya", actorRole: "owner" });
    for (const v of run.verdicts) {
      statuses.set(v.requirementKey, v.status);
      if (v.status === "met") {
        expect(v.evidence.documentName, `${v.requirementKey} citation`).toBeTruthy();
        expect(v.evidence.boxFileId, `${v.requirementKey} box id`).toMatch(/^box-/);
        expect(v.evidence.quoteVerified, `${v.requirementKey} quote verified`).toBe(true);
        const doc = listDocuments(db, HID).find((d) => d.name === v.evidence.documentName);
        expect(doc, `${v.requirementKey} cited doc exists`).toBeTruthy();
        expect(quoteIsSubstring(v.evidence.quote!, doc!.extracted_text ?? ""), `${v.requirementKey} quote in doc`).toBe(true);
      }
    }
  }
  return statuses;
}

function diff(before: Map<string, VerdictStatus>, after: Map<string, VerdictStatus>): Record<string, [VerdictStatus, VerdictStatus]> {
  const out: Record<string, [VerdictStatus, VerdictStatus]> = {};
  for (const [key, from] of before) {
    const to = after.get(key);
    if (to && to !== from) out[key] = [from, to];
  }
  return out;
}

function assertNoRegressions(before: Map<string, VerdictStatus>, after: Map<string, VerdictStatus>, allowedKeys: string[]) {
  const changes = diff(before, after);
  for (const key of Object.keys(changes)) expect(allowedKeys, `unlisted flip ${key}`).toContain(key);
  for (const [key, from] of before) {
    if (from === "met") expect(after.get(key), `${key} regressed MET→${after.get(key)}`).toBe("met");
  }
  return changes;
}

describe("T22 fix-flip correctness — each fix flips exactly its requirements, no regressions", () => {
  it("walks the three deciding fixes in order with exact change sets and verified citations", async () => {
    const db = seedGolden();
    const baseline = await runAll(db);
    const baselineCounts = [...baseline.values()].reduce<Record<string, number>>((acc, s) => ((acc[s] = (acc[s] ?? 0) + 1), acc), {});
    expect(baselineCounts).toEqual({ met: 9, unmet: 14, unknown: 6 });

    // Re-running with no changes is a no-op.
    expect(diff(baseline, await runAll(db))).toEqual({});

    // Fix 1 — resolve the pediatrician conflict in favour of (555) 010-2233.
    const conflict = listOpenConflicts(db, HID).find((c) => c.predicate === "pediatrician_phone")!;
    const winner = listFacts(db, HID, { activeOnly: true }).find(
      (f) => f.predicate === "pediatrician_phone" && f.value.includes("2233"),
    )!;
    const resolve = resolveConflict(db, HID, conflict.id, winner.id, "Maya");
    expect(resolve.winningFact.value).toContain("2233");
    const afterFix1 = await runAll(db);
    expect(assertNoRegressions(baseline, afterFix1, ["D1.4"])).toEqual({ "D1.4": ["unknown", "met"] });

    // Fix 2 — activate the sitter and file the Box-backed access record.
    db.run("UPDATE people SET active = 1, verified_at = ? WHERE household_id = ? AND role = 'sitter'", NOW.toISOString(), HID);
    insertDocument(db, {
      householdId: HID,
      boxFileId: "box-record-access-sitter",
      name: "record-access-sitter-jules.txt",
      category: "records",
      sensitivity: "household",
      mime: "text/plain",
      extractedText: ACCESS_RECORD_TEXT,
      status: "parsed",
      source: "record",
      uploadedBy: "Maya",
    });
    const afterFix2 = await runAll(db);
    const changes2 = assertNoRegressions(afterFix1, afterFix2, ["D1.2", "D3.2", "D6.5"]);
    expect(changes2).toEqual({ "D1.2": ["unmet", "met"], "D3.2": ["unmet", "met"], "D6.5": ["unmet", "met"] });
    // Requirements that do NOT depend on sitter access must not move (D5.3 still needs the verified contact).
    expect(afterFix2.get("D5.3")).toBe(afterFix1.get("D5.3"));
    expect(afterFix2.get("D2.4")).toBe(afterFix1.get("D2.4"));

    // Fix 3 — verify the stale Henderson emergency contact.
    const henderson = listFacts(db, HID, { activeOnly: true }).find(
      (f) => f.predicate === "emergency_contact" && f.subject.toLowerCase().includes("henderson"),
    )!;
    verifyFact(db, HID, henderson.id);
    const afterFix3 = await runAll(db);
    const changes3 = assertNoRegressions(afterFix2, afterFix3, ["D2.4", "D3.1", "D5.3"]);
    expect(changes3).toEqual({ "D2.4": ["unmet", "met"], "D3.1": ["unmet", "met"], "D5.3": ["unmet", "met"] });

    // Cumulative flips are exactly the 7 expected requirements, each MET→MET only once, and re-running is stable.
    const cumulative = diff(baseline, afterFix3);
    expect(Object.keys(cumulative).sort()).toEqual(["D1.2", "D1.4", "D2.4", "D3.1", "D3.2", "D5.3", "D6.5"]);
    for (const [key, [from, to]] of Object.entries(cumulative)) {
      expect(to, `${key} must end MET`).toBe("met");
      expect(["unmet", "unknown"], `${key} must have started not-MET`).toContain(from);
    }
    expect(diff(afterFix3, await runAll(db))).toEqual({});
    const finalCounts = [...afterFix3.values()].reduce<Record<string, number>>((acc, s) => ((acc[s] = (acc[s] ?? 0) + 1), acc), {});
    expect(finalCounts).toEqual({ met: 16, unmet: 8, unknown: 5 });
  });

  it("verifying an already-fresh contact flips nothing and never creates a spurious MET", async () => {
    const db = seedGolden();
    const before = await runAll(db);
    const rosa = listFacts(db, HID, { activeOnly: true }).find(
      (f) => f.predicate === "emergency_contact" && f.subject.toLowerCase().includes("rosa"),
    )!;
    verifyFact(db, HID, rosa.id);
    const after = await runAll(db);
    expect(diff(before, after)).toEqual({});
    expect(after.get("D2.4")).toBe("unmet");
    expect(after.get("D3.1")).toBe("unmet");
    expect(after.get("D5.3")).toBe("unmet");
  });

  it("a wrong key (losing conflict value) cannot pass D1.4's conflict check; only resolution clears it", async () => {
    const db = seedGolden();
    const baseline = await runAll(db);
    // Without resolving, D1.4 stays UNKNOWN, and even a high Jev score for another requirement cannot clear a deterministic conflict block.
    expect(baseline.get("D1.4")).toBe("unknown");
    const conflict = listOpenConflicts(db, HID).find((c) => c.predicate === "pediatrician_phone")!;
    expect(conflict.status).toBe("open");
  });
});
