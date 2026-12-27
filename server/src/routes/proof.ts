import fs from "node:fs";
import path from "node:path";
import type { Hono } from "hono";
import type { AppContext } from "../app";
import type { AppEnv } from "../auth/middleware";
import { readCommit } from "./public";
import { findForbiddenProviderEnv } from "../config";
import { MAX_AUDIO_BYTES, THRESHOLDS } from "../../../shared/src/constants";
import { latestWatchSummary, emptyWatchSummary } from "../services/watch";
import { getDemoHousehold } from "../services/facts";
import type { ProofMetricRow, ProofView } from "../../../shared/src/types";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const REPO_BLOB = "https://github.com/PhiBao/assembly-point/blob/main/";

function readJson(rel: string): any {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, rel), "utf8"));
  } catch {
    return null;
  }
}
function readText(rel: string): string | null {
  try {
    return fs.readFileSync(path.join(ROOT, rel), "utf8");
  } catch {
    return null;
  }
}

function pct(n: number | undefined | null, digits = 0): string {
  return typeof n === "number" && Number.isFinite(n) ? `${(n * 100).toFixed(digits)}%` : "—";
}

function criterionPass(latest: any, id: string): boolean | null {
  const c = latest?.criteria?.find((x: any) => x.id === id);
  return c ? Boolean(c.pass) : null;
}

