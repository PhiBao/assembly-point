import crypto from "node:crypto";
import path from "node:path";
import { CAN_READ_SENSITIVITY, ALLOWED_DOC_EXTENSIONS, UNPARSED_DOC_EXTENSIONS, MAX_DOC_BYTES, THRESHOLDS } from "../../../shared/src/constants";
import type { DocumentView, DocumentsView, Role, Sensitivity, UploadExtraction, UploadResult, VaultCategory } from "../../../shared/src/types";
import { Db, getSetting, nowIso, setSetting } from "../db";
import { getHousehold, HouseholdRow, DocumentRow, insertDocument, listDocuments, getDocument, updateDocument, extractFactsWithModel, ingestDocumentFacts, FactRow } from "./facts";
import { chunkDocumentText, docChunkId, docChunkMetadata } from "./retrieval";
import { upsertFactChunk } from "./records";
import { logAudit } from "./audit";
import type { BoxService } from "./box";
import type { PineconeService } from "./pinecone";
import type { AppConfig } from "../config";

export const VAULT_CATEGORIES: VaultCategory[] = ["insurance", "medical", "school", "pets", "identity", "contacts", "utilities", "home", "other"];
export const TEXT_EXTENSIONS = ALLOWED_DOC_EXTENSIONS;
export const UNPARSED_EXTENSIONS = UNPARSED_DOC_EXTENSIONS;

const TEXT_EXT_SET = new Set<string>(TEXT_EXTENSIONS);
const UNPARSED_EXT_SET = new Set<string>(UNPARSED_EXTENSIONS);
const HTML_EXT_SET = new Set([".html", ".htm"]);
const MIME_BY_EXT: Record<string, string> = {
  ".md": "text/markdown",
  ".txt": "text/plain",
  ".html": "text/html",
  ".htm": "text/html",
  ".json": "application/json",
  ".csv": "text/csv",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

export class VaultError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "VaultError";
    this.status = status;
    this.code = code;
  }
}

export interface VaultDeps {
  db: Db;
  config: AppConfig;
  box: BoxService;
  pinecone: PineconeService;
  openrouter: { chatJson: <T>(messages: any[], validate: (v: unknown) => T) => Promise<{ value: T; result: { modelUsed: string; ms: number } }> };
}

export interface VaultActor {
  householdId: number;
  role: Role;
  isDemo: boolean;
  displayName: string;
}

export function sanitizeFilename(raw: string): string {
  const base = String(raw ?? "").split(/[\\/]/).pop() ?? "";
  let cleaned = base.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "").replace(/\s+/g, " ").trim();
  if (!cleaned || cleaned === "." || cleaned === "..") cleaned = "document.txt";
  if (cleaned.length > 120) {
    const ext = path.extname(cleaned).slice(0, 12);
    cleaned = cleaned.slice(0, 120 - ext.length) + ext;
  }
  return cleaned;
}

export function fileExtension(name: string): string {
  return path.extname(String(name ?? "")).toLowerCase();
}

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

/** Extracts plain text for supported text formats; HTML scripts/styles/tags are stripped. Returns null for binary files or empty text. */
export function extractTextFromBytes(bytes: Uint8Array, ext: string): string | null {
  if (!TEXT_EXT_SET.has(ext)) return null;
  const raw = Buffer.from(bytes).toString("utf8").replace(/^\uFEFF/, "");
  let text: string;
  if (HTML_EXT_SET.has(ext)) {
    text = decodeEntities(
      raw
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<[^>]+>/g, " "),
    )
      .replace(/[ \t]+/g, " ")
      .replace(/\n\s*\n+/g, "\n\n")
      .trim();
  } else {
    text = raw.replace(/\r\n/g, "\n").trim();
  }
  return text.length > 0 ? text : null;
}

