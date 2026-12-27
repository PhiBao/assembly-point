import { z } from "zod";
import type { Hono } from "hono";
import { deleteCookie, setCookie } from "hono/cookie";
import type { AppContext } from "../app";
import type { AppEnv } from "../auth/middleware";
import { createDemoToken, DEMO_SESSION_MS, DEMO_VIEWS } from "../auth/demo";
import { DEMO_COOKIE, WORKOS_COOKIE } from "../auth/cookies";
import { getDemoHousehold, listPeople } from "../services/facts";
import { logAudit } from "../services/audit";

const DemoSessionSchema = z.object({ view: z.enum(DEMO_VIEWS) });

export function registerDemoRoutes(app: Hono<AppEnv>, ctx: AppContext): void {
  const secure = ctx.config.appUrl.startsWith("https://");
  const base = { path: "/", httpOnly: true, secure, sameSite: "Lax" as const };

  // Enter the public demo household as Maya (owner view) or Jules (sitter view). Signed 12 h cookie.
  app.post("/api/demo/session", async (c) => {
    if (!ctx.config.demoMode) {
      return c.json({ error: { code: "demo_disabled", message: "The public demo is not enabled on this deployment." } }, 403);
    }
    const body = await c.req.json().catch(() => null);
    const parsed = DemoSessionSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: "invalid_request", message: "Choose the owner or sitter demo view." } }, 400);
    }
    const household = getDemoHousehold(ctx.db);
    if (!household) {
      return c.json({ error: { code: "not_seeded", message: "The demo house is not seeded yet." } }, 503);
    }
    const view = parsed.data.view;
    const people = listPeople(ctx.db, household.id);
    const person =
      view === "owner"
        ? people.find((p) => p.role === "owner" && p.active === 1)
        : people.find((p) => p.role === "sitter");
    if (!person) {
      return c.json({ error: { code: "demo_view_unavailable", message: "That demo view is not available right now." } }, 404);
    }
    const role = view === "owner" ? ("owner" as const) : ("sitter" as const);
    const { token, payload } = createDemoToken({
      householdId: household.id,
      personId: person.id,
      view,
      role,
      secret: ctx.config.sessionSecret,
    });
    setCookie(c, DEMO_COOKIE, token, { ...base, maxAge: Math.floor(DEMO_SESSION_MS / 1000) });
    deleteCookie(c, WORKOS_COOKIE, base);
    logAudit(ctx.db, {
      householdId: household.id,
      actorKind: "demo",
      actorRole: role,
      action: "demo.enter",
      target: String(household.id),
      meta: { view },
    });
    return c.json({
      ok: true,
      view,
      role,
      household: { id: household.id, name: household.name },
      person: { id: person.id, name: person.display_name },
      expiresAt: new Date(payload.exp).toISOString(),
    });
  });

  // Leave the demo session (clears the demo cookie).
  app.post("/api/demo/exit", (c) => {
    deleteCookie(c, DEMO_COOKIE, base);
    return c.json({ ok: true });
  });
}
