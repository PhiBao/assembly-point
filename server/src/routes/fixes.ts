import type { Hono } from "hono";
import type { AppContext } from "../app";
import { ACCESS_RECORD_TEXT } from "../../../shared/src/constants";
import { ownerRequired, type AppEnv } from "../auth/middleware";
import { getHousehold } from "../services/facts";
import { createEvidenceRecord } from "../services/records";
import { logAudit } from "../services/audit";

/**
 * Demo sitter activation (kept here from T10/T11; expanded fix routes live with their resources:
 * conflicts/verification in routes/facts.ts, uploads in routes/documents.ts).
 */
export function registerFixRoutes(app: Hono<AppEnv>, ctx: AppContext): void {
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
}
