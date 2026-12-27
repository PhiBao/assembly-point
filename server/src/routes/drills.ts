import type { Hono } from "hono";
import type { AppContext } from "../app";
import { DRILLS, getDrill } from "../../../shared/src/drills";
import { DrillEngineDeps, getDrillRun, getLatestDrillRun, redactVerdictsForRole, resolveRequirementTitleForHousehold, runDrill } from "../services/drills";
import { listDocuments } from "../services/facts";
import { rolesRequired, type AppEnv } from "../auth/middleware";
import type { DrillCatalogEntry, DrillChange, VerdictStatus } from "../../../shared/src/types";
import { clientIpFromHeaders, consumeLlmBudget, LlmBudgetExceededError } from "../middleware/ratelimit";
import type { DecisionModel } from "../services/drills";

/** Wrap the Jev decision model so every actual Jev call consumes one unit of the global daily budget. */
function budgetedDecision(ctx: AppContext): DecisionModel {
  return {
    async ask(state, questions) {
      const budget = consumeLlmBudget(ctx);
      if (!budget.allowed) throw new LlmBudgetExceededError(budget.retryAfterSeconds);
      return ctx.jev.ask(state, questions);
    },
  };
}

export function engineDeps(ctx: AppContext): DrillEngineDeps {
  return {
    db: ctx.db,
    retriever: ctx.pinecone,
    decision: budgetedDecision(ctx),
    namespaces: ctx.config.pineconeNamespaces,
  };
}

function rateLimited(c: any, retryAfterSeconds: number) {
  c.header("Retry-After", String(retryAfterSeconds));
  return c.json(
    { error: { code: "rate_limited", message: "Too many drill runs right now. Please wait a bit and try again." } },
    429,
  );
}

function runStatuses(ctx: AppContext, runId: number): Map<string, VerdictStatus> {
  const rows = ctx.db.all<{ requirement_key: string; status: VerdictStatus }>("SELECT requirement_key, status FROM verdicts WHERE run_id = ?", runId);
  return new Map(rows.map((r) => [r.requirement_key, r.status]));
}

/** Compare a run with the previous run of the same drill (statuses only; no evidence in the diff). */
export function changesForRun(
  ctx: AppContext,
  householdId: number,
  drillKey: string,
  runId: number,
): { previousRunId: number | null; changes: DrillChange[] } {
  const prev = ctx.db.get<{ id: number }>(
    "SELECT id FROM drill_runs WHERE household_id = ? AND drill_key = ? AND id < ? ORDER BY id DESC LIMIT 1",
    householdId,
    drillKey,
    runId,
  );
  if (!prev) return { previousRunId: null, changes: [] };
  const drill = getDrill(drillKey);
  const before = runStatuses(ctx, prev.id);
  const after = runStatuses(ctx, runId);
  const changes: DrillChange[] = [];
  for (const req of drill?.requirements ?? []) {
    const a = before.get(req.key);
    const b = after.get(req.key);
    if (a && b && a !== b) {
      changes.push({
        requirementKey: req.key,
        title: resolveRequirementTitleForHousehold(ctx.db, householdId, req.title),
        from: a,
        to: b,
      });
    }
  }
  return { previousRunId: prev.id, changes };
}

export function registerDrillRoutes(app: Hono<AppEnv>, ctx: AppContext): void {
  // Owner and family can view/run drills; sitters never can.
  app.get("/api/drills", (c) => {
    const auth = rolesRequired(c, ["owner", "family"]);
    if (auth instanceof Response) return auth;
    const entries: DrillCatalogEntry[] = DRILLS.map((drill) => {
      const latestRow = ctx.db.get<{ id: number; finished_at: string | null; summary_json: string | null }>(
        "SELECT id, finished_at, summary_json FROM drill_runs WHERE household_id = ? AND drill_key = ? ORDER BY id DESC LIMIT 1",
        auth.householdId,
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
        portable: drill.portable,
        requirementCount: drill.requirements.length,
        latest,
      };
    });
    c.header("Cache-Control", "no-store");
    return c.json({ drills: entries });
  });

  app.post("/api/drills/:key/run", async (c) => {
    const auth = rolesRequired(c, ["owner", "family"]);
    if (auth instanceof Response) return auth;
    const key = c.req.param("key");
    if (!getDrill(key)) return c.json({ error: { code: "unknown_drill", message: "That drill does not exist." } }, 404);
    const ip = clientIpFromHeaders({
      "x-forwarded-for": c.req.header("x-forwarded-for"),
      "x-real-ip": c.req.header("x-real-ip"),
    });
    const limit = ctx.rateLimits.hit("drill", ip, {
      perHourPerIp: ctx.config.rateLimits.drillPerHourPerIp,
      perDayGlobal: ctx.config.rateLimits.drillGlobalPerDay,
    });
    if (!limit.allowed) return rateLimited(c, limit.retryAfterSeconds);
    try {
      const prev = ctx.db.get<{ id: number }>(
        "SELECT id FROM drill_runs WHERE household_id = ? AND drill_key = ? ORDER BY id DESC LIMIT 1",
        auth.householdId,
        key,
      );
      const run = await runDrill(engineDeps(ctx), {
        householdId: auth.householdId,
        drillKey: key,
        actor: auth.displayName,
        actorRole: auth.role,
      });
      const { previousRunId, changes } = changesForRun(ctx, auth.householdId, key, run.runId);
      // Redact owner-only citations in the immediate run response for non-owner roles (same as GET latest).
      const verdicts = redactVerdictsForRole(run.verdicts, listDocuments(ctx.db, auth.householdId), auth.role);
      return c.json({ ...run, verdicts, previousRunId: prev ? previousRunId : null, changes: prev ? changes : [] });
    } catch (e: any) {
      console.error(JSON.stringify({ event: "drill.failed", type: e?.name ?? "Error" }));
      return c.json({ error: { code: "drill_failed", message: "The drill could not run." } }, 500);
    }
  });

  app.get("/api/drills/:key/latest", (c) => {
    const auth = rolesRequired(c, ["owner", "family"]);
    if (auth instanceof Response) return auth;
    const key = c.req.param("key");
    if (!getDrill(key)) return c.json({ error: { code: "unknown_drill", message: "That drill does not exist." } }, 404);
    const run = getLatestDrillRun(ctx.db, auth.householdId, key, auth.role);
    if (!run) return c.json({ error: { code: "no_run", message: "This drill has not been run yet." } }, 404);
    const { previousRunId, changes } = changesForRun(ctx, auth.householdId, key, run.runId);
    c.header("Cache-Control", "no-store");
    return c.json({ ...run, previousRunId, changes });
  });
}
