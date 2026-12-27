import type { Hono } from "hono";
import type { AppContext } from "../app";
import { ownerRequired, type AppEnv } from "../auth/middleware";
import { buildHelperPreview } from "../services/handoff";
import { getHousehold } from "../services/facts";

/** Owner-only helper preview: what an active sitter can retrieve right now (read-only, role-filtered). */
export function registerHandoffRoutes(app: Hono<AppEnv>, ctx: AppContext): void {
  app.get("/api/handoff/helper-preview", (c) => {
    const auth = ownerRequired(c);
    if (auth instanceof Response) return auth;
    if (!getHousehold(ctx.db, auth.householdId)) {
      return c.json({ error: { code: "not_found", message: "Household not found." } }, 404);
    }
    c.header("Cache-Control", "no-store");
    return c.json(buildHelperPreview(ctx.db, auth.householdId));
  });
}
