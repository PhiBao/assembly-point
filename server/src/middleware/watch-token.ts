import crypto from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";
import type { AppConfig } from "../config";
import type { AppEnv } from "../auth/middleware";

/** Constant-time string comparison (hash both sides so lengths do not leak). */
export function tokensEqual(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = crypto.createHash("sha256").update(provided).digest();
  const b = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

/**
 * True only for direct loopback calls inside the Sprite: no proxy forwarding headers
 * and (when the socket address is available) a loopback remote address.
 */
export function isLoopbackRequest(c: Context): boolean {
  if (c.req.header("x-forwarded-for") || c.req.header("x-real-ip") || c.req.header("forwarded")) return false;
  const incoming = (c.env as any)?.incoming;
  const remote = String(incoming?.socket?.remoteAddress ?? incoming?.connection?.remoteAddress ?? "");
  if (remote && !/^(::1|127(?:\.\d{1,3}){3}|::ffff:127(?:\.\d{1,3}){3})$/.test(remote)) return false;
  return true;
}

export function hasValidWatchToken(c: Context, config: AppConfig): boolean {
  const provided = c.req.header("x-watch-token");
  if (!provided || !config.watchToken) return false;
  return tokensEqual(provided, config.watchToken) && isLoopbackRequest(c);
}

/**
 * Gate for POST /api/watch/run placed before origin/CSRF guards.
 * - valid x-watch-token from loopback -> marks the request internal (guards skip; no session needed)
 * - x-watch-token present but wrong -> 401, or 403 when the token is right but the caller is not loopback
 * - no x-watch-token -> normal owner-session flow through origin/CSRF/auth
 */
export function watchTokenGate(config: AppConfig): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    c.set("watchInternal", false);
    if (c.req.method.toUpperCase() !== "POST") return next();
    const provided = c.req.header("x-watch-token");
    if (provided === undefined) return next();
    if (!config.watchToken || !tokensEqual(provided, config.watchToken)) {
      return c.json({ error: { code: "invalid_watch_token", message: "The watch token is not valid." } }, 401);
    }
    if (!isLoopbackRequest(c)) {
      return c.json({ error: { code: "loopback_only", message: "Watch token runs are only accepted from inside the Sprite." } }, 403);
    }
    c.set("watchInternal", true);
    return next();
  };
}
