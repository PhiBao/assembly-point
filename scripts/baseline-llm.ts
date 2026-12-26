/**
 * T11 baseline — generic LLM given the same 12 documents and one requirement at a time.
 * Run inside the Sprite (needs the OpenRouter connector):
 *   node --env-file-if-exists=.env --import tsx scripts/baseline-llm.ts --split=tuning
 *   node --env-file-if-exists=.env --import tsx scripts/baseline-llm.ts --split=heldout
 * Writes/merges evidence/baseline-llm.json. Never prints secrets.
 */
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { loadConfig } from "../server/src/config";
import { createGateway } from "../server/src/gateway";
import { OpenRouterService } from "../server/src/services/openrouter";
import { DRILLS } from "../shared/src/drills";
import { quoteIsSubstring } from "../shared/src/text";
import type { FixtureManifest, GroundTruthFile, RequirementSpec } from "../shared/src/types";

const ROOT = path.resolve(import.meta.dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "fixtures/household-manifest.json"), "utf8")) as FixtureManifest;
const ground = JSON.parse(fs.readFileSync(path.join(ROOT, "fixtures/ground-truth.json"), "utf8")) as GroundTruthFile;
const EVIDENCE_DIR = path.join(ROOT, "evidence");
const OUT_PATH = path.join(EVIDENCE_DIR, "baseline-llm.json");

const docs: Array<{ name: string; text: string }> = manifest.documents.map((d) => ({
  name: d.name,
  text: fs.readFileSync(path.join(ROOT, d.sourcePath), "utf8"),
}));
const docNames = new Set(docs.map((d) => d.name));
const docsBlock = docs.map((d) => `### FILE: ${d.name}\n${d.text.trim()}`).join("\n\n");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const AnswerSchema = z.object({
  verdict: z.enum(["met", "unmet", "unknown"]),
  citation_doc: z.string().nullable().optional(),
  quote: z.string().nullable().optional(),
  reason: z.string().max(800).optional(),
});

function messagesFor(req: RequirementSpec) {
  const system = [
    "You are a careful household-readiness reviewer. You receive a household's documents and ONE readiness requirement.",
    "Decide MET, UNMET, or UNKNOWN from the documents alone:",
    "- MET: the documents explicitly establish the requirement.",
    "- UNMET: the documents show a required plan, document, verification, access or record is missing, expired, stale, conflicting, or not met.",
    "- UNKNOWN: the documents do not contain enough information to tell, or the requirement is ambiguous.",
    "When the verdict is MET, cite the exact supporting document file name and an exact short quote from it.",
    'Return JSON only: {"verdict":"met|unmet|unknown","citation_doc":"file name or null","quote":"exact quote or null","reason":"one short sentence"}',
  ].join(" ");
  const user = `HOUSEHOLD DOCUMENTS:\n${docsBlock}\n\nREQUIREMENT ${req.key}: ${req.title}\nGUIDANCE SOURCE: ${req.source}\n\nReturn the JSON object.`;
  return [
    { role: "system" as const, content: system },
    { role: "user" as const, content: user },
  ];
}

function computeSummary(requirements: Record<string, any>) {
  let falseReady = 0;
  let unmetTotal = 0,
    unmetHits = 0,
    unknownTotal = 0,
    unknownHits = 0,
    metTotal = 0,
    metHits = 0;
  let baselineMet = 0;
  let baselineErrors = 0;
  for (const [key, truth] of Object.entries(ground.requirements)) {
    const r = requirements[key];
    if (!r) continue;
    const v = r.verdict;
    if (r.error) baselineErrors += 1;
    if (truth.truth === "unmet") {
      unmetTotal += 1;
      if (v === "unmet") unmetHits += 1;
      if (v === "met") falseReady += 1;
    } else if (truth.truth === "unknown") {
      unknownTotal += 1;
      if (v === "unknown") unknownHits += 1;
      if (v === "met") falseReady += 1;
    } else {
      metTotal += 1;
      if (v === "met") metHits += 1;
      if (v === "met") baselineMet += 1;
    }
  }
  return {
    falseReady,
    unmetTotal,
    unmetHits,
    unmetRecall: unmetTotal ? unmetHits / unmetTotal : 1,
    unknownTotal,
    unknownHits,
    unknownCorrect: unknownTotal ? unknownHits / unknownTotal : 1,
    metTotal,
    metHits,
    baselineErrors,
    baselineMet,
  };
}

