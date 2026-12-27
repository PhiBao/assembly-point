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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Generated conflict-resolution record text. States the single current value and its source line. */
export function conflictResolutionRecordText(input: {
  subject: string;
  predicate: string;
  value: string;
  quote: string | null;
  day: string;
}): string {
  const label = input.predicate.replace(/_/g, " ");
  return (
    `Current record — ${input.subject}'s ${label}: ${input.value}. ` +
    `The owner resolved the conflicting records on ${input.day} and confirmed this is the single current ${label} for ${input.subject}. ` +
    `Source line: ${input.quote ?? input.value}.`
  );
}

/** Generated contact-verification record text. Lists all emergency contacts currently verified within 12 months. */
export function contactVerificationRecordText(input: {
  subject: string;
  predicate: string;
  value: string;
  day: string;
  verifiedContacts: Array<{ subject: string; value: string; verifiedAt: string }>;
}): string {
  const list = input.verifiedContacts
    .map((c) => `${c.subject} — ${c.value} (verified ${c.verifiedAt.slice(0, 10)})`)
    .join("; ");
  return (
    `Contact verification record. On ${input.day} the owner verified ${input.subject} (${input.predicate}) — ${input.value}. ` +
    `Emergency contacts verified within the last 12 months: ${input.verifiedContacts.length} total. ${list}.`
  );
}

/**
 * Document indexes are eventually consistent: poll until the new record's first chunk is searchable so an
 * immediate drill re-run sees the fix rather than stale source-document evidence.
 */
async function waitForSearchable(
  pinecone: PineconeService,
  namespace: string,
  doc: DocumentRow,
  queryText: string,
  timeoutMs = 20000,
): Promise<boolean> {
  const chunkId = docChunkId(doc.id, 0);
  const started = Date.now();
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      const matches = await pinecone.searchDocuments(namespace, queryText.slice(0, 800), {
        topK: 3,
        filter: { doc_id: { $eq: String(doc.id) } },
        includeFields: ["chunk_text", "doc_id", "doc_name", "kind"],
        postFilter: (m) => m.id === chunkId && Number(m.metadata?.doc_id) === doc.id,
      });
      if (matches.some((m) => m.id === chunkId)) return true;
    } catch {
      /* transient gateway/Pinecone error — retry until the deadline */
    }
    if (Date.now() - started >= timeoutMs) break;
    await sleep(600);
  }
  return false;
}

export interface EvidenceRecordDoc extends DocumentRow {
  /** True only when the record's first chunk was observed searchable in Pinecone (docs namespace). */
  searchable: boolean;
  /** True when the Pinecone upsert call succeeded (searchable can still be false if polling timed out). */
  indexed: boolean;
  /** True when an identical record already existed (retry idempotency) and was reused instead of filing a new Box copy. */
  reused: boolean;
  /** Present when indexing/polling was not confirmed, telling callers to retry or reprocess. */
  indexingNote?: string;
}

/**
 * Create (or reuse) a Box-backed evidence record document and index it in Pinecone (docs namespace).
 * Used for voice/text facts, conflict resolutions, contact verifications, and access activations.
 *
 * Ordering: Box upload happens before any DB insert, so a Box failure leaves state untouched. Retries with the
 * same text + name prefix reuse the existing record instead of filing duplicates. Indexing failures do not
 * discard the filed record: `searchable`/`indexed` are recorded in audit and returned so callers can surface retry.
 */
export async function createEvidenceRecord(
  deps: RecordDeps,
  household: HouseholdRow,
  input: { namePrefix: string; text: string; sensitivity: Sensitivity; category?: string; actor?: string },
): Promise<EvidenceRecordDoc> {
  const text = input.text.trim();
  if (!text) throw new Error("record text is empty");
  const category = input.category ?? "records";
  const prefix = `record-${slugify(input.namePrefix)}-`;
  const existing = deps.db.get<DocumentRow>(
    "SELECT * FROM documents WHERE household_id = ? AND source = 'record' AND category = ? AND sensitivity = ? AND extracted_text = ? AND name LIKE ? ORDER BY id DESC LIMIT 1",
    household.id,
    category,
    input.sensitivity,
    text,
    `${prefix}%`,
  );
  let doc: DocumentRow;
  let reused = false;
  if (existing) {
    doc = existing;
    reused = true;
  } else {
    const recordsFolderId = getSetting(deps.db, "box.records_id");
    if (!recordsFolderId) throw new Error("Box records folder is not initialized — run seed-demo first");
    const stamp = nowIso().replace(/[-:.TZ]/g, "").slice(0, 14);
    const fileName = `record-${slugify(input.namePrefix)}-${stamp}-${crypto.randomBytes(2).toString("hex")}.txt`;
    const bytes = Buffer.from(text + "\n", "utf8");
    const uploaded = await deps.box.uploadFile(recordsFolderId, fileName, bytes, "text/plain");
    const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
    doc = insertDocument(deps.db, {
      householdId: household.id,
      boxFileId: uploaded.id,
      name: fileName,
      category,
      sensitivity: input.sensitivity,
      mime: "text/plain",
      sha256,
      extractedText: text,
      status: "parsed",
      source: "record",
      uploadedBy: input.actor ?? "system",
    });
  }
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
  let indexed = false;
  let searchable = false;
  try {
    await deps.pinecone.upsertDocuments(deps.config.pineconeNamespaces.docs, records);
    indexed = true;
    searchable = await waitForSearchable(deps.pinecone, deps.config.pineconeNamespaces.docs, doc, records[0]?.text ?? text);
  } catch {
    indexed = false;
    searchable = false;
  }
  const indexingNote = searchable
    ? undefined
    : indexed
      ? "Record filed in Box; search indexing did not confirm in time — reprocess or retry shortly."
      : "Record filed in Box; search indexing is pending — reprocess or retry shortly.";
  logAudit(deps.db, {
    householdId: household.id,
    actorKind: "person",
    actorRole: input.actor ? "owner" : "system",
    action: reused ? "record.reuse" : "record.create",
    target: doc.name,
    meta: { docId: doc.id, category: doc.category, sensitivity: doc.sensitivity, searchable, indexed, reused },
  });
  return {
    ...doc,
    searchable,
    indexed,
    reused,
    ...(indexingNote ? { indexingNote } : {}),
  };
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

/** Serialize an evidence record for API responses, including searchable/indexing retry status. */
export function evidenceRecordView(record: EvidenceRecordDoc): {
  documentId: number;
  name: string;
  boxFileId: string | null;
  searchable: boolean;
  indexed: boolean;
  reused: boolean;
  indexingNote?: string;
} {
  return {
    documentId: record.id,
    name: record.name,
    boxFileId: record.box_file_id,
    searchable: record.searchable,
    indexed: record.indexed,
    reused: record.reused,
    ...(record.indexingNote ? { indexingNote: record.indexingNote } : {}),
  };
}
