import type { Hono } from "hono";
import fs from "node:fs";
import path from "node:path";
import type { AppContext } from "../app";
import type { AppEnv } from "../auth/middleware";

const ROOT = path.resolve(import.meta.dirname, "../../..");

export function readCommit(): string {
  if (process.env.GIT_COMMIT) return process.env.GIT_COMMIT;
  try {
    return fs.readFileSync(path.join(ROOT, ".commit"), "utf8").trim() || "dev";
  } catch {
    return "dev";
  }
}

export function registerPublicRoutes(app: Hono<AppEnv>, _ctx: AppContext): void {
  app.get("/api/health", (c) =>
    c.json({
      ok: true,
      name: "Assembly Point",
      version: "0.1.0",
      commit: readCommit(),
      time: new Date().toISOString(),
    }),
  );
}
