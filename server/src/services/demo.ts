import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AppContext } from "../app";
import { getSetting, nowIso, setSetting } from "../db";
import { DRILLS } from "../../../shared/src/drills";
import type { FixtureManifest } from "../../../shared/src/types";
import { quoteIsSubstring } from "../../../shared/src/text";
import {
  detectConflicts,
  getDemoHousehold,
  insertDocument,
  insertFact,
  listDocuments,
  listFacts,
  listOpenConflicts,
  listPeople,
  DocumentRow,
  HouseholdRow,
} from "./facts";
import { chunkDocumentText, docChunkId, docChunkMetadata } from "./retrieval";
import { runDrill } from "./drills";
import { logAudit } from "./audit";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const MANIFEST_PATH = path.join(ROOT, "fixtures", "household-manifest.json");

export interface SeedSummary {
  householdId: number;
  householdName: string;
  generation: string;
  alreadySeeded?: boolean;
  documents: number;
  reusedBoxFiles: number;
  uploadedBoxFiles: number;
  facts: number;
  conflicts: number;
  pineconeDocs: number;
  pineconeFacts: number;
  runs: Array<{ drillKey: string; runId: number; met: number; unmet: number; unknown: number; total: number }>;
}

function readManifest(): FixtureManifest {
  return JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8")) as FixtureManifest;
}

export async function wipeDemo(ctx: AppContext): Promise<{ wiped: boolean }> {
  const existing = getDemoHousehold(ctx.db);
  if (!existing) return { wiped: false };
  // Release any WorkOS organization bound to the demo household so the next sign-in re-binds the new row.
  const orgBindings = ctx.db.all<{ key: string }>(
    "SELECT key FROM settings WHERE key LIKE 'workos.org_household.%' AND value = ?",
    String(existing.id),
  );
  for (const b of orgBindings) ctx.db.run("DELETE FROM settings WHERE key = ?", b.key);
  ctx.db.run("DELETE FROM settings WHERE key = ?", `household.workos_org.${existing.id}`);
  ctx.db.run("DELETE FROM audit_events WHERE household_id = ?", existing.id);
  ctx.db.run("DELETE FROM households WHERE id = ?", existing.id);
  for (const key of ["demo.household_id", "demo.generation"]) {
    ctx.db.run("DELETE FROM settings WHERE key = ?", key);
  }
  return { wiped: true };
}

