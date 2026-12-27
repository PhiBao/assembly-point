import { describe, expect, it } from "vitest";
import { openDb, setSetting } from "../server/src/db";
import { HouseholdRow } from "../server/src/services/facts";
import type { BoxService } from "../server/src/services/box";
import type { PineconeService } from "../server/src/services/pinecone";
import {
  conflictResolutionRecordText,
  contactVerificationRecordText,
  createEvidenceRecord,
} from "../server/src/services/records";

const CONFIG = {
  pineconeNamespaces: { docs: "docs", facts: "facts", answers: "answers", drills: "drills" },
} as any;

describe("T11 fix record text builders", () => {
  it("writes a self-contained current-value conflict resolution record without stale numbers", () => {
    const text = conflictResolutionRecordText({
      subject: "Sam",
      predicate: "pediatrician_phone",
      value: "(555) 010-2233",
      quote: "PCP: Dr. Priya Shah — (555) 010-2233",
      day: "2026-12-26",
    });
    expect(text).toBe(
      "Current record — Sam's pediatrician phone: (555) 010-2233. The owner resolved the conflicting records on 2026-12-26 and confirmed this is the single current pediatrician phone for Sam. Source line: PCP: Dr. Priya Shah — (555) 010-2233.",
    );
    expect(text).not.toContain("010-2299");
  });

  it("lists every verified emergency contact within the last 12 months in a verification record", () => {
    const text = contactVerificationRecordText({
      subject: "Henderson family",
      predicate: "emergency_contact",
      value: "(555) 010-6622",
      day: "2026-12-26",
      verifiedContacts: [
        { subject: "Rosa Alvarez", value: "(555) 010-5501", verifiedAt: "2026-11-30T00:00:00Z" },
        { subject: "Henderson family", value: "(555) 010-6622", verifiedAt: "2026-12-26T23:03:56.310Z" },
      ],
    });
    expect(text).toBe(
      "Contact verification record. On 2026-12-26 the owner verified Henderson family (emergency_contact) — (555) 010-6622. Emergency contacts verified within the last 12 months: 2 total. Rosa Alvarez — (555) 010-5501 (verified 2026-11-30); Henderson family — (555) 010-6622 (verified 2026-12-26).",
    );
    expect(text).not.toContain("2024-09-10");
  });
});

describe("T11 record creation waits for Pinecone freshness", () => {
  it("polls until the new record chunk is searchable, then audits the result", async () => {
    const db = openDb(":memory:");
    db.run("INSERT INTO households (name, is_demo, generation, created_at) VALUES (?, 1, ?, ?)", "Test House", "gen1", "2026-12-26T00:00:00.000Z");
    const household = db.get<HouseholdRow>("SELECT * FROM households WHERE id = 1")!;
    setSetting(db, "box.records_id", "records-folder");
    const uploads: string[] = [];
    const box = {
      uploadFile: async (_parentId: string, name: string, bytes: Uint8Array) => {
        uploads.push(name);
        return { id: "box-record-1", name };
      },
    } as unknown as BoxService;
    let searches = 0;
    let upserted: Array<{ id: string; text: string; metadata: Record<string, unknown> }> = [];
    const pinecone = {
      upsertDocuments: async (_ns: string, records: any[]) => {
        upserted = records;
        return { upserted: records.length };
      },
      searchDocuments: async (_ns: string, _q: string, opts: any) => {
        searches += 1;
        if (searches < 3) return [];
        const rec = upserted[0];
        const match = {
          id: rec.id,
          score: 0.99,
          text: rec.text,
          metadata: { ...rec.metadata },
        };
        return opts?.postFilter ? [match].filter(opts.postFilter) : [match];
      },
    } as unknown as PineconeService;

    const doc = await createEvidenceRecord(
      { db, config: CONFIG, box, pinecone },
      household,
      { namePrefix: "verify-henderson", text: "Contact verification record test.", sensitivity: "household", category: "records", actor: "Maya" },
    );
    expect(searches).toBe(3);
    expect(uploads).toHaveLength(1);
    expect(doc.name).toMatch(/^record-verify-henderson-/);
    expect(doc.source).toBe("record");
    expect(doc.box_file_id).toBe("box-record-1");
    expect(upserted[0].id).toBe(`doc-${doc.id}-00`);
    expect(upserted[0].metadata.kind).toBe("record");
    expect(upserted[0].metadata.generation).toBe("gen1");
    const audit = db.get<{ meta_json: string }>("SELECT meta_json FROM audit_events WHERE action = 'record.create' ORDER BY id DESC LIMIT 1")!;
    const meta = JSON.parse(audit.meta_json);
    expect(meta).toMatchObject({ docId: doc.id, category: "records", sensitivity: "household", searchable: true });
  }, 15000);
});

