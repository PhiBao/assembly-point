import { serve } from "@hono/node-server";
import { Hono } from "hono";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../..");
const PORT = Number(process.env.PORT ?? 8080);
const DIST = path.join(ROOT, "web", "dist");

function commit(): string {
  if (process.env.GIT_COMMIT) return process.env.GIT_COMMIT;
  try {
    return fs.readFileSync(path.join(ROOT, ".commit"), "utf8").trim() || "dev";
  } catch {
    return "dev";
  }
}

const app = new Hono();

app.get("/api/health", (c) =>
  c.json({
    ok: true,
    name: "Assembly Point",
    version: "0.1.0",
    commit: commit(),
    time: new Date().toISOString(),
  }),
);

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

if (fs.existsSync(DIST)) {
  app.use("*", async (c, next) => {
    if (c.req.method !== "GET" && c.req.method !== "HEAD") return next();
    let rel: string;
    try {
      rel = decodeURIComponent(new URL(c.req.url).pathname).replace(/^\/+/, "");
    } catch {
      return next();
    }
    if (!rel || rel.includes("..") || rel.startsWith("api/") || rel.startsWith("auth/")) return next();
    const file = path.join(DIST, rel);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return next();
    const type = MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream";
    c.header("Content-Type", type);
    c.header("Cache-Control", rel.startsWith("assets/") ? "public, max-age=31536000, immutable" : "public, max-age=300");
    return c.body(fs.readFileSync(file));
  });
  app.get("*", (c) => {
    const html = fs.readFileSync(path.join(DIST, "index.html"), "utf8");
    return c.html(html);
  });
} else {
  app.get("*", (c) =>
    c.html(
      `<!doctype html><html><head><title>Assembly Point</title></head><body style="font-family:Georgia,serif;background:#F3EEE2;color:#1C2521;padding:48px"><h1>Assembly Point</h1><p>Foundation build — run <code>pnpm build</code> first.</p></body></html>`,
    ),
  );
}

serve({ fetch: app.fetch, port: PORT, hostname: "0.0.0.0" }, (info) => {
  console.log(JSON.stringify({ event: "listen", port: info.port, name: "Assembly Point" }));
});
