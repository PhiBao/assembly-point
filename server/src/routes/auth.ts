import type { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { AppContext } from "../app";
import { currentAuth, sessionRequired, type AppEnv } from "../auth/middleware";
import { DEMO_COOKIE, OAUTH_COOKIE, WORKOS_COOKIE } from "../auth/cookies";
import { sealJson, unsealJson } from "../auth/tokens";
import { logAudit } from "../services/audit";
import type { MeView } from "../../../shared/src/types";

interface OAuthStatePayload {
  typ: "oauth";
  state: string;
  codeVerifier: string;
  returnTo: string;
  exp: number;
}

const SAFE_RETURN_PATHS = new Set(["/house", "/people", "/vault", "/ask", "/"]);

function cookieBase(ctx: AppContext) {
  return {
    path: "/",
    httpOnly: true,
    secure: ctx.config.appUrl.startsWith("https://"),
    sameSite: "Lax" as const,
  };
}

export function registerAuthRoutes(app: Hono<AppEnv>, ctx: AppContext): void {
  const base = cookieBase(ctx);

  // CSRF token endpoint for the SPA (and demo entry). Sets an httpOnly browser-id cookie when needed.
  app.get("/api/csrf", (c) => {
    c.header("Cache-Control", "no-store");
    return c.json({ csrfToken: ctx.csrf.issueToken(c) });
  });

  app.get("/api/me", (c) => {
    const auth = sessionRequired(c);
    if (auth instanceof Response) return auth;
    const view: MeView = {
      kind: auth.kind,
      role: auth.role,
      isDemo: auth.isDemo,
      demoMode: ctx.config.demoMode,
      household: { id: auth.householdId, name: auth.householdName, isDemo: auth.householdIsDemo },
      person: { id: auth.personId, name: auth.displayName, email: auth.email },
      ...(auth.expiresAt ? { expiresAt: auth.expiresAt } : {}),
    };
    c.header("Cache-Control", "no-store");
    return c.json(view);
  });

  // Start WorkOS AuthKit hosted sign-in (public PKCE client through the connector gateway).
  app.get("/auth/login", async (c) => {
    if (!ctx.auth.workos.enabled) return c.redirect("/?auth_error=workos_unavailable", 302);
    try {
      const { url, state, codeVerifier } = await ctx.auth.workos.getAuthorizationUrl();
      const payload: OAuthStatePayload = {
        typ: "oauth",
        state,
        codeVerifier,
        returnTo: "/house",
        exp: Date.now() + 10 * 60 * 1000,
      };
      setCookie(c, OAUTH_COOKIE, sealJson(payload, ctx.config.sessionSecret), { ...base, maxAge: 600 });
      return c.redirect(url, 302);
    } catch {
      return c.redirect("/?auth_error=workos_unavailable", 302);
    }
  });

  // WorkOS AuthKit callback: validate state, exchange the code with PKCE, seal the session cookie.
  app.get("/auth/callback", async (c) => {
    const fail = (code: string) => c.redirect(`/?auth_error=${encodeURIComponent(code)}`, 302);
    const rawState = getCookie(c, OAUTH_COOKIE);
    deleteCookie(c, OAUTH_COOKIE, base);
    const saved = unsealJson<OAuthStatePayload>(rawState ?? null, ctx.config.sessionSecret);
    const queryState = c.req.query("state") ?? "";
    const code = c.req.query("code") ?? "";
    const providerError = c.req.query("error") ?? "";
    if (providerError) return fail("access_denied");
    if (!saved || saved.typ !== "oauth" || saved.exp <= Date.now() || !queryState || saved.state !== queryState) {
      return fail("state_mismatch");
    }
    if (!code) return fail("missing_code");
    try {
      const { sealedSession, identity } = await ctx.auth.workos.exchangeCode(code, saved.codeVerifier);
      const resolved = await ctx.auth.resolveWorkOsIdentity(identity);
      if (!resolved.ok) {
        logAudit(ctx.db, { actorKind: "system", action: "auth.sign_in_failed", meta: { error: resolved.error } });
        return fail(resolved.error);
      }
      const session = ctx.auth.sessionFromIdentity(identity, resolved);
      setCookie(c, WORKOS_COOKIE, sealedSession, base);
      deleteCookie(c, DEMO_COOKIE, base);
      logAudit(ctx.db, {
        householdId: session.householdId,
        actorKind: "person",
        actorRole: session.role,
        action: "auth.sign_in",
        target: String(session.householdId),
        meta: { kind: "workos" },
      });
      const returnTo = SAFE_RETURN_PATHS.has(saved.returnTo) ? saved.returnTo : "/house";
      return c.redirect(returnTo, 303);
    } catch (e: any) {
      const code = e?.code === "exchange_failed" ? "exchange_failed" : "sign_in_failed";
      logAudit(ctx.db, { actorKind: "system", action: "auth.sign_in_failed", meta: { error: code } });
      return fail(code);
    }
  });

  // Logout is POST-only (CSRF-protected); reject GET attempts explicitly instead of serving the SPA.
  app.on(["GET", "HEAD"], "/auth/logout", (c) =>
    c.json({ error: { code: "method_not_allowed", message: "Sign out with POST." } }, 405),
  );

  // CSRF-protected logout (POST only). Revokes the WorkOS session when present and clears app cookies.
  app.post("/auth/logout", async (c) => {
    const auth = currentAuth(c);
    if (auth?.kind === "workos" && auth.sessionId && !auth.sessionId.startsWith("workos:")) {
      try {
        await ctx.auth.workos.revokeSession(auth.sessionId);
      } catch {
        /* local logout still proceeds; hosted session expires on its own */
      }
    }
    deleteCookie(c, WORKOS_COOKIE, base);
    deleteCookie(c, DEMO_COOKIE, base);
    deleteCookie(c, OAUTH_COOKIE, base);
    if (auth) {
      logAudit(ctx.db, {
        householdId: auth.householdId,
        actorKind: auth.kind === "demo" ? "demo" : "person",
        actorRole: auth.role,
        action: "auth.sign_out",
        target: String(auth.householdId),
        meta: { kind: auth.kind },
      });
    }
    return c.json({ ok: true });
  });
}