export function expiryState(expiresOn: string | null, now: Date = new Date()): DocumentView["expiryState"] {
  if (!expiresOn) return "none";
  const t = Date.parse(`${expiresOn.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(t)) return "none";
  const days = (t - now.getTime()) / 86400000;
  if (days < 0) return "expired";
  if (days <= THRESHOLDS.docExpiryWarnDays) return "soon";
  return "ok";
}

export function canReadDocument(role: Role, sensitivity: Sensitivity): boolean {
  return CAN_READ_SENSITIVITY[role].includes(sensitivity);
}

export function toDocumentView(doc: DocumentRow, factCount: number, now: Date = new Date()): DocumentView {
  const hasText = Boolean(doc.extracted_text && doc.extracted_text.trim().length > 0);
  return {
    id: doc.id,
    name: doc.name,
    category: (VAULT_CATEGORIES.includes(doc.category as VaultCategory) ? doc.category : "other") as VaultCategory,
    sensitivity: doc.sensitivity,
    mime: doc.mime ?? "application/octet-stream",
    status: doc.status,
    source: doc.source,
    uploadedBy: doc.uploaded_by,
    boxFileId: doc.box_file_id,
    sha256: doc.sha256,
    hasText,
    factCount,
    expiresOn: doc.expires_on,
    expiryState: expiryState(doc.expires_on, now),
    canReprocess: doc.source === "upload" && hasText,
    createdAt: doc.created_at,
    updatedAt: doc.updated_at,
  };
}

function factCountsByDocument(db: Db, householdId: number): Map<number, number> {
  const rows = db.all<{ source_document_id: number; n: number }>(
    "SELECT source_document_id, COUNT(*) AS n FROM facts WHERE household_id = ? AND status = 'active' AND source_document_id IS NOT NULL GROUP BY source_document_id",
    householdId,
  );
  return new Map(rows.map((r) => [Number(r.source_document_id), Number(r.n)]));
}

export function listVaultDocuments(deps: VaultDeps, actor: VaultActor, now: Date = new Date()): DocumentsView {
  const counts = factCountsByDocument(deps.db, actor.householdId);
  const visible = listDocuments(deps.db, actor.householdId)
    .filter((d) => canReadDocument(actor.role, d.sensitivity))
    .map((d) => toDocumentView(d, counts.get(d.id) ?? 0, now));
  const extra = [...new Set(visible.map((d) => d.category))].filter((c) => !VAULT_CATEGORIES.includes(c));
  return {
    documents: visible,
    categories: [...VAULT_CATEGORIES, ...extra],
    limits: { maxBytes: MAX_DOC_BYTES, textExtensions: [...TEXT_EXTENSIONS], unparsedExtensions: [...UNPARSED_EXTENSIONS] },
  };
}

export function getReadableDocument(deps: VaultDeps, actor: VaultActor, documentId: number): DocumentRow | null {
  const doc = getDocument(deps.db, actor.householdId, documentId);
  if (!doc || !canReadDocument(actor.role, doc.sensitivity)) return null;
  return doc;
}

async function vaultCategoryFolder(deps: VaultDeps, category: string): Promise<string> {
  let vaultId = getSetting(deps.db, "box.vault_id");
  if (!vaultId) {
    const base = await deps.box.ensureBaseFolders();
    vaultId = base.vaultId;
    setSetting(deps.db, "box.root_id", base.rootId);
    setSetting(deps.db, "box.vault_id", base.vaultId);
    setSetting(deps.db, "box.records_id", base.recordsId);
    setSetting(deps.db, "box.drills_id", base.drillsId);
    setSetting(deps.db, "box.cards_id", base.cardsId);
  }
  const key = `box.vault.${category}`;
  let folderId = getSetting(deps.db, key);
  if (!folderId) {
    const folder = await deps.box.ensureFolder(category, vaultId);
    folderId = folder.id;
    setSetting(deps.db, key, folderId);
  }
  return folderId;
}

function docChunkRecords(household: HouseholdRow, doc: DocumentRow) {
  return chunkDocumentText(doc.extracted_text ?? "").map((chunk, index) => ({
    id: docChunkId(doc.id, index),
    text: chunk,
    metadata: docChunkMetadata({
      householdId: household.id,
      generation: household.generation,
      sensitivity: doc.sensitivity,
      documentId: doc.id,
      documentName: doc.name,
      category: doc.category,
      kind: "doc" as const,
    }),
  }));
}

async function indexDocumentChunks(deps: VaultDeps, household: HouseholdRow, doc: DocumentRow): Promise<number> {
  const records = docChunkRecords(household, doc);
  if (records.length === 0) return 0;
  await deps.pinecone.upsertDocuments(deps.config.pineconeNamespaces.docs, records);
  return records.length;
}

async function indexFacts(deps: VaultDeps, household: HouseholdRow, facts: FactRow[]): Promise<void> {
  for (const fact of facts) await upsertFactChunk(deps, household, fact);
}

function mimeForExtension(ext: string): string {
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

export interface UploadInput {
  originalName: string;
  bytes: Uint8Array;
  category: string;
  sensitivity: string;
}

/** Validate and store an uploaded document in Box, extract facts with quote verification and index in Pinecone. */
export async function uploadVaultDocument(deps: VaultDeps, actor: VaultActor, input: UploadInput): Promise<UploadResult> {
  if (actor.role !== "owner" && actor.role !== "family") {
    throw new VaultError(403, "forbidden", "You do not have access to the vault.");
  }
  const category = String(input.category ?? "");
  if (!VAULT_CATEGORIES.includes(category as VaultCategory)) {
    throw new VaultError(400, "invalid_category", "Choose a vault category.");
  }
  const sensitivity = String(input.sensitivity ?? "household");
  if (sensitivity !== "household" && sensitivity !== "family" && sensitivity !== "owner_only") {
    throw new VaultError(400, "invalid_visibility", "Visibility must be household, family, or owner_only.");
  }
  if (actor.role !== "owner" && sensitivity === "owner_only") {
    throw new VaultError(403, "forbidden_visibility", "Only an owner can file an owner-only document.");
  }
  const safeName = sanitizeFilename(input.originalName);
  const ext = fileExtension(safeName);
  if (!TEXT_EXT_SET.has(ext) && !UNPARSED_EXT_SET.has(ext)) {
    throw new VaultError(
      400,
      "unsupported_type",
      `That file type isn't accepted. Use ${TEXT_EXTENSIONS.join(", ")} for text extraction, or ${UNPARSED_EXTENSIONS.join(", ")} for safekeeping (no text extraction).`,
    );
  }
  const bytes = Buffer.from(input.bytes);
  if (bytes.length === 0) throw new VaultError(400, "empty_file", "The uploaded file is empty.");
  if (bytes.length > MAX_DOC_BYTES) throw new VaultError(413, "too_large", "Documents are limited to 1 MB.");
  const mime = mimeForExtension(ext);
  const household = getHousehold(deps.db, actor.householdId);
  if (!household) throw new VaultError(404, "not_found", "Household not found.");

  let uploaded: { id: string; name: string };
  try {
    const folderId = await vaultCategoryFolder(deps, category);
    uploaded = await deps.box.uploadFile(folderId, safeName, bytes, mime);
  } catch {
    throw new VaultError(502, "box_unavailable", "The document could not be stored in Box. Nothing was saved.");
  }

  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  const text = extractTextFromBytes(bytes, ext);
  let doc = insertDocument(deps.db, {
    householdId: household.id,
    boxFileId: uploaded.id,
    name: safeName,
    category,
    sensitivity,
    mime,
    sha256,
    extractedText: text,
    expiresOn: null,
    status: text ? "parsed" : "needs_facts",
    source: "upload",
    uploadedBy: actor.displayName,
  });

  let extraction: UploadExtraction;
  if (!text) {
    extraction = {
      status: "not_text",
      accepted: 0,
      rejected: 0,
      warning: "Stored in Box for safekeeping. This file type is not parsed, so no facts were extracted yet.",
    };
  } else {
    let indexed = 0;
    try {
      indexed = await indexDocumentChunks(deps, household, doc);
    } catch {
      indexed = 0;
    }
    try {
      const outcome = await extractFactsWithModel(deps.openrouter, text);
      const facts = ingestDocumentFacts(deps.db, { householdId: household.id, document: doc, facts: outcome.accepted });
      await indexFacts(deps, household, facts);
      extraction = {
        status: facts.length > 0 ? "extracted" : "no_facts",
        modelUsed: outcome.modelUsed,
        ms: outcome.ms,
        accepted: facts.length,
        rejected: outcome.rejected.length,
      };
      if (indexed === 0) {
        extraction.warning = "Facts were extracted, but search indexing failed; use Reprocess to retry indexing.";
        doc = updateDocument(deps.db, household.id, doc.id, { status: "needs_facts" });
      }
    } catch {
      doc = updateDocument(deps.db, household.id, doc.id, { status: "needs_facts" });
      extraction = {
        status: "failed",
        accepted: 0,
        rejected: 0,
        warning: "Stored in Box, but facts could not be extracted right now. Use Reprocess to try again.",
      };
    }
  }

  logAudit(deps.db, {
    householdId: household.id,
    actorKind: actor.isDemo ? "demo" : "person",
    actorRole: actor.role,
    action: "document.upload",
    target: String(doc.id),
    meta: { category, sensitivity, bytes: bytes.length, facts: extraction.accepted, extraction: extraction.status },
  });
  const counts = factCountsByDocument(deps.db, household.id);
  return { document: toDocumentView(doc, counts.get(doc.id) ?? 0), extraction };
}

