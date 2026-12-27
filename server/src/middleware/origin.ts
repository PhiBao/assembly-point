import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../auth/middleware";
import type { AppConfig } from "../config";

/**
 * Same-origin check for state-changing requests: the Origin header must equal APP_URL.
 * Applies to /api/* and /auth/logout (GET/HEAD/OPTIONS are never state-changing).
 */
export function originGuard(config: AppConfig): MiddlewareHandler<AppEnv> {
  const expected = config.appUrl;
  return async (c, next) => {
    if (c.get("watchInternal")) return next();
    const method = c.req.method.toUpperCase();
    if (method === "GET" || method === "HEAD" || method === "OPTIONS") return next();
    const path = c.req.path;
    if (!path.startsWith("/api/") && path !== "/auth/logout") return next();
    const origin = c.req.header("origin");
    if (!origin || origin !== expected) {
      return c.json({ error: { code: "bad_origin", message: "This request did not come from the app origin." } }, 403);
    }
    return next();
  };
}
