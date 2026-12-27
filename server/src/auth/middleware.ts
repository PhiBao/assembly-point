import type { Context, MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import type { Role } from "../../../shared/src/types";
import type { AuthService, AuthSession } from "./service";
import { DEMO_COOKIE, WORKOS_COOKIE } from "./cookies";

export interface AppEnv {
  Variables: {
    auth: AuthSession | null;
    authError: string | null;
    watchInternal: boolean;
  };
}

/** Resolve the session cookie (demo or WorkOS sealed session) into c.var.auth without requiring auth. */
export function attachAuth(auth: AuthService): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    let session: AuthSession | null = null;
    let authError: string | null = null;
    const demo = getCookie(c, DEMO_COOKIE);
    if (demo) session = auth.resolveDemoToken(demo);
    if (!session) {
      const sealed = getCookie(c, WORKOS_COOKIE);
      if (sealed) {
        const res = await auth.resolveWorkOsCookie(sealed);
        session = res.session;
        authError = res.error;
      }
    }
    c.set("auth", session);
    c.set("authError", authError);
    await next();
  };
}

export function currentAuth(c: Context<AppEnv>): AuthSession | null {
  return c.get("auth") ?? null;
}

export function currentAuthError(c: Context<AppEnv>): string | null {
  return c.get("authError") ?? null;
}

export function sessionRequired(c: Context<AppEnv>): AuthSession | Response {
  const auth = currentAuth(c);
  if (!auth) return c.json({ error: { code: "unauthenticated", message: "Sign in to continue." } }, 401);
  return auth;
}

export function rolesRequired(c: Context<AppEnv>, roles: Role[]): AuthSession | Response {
  const auth = currentAuth(c);
  if (!auth) return c.json({ error: { code: "unauthenticated", message: "Sign in to continue." } }, 401);
  if (!roles.includes(auth.role)) return c.json({ error: { code: "forbidden", message: "You do not have access to this." } }, 403);
  return auth;
}

export function ownerRequired(c: Context<AppEnv>): AuthSession | Response {
  return rolesRequired(c, ["owner"]);
}

/** Reject demo-visitor sessions from actions reserved for real signed-in household owners. */
export function rejectDemoSession(c: Context<AppEnv>, auth: AuthSession, message = "Demo mode cannot do that. Sign in to manage the household."): Response | null {
  if (auth.isDemo) {
    return c.json({ error: { code: "demo_restricted", message } }, 403);
  }
  return null;
}
