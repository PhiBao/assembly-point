import type { Hono } from "hono";
import fs from "node:fs";
import path from "node:path";
import type { AppContext } from "../app";
import { getDemoHousehold, listFacts, listPeople } from "../services/facts";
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

export function registerPublicRoutes(app: Hono, ctx: AppContext): void {
  app.get("/api/health", (c) =>
    c.json({
      ok: true,
      name: "Assembly Point",
      version: "0.1.0",
      commit: readCommit(),
      time: new Date().toISOString(),
    }),
  );

  app.get("/api/household", (c) => {
    const household = getDemoHousehold(ctx.db);
    if (!household) {
      return c.json({ error: { code: "not_seeded", message: "The demo house is not seeded yet." } }, 503);
    }
    const people = listPeople(ctx.db, household.id);
    const documents = ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM documents WHERE household_id = ?", household.id)?.n ?? 0;
    const facts = listFacts(ctx.db, household.id, { activeOnly: true }).length;
    const openQuestions = ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM questions WHERE household_id = ? AND status = 'open'", household.id)?.n ?? 0;
    const view: HouseholdView = {
      id: household.id,
      name: household.name,
      isDemo: household.is_demo === 1,
      people: people.map((p) => ({ id: p.id, name: p.display_name, role: p.role, active: p.active === 1 })),
      counts: { documents, facts, openQuestions },
      demoMode: ctx.config.demoMode,
    };
    return c.json(view);
  });
}