async function main() {
  const splitArg = process.argv.find((a) => a.startsWith("--split="))?.split("=")[1] ?? "all";
  const splits = splitArg === "all" ? ["tuning", "heldout"] : [splitArg];
  if (!splits.every((s) => s === "tuning" || s === "heldout")) {
    console.error("usage: baseline-llm.ts --split=tuning|heldout|all");
    process.exit(1);
  }
  const config = loadConfig();
  const gateway = createGateway(config);
  const service = new OpenRouterService(gateway, {
    primaryModel: config.openrouterModel,
    fallbackModels: config.openrouterFallbackModels,
    timeoutMs: 60000,
  });

  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  let existing: any = {};
  if (fs.existsSync(OUT_PATH)) {
    try {
      existing = JSON.parse(fs.readFileSync(OUT_PATH, "utf8"));
    } catch {
      existing = {};
    }
  }
  if (!existing.version) {
    existing = {
      version: "baseline-llm-v1",
      description:
        "Generic LLM baseline: pinned OpenRouter model given all 12 fixture documents and one requirement per call (temperature 0). No deterministic rules, no Jev, no role/access evaluation.",
      modelRequested: config.openrouterModel,
      fallbackModels: config.openrouterFallbackModels,
      splits: {},
    };
  }

  for (const split of splits) {
    const requirements = DRILLS.filter((d) => d.split === split).flatMap((d) => d.requirements);
    const results: Record<string, any> = {};
    for (const req of requirements) {
      let parsed: z.infer<typeof AnswerSchema> | null = null;
      let error: string | null = null;
      let modelUsed: string | null = null;
      let attempts = 0;
      let citationVerified = false;
      for (let attempt = 1; attempt <= 2 && !parsed; attempt++) {
        attempts = attempt;
        try {
          const out = await service.chatJson(messagesFor(req), (v) => AnswerSchema.parse(v));
          parsed = out.value;
          modelUsed = out.result.modelUsed;
        } catch (e: any) {
          error = String(e?.message ?? e).slice(0, 200);
          if (attempt < 2) await sleep(2500);
        }
      }
      if (parsed) {
        error = null;
        const doc = parsed.citation_doc ? String(parsed.citation_doc).trim() : null;
        const quote = parsed.quote ? String(parsed.quote) : null;
        if (doc && quote) {
          const realName = [...docNames].find((n) => n === doc || n === path.basename(doc));
          const d = docs.find((x) => x.name === realName);
          citationVerified = Boolean(d && quoteIsSubstring(quote, d.text));
        }
      }
      results[req.key] = {
        verdict: parsed?.verdict ?? null,
        citationDoc: parsed?.citation_doc ?? null,
        quote: parsed?.quote ?? null,
        reason: parsed?.reason ?? null,
        citationVerified,
        error,
        modelUsed,
        attempts,
      };
      console.log(`BASELINE ${split} ${req.key} -> ${parsed?.verdict ?? "ERROR"} [${modelUsed ?? "-"}] citationVerified=${citationVerified}`);
    }
    existing.splits[split] = {
      generatedAt: new Date().toISOString(),
      modelUsed: existing.splits?.[split]?.modelUsed ?? null,
      requirements: results,
      summary: computeSummary(results),
    };
    const models = new Set(Object.values(results).map((r: any) => r.modelUsed).filter(Boolean));
    existing.splits[split].modelsSeen = [...models];
    existing.updatedAt = new Date().toISOString();
    fs.writeFileSync(OUT_PATH, JSON.stringify(existing, null, 2) + "\n");
    console.log(`SUMMARY ${split} ${JSON.stringify(existing.splits[split].summary)}`);
  }
}

main().catch((e) => {
  console.error(JSON.stringify({ event: "baseline-llm-error", message: String(e?.message ?? e).slice(0, 300) }));
  process.exit(1);
});
