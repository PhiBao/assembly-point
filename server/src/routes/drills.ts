import type { Hono } from "hono";
import type { AppContext } from "../app";
import { DRILLS, getDrill } from "../../../shared/src/drills";
import { getDemoHousehold } from "../services/facts";
import { DrillEngineDeps, getLatestDrillRun, runDrill } from "../services/drills";
import type { DrillCatalogEntry } from "../../../shared/src/types";

export function engineDeps(ctx: AppContext): DrillEngineDeps {
  return {
    db: ctx.db,
    retriever: ctx.pinecone,
    decision: ctx.jev,
    namespaces: ctx.config.pineconeNamespaces,
  };
}

export function registerDrillRoutes(app: Hono, ctx: AppContext): void {
  app.get("/api/drills", (c) => {
    const household = getDemoHousehold(ctx.db);
    if (!household) return c.json({ error: { code: "not_seeded", message: "The demo house is not seeded yet." } }, 503);
    const entries: DrillCatalogEntry[] = DRILLS.map((drill) => {
      const latestRow = ctx.db.get<{ id: number; finished_at: string | null; summary_json: string | null }>(
        "SELECT id, finished_at, summary_json FROM drill_runs WHERE household_id = ? AND drill_key = ? ORDER BY id DESC LIMIT 1",
        household.id,
        drill.key,
      );
      let latest: DrillCatalogEntry["latest"] = null;
      if (latestRow && latestRow.finished_at) {
        let summary = { met: 0, unmet: 0, unknown: 0, total: drill.requirements.length };
        try {
          if (latestRow.summary_json) summary = JSON.parse(latestRow.summary_json);
        } catch {
          /* ignore */
        }
        latest = { runId: latestRow.id, finishedAt: latestRow.finished_at, summary };
      }
      return {
        key: drill.key,
        code: drill.code,
        title: drill.title,
        scenario: drill.scenario,
        split: drill.split,
        requirementCount: drill.requirements.length,
        latest,
      };
    });
    return c.json({ drills: entries });
  });

  app.post("/api/drills/:key/run", async (c) => {
    const household = getDemoHousehold(ctx.db);
    if (!household) return c.json({ error: { code: "not_seeded", message: "The demo house is not seeded yet." } }, 503);
    const key = c.req.param("key");
    if (!getDrill(key)) return c.json({ error: { code: "unknown_drill", message: "That drill does not exist." } }, 404);
    try {
      const run = await runDrill(engineDeps(ctx), { householdId: household.id, drillKey: key, actor: "Demo owner", actorRole: "owner" });
      return c.json(run);
    } catch (e: any) {
      return c.json({ error: { code: "drill_failed", message: String(e?.message ?? "The drill could not run.").slice(0, 200) } }, 500);
    }
  });

  app.get("/api/drills/:key/latest", (c) => {
    const household = getDemoHousehold(ctx.db);
    if (!household) return c.json({ error: { code: "not_seeded", message: "The demo house is not seeded yet." } }, 503);
    const key = c.req.param("key");
    if (!getDrill(key)) return c.json({ error: { code: "unknown_drill", message: "That drill does not exist." } }, 404);
    const run = getLatestDrillRun(ctx.db, household.id, key, "owner");
    if (!run) return c.json({ error: { code: "no_run", message: "This drill has not been run yet." } }, 404);
    return c.json(run);
  });
}
