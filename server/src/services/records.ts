import crypto from "node:crypto";
import { Db, getSetting, nowIso } from "../db";
import type { AppConfig } from "../config";
import type { BoxService } from "./box";
import type { PineconeService } from "./pinecone";
import type { Sensitivity } from "../../../shared/src/types";
import { DocumentRow, HouseholdRow, insertDocument } from "./facts";
import { chunkDocumentText, docChunkId, docChunkMetadata } from "./retrieval";
import { logAudit } from "./audit";

export interface RecordDeps {
  db: Db;
  config: AppConfig;
  box: BoxService;
  pinecone: PineconeService;
}

function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "record";
}

/**
 * Create a Box-backed evidence record document and index it in Pinecone (docs namespace).
 * Used for voice/text facts, conflict resolutions, contact verifications, and access activations.
 */
export async function createEvidenceRecord(
  deps: RecordDeps,
  household: HouseholdRow,
  input: { namePrefix: string; text: string; sensitivity: Sensitivity; category?: string; actor?: string },
): Promise<DocumentRow> {
  const text = input.text.trim();
  if (!text) throw new Error("record text is empty");
  const recordsFolderId = getSetting(deps.db, "box.records_id");
  if (!recordsFolderId) throw new Error("Box records folder is not initialized — run seed-demo first");
  const stamp = nowIso().replace(/[-:.TZ]/g, "").slice(0, 14);
  const fileName = `record-${slugify(input.namePrefix)}-${stamp}-${crypto.randomBytes(2).toString("hex")}.txt`;
  const bytes = Buffer.from(text + "\n", "utf8");
  const uploaded = await deps.box.uploadFile(recordsFolderId, fileName, bytes, "text/plain");
  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  const doc = insertDocument(deps.db, {
    householdId: household.id,
    boxFileId: uploaded.id,
    name: fileName,
    category: input.category ?? "records",
    sensitivity: input.sensitivity,
    mime: "text/plain",
    sha256,
    extractedText: text,
    status: "parsed",
    source: "record",
    uploadedBy: input.actor ?? "system",
  });
  const chunks = chunkDocumentText(text);
  const records = chunks.map((chunk, i) => ({
    id: docChunkId(doc.id, i),
    text: chunk,
    metadata: docChunkMetadata({
      householdId: household.id,
      generation: household.generation,
      sensitivity: doc.sensitivity,
      documentId: doc.id,
      documentName: doc.name,
      category: doc.category,
      kind: "record",
    }),
  }));
  await deps.pinecone.upsertDocuments(deps.config.pineconeNamespaces.docs, records);
  logAudit(deps.db, {
    householdId: household.id,
    actorKind: "person",
    actorRole: input.actor ? "owner" : "system",
    action: "record.create",
    target: doc.name,
    meta: { docId: doc.id, category: doc.category, sensitivity: doc.sensitivity },
  });
  return doc;
}

/** Upsert one fact as a chunk in the facts namespace (used by fixes and seeding). */
export async function upsertFactChunk(
  deps: { config: AppConfig; pinecone: PineconeService },
  household: HouseholdRow,
  fact: { id: number; subject: string; predicate: string; value: string; quote: string | null; sensitivity: Sensitivity; source_document_id: number | null },
): Promise<void> {
  const text = `${fact.subject} ${fact.predicate}: ${fact.value}.${fact.quote ? ` “${fact.quote}”` : ""}`;
  await deps.pinecone.upsertDocuments(deps.config.pineconeNamespaces.facts, [
    {
      id: `fact-${fact.id}`,
      text,
      metadata: {
        household_id: household.id,
        generation: household.generation,
        sensitivity: fact.sensitivity,
        fact_id: String(fact.id),
        doc_id: fact.source_document_id ? String(fact.source_document_id) : "",
        kind: "fact",
      },
    },
  ]);
}