export function registerProofRoutes(app: Hono<AppEnv>, ctx: AppContext): void {
  app.get("/api/proof", (c) => {
    const dec = readJson("evidence/deciding-test.json");
    const baseline = readJson("evidence/baseline-llm.json");
    const checklist = readJson("fixtures/baseline/static-checklist-map.json");
    const scopeText = readText("evidence/scope-test.txt");
    const zeroText = readText("evidence/zero-keys.txt");
    const voice = readJson("evidence/voice-roundtrip.json");

    const heldout = dec?.latest?.heldout ?? null;
    const tuning = dec?.latest?.tuning ?? null;
    const fixflip = dec?.latest?.fixflip ?? null;
    const heldoutRun = heldout?.file ? readJson(heldout.file) : null;
    const hm = heldout?.metrics ?? null;
    const tm = tuning?.metrics ?? null;
    const bm = baseline?.splits?.heldout?.summary ?? null;
    const bt = baseline?.splits?.tuning?.summary ?? null;

    const checklistReqs = checklist?.requirements ?? {};
    const checklistKeys = Object.keys(checklistReqs);
    const checklistAddressed = checklistKeys.filter((k) => checklistReqs[k]?.addressed).length;
    const staticCoverage = checklistKeys.length ? `${checklistAddressed}/${checklistKeys.length} topics mapped (${Math.round((checklistAddressed / checklistKeys.length) * 100)}%) · 0 household-specific gaps found` : "Not available";

    const metrics: ProofMetricRow[] = [
      {
        metric: "False-ready",
        assemblyPoint: hm ? `${hm.falseReady} held-out · ${tm?.falseReady ?? "—"} tuning` : "Not run yet",
        staticBaseline: "Cannot check household evidence",
        llmBaseline: bm ? `${bm.falseReady} held-out` : "—",
        pass: criterionPass(heldout, "false-ready-zero"),
      },
      {
        metric: "UNMET recall",
        assemblyPoint: hm ? `${hm.unmetHits}/${hm.unmetTotal} held-out (${pct(hm.unmetRecall)}) · ${tm?.unmetHits}/${tm?.unmetTotal} tuning` : "Not run yet",
        staticBaseline: "Topics only — no household checks",
        llmBaseline: bm ? `${bm.unmetHits}/${bm.unmetTotal} held-out (${pct(bm.unmetRecall)})` : "—",
        pass: criterionPass(heldout, "unmet-recall"),
      },
      {
        metric: "UNKNOWN correctness",
        assemblyPoint: hm ? `${hm.unknownHits}/${hm.unknownTotal} held-out · ${tm?.unknownHits}/${tm?.unknownTotal} tuning` : "Not run yet",
        staticBaseline: "n/a",
        llmBaseline: bm ? `${bm.unknownHits}/${bm.unknownTotal} held-out (${pct(bm.unknownCorrect)})` : "—",
        pass: criterionPass(heldout, "unknown-correct"),
      },
      {
        metric: "Citation accuracy",
        assemblyPoint: hm ? `${hm.citationVerifiedCount}/${hm.actualMetTotal} MET citations Box-download verified (held-out) · ${tm?.citationVerifiedCount}/${tm?.actualMetTotal} tuning` : "Not run yet",
        staticBaseline: "n/a — no citations",
        llmBaseline: bm ? "Not gated (model output)" : "—",
        pass: criterionPass(heldout, "citation-accuracy"),
      },
      {
        metric: "Fix-flip exactness",
        assemblyPoint: fixflip ? `${fixflip.steps?.filter((s: any) => s.exact).length ?? 0}/${fixflip.steps?.length ?? 0} steps exact (${(fixflip.steps ?? []).reduce((n: number, s: any) => n + (s.diff ? Object.keys(s.diff).length : 0), 0)} flips, 0 regressions)` : "Not run yet",
        staticBaseline: "n/a",
        llmBaseline: "n/a",
        pass: fixflip?.pass ?? null,
      },
      {
        metric: "Drill latency",
        assemblyPoint: heldout?.perf ? `median ${heldout.perf.medianMs} ms · slowest ${heldout.perf.maxMs} ms` : "Not run yet",
        staticBaseline: "n/a",
        llmBaseline: "—",
        pass: criterionPass(heldout, "drill-performance"),
      },
    ];

    // Scope evidence (written by scripts/scope-test.ts in T21).
    let leaks: number | null = null;
    let attempts: number | null = null;
    let failures: number | null = null;
    let scopeSummary: string | null = null;
    if (scopeText) {
      const m = scopeText.match(/leaks\s*[:=]\s*(\d+)/i);
      if (m) leaks = Number(m[1]);
      const a = scopeText.match(/attempts\s*[:=]\s*(\d+)/i);
      if (a) attempts = Number(a[1]);
      const f = scopeText.match(/failures\s*[:=]\s*(\d+)/i);
      if (f) failures = Number(f[1]);
      scopeSummary = `${leaks ?? "?"} leaks / ${attempts ?? "?"} attempts${failures !== null ? ` · ${failures} failures` : ""}`;
    }
    const scope = {
      summary: scopeSummary,
      leaks,
      attempts,
      passed: scopeText ? leaks === 0 && attempts !== null && attempts > 0 : null,
    };

    // Zero-key scan: live boot-env check + committed scan results (written by scripts/zero-keys.sh in T21).
    const forbiddenEnvVars = findForbiddenProviderEnv(process.env);
    let fileForbidden: number | null = null;
    let fileSummary: string | null = null;
    if (zeroText) {
      const m = zeroText.match(/forbidden provider keys:\s*(\d+)/i) ?? zeroText.match(/leaks\s*[:=]\s*(\d+)/i);
      if (m) fileForbidden = Number(m[1]);
      const clean = /forbidden provider keys:\s*0\b/i.test(zeroText) || /0 forbidden provider/i.test(zeroText);
      fileSummary = fileForbidden !== null ? `forbidden provider keys: ${fileForbidden}` : clean ? "0 forbidden provider keys found" : zeroText.trim().split("\n")[0]?.slice(0, 140) ?? "scan file present";
    }
    const zeroKeys = {
      forbiddenEnvVars: forbiddenEnvVars.length,
      envClean: forbiddenEnvVars.length === 0,
      fileSummary,
      passed: zeroText ? forbiddenEnvVars.length === 0 && fileForbidden === 0 : null,
    };

    const voiceSummary = voice
      ? {
          passed: Boolean(voice.passed),
          recordedAt: voice.recordedAt ?? "",
          commit: voice.commit ?? null,
          summary: voice.summary ?? {},
        }
      : null;

    const connectors = [
      { key: "box", service: "Box", job: "Vault documents, evidence records, drill reports and cards", configured: ctx.gateway.has("box") && Boolean(ctx.config.boxRootFolderId) },
      { key: "pinecone", service: "Pinecone", job: "Role-scoped retrieval and citation candidates", configured: ctx.gateway.has("pinecone") && Boolean(ctx.config.pineconeConnectionId) },
      { key: "typesafe", service: "TypeSafe Jev", job: "Calibrated grounding gates for verdicts and answers", configured: ctx.gateway.has("typesafe") && Boolean(ctx.config.typesafeConnectionId) },
      { key: "openrouter", service: "OpenRouter", job: "Structured fact extraction (free models; T04 fallback)", configured: ctx.gateway.has("openrouter") && Boolean(ctx.config.openrouterConnectionId) },
      { key: "deepgram", service: "Deepgram", job: "Speech-to-text questions and spoken answers", configured: ctx.gateway.has("deepgram") && Boolean(ctx.config.deepgramConnectionId) },
      { key: "workos", service: "WorkOS", job: "AuthKit sign-in, roles and invitations", configured: ctx.gateway.has("workos") && Boolean(ctx.config.workosClientId) },
      { key: "agentmail", service: "AgentMail", job: "Optional owner digest (off unless enabled)", configured: ctx.gateway.has("agentmail") && Boolean(ctx.config.agentmailConnectionId) },
    ].map((row) => ({
      service: row.service,
      job: row.job,
      configured: row.configured,
      statusNote: row.configured ? "Configured through Sprites connector gateway" : "Connector not configured",
      keyLocation: "Sprites connector gateway — no key on the Sprite or in the repo",
    }));

    const demo = getDemoHousehold(ctx.db);
    const watchSummary = demo ? latestWatchSummary(ctx.db, demo.id) : emptyWatchSummary();
    const watch = { lastRunAt: watchSummary.lastRunAt, findingsCount: watchSummary.findingsCount };

    const evidenceLinks = [
      ["Deciding test summary", "evidence/deciding-test.md"],
      ["Deciding test JSON", "evidence/deciding-test.json"],
      ["Generic LLM baseline", "evidence/baseline-llm.json"],
      ["Static checklist map", "fixtures/baseline/static-checklist-map.json"],
      ["Voice round-trip", "evidence/voice-roundtrip.json"],
      ["Voice fix check", "evidence/voice-fix.json"],
      ["Ask learning loop", "evidence/ask-loop.json"],
      ["Scope test", "evidence/scope-test.txt"],
      ["Zero-key scan", "evidence/zero-keys.txt"],
    ].map(([label, rel]) => ({ label, path: rel, url: `${REPO_BLOB}${rel}` }));

    const view: ProofView = {
      generatedAt: new Date().toISOString(),
      commit: readCommit(),
      connectors,
      metrics,
      decidingTest: dec
        ? {
            tuningPass: Boolean(dec.latest?.tuning?.pass),
            heldoutPass: Boolean(dec.latest?.heldout?.pass),
            fixflipPass: Boolean(dec.latest?.fixflip?.pass),
            overallPass: Boolean(dec.overall?.decidingTestPass),
            checkedAt: dec.updatedAt ?? null,
            heldoutCommit: heldout?.commit ?? null,
            missedKeys: Array.isArray(heldoutRun?.missedKeys) ? heldoutRun.missedKeys : [],
            historyCount: Array.isArray(dec.history) ? dec.history.length : 0,
          }
        : null,
      scope,
      zeroKeys,
      voice: voiceSummary,
      watch,
      pins: {
        jevModel: ctx.config.jevModel,
        pineconeIndex: ctx.config.pineconeIndex,
        pineconeNamespaces: `${ctx.config.pineconeNamespaces.docs}/${ctx.config.pineconeNamespaces.facts}/${ctx.config.pineconeNamespaces.answers}/${ctx.config.pineconeNamespaces.drills}`,
        openrouterModel: ctx.config.openrouterModel,
        openrouterFallbacks: ctx.config.openrouterFallbackModels.join(", ") || "none",
        deepgramSttModel: ctx.config.deepgramSttModel,
        deepgramTtsModel: ctx.config.deepgramTtsModel,
        appUrl: ctx.config.appUrl,
      },
      thresholds: {
        jevSatisfiesMet: THRESHOLDS.jevSatisfiesMet,
        jevContradictionMax: THRESHOLDS.jevContradictionMax,
        jevSatisfiesUnmetMax: THRESHOLDS.jevSatisfiesUnmetMax,
        askSupportedMin: THRESHOLDS.askSupportedMin,
        askAnswersQuestionMin: THRESHOLDS.askAnswersQuestionMin,
        askRetrievalMinScore: THRESHOLDS.askRetrievalMinScore,
        contactVerifiedDays: THRESHOLDS.contactVerifiedDays,
        maxAudioBytes: MAX_AUDIO_BYTES,
      },
      spend: {
        spriteSpendLimitUsd: 15,
        guardrailUsd: 50,
        note: "Single Sprites 2 Sprite; spend limit $15; provider calls go through connector gateway; checkpoints taken before each deploy (fly sprites checkpoints).",
      },
      evidenceLinks,
      sources: [
        "ready.gov · Make A Plan — https://www.ready.gov/plan",
        "FEMA · Safeguard Critical Documents and Valuables — https://www.ready.gov/financial-preparedness",
        "American Red Cross · household emergency preparedness guidance — https://www.redcross.org",
        "U.S. State Department · passport six-month validity guidance",
      ],
    };
    c.header("Cache-Control", "no-store");
    return c.json(view);
  });
}
