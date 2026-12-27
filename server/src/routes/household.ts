import type { Hono } from "hono";
import type { AppContext } from "../app";
import { getHousehold, listFacts, listPeople } from "../services/facts";
import { sessionRequired, type AppEnv } from "../auth/middleware";
import type { HouseholdView, WatchSummary } from "../../../shared/src/types";

export function latestWatchSummary(ctx: AppContext, householdId: number): WatchSummary {
  const row = ctx.db.get<{ started_at: string; findings_json: string | null }>(
    "SELECT started_at, findings_json FROM watch_runs WHERE household_id = ? ORDER BY id DESC LIMIT 1",
    householdId,
  );
  if (!row) return { lastRunAt: null, findingsCount: null };
  let count: number | null = null;
  try {
    const parsed = row.findings_json ? JSON.parse(row.findings_json) : null;
    if (Array.isArray(parsed)) count = parsed.length;
  } catch {
    count = null;
  }
  return { lastRunAt: row.started_at, findingsCount: count };
}

export function registerHouseholdRoutes(app: Hono<AppEnv>, ctx: AppContext): void {
  // Household overview for the signed-in role (sitter: name only, no counts or people).
  app.get("/api/household", (c) => {
    const auth = sessionRequired(c);
    if (auth instanceof Response) return auth;
    const household = getHousehold(ctx.db, auth.householdId);
    if (!household) {
      return c.json({ error: { code: "not_found", message: "Household not found." } }, 404);
    }
    const full = auth.role !== "sitter";
    const people = full ? listPeople(ctx.db, household.id) : [];
    const documents = full
      ? ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM documents WHERE household_id = ?", household.id)?.n ?? 0
      : 0;
    const factsCount =
      auth.role === "owner"
        ? listFacts(ctx.db, household.id, { activeOnly: true }).length
        : auth.role === "family"
          ? listFacts(ctx.db, household.id, { activeOnly: true }).filter((f) => f.sensitivity !== "owner_only").length
          : 0;
    const openQuestions =
      auth.role === "owner"
        ? ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM questions WHERE household_id = ? AND status = 'open'", household.id)?.n ?? 0
        : 0;
    const degraded: HouseholdView["degraded"] = [];
    if (!ctx.gateway.has("box") || !ctx.config.boxRootFolderId) {
      degraded.push({ service: "Box", detail: "Document storage and evidence files are unavailable. Drills still run against facts already in the book." });
    }
    if (!ctx.gateway.has("pinecone") || !ctx.config.pineconeConnectionId) {
      degraded.push({ service: "Pinecone", detail: "Search indexing is unavailable. Existing facts and drills still load; Ask and new uploads cannot be searched." });
    }
    if (!ctx.gateway.has("typesafe") || !ctx.config.typesafeConnectionId) {
      degraded.push({ service: "TypeSafe Jev", detail: "Grounding scores are unavailable. Unscored checks stay UNKNOWN instead of guessing." });
    }
    if (!ctx.gateway.has("openrouter") || !ctx.config.openrouterConnectionId) {
      degraded.push({ service: "OpenRouter", detail: "Document extraction is unavailable. Uploads are stored in Box and can be reprocessed later." });
    }
    if (!ctx.gateway.has("deepgram") || !ctx.config.deepgramConnectionId) {
      degraded.push({ service: "Deepgram", detail: "Voice is unavailable. Typed questions and typed answers still work." });
    }
    const view: HouseholdView = {
      id: household.id,
      name: household.name,
      isDemo: household.is_demo === 1,
      viewerRole: auth.role,
      isDemoSession: auth.isDemo,
      people: people.map((p) => ({ id: p.id, name: p.display_name, role: p.role, active: p.active === 1 })),
      counts: { documents, facts: factsCount, openQuestions },
      demoMode: ctx.config.demoMode,
      watch: latestWatchSummary(ctx, household.id),
      degraded,
    };
    c.header("Cache-Control", "no-store");
    return c.json(view);
  });
}