/** Re-run extraction and indexing for an uploaded document (replaces its previous active document facts). */
export async function reprocessVaultDocument(deps: VaultDeps, actor: VaultActor, documentId: number): Promise<UploadResult> {
  if (actor.role !== "owner" && actor.role !== "family") {
    throw new VaultError(403, "forbidden", "You do not have access to the vault.");
  }
  const household = getHousehold(deps.db, actor.householdId);
  const doc = getReadableDocument(deps, actor, documentId);
  if (!household || !doc) throw new VaultError(404, "not_found", "Document not found.");
  if (doc.source !== "upload") {
    throw new VaultError(409, "fixture_locked", "Seeded and generated documents are curated and cannot be reprocessed. Upload a new copy to extract it again.");
  }
  const text = doc.extracted_text?.trim();
  if (!text) {
    throw new VaultError(422, "unreadable", "This file type is not parsed, so there is no text to extract. Upload a text-based copy (.txt, .md, .html, .json, .csv).");
  }

  let outcome: Awaited<ReturnType<typeof extractFactsWithModel>>;
  try {
    outcome = await extractFactsFromModel(deps, text);
  } catch {
    throw new VaultError(502, "extraction_failed", "Fact extraction failed. Nothing was changed; try again.");
  }

  const now = nowIso();
  let inserted: FactRow[] = [];
  let superseded = 0;
  deps.db.transaction(() => {
    const old = deps.db.all<{ id: number }>(
      "SELECT id FROM facts WHERE household_id = ? AND source_document_id = ? AND source_kind = 'document' AND status = 'active'",
      household.id,
      doc.id,
    );
    for (const row of old) {
      deps.db.run("UPDATE facts SET status = 'superseded', updated_at = ? WHERE id = ?", now, row.id);
      superseded += 1;
    }
    inserted = ingestDocumentFacts(deps.db, { householdId: household.id, document: doc, facts: outcome.accepted });
  });

  let updated: DocumentRow;
  try {
    await indexDocumentChunks(deps, household, doc);
    await indexFacts(deps, household, inserted);
    updated = updateDocument(deps.db, household.id, doc.id, { status: "parsed" });
  } catch {
    updateDocument(deps.db, household.id, doc.id, { status: "needs_facts" });
    throw new VaultError(502, "index_failed", "The facts were saved, but search indexing failed. Try Reprocess again.");
  }

  const extraction: UploadExtraction = {
    status: inserted.length > 0 ? "extracted" : "no_facts",
    modelUsed: outcome.modelUsed,
    ms: outcome.ms,
    accepted: inserted.length,
    rejected: outcome.rejected.length,
  };
  logAudit(deps.db, {
    householdId: household.id,
    actorKind: actor.isDemo ? "demo" : "person",
    actorRole: actor.role,
    action: "document.reprocess",
    target: String(doc.id),
    meta: { facts: inserted.length, rejected: outcome.rejected.length, superseded, extraction: extraction.status },
  });
  const counts = factCountsByDocument(deps.db, household.id);
  return { document: toDocumentView(updated, counts.get(updated.id) ?? 0), extraction };
}

async function extractFactsFromModel(deps: VaultDeps, text: string) {
  return extractFactsWithModel(deps.openrouter, text);
}

export async function downloadVaultDocument(
  deps: VaultDeps,
  actor: VaultActor,
  documentId: number,
): Promise<{ doc: DocumentRow; bytes: Uint8Array }> {
  if (actor.role !== "owner" && actor.role !== "family") {
    throw new VaultError(403, "forbidden", "You do not have access to the vault.");
  }
  const doc = getReadableDocument(deps, actor, documentId);
  if (!doc || !doc.box_file_id) throw new VaultError(404, "not_found", "Document not found.");
  try {
    const dl = await deps.box.downloadFile(doc.box_file_id);
    return { doc, bytes: dl.bytes };
  } catch {
    throw new VaultError(502, "box_unavailable", "The file could not be downloaded from Box right now.");
  }
}
