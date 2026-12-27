import { z } from "zod";
import type { Hono } from "hono";
import type { AppContext } from "../app";
import { ownerRequired, rolesRequired, type AppEnv } from "../auth/middleware";
import type { AuthSession } from "../auth/service";
import { THRESHOLDS } from "../../../shared/src/constants";
import type { ConflictView, FactView, FactsView, Sensitivity } from "../../../shared/src/types";
import { getDocument, getFact, getHousehold, insertFact, listDocuments, listFacts, listOpenConflicts, parseConflictFactIds, detectConflicts, resolveConflict, validateConflictResolution, verifyFact, updateDocument, ConflictStateError, FactNotFoundError, DocumentRow, FactRow } from "../services/facts";
import { contactVerificationRecordText, conflictResolutionRecordText, createEvidenceRecord, evidenceRecordView, upsertFactChunk } from "../services/records";
import { expiryState, toDocumentView } from "../services/vault";
import { logAudit } from "../services/audit";
import { nowIso } from "../db";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const t = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === value;
}

function isFresh(iso: string | null, days: number, nowMs: number): boolean {
  if (!iso) return false;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return false;
  const diff = (nowMs - t) / 86400000;
  return diff >= -0.01 && diff <= days;
}

function factStaleness(fact: FactRow, nowMs: number): FactView["staleness"] {
  if (fact.predicate === "emergency_contact") {
    if (!fact.verified_at) return "unverified";
    return isFresh(fact.verified_at, THRESHOLDS.contactVerifiedDays, nowMs) ? "verified" : "stale";
  }
  return fact.verified_at ? "verified" : "unverified";
}

function canSeeFact(role: AuthSession["role"], sensitivity: Sensitivity): boolean {
  if (role === "owner") return true;
  if (role === "family") return sensitivity !== "owner_only";
  return sensitivity === "household";
}

function buildFactsView(ctx: AppContext, auth: AuthSession, now = new Date()): FactsView {
  const nowMs = now.getTime();
  const household = getHousehold(ctx.db, auth.householdId);
  if (!household) throw new FactNotFoundError("Household not found.");
  const active = listFacts(ctx.db, household.id, { activeOnly: true });
  const docs = new Map(listDocuments(ctx.db, household.id).map((d) => [d.id, d]));
  const activeById = new Map(active.map((f) => [f.id, f]));
  const open = listOpenConflicts(ctx.db, household.id);
  const showProvenance = auth.role === "owner" || auth.role === "family";

  // Only conflicts whose facts are all visible to this role are shown; their fact ids are the only conflict flags.
  const visibleConflicts = open
    .map((c) => ({ conflict: c, conflictFacts: parseConflictFactIds(c).map((id) => activeById.get(id)).filter((f): f is FactRow => Boolean(f)) }))
    .filter(({ conflictFacts }) => conflictFacts.length >= 2 && conflictFacts.every((f) => canSeeFact(auth.role, f.sensitivity)));
  const conflictIdByFact = new Map<number, number>();
  for (const { conflict, conflictFacts } of visibleConflicts) for (const f of conflictFacts) conflictIdByFact.set(f.id, conflict.id);
  const visibleFacts = active.filter((f) => canSeeFact(auth.role, f.sensitivity));
  const facts: FactView[] = visibleFacts.map((f) => {
    const doc = f.source_document_id ? docs.get(f.source_document_id) : undefined;
    const conflictId = conflictIdByFact.get(f.id) ?? null;
    const view: FactView = {
      id: f.id,
      subject: f.subject,
      predicate: f.predicate,
      value: f.value,
      category: f.category,
      sensitivity: f.sensitivity,
      sourceKind: f.source_kind,
      verifiedAt: f.verified_at,
      expiresOn: f.expires_on,
      expiryState: expiryState(f.expires_on, now),
      staleness: factStaleness(f, nowMs),
      conflict: conflictId !== null,
      conflictId,
      createdAt: f.created_at,
      updatedAt: f.updated_at,
    };
    if (showProvenance) {
      view.quote = f.quote;
      view.documentName = doc?.name ?? null;
      view.boxFileId = f.box_file_id ?? doc?.box_file_id ?? null;
    }
    return view;
  });

  const conflicts: ConflictView[] = [];
  for (const { conflict: c, conflictFacts } of visibleConflicts) {
    conflicts.push({
      id: c.id,
      subjectKey: c.subject_key,
      predicate: c.predicate,
      createdAt: c.created_at,
      facts: conflictFacts.map((f) => {
        const doc = f.source_document_id ? docs.get(f.source_document_id) : undefined;
        return {
          id: f.id,
          subject: f.subject,
          predicate: f.predicate,
          value: f.value,
          sourceKind: f.source_kind,
          sensitivity: f.sensitivity,
          verifiedAt: f.verified_at,
          createdAt: f.created_at,
          ...(showProvenance ? { quote: f.quote, documentName: doc?.name ?? null, boxFileId: f.box_file_id ?? doc?.box_file_id ?? null } : {}),
        };
      }),
    });
  }

  return {
    facts,
    conflicts,
    counts: {
      active: facts.length,
      conflicts: conflicts.length,
      stale: facts.filter((f) => f.staleness === "stale").length,
    },
    canManage: auth.role === "owner",
    ...(auth.isDemo ? { note: "Demo view — fixes apply to the synthetic Alvarez House only." } : {}),
  };
}

