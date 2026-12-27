import type { MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AppEnv } from "../auth/middleware";

export const JSON_BODY_LIMIT_BYTES = 256 * 1024;
/** 2 MB audio + multipart overhead; per-route file limits (audio 2 MB, doc 1 MB) still apply after parsing. */
export const MULTIPART_BODY_LIMIT_BYTES = Math.round(2.5 * 1024 * 1024);

const CSP = [
  "default-src 'self'",
  "base-uri 'none'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  // React style attributes (layout-only inline styles) need style-src inline; scripts stay self-only.
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  "connect-src 'self'",
  "media-src 'self' blob:",
].join("; ");

/** Security headers for every response (API, static assets and SPA fallback). */
export function securityHeaders(opts: { hsts?: boolean } = {}): MiddlewareHandler {
  return async (c, next) => {
    await next();
    const headers = c.res.headers;
    if (!headers.has("x-content-type-options")) headers.set("x-content-type-options", "nosniff");
    if (!headers.has("x-frame-options")) headers.set("x-frame-options", "DENY");
    if (!headers.has("referrer-policy")) headers.set("referrer-policy", "strict-origin-when-cross-origin");
    if (!headers.has("permissions-policy")) headers.set("permissions-policy", "camera=(), microphone=(self), geolocation=(), payment=()");
    if (!headers.has("content-security-policy")) headers.set("content-security-policy", CSP);
    if (!headers.has("x-dns-prefetch-control")) headers.set("x-dns-prefetch-control", "off");
    if (opts.hsts && !headers.has("strict-transport-security")) {
      headers.set("strict-transport-security", "max-age=31536000; includeSubDomains");
    }
    if (c.req.path.startsWith("/api/") && !headers.has("cache-control")) headers.set("cache-control", "no-store");
  };
}

/** Body limits for /api/*: JSON/form ≤ 256 KB, multipart ≤ 2.5 MB (handler enforces 1 MB docs / 2 MB audio). */
export function apiBodyLimits(): MiddlewareHandler<AppEnv> {
  const jsonLimiter = bodyLimit({
    maxSize: JSON_BODY_LIMIT_BYTES,
    onError: (c) =>
      c.json({ error: { code: "too_large", message: "The request body is too large (256 KB limit for API requests)." } }, 413),
  });
  const multipartLimiter = bodyLimit({
    maxSize: MULTIPART_BODY_LIMIT_BYTES,
    onError: (c) =>
      c.json({ error: { code: "too_large", message: "The upload is too large (2 MB audio / 1 MB document limit)." } }, 413),
  });
  return async (c, next) => {
    const method = c.req.method.toUpperCase();
    if (method === "GET" || method === "HEAD" || method === "OPTIONS") return next();
    if (!c.req.path.startsWith("/api/")) return next();
    const contentType = (c.req.header("content-type") ?? "").toLowerCase();
    return contentType.startsWith("multipart/form-data") ? multipartLimiter(c, next) : jsonLimiter(c, next);
  };
}
