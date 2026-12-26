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
import { registerPublicRoutes } from "./routes/public";
import { registerDrillRoutes } from "./routes/drills";
import { registerFixRoutes } from "./routes/fixes";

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
}

export function createContext(config: AppConfig, opts: { db?: Db; fetchImpl?: typeof fetch } = {}): AppContext {
  const db = opts.db ?? openDb(config.dataDir);
  const gateway = createGateway(config, opts.fetchImpl);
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

export function createApp(ctx: AppContext): Hono {
  const app = new Hono();

  registerPublicRoutes(app, ctx);
  registerDrillRoutes(app, ctx);
  registerFixRoutes(app, ctx);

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