const AddFactSchema = z.object({
  subject: z.string().trim().min(1).max(80),
  predicate: z.string().trim().min(2).max(48).regex(/^[a-z][a-z0-9_]*$/, "predicate must be snake_case"),
  value: z.string().trim().min(1).max(240),
  quote: z.string().trim().min(1).max(500).optional(),
  category: z.string().trim().min(1).max(40).regex(/^[a-z][a-z0-9_-]*$/).optional(),
  sensitivity: z.enum(["household", "family", "owner_only"]).optional(),
  expiresOn: z.string().trim().optional(),
  sourceKind: z.enum(["text", "voice", "owner"]).optional(),
});
const VerifyBodySchema = z.object({ expiresOn: z.string().trim().optional() }).optional();
const ResolveSchema = z.object({ conflictId: z.coerce.number().int().positive() });

function errorStatus(c: any, e: unknown) {
  if (e instanceof FactNotFoundError) return c.json({ error: { code: "not_found", message: e.message } }, 404);
  if (e instanceof ConflictStateError) return c.json({ error: { code: "conflict_state", message: e.message } }, 409);
  throw e;
}

export function registerFactRoutes(app: Hono<AppEnv>, ctx: AppContext): void {
  // Role-scoped facts list + open conflicts (sitter: household facts only, no provenance fields).
  app.get("/api/facts", (c) => {
    const auth = rolesRequired(c, ["owner", "family", "sitter"]);
    if (auth instanceof Response) return auth;
    const view = buildFactsView(ctx, auth);
    c.header("Cache-Control", "no-store");
    return c.json(view);
  });

  // Add a fact by text (owner/family; never sitter). Every fact carries provenance (actor + quote + date).
  app.post("/api/facts", async (c) => {
    const auth = rolesRequired(c, ["owner", "family"]);
    if (auth instanceof Response) return auth;
    const body = await c.req.json().catch(() => null);
    const parsed = AddFactSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: "invalid_request", message: "Provide a subject, snake_case predicate, and value; the quote defaults to the value." } }, 400);
    }
    const household = getHousehold(ctx.db, auth.householdId);
    if (!household) return c.json({ error: { code: "not_found", message: "Household not found." } }, 404);
    const sensitivity = parsed.data.sensitivity ?? "household";
    if (auth.role !== "owner" && sensitivity === "owner_only") {
      return c.json({ error: { code: "forbidden_visibility", message: "Only an owner can add an owner-only fact." } }, 403);
    }
    if (parsed.data.expiresOn !== undefined && !isValidDate(parsed.data.expiresOn)) {
      return c.json({ error: { code: "invalid_request", message: "expiresOn must be a valid YYYY-MM-DD date." } }, 400);
    }
    const quote = parsed.data.quote ?? parsed.data.value;
    const sourceKind = parsed.data.sourceKind ?? "text";
    const day = new Date().toISOString().slice(0, 10);
    const predLabel = parsed.data.predicate.replace(/_/g, " ");
    const recordText =
      `Fact added by ${auth.displayName} via ${sourceKind} on ${day}: ${parsed.data.subject} ${predLabel} — ${parsed.data.value}. ` +
      `Quote: “${quote}”.`;
    // File the Box-backed evidence record first, so a Box failure saves nothing.
    let record;
    try {
      record = await createEvidenceRecord(ctx, household, {
        namePrefix: `fact-${parsed.data.predicate}`,
        text: recordText,
        sensitivity,
        category: "records",
        actor: auth.displayName,
      });
    } catch {
      return c.json({ error: { code: "box_unavailable", message: "The fact could not be filed in Box. Nothing was saved." } }, 502);
    }
    const now = nowIso();
    const fact = insertFact(ctx.db, {
      householdId: household.id,
      subject: parsed.data.subject,
      predicate: parsed.data.predicate,
      value: parsed.data.value,
      category: parsed.data.category ?? "other",
      sensitivity,
      sourceKind,
      sourceDocumentId: record.id,
      boxFileId: record.box_file_id,
      quote,
      verifiedAt: now,
      expiresOn: parsed.data.expiresOn ?? null,
    });
    detectConflicts(ctx.db, household.id);
    let indexed = true;
    try {
      await upsertFactChunk(ctx, household, fact);
    } catch {
      indexed = false;
    }
    logAudit(ctx.db, {
      householdId: household.id,
      actorKind: auth.isDemo ? "demo" : "person",
      actorRole: auth.role,
      action: "fact.add",
      target: String(fact.id),
      meta: { predicate: fact.predicate, sensitivity: fact.sensitivity, sourceKind, recordDocId: record.id },
    });
    const view = buildFactsView(ctx, auth);
    return c.json(
      {
        ok: true,
        fact: view.facts.find((f) => f.id === fact.id) ?? null,
        conflicts: view.conflicts,
        record: evidenceRecordView(record),
        indexed,
      },
      201,
    );
  });

  // Resolve a conflict (owner only; household scoped): winning fact stays active, other values are superseded.
  app.post("/api/facts/:id/resolve-conflict", async (c) => {
    const auth = ownerRequired(c);
    if (auth instanceof Response) return auth;
    const household = getHousehold(ctx.db, auth.householdId);
    if (!household) return c.json({ error: { code: "not_found", message: "Household not found." } }, 404);
    const factId = Number(c.req.param("id"));
    const rawBody = await c.req.json().catch(() => null);
    const parsed = ResolveSchema.safeParse(rawBody);
    if (!Number.isInteger(factId) || !parsed.success) {
      return c.json({ error: { code: "invalid_request", message: "conflictId and winning fact id are required." } }, 400);
    }
    const conflictId = parsed.data.conflictId;
    let pre: { conflict: any; winningFact: FactRow };
    try {
      pre = validateConflictResolution(ctx.db, household.id, conflictId, factId);
    } catch (e: any) {
      if (e instanceof FactNotFoundError) return c.json({ error: { code: "not_found", message: e.message } }, 404);
      if (e instanceof ConflictStateError) return c.json({ error: { code: "conflict_state", message: e.message } }, 409);
      throw e;
    }
    const winner = pre.winningFact;
    const recordText = conflictResolutionRecordText({
      subject: winner.subject,
      predicate: winner.predicate,
      value: winner.value,
      quote: winner.quote,
      day: new Date().toISOString().slice(0, 10),
    });
    // File the Box-backed record before changing any conflict/fact state, so a Box failure resolves nothing.
    let record;
    try {
      record = await createEvidenceRecord(ctx, household, {
        namePrefix: `conflict-${winner.predicate}`,
        text: recordText,
        sensitivity: winner.sensitivity,
        category: "records",
        actor: auth.displayName,
      });
    } catch {
      return c.json(
        { error: { code: "box_unavailable", message: "The conflict was not resolved — its Box record could not be filed. Nothing was changed." } },
        502,
      );
    }
    try {
      const res = resolveConflict(ctx.db, household.id, conflictId, factId, auth.displayName);
      let factIndexed = true;
      try {
        await upsertFactChunk(ctx, household, winner);
      } catch {
        factIndexed = false;
      }
      logAudit(ctx.db, {
        householdId: household.id,
        actorKind: auth.isDemo ? "demo" : "person",
        actorRole: "owner",
        action: "fact.resolve_conflict",
        target: `${conflictId}->${factId}`,
        meta: { superseded: res.supersededIds.length, recordDocId: record.id, searchable: record.searchable },
      });
      return c.json({
        conflict: { id: res.conflict.id, status: res.conflict.status, resolvedFactId: res.conflict.resolved_fact_id },
        winningFact: { id: winner.id, subject: winner.subject, predicate: winner.predicate, value: winner.value },
        supersededIds: res.supersededIds,
        record: evidenceRecordView(record),
        indexed: factIndexed,
      });
    } catch (e: any) {
      if (e instanceof FactNotFoundError) return c.json({ error: { code: "not_found", message: e.message } }, 404);
      if (e instanceof ConflictStateError) return c.json({ error: { code: "conflict_state", message: e.message } }, 409);
      return c.json({ error: { code: "fix_failed", message: "The conflict could not be resolved." } }, 502);
    }
  });

  // Verify/renew a fact (owner only): updates verified_at, optional expires_on (and linked document expiry), audits, records in Box.
  app.post("/api/facts/:id/verify", async (c) => {
    const auth = ownerRequired(c);
    if (auth instanceof Response) return auth;
    const household = getHousehold(ctx.db, auth.householdId);
    if (!household) return c.json({ error: { code: "not_found", message: "Household not found." } }, 404);
    const factId = Number(c.req.param("id"));
    if (!Number.isInteger(factId)) return c.json({ error: { code: "invalid_request", message: "fact id is required." } }, 400);
    const rawBody = await c.req.json().catch(() => undefined);
    const parsed = VerifyBodySchema.safeParse(rawBody === null ? undefined : rawBody);
    if (!parsed.success) return c.json({ error: { code: "invalid_request", message: "Invalid request body." } }, 400);
    const expiresOn = parsed.data?.expiresOn;
    if (expiresOn !== undefined && !isValidDate(expiresOn)) {
      return c.json({ error: { code: "invalid_request", message: "expiresOn must be a valid YYYY-MM-DD date." } }, 400);
    }
    try {
      const before = getFact(ctx.db, household.id, factId);
      if (!before) return c.json({ error: { code: "not_found", message: "Fact not found." } }, 404);
      if (before.status !== "active") throw new ConflictStateError("cannot verify a superseded fact");
      // Build and file the Box record before mutating state, so a Box failure leaves the fact unchanged.
      const now = nowIso();
      const day = now.slice(0, 10);
      let recordText: string;
      if (before.predicate === "emergency_contact") {
        const nowMs = Date.parse(now);
        const list = listFacts(ctx.db, household.id, { activeOnly: true })
          .map((f) => (f.id === before.id ? { ...f, verified_at: now } : f))
          .filter((f) => {
            if (f.predicate !== "emergency_contact" || !f.verified_at) return false;
            const t = Date.parse(f.verified_at);
            return Number.isFinite(t) && nowMs - t >= 0 && nowMs - t <= 365 * 86400000;
          })
          .map((f) => ({ subject: f.subject, value: f.value, verifiedAt: f.verified_at as string }));
        recordText = contactVerificationRecordText({
          subject: before.subject,
          predicate: before.predicate,
          value: before.value,
          day,
          verifiedContacts: list,
        });
      } else {
        recordText =
          `Verification record. On ${day} the owner verified ${before.subject} (${before.predicate}) — ${before.value}.` +
          (expiresOn ? ` Valid through ${expiresOn}.` : "") +
          ` Current status: verified.`;
      }
      const record = await createEvidenceRecord(ctx, household, {
        namePrefix: `verify-${before.subject}`,
        text: recordText,
        sensitivity: before.sensitivity,
        category: "records",
        actor: auth.displayName,
      });
      const fact = verifyFact(ctx.db, household.id, factId);
      if (expiresOn) {
        ctx.db.run("UPDATE facts SET expires_on = ?, updated_at = ? WHERE household_id = ? AND id = ?", expiresOn, nowIso(), household.id, fact.id);
        if (fact.source_document_id) {
          updateDocument(ctx.db, household.id, fact.source_document_id, { expires_on: expiresOn });
        }
      }
      const updated = getFact(ctx.db, household.id, fact.id)!;
      let indexed = true;
      try {
        await upsertFactChunk(ctx, household, updated);
      } catch {
        indexed = false;
      }
      logAudit(ctx.db, {
        householdId: household.id,
        actorKind: auth.isDemo ? "demo" : "person",
        actorRole: "owner",
        action: "fact.verify",
        target: String(updated.id),
        meta: { recordDocId: record.id, indexed, ...(expiresOn ? { expiresOn } : {}) },
      });
      return c.json({
        fact: { id: updated.id, subject: updated.subject, predicate: updated.predicate, value: updated.value, verifiedAt: updated.verified_at, expiresOn: updated.expires_on },
        record: evidenceRecordView(record),
        indexed,
      });
    } catch (e: any) {
      if (e instanceof FactNotFoundError) return c.json({ error: { code: "not_found", message: e.message } }, 404);
      if (e instanceof ConflictStateError) return c.json({ error: { code: "conflict_state", message: e.message } }, 409);
      return c.json({ error: { code: "fix_failed", message: "The fact could not be verified." } }, 502);
    }
  });

  // Verify/renew a document (owner only): optional new expiry; updates linked facts; records in Box; audits.
  app.post("/api/documents/:id/verify", async (c) => {
    const auth = ownerRequired(c);
    if (auth instanceof Response) return auth;
    const household = getHousehold(ctx.db, auth.householdId);
    if (!household) return c.json({ error: { code: "not_found", message: "Household not found." } }, 404);
    const docId = Number(c.req.param("id"));
    if (!Number.isInteger(docId)) return c.json({ error: { code: "invalid_request", message: "document id is required." } }, 400);
    const rawBody = await c.req.json().catch(() => undefined);
    const parsed = VerifyBodySchema.safeParse(rawBody === null ? undefined : rawBody);
    if (!parsed.success) return c.json({ error: { code: "invalid_request", message: "Invalid request body." } }, 400);
    const expiresOn = parsed.data?.expiresOn;
    if (expiresOn !== undefined && !isValidDate(expiresOn)) {
      return c.json({ error: { code: "invalid_request", message: "expiresOn must be a valid YYYY-MM-DD date." } }, 400);
    }
    const doc = getDocument(ctx.db, household.id, docId);
    if (!doc) return c.json({ error: { code: "not_found", message: "Document not found." } }, 404);
    const day = new Date().toISOString().slice(0, 10);
    const recordText =
      `Document verification record. On ${day} the owner verified ${doc.name} in the vault.` +
      (expiresOn ? ` Renewed through ${expiresOn}.` : "") +
      ` Current status: verified.`;
    let record;
    try {
      record = await createEvidenceRecord(ctx, household, {
        namePrefix: `verify-doc-${doc.category}`,
        text: recordText,
        sensitivity: doc.sensitivity,
        category: "records",
        actor: auth.displayName,
      });
    } catch {
      return c.json({ error: { code: "box_unavailable", message: "The document could not be filed as verified in Box. Nothing was changed." } }, 502);
    }
    let updated: DocumentRow = doc;
    if (expiresOn) {
      updated = updateDocument(ctx.db, household.id, doc.id, { expires_on: expiresOn });
      ctx.db.run(
        "UPDATE facts SET expires_on = ?, updated_at = ? WHERE household_id = ? AND source_document_id = ? AND status = 'active'",
        expiresOn,
        nowIso(),
        household.id,
        doc.id,
      );
    }
    logAudit(ctx.db, {
      householdId: household.id,
      actorKind: auth.isDemo ? "demo" : "person",
      actorRole: "owner",
      action: "document.verify",
      target: String(updated.id),
      meta: { recordDocId: record.id, ...(expiresOn ? { expiresOn } : {}) },
    });
    const factCount =
      ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM facts WHERE household_id = ? AND status = 'active' AND source_document_id = ?", household.id, updated.id)?.n ?? 0;
    return c.json({
      ok: true,
      document: toDocumentView(updated, Number(factCount)),
      record: evidenceRecordView(record),
    });
  });
}