describe("T27.6 retry idempotency and surfaced indexing status", () => {
  it("reuses an identical record on retry after an index failure and reports searchable/indexed/reused", async () => {
    const db = openDb(":memory:");
    db.run("INSERT INTO households (name, is_demo, generation, created_at) VALUES (?, 1, ?, ?)", "Test House", "gen1", "2026-12-27T00:00:00.000Z");
    const household = db.get<HouseholdRow>("SELECT * FROM households WHERE id = 1")!;
    setSetting(db, "box.records_id", "records-folder");
    const uploads: string[] = [];
    const box = {
      uploadFile: async (_parentId: string, name: string, _bytes: Uint8Array) => {
        uploads.push(name);
        return { id: `box-record-${uploads.length}`, name };
      },
    } as unknown as BoxService;
    let failUpserts = true;
    let upserted: any[] = [];
    const pinecone = {
      upsertDocuments: async (_ns: string, records: any[]) => {
        if (failUpserts) throw new Error("pinecone unavailable");
        upserted = records;
        return { upserted: records.length };
      },
      searchDocuments: async (_ns: string, _q: string, opts: any) => {
        const match = {
          id: upserted[0]?.id,
          score: 0.99,
          text: upserted[0]?.text,
          metadata: { ...(upserted[0]?.metadata ?? {}) },
        };
        return opts?.postFilter ? [match].filter(opts.postFilter) : [match];
      },
    } as unknown as PineconeService;
    const deps = { db, config: CONFIG, box, pinecone };
    const input = {
      namePrefix: "conflict-pediatrician_phone",
      text: "Current record — Sam's pediatrician phone: (555) 010-2233. Owner resolved.",
      sensitivity: "household" as const,
      category: "records",
      actor: "Maya",
    };

    // First attempt: Box record is filed, but the index is down → response/audit surface retry status.
    const first = await createEvidenceRecord(deps, household, input);
    expect(first.reused).toBe(false);
    expect(first.indexed).toBe(false);
    expect(first.searchable).toBe(false);
    expect(first.indexingNote).toMatch(/pending|reprocess/i);
    expect(uploads).toHaveLength(1);
    const audit1 = JSON.parse(db.get<{ meta_json: string }>("SELECT meta_json FROM audit_events WHERE action = 'record.create' ORDER BY id DESC LIMIT 1")!.meta_json);
    expect(audit1).toMatchObject({ docId: first.id, searchable: false, indexed: false, reused: false });

    // Retry with index back: identical text+prefix reuses the same Box/DB record (no duplicate upload).
    failUpserts = false;
    const retry = await createEvidenceRecord(deps, household, input);
    expect(retry.id).toBe(first.id);
    expect(retry.reused).toBe(true);
    expect(retry.indexed).toBe(true);
    expect(retry.searchable).toBe(true);
    expect(retry.indexingNote).toBeUndefined();
    expect(uploads).toHaveLength(1);
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM documents WHERE household_id = 1 AND source = 'record'")!.n).toBe(1);
    expect(upserted[0].id).toBe(`doc-${first.id}-00`);
    const audit2 = JSON.parse(db.get<{ meta_json: string }>("SELECT meta_json FROM audit_events WHERE action = 'record.reuse' ORDER BY id DESC LIMIT 1")!.meta_json);
    expect(audit2).toMatchObject({ docId: first.id, searchable: true, indexed: true, reused: true });
  });
});
