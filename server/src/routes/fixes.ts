import type { Hono } from "hono";
import type { AppContext } from "../app";
import { ACCESS_RECORD_TEXT } from "../../../shared/src/constants";
import { ownerRequired, type AppEnv } from "../auth/middleware";
import {
  ConflictStateError,
  FactNotFoundError,
  getFact,
  getHousehold,
  listFacts,
  resolveConflict,
  verifyFact,
} from "../services/facts";
import { contactVerificationRecordText, conflictResolutionRecordText, createEvidenceRecord, upsertFactChunk } from "../services/records";
import { logAudit } from "../services/audit";

export function registerFixRoutes(app: Hono<AppEnv>, ctx: AppContext): void {
  // Fix 1 — resolve a fact conflict (owner only; household scoped).
  app.post("/api/facts/:id/resolve-conflict", async (c) => {
    const auth = ownerRequired(c);
    if (auth instanceof Response) return auth;
    const household = getHousehold(ctx.db, auth.householdId);
    if (!household) return c.json({ error: { code: "not_found", message: "Household not found." } }, 404);
    const factId = Number(c.req.param("id"));
    const body: any = await c.req.json().catch(() => null);
    const conflictId = Number(body?.conflictId);
    if (!Number.isInteger(factId) || !Number.isInteger(conflictId)) {
      return c.json({ error: { code: "invalid_request", message: "conflictId and fact id are required." } }, 400);
    }
    try {
      const res = resolveConflict(ctx.db, household.id, conflictId, factId, auth.displayName);
      const winner = res.winningFact;
      const recordText = conflictResolutionRecordText({
        subject: winner.subject,
        predicate: winner.predicate,
        value: winner.value,
        quote: winner.quote,
        day: new Date().toISOString().slice(0, 10),
      });
      const record = await createEvidenceRecord(ctx, household, {
        namePrefix: `conflict-${winner.predicate}`,
        text: recordText,
        sensitivity: winner.sensitivity,
        category: "records",
        actor: auth.displayName,
      });
      logAudit(ctx.db, {
        householdId: household.id,
        actorKind: auth.isDemo ? "demo" : "person",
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
      return c.json({ error: { code: "fix_failed", message: String(e?.message ?? "fix failed").slice(0, 200) } }, 502);
    }
  });

  // Fix 2 — activate the seeded sitter role in the demo household (owner only; demo household only).
  app.post("/api/demo/people/activate-sitter", async (c) => {
    const auth = ownerRequired(c);
    if (auth instanceof Response) return auth;
    const household = getHousehold(ctx.db, auth.householdId);
    if (!household || household.is_demo !== 1) {
      return c.json({ error: { code: "not_found", message: "This route only applies to the demo household." } }, 404);
    }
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
      actor: auth.displayName,
    });
    logAudit(ctx.db, {
      householdId: household.id,
      actorKind: auth.isDemo ? "demo" : "person",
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

  // Fix 3 — verify/renew a fact (owner only; household scoped).
  app.post("/api/facts/:id/verify", async (c) => {
    const auth = ownerRequired(c);
    if (auth instanceof Response) return auth;
    const household = getHousehold(ctx.db, auth.householdId);
    if (!household) return c.json({ error: { code: "not_found", message: "Household not found." } }, 404);
    const factId = Number(c.req.param("id"));
    if (!Number.isInteger(factId)) return c.json({ error: { code: "invalid_request", message: "fact id is required." } }, 400);
    try {
      const before = getFact(ctx.db, household.id, factId);
      if (!before) return c.json({ error: { code: "not_found", message: "Fact not found." } }, 404);
      const fact = verifyFact(ctx.db, household.id, factId);
      const when = fact.verified_at!;
      const day = when.slice(0, 10);
      const nowMs = Date.now();
      const verifiedContacts = listFacts(ctx.db, household.id, { activeOnly: true })
        .filter((f) => {
          if (f.predicate !== "emergency_contact" || !f.verified_at) return false;
          const t = Date.parse(f.verified_at);
          return Number.isFinite(t) && nowMs - t >= 0 && nowMs - t <= 365 * 86400000;
        })
        .map((f) => ({ subject: f.subject, value: f.value, verifiedAt: f.verified_at as string }));
      const recordText = contactVerificationRecordText({
        subject: fact.subject,
        predicate: fact.predicate,
        value: fact.value,
        day,
        verifiedContacts,
      });
      const record = await createEvidenceRecord(ctx, household, {
        namePrefix: `verify-${fact.subject}`,
        text: recordText,
        sensitivity: fact.sensitivity,
        category: "records",
        actor: auth.displayName,
      });
      await upsertFactChunk(ctx, household, fact);
      logAudit(ctx.db, {
        householdId: household.id,
        actorKind: auth.isDemo ? "demo" : "person",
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
      return c.json({ error: { code: "fix_failed", message: String(e?.message ?? "fix failed").slice(0, 200) } }, 502);
    }
  });
}
