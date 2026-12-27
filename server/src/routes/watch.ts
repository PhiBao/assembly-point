import type { Hono } from "hono";
import type { AppContext } from "../app";
import { getHousehold, type HouseholdRow } from "../services/facts";
import { ownerRequired, type AppEnv } from "../auth/middleware";
import {
  listWatchRuns,
  latestWatchSummary,
  runWatchForHousehold,
  WATCH_SCHEDULE,
  type WatchRunOutcome,
} from "../services/watch";
import type { WatchView } from "../../../shared/src/types";

function loopbackResult(outcome: WatchRunOutcome) {
  return {
    householdId: outcome.householdId,
    householdName: outcome.householdName,
    isDemo: outcome.isDemo,
    runId: outcome.runId,
    startedAt: outcome.startedAt,
    findingsCount: outcome.findingsCount,
    findings: outcome.findings,
    emailed: outcome.emailed,
    digest: outcome.digest,
    error: outcome.error,
  };
}

export function registerWatchRoutes(app: Hono<AppEnv>, ctx: AppContext): void {
  // Owner-only watch history + latest summary (sitter/family are forbidden).
  app.get("/api/watch", (c) => {
    const auth = ownerRequired(c);
    if (auth instanceof Response) return auth;
    const view: WatchView = {
      householdId: auth.householdId,
      schedule: WATCH_SCHEDULE,
      latest: latestWatchSummary(ctx.db, auth.householdId),
      runs: listWatchRuns(ctx.db, auth.householdId, 20),
    };
    c.header("Cache-Control", "no-store");
    return c.json(view);
  });

  // Run the readiness watch now: owner session (origin + CSRF) or loopback WATCH_TOKEN (gate bypasses origin/CSRF).
  app.post("/api/watch/run", async (c) => {
    if (c.get("watchInternal")) {
      const households = ctx.db.all<HouseholdRow>("SELECT * FROM households ORDER BY id");
      const results: ReturnType<typeof loopbackResult>[] = [];
      for (const household of households) {
        const outcome = await runWatchForHousehold(ctx, household, { trigger: "loopback" });
        results.push(loopbackResult(outcome));
      }
      const failed = results.some((r) => r.error !== null);
      return c.json(
        {
          ok: !failed,
          ranAt: new Date().toISOString(),
          trigger: "loopback",
          schedule: WATCH_SCHEDULE,
          results,
        },
        failed ? 500 : 200,
      );
    }

    const auth = ownerRequired(c);
    if (auth instanceof Response) return auth;
    const household = getHousehold(ctx.db, auth.householdId);
    if (!household) return c.json({ error: { code: "not_found", message: "Household not found." } }, 404);
    const outcome = await runWatchForHousehold(ctx, household, { trigger: "owner", demoSession: auth.isDemo });
    if (outcome.error) {
      return c.json({ error: { code: "watch_failed", message: "The readiness watch could not run." } }, 500);
    }
    return c.json({
      ok: true,
      ranAt: outcome.startedAt,
      trigger: "owner",
      schedule: WATCH_SCHEDULE,
      run: loopbackResult(outcome),
    });
  });
}
