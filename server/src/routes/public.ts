import type { Hono } from "hono";
import fs from "node:fs";
import path from "node:path";
import type { AppContext } from "../app";
import { getHousehold, listFacts, listPeople } from "../services/facts";
import { sessionRequired, type AppEnv } from "../auth/middleware";
import type { HouseholdView } from "../../../shared/src/types";

const ROOT = path.resolve(import.meta.dirname, "../../..");

export function readCommit(): string {
  if (process.env.GIT_COMMIT) return process.env.GIT_COMMIT;
  try {
    return fs.readFileSync(path.join(ROOT, ".commit"), "utf8").trim() || "dev";
  } catch {
    return "dev";
  }
}

export function registerPublicRoutes(app: Hono<AppEnv>, ctx: AppContext): void {
  app.get("/api/health", (c) =>
    c.json({
      ok: true,
      name: "Assembly Point",
      version: "0.1.0",
      commit: readCommit(),
      time: new Date().toISOString(),
    }),
  );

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
    const view: HouseholdView = {
      id: household.id,
      name: household.name,
      isDemo: household.is_demo === 1,
      viewerRole: auth.role,
      isDemoSession: auth.isDemo,
      people: people.map((p) => ({ id: p.id, name: p.display_name, role: p.role, active: p.active === 1 })),
      counts: { documents, facts: factsCount, openQuestions },
      demoMode: ctx.config.demoMode,
    };
    c.header("Cache-Control", "no-store");
    return c.json(view);
  });
}
