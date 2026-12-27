import { Hono } from "hono";
import fs from "node:fs";
import path from "node:path";
import type { AppConfig } from "./config";
import { Db, openDb } from "./db";
import { Gateway, createGateway } from "./gateway";
import { BoxService } from "./services/box";
import { PineconeService } from "./services/pinecone";
import { OpenRouterService } from "./services/openrouter";
import { JevService } from "./services/jev";
import { DeepgramService } from "./services/deepgram";
import { AgentMailService } from "./services/agentmail";
import { WorkOsAuth } from "./auth/workos";
import { AuthService } from "./auth/service";
import { attachAuth, type AppEnv } from "./auth/middleware";
import { createCsrf, csrfGuard, type CsrfProtection } from "./middleware/csrf";
import { originGuard } from "./middleware/origin";
import { registerPublicRoutes } from "./routes/public";
import { registerAuthRoutes } from "./routes/auth";
import { registerDemoRoutes } from "./routes/demo";
import { registerPeopleRoutes } from "./routes/people";
import { registerDrillRoutes } from "./routes/drills";
import { registerFactRoutes } from "./routes/facts";
import { registerArtifactRoutes } from "./routes/artifacts";
import { registerVoiceRoutes } from "./routes/voice";
import { registerAskRoutes } from "./routes/ask";
import { registerHouseholdRoutes } from "./routes/household";
import { registerProofRoutes } from "./routes/proof";
import { registerCardRoutes } from "./routes/card";
import { registerQuestionRoutes } from "./routes/questions";
import { registerWatchRoutes } from "./routes/watch";
import { watchTokenGate } from "./middleware/watch-token";
import { apiBodyLimits, securityHeaders } from "./middleware/security";
import { RateLimiter } from "./middleware/ratelimit";
import { registerFixRoutes } from "./routes/fixes";
import { registerHandoffRoutes } from "./routes/handoff";
import { registerDocumentRoutes } from "./routes/documents";

export interface AppContext {
  config: AppConfig;
  db: Db;
  gateway: Gateway;
  box: BoxService;
  pinecone: PineconeService;
  openrouter: OpenRouterService;
  jev: JevService;
  deepgram: DeepgramService;
  agentmail: AgentMailService;
  workos: WorkOsAuth;
  auth: AuthService;
  csrf: CsrfProtection;
  rateLimits: RateLimiter;
}

export function createContext(
  config: AppConfig,
  opts: { db?: Db; fetchImpl?: typeof fetch; workos?: WorkOsAuth } = {},
): AppContext {
  const db = opts.db ?? openDb(config.dataDir);
  const gateway = createGateway(config, opts.fetchImpl);
  const workos =
    opts.workos ??
    new WorkOsAuth({
      gateway,
      connectionId: config.workosConnectionId,
      clientId: config.workosClientId,
      organizationId: config.workosOrganizationId,
      cookiePassword: config.workosCookiePassword,
      redirectUri: config.workosRedirectUri,
      fetchImpl: opts.fetchImpl,
    });
  return {
    config,
    db,
    gateway,
    box: new BoxService(gateway, config.boxRootFolderId),
    pinecone: new PineconeService(gateway, config.pineconeIndex),
    openrouter: new OpenRouterService(gateway, {
      primaryModel: config.openrouterModel,
      fallbackModels: config.openrouterFallbackModels,
    }),
    jev: new JevService(gateway, config.jevModel),
    deepgram: new DeepgramService(gateway, config.deepgramSttModel, config.deepgramTtsModel),
    agentmail: new AgentMailService(gateway),
    workos,
    auth: new AuthService({ db, config, workos }),
    csrf: createCsrf(config),
    rateLimits: new RateLimiter(),
  };
}

const ROOT = path.resolve(import.meta.dirname, "../..");
const DIST = path.join(ROOT, "web", "dist");

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".txt": "text/plain; charset=utf-8",
};

export function createApp(ctx: AppContext): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  // Security headers on every response (including static assets, API errors and the SPA fallback).
  app.use("*", securityHeaders({ hsts: ctx.config.appUrl.startsWith("https://") }));

  // Loopback watch token gate runs before the browser CSRF/origin guards (browser owner requests skip it).
  app.use("/api/watch/run", watchTokenGate(ctx.config));

  // Cross-site protections on state-changing requests, then body limits, then session resolution for API + logout.
  app.use("/api/*", originGuard(ctx.config));
  app.use("/auth/logout", originGuard(ctx.config));
  app.use("/api/*", csrfGuard(ctx.csrf));
  app.use("/auth/logout", csrfGuard(ctx.csrf));
  app.use("/api/*", apiBodyLimits());
  app.use("/api/*", attachAuth(ctx.auth));
  app.use("/auth/logout", attachAuth(ctx.auth));

  registerPublicRoutes(app, ctx);
  registerHouseholdRoutes(app, ctx);
  registerProofRoutes(app, ctx);
  registerCardRoutes(app, ctx);
  registerAuthRoutes(app, ctx);
  registerDemoRoutes(app, ctx);
  registerPeopleRoutes(app, ctx);
  registerDocumentRoutes(app, ctx);
  registerFactRoutes(app, ctx);
  registerDrillRoutes(app, ctx);
  registerArtifactRoutes(app, ctx);
  registerFixRoutes(app, ctx);
  registerHandoffRoutes(app, ctx);
  registerVoiceRoutes(app, ctx);
  registerAskRoutes(app, ctx);
  registerQuestionRoutes(app, ctx);
  registerWatchRoutes(app, ctx);

  app.all("/api/*", (c) => c.json({ error: { code: "not_found", message: "API route not found." } }, 404));

  // Static assets + SPA fallback (hashed assets immutable; index no-cache)
  app.use("*", async (c, next) => {
    if (c.req.method !== "GET" && c.req.method !== "HEAD") return next();
    if (!fs.existsSync(DIST)) return next();
    let rel: string;
    try {
      rel = decodeURIComponent(new URL(c.req.url).pathname).replace(/^\/+/, "");
    } catch {
      return next();
    }
    if (!rel || rel.includes("..") || rel.startsWith("api/") || rel.startsWith("auth/") || rel.startsWith("_")) return next();
    const file = path.join(DIST, rel);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return next();
    const type = MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream";
    c.header("Content-Type", type);
    c.header("Cache-Control", rel.startsWith("assets/") ? "public, max-age=31536000, immutable" : "public, max-age=300");
    return c.body(fs.readFileSync(file));
  });

  app.get("*", (c) => {
    const index = path.join(DIST, "index.html");
    if (fs.existsSync(index)) {
      c.header("Cache-Control", "no-cache");
      return c.html(fs.readFileSync(index, "utf8"));
    }
    return c.html(
      `<!doctype html><html><head><title>Assembly Point</title></head><body style="font-family:Georgia,serif;background:#F3EEE2;color:#1C2521;padding:48px"><h1>Assembly Point</h1><p>Web build missing — run <code>pnpm build</code>.</p></body></html>`,
    );
  });

  app.onError((err, c) => {
    console.error(JSON.stringify({ event: "error", path: new URL(c.req.url).pathname, type: err?.name ?? "Error" }));
    return c.json({ error: { code: "internal_error", message: "Something went wrong." } }, 500);
  });

  return app;
}
