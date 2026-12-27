import { z } from "zod";
import type { Hono } from "hono";
import type { AppContext } from "../app";
import { type AppEnv, ownerRequired, rejectDemoSession, rolesRequired } from "../auth/middleware";
import { getHousehold } from "../services/facts";
import { changePersonRole, invitePerson, listHouseholdPeople, PeopleError, ROLE_MATRIX } from "../services/people";
import type { PeopleView, Role } from "../../../shared/src/types";

const InviteSchema = z.object({
  email: z.string().trim().email().max(254),
  role: z.enum(["owner", "family", "sitter"]),
});
const RoleSchema = z.object({ role: z.enum(["owner", "family", "sitter"]) });

export function registerPeopleRoutes(app: Hono<AppEnv>, ctx: AppContext): void {
  // Role-scoped people list (owner + family; sitter gets 403; emails only for owner).
  app.get("/api/people", (c) => {
    const auth = rolesRequired(c, ["owner", "family"]);
    if (auth instanceof Response) return auth;
    const view: PeopleView = {
      people: listHouseholdPeople({ db: ctx.db, workos: ctx.auth.workos }, auth),
      roleMatrix: ROLE_MATRIX,
      canManage: auth.role === "owner" && !auth.isDemo,
      demo: auth.isDemo,
      invitationsEnabled: auth.role === "owner" && !auth.isDemo && ctx.auth.workos.enabled && Boolean(ctx.auth.workos.configuredOrganizationId),
      ...(auth.isDemo ? { note: "Demo — sign in to manage people." } : {}),
    };
    c.header("Cache-Control", "no-store");
    return c.json(view);
  });

  // Invite a person by email + role (owner only, never a demo session; real WorkOS invitation).
  app.post("/api/people/invite", async (c) => {
    const auth = ownerRequired(c);
    if (auth instanceof Response) return auth;
    const demoBlocked = rejectDemoSession(c, auth, "Demo mode cannot invite people. Sign in to manage people.");
    if (demoBlocked) return demoBlocked;
    const body = await c.req.json().catch(() => null);
    const parsed = InviteSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: "invalid_request", message: "Enter a valid email address and role (owner, family or sitter)." } }, 400);
    }
    const household = getHousehold(ctx.db, auth.householdId);
    if (!household) return c.json({ error: { code: "not_found", message: "Household not found." } }, 404);
    try {
      const invitation = await invitePerson({ db: ctx.db, workos: ctx.auth.workos }, auth, household, {
        email: parsed.data.email,
        role: parsed.data.role as Role,
      });
      return c.json({ ok: true, invitation: { id: invitation.id, email: invitation.email, role: parsed.data.role, state: invitation.state, expiresAt: invitation.expiresAt } }, 201);
    } catch (e: any) {
      if (e instanceof PeopleError) return c.json({ error: { code: e.code, message: e.message } }, e.status as any);
      return c.json({ error: { code: "invite_failed", message: "The invitation could not be sent." } }, 502);
    }
  });

  // Change a household person's role (owner only, never a demo session).
  app.patch("/api/people/:id/role", async (c) => {
    const auth = ownerRequired(c);
    if (auth instanceof Response) return auth;
    const demoBlocked = rejectDemoSession(c, auth, "Demo mode cannot change roles. Sign in to manage people.");
    if (demoBlocked) return demoBlocked;
    const personId = Number(c.req.param("id"));
    if (!Number.isInteger(personId) || personId <= 0) {
      return c.json({ error: { code: "invalid_request", message: "Person id is required." } }, 400);
    }
    const body = await c.req.json().catch(() => null);
    const parsed = RoleSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: "invalid_request", message: "Role must be owner, family or sitter." } }, 400);
    }
    try {
      const result = await changePersonRole({ db: ctx.db, workos: ctx.auth.workos }, auth, personId, parsed.data.role as Role);
      return c.json({
        ok: true,
        person: {
          id: result.person.id,
          name: result.person.display_name,
          role: result.person.role,
          active: result.person.active === 1,
          verifiedAt: result.person.verified_at,
          linked: Boolean(result.person.workos_user_id),
        },
        previousRole: result.previousRole,
        workosUpdated: result.workosUpdated,
      });
    } catch (e: any) {
      if (e instanceof PeopleError) return c.json({ error: { code: e.code, message: e.message } }, e.status as any);
      return c.json({ error: { code: "role_change_failed", message: "The role could not be changed." } }, 500);
    }
  });
}