async function upsertFactChunk(
  ctx: AppContext,
  household: HouseholdRow,
  fact: { id: number; subject: string; predicate: string; value: string; quote: string | null; sensitivity: any; source_document_id: number | null },
): Promise<void> {
  const text = `${fact.subject} ${fact.predicate}: ${fact.value}.${fact.quote ? ` “${fact.quote}”` : ""}`;
  await ctx.pinecone.upsertDocuments(ctx.config.pineconeNamespaces.facts, [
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

export async function seedDemo(ctx: AppContext, opts: { force?: boolean } = {}): Promise<SeedSummary> {
  const existing = getDemoHousehold(ctx.db);
  if (existing) {
    if (!opts.force) {
      return {
        householdId: existing.id,
        householdName: existing.name,
        generation: existing.generation,
        alreadySeeded: true,
        documents: listDocuments(ctx.db, existing.id).length,
        reusedBoxFiles: 0,
        uploadedBoxFiles: 0,
        facts: listFacts(ctx.db, existing.id, { activeOnly: true }).length,
        conflicts: listOpenConflicts(ctx.db, existing.id).length,
        pineconeDocs: 0,
        pineconeFacts: 0,
        runs: [],
      };
    }
    await wipeDemo(ctx);
  }

  if (!ctx.config.boxRootFolderId) throw new Error("BOX_ROOT_FOLDER_ID is not configured");
  const manifest = readManifest();
  const generation = crypto.randomBytes(4).toString("hex");
  const now = nowIso();
  const hhInsert = ctx.db.run(
    "INSERT INTO households (name, is_demo, generation, created_at) VALUES (?, 1, ?, ?)",
    manifest.householdName,
    generation,
    now,
  );
  const household = ctx.db.get<HouseholdRow>("SELECT * FROM households WHERE id = ?", hhInsert.lastInsertRowid)!;
  setSetting(ctx.db, "demo.household_id", String(household.id));
  setSetting(ctx.db, "demo.generation", generation);

  // people
  for (const p of manifest.people) {
    ctx.db.run(
      "INSERT INTO people (household_id, display_name, email, role, active, verified_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      household.id,
      p.name,
      p.email,
      p.role,
      p.active ? 1 : 0,
      p.verifiedAt ?? null,
      now,
    );
  }

  // Box folders (base + category folders under Vault)
  const base = await ctx.box.ensureBaseFolders();
  setSetting(ctx.db, "box.root_id", base.rootId);
  setSetting(ctx.db, "box.vault_id", base.vaultId);
  setSetting(ctx.db, "box.records_id", base.recordsId);
  setSetting(ctx.db, "box.drills_id", base.drillsId);
  setSetting(ctx.db, "box.cards_id", base.cardsId);
  const categoryFolders = new Map<string, string>();
  for (const d of manifest.documents) {
    if (categoryFolders.has(d.category)) continue;
    let folderId = getSetting(ctx.db, `box.vault.${d.category}`);
    if (!folderId) {
      const folder = await ctx.box.ensureFolder(d.category, base.vaultId);
      folderId = folder.id;
      setSetting(ctx.db, `box.vault.${d.category}`, folderId);
    }
    categoryFolders.set(d.category, folderId);
  }

  // Upload / reuse fixture documents in Box, insert document rows
  let uploadedBoxFiles = 0;
  let reusedBoxFiles = 0;
  const docRowsByName = new Map<string, DocumentRow>();
  const categoryListing = new Map<string, Array<{ id: string; name: string; type: string }>>();
  for (const d of manifest.documents) {
    const folderId = categoryFolders.get(d.category)!;
    let listing = categoryListing.get(d.category);
    if (!listing) {
      listing = await ctx.box.listItems(folderId);
      categoryListing.set(d.category, listing);
    }
    const fullPath = path.join(ROOT, d.sourcePath);
    const bytes = fs.readFileSync(fullPath);
    const text = bytes.toString("utf8");
    const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
    let boxFileId: string;
    const existingItem = listing.find((i) => i.type === "file" && i.name === d.name);
    if (existingItem) {
      boxFileId = existingItem.id;
      reusedBoxFiles += 1;
    } else {
      const up = await ctx.box.uploadFile(folderId, d.name, bytes, d.mime);
      boxFileId = up.id;
      listing.push({ id: up.id, name: up.name, type: "file" });
      uploadedBoxFiles += 1;
    }
    const row = insertDocument(ctx.db, {
      householdId: household.id,
      boxFileId,
      name: d.name,
      category: d.category,
      sensitivity: d.sensitivity,
      mime: d.mime,
      sha256,
      extractedText: text,
      expiresOn: d.expiresOn ?? null,
      status: "parsed",
      source: "fixture",
      uploadedBy: "seed",
    });
    docRowsByName.set(d.name, row);
  }

  // Insert curated doc-backed facts (quotes verified against the uploaded text)
  let factCount = 0;
  for (const f of manifest.facts) {
    const doc = docRowsByName.get(f.document);
    if (!doc) throw new Error(`manifest fact references unknown document ${f.document}`);
    const text = doc.extracted_text ?? "";
    if (!quoteIsSubstring(f.quote, text)) throw new Error(`manifest fact quote not found in ${f.document}: ${f.predicate}`);
    insertFact(ctx.db, {
      householdId: household.id,
      subject: f.subject,
      predicate: f.predicate,
      value: f.value,
      category: doc.category,
      sensitivity: doc.sensitivity,
      sourceKind: "document",
      sourceDocumentId: doc.id,
      boxFileId: doc.box_file_id,
      quote: f.quote,
      verifiedAt: f.verifiedAt,
      expiresOn: f.expiresOn ?? doc.expires_on ?? null,
    });
    factCount += 1;
  }
  detectConflicts(ctx.db, household.id);
  const openConflicts = listOpenConflicts(ctx.db, household.id);

  // Pinecone: docs namespace + facts namespace
  await ctx.pinecone.ensureIndex();
  const docRecords = listDocuments(ctx.db, household.id).flatMap((doc) =>
    chunkDocumentText(doc.extracted_text ?? "").map((chunk, i) => ({
      id: docChunkId(doc.id, i),
      text: chunk,
      metadata: docChunkMetadata({
        householdId: household.id,
        generation,
        sensitivity: doc.sensitivity,
        documentId: doc.id,
        documentName: doc.name,
        category: doc.category,
        kind: "doc",
      }),
    })),
  );
  await ctx.pinecone.upsertDocuments(ctx.config.pineconeNamespaces.docs, docRecords);
  const activeFacts = listFacts(ctx.db, household.id, { activeOnly: true });
  for (const f of activeFacts) await upsertFactChunk(ctx, household, f);

  // Initial drill runs
  const runs: SeedSummary["runs"] = [];
  for (const drill of DRILLS) {
    const run = await runDrill(
      { db: ctx.db, retriever: ctx.pinecone, decision: ctx.jev, namespaces: ctx.config.pineconeNamespaces },
      { householdId: household.id, drillKey: drill.key, actor: "seed", actorRole: "owner" },
    );
    runs.push({ drillKey: drill.key, runId: run.runId, ...run.summary });
  }
  logAudit(ctx.db, {
    householdId: household.id,
    actorKind: "system",
    action: "demo.seed",
    target: String(household.id),
    meta: { generation, documents: manifest.documents.length, facts: factCount, conflicts: openConflicts.length },
  });
  return {
    householdId: household.id,
    householdName: household.name,
    generation,
    documents: manifest.documents.length,
    reusedBoxFiles,
    uploadedBoxFiles,
    facts: factCount,
    conflicts: openConflicts.length,
    pineconeDocs: docRecords.length,
    pineconeFacts: activeFacts.length,
    runs,
  };
}

export async function resetDemo(ctx: AppContext): Promise<SeedSummary> {
  return seedDemo(ctx, { force: true });
}

export function demoSummary(ctx: AppContext) {
  const household = getDemoHousehold(ctx.db);
  if (!household) return null;
  return {
    householdId: household.id,
    name: household.name,
    generation: household.generation,
    people: listPeople(ctx.db, household.id).map((p) => ({ name: p.display_name, role: p.role, active: p.active === 1 })),
    documents: listDocuments(ctx.db, household.id).length,
    facts: listFacts(ctx.db, household.id, { activeOnly: true }).length,
    openConflicts: listOpenConflicts(ctx.db, household.id).length,
  };
}
