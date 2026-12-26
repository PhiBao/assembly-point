import type { Hono } from "hono";
import type { AppContext } from "../app";
import { ACCESS_RECORD_TEXT } from "../../../shared/src/constants";
import {
  ConflictStateError,
  FactNotFoundError,
  getDemoHousehold,
  getFact,
  resolveConflict,
  verifyFact,
} from "../services/facts";
import { createEvidenceRecord, upsertFactChunk } from "../services/records";
import { logAudit } from "../services/audit";

/**
 * Minimal demo fix routes (T10). They only touch the seeded demo household and are
 * superseded/extended with auth + role guards in T12/T15.
 */
export function registerFixRoutes(app: Hono, ctx: AppContext): void {
  const householdOr503 = () => {
    const household = getDemoHousehold(ctx.db);
    if (!household) throw new FactNotFoundError("demo house not seeded");
    return household;
  };

  // POST /api/facts/:id/resolve-conflict  { conflictId }
  app.post("/api/facts/:id/resolve-conflict", async (c) => {
    const household = householdOr503();
    const factId = Number(c.req.param("id"));
    const body: any = await c.req.json().catch(() => null);
    const conflictId = Number(body?.conflictId);
    if (!Number.isInteger(factId) || !Number.isInteger(conflictId)) {
      return c.json({ error: { code: "invalid_request", message: "conflictId and fact id are required." } }, 400);
    }
    try {
      const res = resolveConflict(ctx.db, household.id, conflictId, factId, "Demo owner");
      const winner = res.winningFact;
      const recordText =
        `Conflict resolved: ${winner.subject} ${winner.predicate} is ${winner.value}. ` +
        `This is the single current, unambiguous value; ${res.supersededIds.length} other record(s) were superseded. ` +
        `Chosen from: ${winner.quote ?? winner.value}`;
      const record = await createEvidenceRecord(ctx, household, {
        namePrefix: `conflict-${winner.predicate}`,
        text: recordText,
        sensitivity: winner.sensitivity,
        category: "records",
        actor: "Demo owner",
      });
      logAudit(ctx.db, {
        householdId: household.id,
        actorKind: "person",
        actorRole: "owner",
        action: "fact.resolve_conflict",
        target: `${conflictId}->${factId}`,
        meta: { superseded: res.supersededIds.length },
      });
      return c.json({
        conflict: { id: res.conflict.id, status: res.conflict.status, resolvedFactId: res.conflict.resolved_fact_id },
        winningFact: { id: winner.id, subject: winner.subject, predicate: winner.predicate, value: winner.value },
        supersededIds: res.supersededIds,
        record: { documentId: record.id, name: record.name, boxFileId: record.box_file_id },
      });
    } catch (e: any) {
      if (e instanceof FactNotFoundError) return c.json({ error: { code: "not_found", message: e.message } }, 404);
      if (e instanceof ConflictStateError) return c.json({ error: { code: "conflict_state", message: e.message } }, 409);
      return c.json({ error: { code: "fix_failed", message: String(e?.message ?? "fix failed").slice(0, 200) } }, 500);
    }
  });

  // POST /api/demo/people/activate-sitter
  app.post("/api/demo/people/activate-sitter", async (c) => {
    const household = householdOr503();
    const sitter = ctx.db.get<{ id: number; display_name: string; role: string; active: number; verified_at: string | null }>(
      "SELECT * FROM people WHERE household_id = ? AND role = 'sitter' ORDER BY id LIMIT 1",
      household.id,
    );
    if (!sitter) return c.json({ error: { code: "no_sitter", message: "No sitter record exists in this household." } }, 404);
    if (sitter.active === 1) {
      return c.json({ alreadyActive: true, person: { id: sitter.id, name: sitter.display_name, role: "sitter", active: true } });
    }
    const now = new Date().toISOString();
    ctx.db.run("UPDATE people SET active = 1, verified_at = ? WHERE household_id = ? AND id = ?", now, household.id, sitter.id);
    const record = await createEvidenceRecord(ctx, household, {
      namePrefix: "access-sitter-jules",
      text: ACCESS_RECORD_TEXT,
      sensitivity: "household",
      category: "records",
      actor: "Demo owner",
    });
    logAudit(ctx.db, {
      householdId: household.id,
      actorKind: "person",
      actorRole: "owner",
      action: "person.activate_sitter",
      target: String(sitter.id),
      meta: { recordDocId: record.id },
    });
    return c.json({
      alreadyActive: false,
      person: { id: sitter.id, name: sitter.display_name, role: "sitter", active: true, verifiedAt: now },
      record: { documentId: record.id, name: record.name, boxFileId: record.box_file_id },
    });
  });

  // POST /api/facts/:id/verify
  app.post("/api/facts/:id/verify", async (c) => {
    const household = householdOr503();
    const factId = Number(c.req.param("id"));
    if (!Number.isInteger(factId)) return c.json({ error: { code: "invalid_request", message: "fact id is required." } }, 400);
    try {
      const before = getFact(ctx.db, household.id, factId);
      if (!before) return c.json({ error: { code: "not_found", message: "Fact not found." } }, 404);
      const fact = verifyFact(ctx.db, household.id, factId);
      const when = fact.verified_at!;
      const day = when.slice(0, 10);
      const recordText =
        `Contact verification record. ${fact.subject} (${fact.predicate}) — ${fact.value}. ` +
        `Verified within the last 12 months on ${day} by the owner. Current status: verified. ` +
        `This supersedes the earlier last-verified date ${before.verified_at ? before.verified_at.slice(0, 10) : "(none)"}.`;
      const record = await createEvidenceRecord(ctx, household, {
        namePrefix: `verify-${fact.subject}`,
        text: recordText,
        sensitivity: fact.sensitivity,
        category: "records",
        actor: "Demo owner",
      });
      await upsertFactChunk(ctx, household, fact);
      logAudit(ctx.db, {
        householdId: household.id,
        actorKind: "person",
        actorRole: "owner",
        action: "fact.verify",
        target: String(fact.id),
        meta: { recordDocId: record.id },
      });
      return c.json({
        fact: { id: fact.id, subject: fact.subject, predicate: fact.predicate, value: fact.value, verifiedAt: fact.verified_at },
        record: { documentId: record.id, name: record.name, boxFileId: record.box_file_id },
      });
    } catch (e: any) {
      if (e instanceof FactNotFoundError) return c.json({ error: { code: "not_found", message: e.message } }, 404);
      if (e instanceof ConflictStateError) return c.json({ error: { code: "conflict_state", message: e.message } }, 409);
      return c.json({ error: { code: "fix_failed", message: String(e?.message ?? "fix failed").slice(0, 200) } }, 500);
    }
  });
}
