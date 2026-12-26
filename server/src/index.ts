import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../..");
const PORT = Number(process.env.PORT ?? 8080);
const DIST = path.join(ROOT, "web", "dist");

const app = new Hono();

app.get("/api/health", (c) =>
  c.json({
    ok: true,
    name: "Assembly Point",
    version: "0.1.0",
    commit: process.env.GIT_COMMIT ?? "dev",
    time: new Date().toISOString(),
  }),
);

if (fs.existsSync(DIST)) {
  app.use("/assets/*", serveStatic({ root: DIST }));
  app.use("/fonts/*", serveStatic({ root: DIST }));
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
  console.log(JSON.stringify({ event: "listen", port: info.port, role: "api" }));
});
