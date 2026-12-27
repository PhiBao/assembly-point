import { z } from "zod";
import type { Hono } from "hono";
import type { AppContext } from "../app";
import { rolesRequired, type AppEnv } from "../auth/middleware";
import type { AuthSession } from "../auth/service";
import { ArtifactError, downloadArtifact, generateDrillReport, listArtifacts, type ArtifactActor, type ArtifactDeps } from "../services/artifacts";

const DrillReportSchema = z.object({
  drill_key: z.string().trim().min(1).max(64),
  run_id: z.coerce.number().int().positive().optional(),
});

function actorOf(auth: AuthSession): ArtifactActor {
  return { householdId: auth.householdId, role: auth.role, isDemo: auth.isDemo, displayName: auth.displayName };
}

function depsOf(ctx: AppContext): ArtifactDeps {
  return { db: ctx.db, box: ctx.box };
}

export function registerArtifactRoutes(app: Hono<AppEnv>, ctx: AppContext): void {
  // Generate Markdown + JSON drill report and upload both to Box Drills/ (owner/family).
  app.post("/api/artifacts/drill-report", async (c) => {
    const auth = rolesRequired(c, ["owner", "family"]);
    if (auth instanceof Response) return auth;
    const body = await c.req.json().catch(() => null);
    const parsed = DrillReportSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: "invalid_request", message: "Provide drill_key (and optionally run_id)." } }, 400);
    }
    try {
      const res = await generateDrillReport(depsOf(ctx), actorOf(auth), { drillKey: parsed.data.drill_key, runId: parsed.data.run_id });
      return c.json({ ok: true, ...res }, 201);
    } catch (e: any) {
      if (e instanceof ArtifactError) return c.json({ error: { code: e.code, message: e.message } }, e.status as any);
      return c.json({ error: { code: "artifact_failed", message: "The drill report could not be generated." } }, 500);
    }
  });

  // List artifacts visible to this role (owner: all; family: family-view reports only).
  app.get("/api/artifacts", (c) => {
    const auth = rolesRequired(c, ["owner", "family"]);
    if (auth instanceof Response) return auth;
    const artifacts = listArtifacts({ db: ctx.db }, actorOf(auth));
    c.header("Cache-Control", "no-store");
    return c.json({ artifacts });
  });

  // Download an artifact's Markdown (role-scoped) through the Box proxy.
  app.get("/api/artifacts/:id/download", async (c) => {
    const auth = rolesRequired(c, ["owner", "family"]);
    if (auth instanceof Response) return auth;
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id)) return c.json({ error: { code: "invalid_request", message: "Artifact id is required." } }, 400);
    try {
      const { artifact, bytes, mime } = await downloadArtifact(depsOf(ctx), actorOf(auth), id);
      const asciiName = artifact.name.replace(/[^A-Za-z0-9._ -]/g, "_") || "artifact.md";
      return c.body(Buffer.from(bytes), 200, {
        "Content-Type": mime,
        "Content-Disposition": `attachment; filename="${asciiName}"`,
        "Content-Length": String(bytes.length),
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      });
    } catch (e: any) {
      if (e instanceof ArtifactError) return c.json({ error: { code: e.code, message: e.message } }, e.status as any);
      return c.json({ error: { code: "artifact_failed", message: "The artifact could not be downloaded." } }, 500);
    }
  });
}
