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
