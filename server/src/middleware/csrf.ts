import cookieParser from "cookie-parser";
import { doubleCsrf } from "csrf-csrf";
import type { Context, MiddlewareHandler } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import type { AppConfig } from "../config";
import type { AppEnv } from "../auth/middleware";
import { CID_COOKIE, CSRF_COOKIE, CSRF_HEADER } from "../auth/cookies";
import { randomId } from "../auth/tokens";

type CookieOpts = { httpOnly?: boolean; secure?: boolean; sameSite?: string | boolean; path?: string; maxAge?: number };

/** Parse a Cookie header via cookie-parser@^1.4 (Express-style middleware invoked synchronously on a tiny adapter). */
const cookieMiddleware = cookieParser();
function parseCookieHeader(header: string): Record<string, string> {
  // cookie-parser skips parsing when req.cookies already exists, so start without it.
  const req: any = { headers: header ? { cookie: header } : {} };
  let called = false;
  cookieMiddleware(req, {} as any, (() => {
    called = true;
  }) as any);
  return called && req.cookies && typeof req.cookies === "object" ? (req.cookies as Record<string, string>) : {};
}

export interface CsrfProtection {
  /** Returns a CSRF token for the browser (sets the browser-id and signed CSRF cookies when needed). */
  issueToken(c: Context): string;
  /** Validates the request's x-csrf-token header against the signed CSRF cookie and browser id. */
  validate(c: Context): boolean;
}

/**
 * Signed double-submit CSRF via csrf-csrf@^4 + cookie-parser@^1.4, adapted to Hono's request/response.
 * The token is bound to a random, httpOnly browser-id cookie (ap_cid) with HMAC-SHA-256.
 */
export function createCsrf(config: AppConfig): CsrfProtection {
  const secure = config.appUrl.startsWith("https://");
  const utils = doubleCsrf({
    getSecret: () => config.sessionSecret,
    getSessionIdentifier: (req: any) => String(req?.cookies?.[CID_COOKIE] ?? "anon"),
    cookieName: CSRF_COOKIE,
    cookieOptions: { sameSite: "lax", path: "/", secure, httpOnly: true },
    ignoredMethods: ["GET", "HEAD", "OPTIONS"],
    getCsrfTokenFromRequest: (req: any) => req?.headers?.[CSRF_HEADER] ?? null,
  });

  function reqAdapter(c: Context, extraCookies: Record<string, string> = {}): any {
    const cookies = { ...parseCookieHeader(c.req.header("cookie") ?? ""), ...extraCookies };
    const headers: Record<string, string | undefined> = {};
    c.req.raw.headers.forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });
    return { method: c.req.method.toUpperCase(), headers, cookies };
  }

  function resAdapter(c: Context): any {
    return {
      cookie(name: string, value: string, options: CookieOpts = {}) {
        const sameSite = options.sameSite === "strict" ? "Strict" : options.sameSite === "none" ? "None" : "Lax";
        setCookie(c, name, value, {
          httpOnly: options.httpOnly ?? true,
          secure: options.secure ?? secure,
          sameSite,
          path: options.path ?? "/",
          ...(typeof options.maxAge === "number" ? { maxAge: options.maxAge } : {}),
        });
      },
    };
  }

  return {
    issueToken(c: Context): string {
      let cid = getCookie(c, CID_COOKIE);
      const fresh = !cid || !/^[A-Za-z0-9_-]{16,64}$/.test(cid);
      let extra: Record<string, string> = {};
      if (fresh) {
        cid = randomId(16);
        setCookie(c, CID_COOKIE, cid, { httpOnly: true, secure, sameSite: "Lax", path: "/", maxAge: 60 * 60 * 24 * 30 });
        extra = { [CID_COOKIE]: cid };
      }
      return utils.generateCsrfToken(reqAdapter(c, extra), resAdapter(c));
    },
    validate(c: Context): boolean {
      return utils.validateRequest(reqAdapter(c));
    },
  };
}

/** Enforce CSRF validation on state-changing API calls and logout. */
export function csrfGuard(csrf: CsrfProtection): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (c.get("watchInternal")) return next();
    const method = c.req.method.toUpperCase();
    if (method === "GET" || method === "HEAD" || method === "OPTIONS") return next();
    const path = c.req.path;
    if (!path.startsWith("/api/") && path !== "/auth/logout") return next();
    if (!csrf.validate(c)) {
      return c.json(
        { error: { code: "csrf_invalid", message: "Your security token is missing or expired. Refresh the page and try again." } },
        403,
      );
    }
    return next();
  };
}
