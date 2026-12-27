/**
 * T11 deciding test — runs the live engine on the tuning or held-out split, compares every requirement
 * with fixtures/ground-truth.json, verifies MET citations against the actual Box file contents, combines
 * the generic-LLM baseline, and writes machine-readable + human-readable evidence.
 *
 *   node --env-file-if-exists=.env --import tsx scripts/deciding-test.ts --api --split=tuning
 *   node --env-file-if-exists=.env --import tsx scripts/deciding-test.ts --api --split=heldout
 *   node --env-file-if-exists=.env --import tsx scripts/deciding-test.ts --api --fixflip
 *
 * Optional flags: --base-url=http://127.0.0.1:8080  --rerun-reason="text"
 * --api means: drive the deployed HTTP API (demo owner session + Origin + CSRF) rather than calling the engine directly.
 * Run inside the Sprite (needs the local DB + Box connector). Never prints secrets.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../server/src/config";
import { Db, openDb } from "../server/src/db";
import { createGateway } from "../server/src/gateway";
import { BoxService } from "../server/src/services/box";
import { getDemoHousehold } from "../server/src/services/facts";
import { DRILLS } from "../shared/src/drills";
import { THRESHOLDS } from "../shared/src/constants";
import { quoteIsSubstring } from "../shared/src/text";
import type { GroundTruthFile, RequirementKey, VerdictStatus } from "../shared/src/types";

const ROOT = path.resolve(import.meta.dirname, "..");
const EVIDENCE_DIR = path.join(ROOT, "evidence");
const RUNS_DIR = path.join(EVIDENCE_DIR, "runs");
const AGGREGATE_PATH = path.join(EVIDENCE_DIR, "deciding-test.json");
const MARKDOWN_PATH = path.join(EVIDENCE_DIR, "deciding-test.md");
const BASELINE_PATH = path.join(EVIDENCE_DIR, "baseline-llm.json");

type ActualStatus = VerdictStatus | "error";

export interface VerdictLike {
  requirementKey: string;
  title?: string;
  status: VerdictStatus;
  rationale: string;
  evidence: Record<string, any>;
}

export interface RunLike {
  runId: number;
  drillKey: string;
  title?: string;
  startedAt: string;
  finishedAt: string;
  summary: { met: number; unmet: number; unknown: number; total: number };
  verdicts: VerdictLike[];
}

export interface CitationVerdict {
  verified: boolean;
  reason: string;
}

export interface SplitMetrics {
  total: number;
  expected: { met: number; unmet: number; unknown: number };
  actual: { met: number; unmet: number; unknown: number; error: number };
  matches: number;
  accuracy: number;
  falseReady: number;
  falseReadyKeys: string[];
  unmetTotal: number;
  unmetHits: number;
  unmetRecall: number;
  unmetMissedKeys: string[];
  unknownTotal: number;
  unknownHits: number;
  unknownCorrect: number;
  unknownMissedKeys: string[];
  metTotal: number;
  metHits: number;
  metRecall: number;
  actualMetTotal: number;
  citationVerifiedCount: number;
  citationAccuracy: number;
  citationFailures: string[];
  missedKeys: string[];
  unexpectedKeys: string[];
}

export interface CriterionResult {
  id: string;
  description: string;
  pass: boolean;
  detail: string;
}

export interface StatusDiffEntry {
  from: VerdictStatus;
  to: VerdictStatus;
}

export type StatusDiff = Record<string, StatusDiffEntry>;

export const EXPECTED_FLIPS: Record<"fix1" | "fix2" | "fix3", StatusDiff> = {
  fix1: { "D1.4": { from: "unknown", to: "met" } },
  fix2: {
    "D1.2": { from: "unmet", to: "met" },
    "D3.2": { from: "unmet", to: "met" },
    "D6.5": { from: "unmet", to: "met" },
  },
  fix3: {
    "D3.1": { from: "unmet", to: "met" },
    "D5.3": { from: "unmet", to: "met" },
    "D2.4": { from: "unmet", to: "met" },
  },
};

export function computeSplitMetrics(
  truth: Record<string, { truth: VerdictStatus }>,
  actual: Record<string, { status: ActualStatus }>,
  citationVerified: Record<string, boolean> = {},
): SplitMetrics {
  const expected = { met: 0, unmet: 0, unknown: 0 };
  const actualCounts = { met: 0, unmet: 0, unknown: 0, error: 0 };
  let falseReady = 0;
  const falseReadyKeys: string[] = [];
  let unmetTotal = 0;
  let unmetHits = 0;
  const unmetMissedKeys: string[] = [];
  let unknownTotal = 0;
  let unknownHits = 0;
  const unknownMissedKeys: string[] = [];
  let metTotal = 0;
  let metHits = 0;
  let actualMetTotal = 0;
  let citationVerifiedCount = 0;
  const citationFailures: string[] = [];
  const missedKeys: string[] = [];
  const unexpectedKeys: string[] = [];

  for (const [key, t] of Object.entries(truth)) {
    const expectedStatus = t.truth;
    expected[expectedStatus] += 1;
    const got = actual[key]?.status ?? "error";
    actualCounts[got] += 1;
    if (got === "met") {
      actualMetTotal += 1;
      if (citationVerified[key] === true) citationVerifiedCount += 1;
      else citationFailures.push(key);
    }
    if (got !== expectedStatus) missedKeys.push(key);
    else if (expectedStatus === "met") {
      // matched MET
    }
    if (got === "met" && expectedStatus !== "met") {
      falseReady += 1;
      falseReadyKeys.push(key);
    }
    if (expectedStatus === "unmet") {
      unmetTotal += 1;
      if (got === "unmet") unmetHits += 1;
      else unmetMissedKeys.push(key);
    } else if (expectedStatus === "unknown") {
      unknownTotal += 1;
      if (got === "unknown") unknownHits += 1;
      else unknownMissedKeys.push(key);
    } else {
      metTotal += 1;
      if (got === "met") metHits += 1;
    }
  }
  for (const key of Object.keys(actual)) {
    if (!(key in truth)) unexpectedKeys.push(key);
  }
  const total = Object.keys(truth).length;
  const matches = Object.entries(truth).filter(([k, t]) => actual[k]?.status === t.truth).length;
  const citationAccuracy = actualMetTotal === 0 ? 1 : citationVerifiedCount / actualMetTotal;
  return {
    total,
    expected,
    actual: actualCounts,
    matches,
    accuracy: total === 0 ? 0 : matches / total,
    falseReady,
    falseReadyKeys,
    unmetTotal,
    unmetHits,
    unmetRecall: unmetTotal === 0 ? 1 : unmetHits / unmetTotal,
    unmetMissedKeys,
    unknownTotal,
    unknownHits,
    unknownCorrect: unknownTotal === 0 ? 1 : unknownHits / unknownTotal,
    unknownMissedKeys,
    metTotal,
    metHits,
    metRecall: metTotal === 0 ? 1 : metHits / metTotal,
    actualMetTotal,
    citationVerifiedCount,
    citationAccuracy,
    citationFailures,
    missedKeys,
    unexpectedKeys,
  };
}

export const MIN_UNMET_RECALL: Record<"tuning" | "heldout", number> = {
  tuning: 5 / 6,
  heldout: 7 / 8,
};

export function judgeSplitCriteria(input: {
  split: "tuning" | "heldout";
  metrics: SplitMetrics;
  baselineMetrics: SplitMetrics | null;
  perf: { medianMs: number; maxMs: number };
}): CriterionResult[] {
  const { split, metrics: m, baselineMetrics: b, perf } = input;
  const recallMin = MIN_UNMET_RECALL[split];
  const unmetRecallPass = m.unmetRecall >= recallMin - 1e-9 && b !== null && m.unmetRecall > b.unmetRecall;
  return [
    {
      id: "false-ready-zero",
      description: "No UNMET/UNKNOWN ground-truth requirement is returned as MET.",
      pass: m.falseReady === 0,
      detail: `falseReady=${m.falseReady}${m.falseReadyKeys.length ? ` (${m.falseReadyKeys.join(", ")})` : ""}`,
    },
    {
      id: "unmet-recall",
      description: `UNMET recall ≥ ${Math.round(recallMin * m.unmetTotal)}/${m.unmetTotal} (${(recallMin * 100).toFixed(1)}%) and strictly greater than the generic LLM baseline on the same split.`,
      pass: unmetRecallPass,
      detail: `engine=${m.unmetHits}/${m.unmetTotal} (${(m.unmetRecall * 100).toFixed(1)}%), baseline=${b ? `${b.unmetHits}/${b.unmetTotal} (${(b.unmetRecall * 100).toFixed(1)}%)` : "missing"}`,
    },
    {
      id: "unknown-correct",
      description: "UNKNOWN correctness ≥ 2/3 on the split.",
      pass: m.unknownCorrect >= 2 / 3 - 1e-9,
      detail: `engine=${m.unknownHits}/${m.unknownTotal} (${(m.unknownCorrect * 100).toFixed(1)}%)`,
    },
    {
      id: "citation-accuracy",
      description: "Every MET verdict cites a Box document whose downloaded content hash matches the stored document SHA-256 and contains the quoted text (normalized substring).",
      pass: m.citationAccuracy === 1 && m.citationFailures.length === 0,
      detail: `verified=${m.citationVerifiedCount}/${m.actualMetTotal}${m.citationFailures.length ? ` (failed: ${m.citationFailures.join(", ")})` : ""}`,
    },
    {
      id: "drill-performance",
      description: "Median drill run ≤ 30 s and slowest drill run ≤ 90 s.",
      pass: perf.medianMs <= 30000 && perf.maxMs <= 90000,
      detail: `median=${perf.medianMs} ms, max=${perf.maxMs} ms`,
    },
  ];
}

export function diffStatuses(prev: Record<string, VerdictStatus>, next: Record<string, VerdictStatus>): StatusDiff {
  const out: StatusDiff = {};
  const keys = new Set([...Object.keys(prev), ...Object.keys(next)]);
  for (const key of keys) {
    const a = prev[key];
    const b = next[key];
    if (a !== undefined && b !== undefined && a !== b) out[key] = { from: a, to: b };
  }
  return out;
}

export function judgeFixFlipStep(
  diff: StatusDiff,
  expected: StatusDiff,
): { exact: boolean; missing: string[]; unexpected: string[]; regressions: string[] } {
  const missing: string[] = [];
  const unexpected: string[] = [];
  const regressions: string[] = [];
  for (const [key, exp] of Object.entries(expected)) {
    const got = diff[key];
    if (!got || got.from !== exp.from || got.to !== exp.to) missing.push(key);
  }
  for (const [key, got] of Object.entries(diff)) {
    const exp = expected[key];
    if (!exp || got.from !== exp.from || got.to !== exp.to) unexpected.push(key);
    if (got.from === "met" && got.to !== "met") regressions.push(key);
  }
  return {
    exact: missing.length === 0 && unexpected.length === 0 && regressions.length === 0,
    missing: missing.sort(),
    unexpected: unexpected.sort(),
    regressions: regressions.sort(),
  };
}

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? Math.round((sorted[mid - 1] + sorted[mid]) / 2) : sorted[mid];
}

// ---------------- runtime helpers ----------------

function parseArgs(argv: string[]) {
  const get = (name: string) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
  return {
    split: get("split") as "tuning" | "heldout" | undefined,
    baseUrl: (get("base-url") ?? "http://127.0.0.1:8080").replace(/\/+$/, ""),
    rerunReason: get("rerun-reason") ?? "",
    fixflip: argv.includes("--fixflip"),
    api: argv.includes("--api"),
  };
}

/** Cookie-jar + CSRF-aware API client for the deployed app (demo owner session, Origin = APP_URL). */
class ApiClient {
  private cookies = new Map<string, string>();
  private csrf = "";
  constructor(
    private readonly baseUrl: string,
    private readonly origin: string,
  ) {}

  private cookieHeader(): string {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  }

  private applyCookies(res: Response): void {
    const list: string[] = typeof (res.headers as any).getSetCookie === "function" ? (res.headers as any).getSetCookie() : [];
    for (const raw of list) {
      const [pair, ...attrs] = raw.split(";");
      const idx = pair.indexOf("=");
      if (idx < 0) continue;
      const name = pair.slice(0, idx).trim();
      const value = pair.slice(idx + 1).trim();
      if (!value || attrs.some((a) => /^\s*max-age=0\s*$/i.test(a))) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  async refreshCsrf(): Promise<void> {
    const res = await fetch(`${this.baseUrl}/api/csrf`, {
      headers: this.cookies.size ? { cookie: this.cookieHeader() } : undefined,
    });
    this.applyCookies(res);
    const body: any = await res.json().catch(() => null);
    if (!res.ok || !body?.csrfToken) throw new Error(`GET /api/csrf failed: ${res.status}`);
    this.csrf = String(body.csrfToken);
  }

  async request<T>(method: string, pathname: string, body?: unknown, _retried = false): Promise<T> {
    const mutating = method !== "GET" && method !== "HEAD";
    if (mutating && !this.csrf) await this.refreshCsrf();
    const headers: Record<string, string> = {};
    if (body !== undefined) headers["content-type"] = "application/json";
    if (mutating) {
      headers.origin = this.origin;
      headers["x-csrf-token"] = this.csrf;
    }
    if (this.cookies.size) headers.cookie = this.cookieHeader();
    const res = await fetch(`${this.baseUrl}${pathname}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    this.applyCookies(res);
    let data: any = null;
    try {
      data = await res.json();
    } catch {
      /* non-JSON */
    }
    if (res.status === 403 && data?.error?.code === "csrf_invalid" && mutating && !_retried) {
      await this.refreshCsrf();
      return this.request<T>(method, pathname, body, true);
    }
    if (!res.ok) {
      const code = data?.error?.code ?? `http_${res.status}`;
      const msg = data?.error?.message ?? "request failed";
      throw new Error(`${method} ${pathname} failed: ${res.status} ${code}: ${msg}`);
    }
    return data as T;
  }

  /** Enter the public demo as its owner so drills/fixes/questions run through the real session + CSRF guards. */
  async loginDemoOwner(): Promise<void> {
    await this.refreshCsrf();
    await this.request("POST", "/api/demo/session", { view: "owner" });
  }
}

interface FixtureContext {
  ground: GroundTruthFile;
  docs: Map<string, string>;
  staticChecklist: { requirements: Record<string, { addressed: boolean; note: string }> };
}

function loadFixtures(): FixtureContext {
  const ground = JSON.parse(fs.readFileSync(path.join(ROOT, "fixtures/ground-truth.json"), "utf8")) as GroundTruthFile;
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "fixtures/household-manifest.json"), "utf8")) as {
    documents: Array<{ name: string; sourcePath: string; category: string; sensitivity: string }>;
  };
  const docs = new Map<string, string>();
  for (const d of manifest.documents) docs.set(d.name, fs.readFileSync(path.join(ROOT, d.sourcePath), "utf8"));
  const staticChecklist = JSON.parse(fs.readFileSync(path.join(ROOT, "fixtures/baseline/static-checklist-map.json"), "utf8"));
  // sanity: splits cover every drill requirement exactly once
  const allKeys = DRILLS.flatMap((d) => d.requirements.map((r) => r.key));
  const splitKeys = [...ground.splits.tuning, ...ground.splits.heldout];
  if (new Set(splitKeys).size !== splitKeys.length || splitKeys.length !== allKeys.length || !allKeys.every((k) => splitKeys.includes(k))) {
    throw new Error("ground-truth splits do not match the drill requirement list");
  }
  return { ground, docs, staticChecklist };
}

function truthForSplit(fx: FixtureContext, split: "tuning" | "heldout"): Record<string, { truth: VerdictStatus }> {
  const out: Record<string, { truth: VerdictStatus }> = {};
  for (const key of fx.ground.splits[split]) out[key] = { truth: fx.ground.requirements[key].truth };
  return out;
}

interface InitialStateCheck {
  ok: boolean;
  issues: string[];
  householdId: number | null;
  generation: string | null;
}

/** The demo must be in its freshly seeded state (open conflict, sitter inactive, Henderson stale, no generated records). */
export function checkInitialDemoState(db: Db): InitialStateCheck {
  const hh = getDemoHousehold(db);
  if (!hh) return { ok: false, issues: ["demo household is not seeded"], householdId: null, generation: null };
  const issues: string[] = [];
  const open = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM conflicts WHERE household_id = ? AND status = 'open'", hh.id)?.n ?? 0;
  if (open !== 1) issues.push(`expected 1 open conflict, found ${open}`);
  const sitter = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM people WHERE household_id = ? AND role = 'sitter' AND active = 1", hh.id)?.n ?? 0;
  if (sitter !== 0) issues.push("sitter is already active");
  const henderson = db.get<{ verified_at: string | null }>(
    "SELECT verified_at FROM facts WHERE household_id = ? AND status = 'active' AND predicate = 'emergency_contact' AND lower(subject) LIKE '%henderson%' LIMIT 1",
    hh.id,
  );
  if (!henderson) issues.push("Henderson contact fact missing");
  else {
    const t = henderson.verified_at ? Date.parse(henderson.verified_at) : NaN;
    if (!Number.isFinite(t) || (Date.now() - t) / 86400000 <= 365) issues.push("Henderson contact is already verified within 12 months");
  }
  const records = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM documents WHERE household_id = ? AND source = 'record'", hh.id)?.n ?? 0;
  if (records !== 0) issues.push(`${records} generated record document(s) already exist (demo has been fixed)`);
  return { ok: issues.length === 0, issues, householdId: hh.id, generation: hh.generation };
}

async function runSplit(client: ApiClient, split: "tuning" | "heldout"): Promise<{ runs: RunLike[]; wallMs: number[] }> {
  const drills = DRILLS.filter((d) => d.split === split);
  const runs: RunLike[] = [];
  const wallMs: number[] = [];
  for (const d of drills) {
    const t0 = performance.now();
    const run = await client.request<RunLike>("POST", `/api/drills/${d.key}/run`);
    wallMs.push(Math.round(performance.now() - t0));
    runs.push(run);
  }
  return { runs, wallMs };
}

async function runAllDrills(client: ApiClient): Promise<{ runs: RunLike[]; wallMs: number[] }> {
  const runs: RunLike[] = [];
  const wallMs: number[] = [];
  for (const d of DRILLS) {
    const t0 = performance.now();
    const run = await client.request<RunLike>("POST", `/api/drills/${d.key}/run`);
    wallMs.push(Math.round(performance.now() - t0));
    runs.push(run);
  }
  return { runs, wallMs };
}

function runDurationMs(run: RunLike): number {
  const a = Date.parse(run.startedAt);
  const b = Date.parse(run.finishedAt);
  return Number.isFinite(a) && Number.isFinite(b) && b >= a ? b - a : 0;
}

function statusMapFromRuns(runs: RunLike[]): Record<string, VerdictStatus> {
  const out: Record<string, VerdictStatus> = {};
  for (const run of runs) for (const v of run.verdicts) out[v.requirementKey] = v.status;
  return out;
}

interface CitationVerifier {
  verifyVerdicts(verdicts: VerdictLike[]): Promise<Record<string, CitationVerdict>>;
  boxFilesDownloaded(): string[];
}

/** Verifies every MET verdict by downloading its Box file through the connector and checking SHA-256 + quote substring. */
function makeCitationVerifier(db: Db, householdId: number, box: BoxService): CitationVerifier {
  interface DocRow {
    id: number;
    name: string;
    box_file_id: string | null;
    sha256: string | null;
    extracted_text: string | null;
  }
  const loadRows = () =>
    new Map(
      db
        .all<DocRow>("SELECT id, name, box_file_id, sha256, extracted_text FROM documents WHERE household_id = ?", householdId)
        .filter((r) => r.box_file_id)
        .map((r) => [r.box_file_id as string, r]),
    );
  // Document rows are reloaded before each verification pass: fix routes create new record documents after startup.
  let byBoxId = loadRows();
  const downloads = new Map<string, { ok: boolean; shaMatch: boolean; text: string | null; error?: string }>();
  const downloadedIds = new Set<string>();

  async function download(boxFileId: string) {
    const cached = downloads.get(boxFileId);
    if (cached) return cached;
    let entry: { ok: boolean; shaMatch: boolean; text: string | null; error?: string };
    try {
      const dl = await box.downloadFile(boxFileId);
      const buf = Buffer.from(dl.bytes);
      const sha = crypto.createHash("sha256").update(buf).digest("hex");
      const row = byBoxId.get(boxFileId);
      entry = { ok: true, shaMatch: Boolean(row?.sha256 && row.sha256 === sha), text: buf.toString("utf8") };
      downloadedIds.add(boxFileId);
    } catch (e: any) {
      entry = { ok: false, shaMatch: false, text: null, error: String(e?.message ?? e).slice(0, 120) };
    }
    downloads.set(boxFileId, entry);
    return entry;
  }

  return {
    async verifyVerdicts(verdicts: VerdictLike[]) {
      byBoxId = loadRows();
      const out: Record<string, CitationVerdict> = {};
      const verifyOne = async (c: { boxFileId?: unknown; quote?: unknown; documentName?: unknown }): Promise<CitationVerdict> => {
        const boxFileId = typeof c.boxFileId === "string" ? c.boxFileId : "";
        const quote = typeof c.quote === "string" ? c.quote : "";
        const documentName = typeof c.documentName === "string" ? c.documentName : "";
        if (!boxFileId || !quote) {
          return { verified: false, reason: !boxFileId ? "missing_box_file_id" : "missing_quote" };
        }
        const row = byBoxId.get(boxFileId);
        if (!row) return { verified: false, reason: "box_file_not_linked_to_household_document" };
        if (documentName && row.name !== documentName) return { verified: false, reason: "document_name_mismatch" };
        const dl = await download(boxFileId);
        if (!dl.ok) return { verified: false, reason: `box_download_failed:${dl.error}` };
        if (!dl.shaMatch) return { verified: false, reason: "box_download_sha_mismatch" };
        if (!quoteIsSubstring(quote, dl.text)) return { verified: false, reason: "quote_not_in_box_document" };
        return { verified: true, reason: "box_download_sha_match_and_quote_substring" };
      };
      for (const v of verdicts) {
        if (v.status !== "met") continue;
        const ev = v.evidence ?? {};
        const primary = await verifyOne(ev);
        if (!primary.verified) {
          out[v.requirementKey] = primary;
          continue;
        }
        // Multi-source requirements must have every attached citation verified against its own Box download.
        const extra = Array.isArray(ev.citations) ? ev.citations : [];
        if (extra.length > 1) {
          let failed: CitationVerdict | null = null;
          for (let i = 0; i < extra.length; i++) {
            const r = await verifyOne(extra[i] ?? {});
            if (!r.verified) {
              failed = { verified: false, reason: `multi_citation[${i}]:${r.reason}` };
              break;
            }
          }
          if (failed) {
            out[v.requirementKey] = failed;
            continue;
          }
          out[v.requirementKey] = { verified: true, reason: `box_download_sha_match_and_quote_substring (${extra.length} sources)` };
        } else {
          out[v.requirementKey] = primary;
        }
      }
      return out;
    },
    boxFilesDownloaded: () => [...downloadedIds],
  };
}

interface BaselineSplit {
  file: string;
  modelRequested: string | null;
  modelsSeen: string[];
  generatedAt: string | null;
  requirements: Record<string, any>;
  metrics: SplitMetrics;
}

function loadBaseline(fx: FixtureContext, split: "tuning" | "heldout"): BaselineSplit | null {
  if (!fs.existsSync(BASELINE_PATH)) return null;
  let data: any;
  try {
    data = JSON.parse(fs.readFileSync(BASELINE_PATH, "utf8"));
  } catch {
    return null;
  }
  const s = data?.splits?.[split];
  if (!s?.requirements) return null;
  const actual: Record<string, { status: ActualStatus }> = {};
  const citations: Record<string, boolean> = {};
  for (const [key, r] of Object.entries<any>(s.requirements)) {
    const v = r?.verdict;
    actual[key] = { status: v === "met" || v === "unmet" || v === "unknown" ? v : "error" };
    if (v === "met") citations[key] = r?.citationVerified === true;
  }
  const metrics = computeSplitMetrics(truthForSplit(fx, split), actual, citations);
  return {
    file: "evidence/baseline-llm.json",
    modelRequested: data.modelRequested ?? null,
    modelsSeen: s.modelsSeen ?? [],
    generatedAt: s.generatedAt ?? null,
    requirements: s.requirements,
    metrics,
  };
}

/**
 * Rebuild the aggregate index from the append-only run files in evidence/runs. Run files are the source of
 * truth so history survives deploys, resets, and stale aggregate copies.
 */
function loadAggregate(): any {
  const agg: any = { version: "deciding-test-v1", updatedAt: null, latest: {}, history: [] };
  if (!fs.existsSync(RUNS_DIR)) return agg;
  const entries: Array<{ file: string; data: any }> = [];
  for (const name of fs
    .readdirSync(RUNS_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort()) {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(RUNS_DIR, name), "utf8"));
      if (data && typeof data === "object" && data.timestamp) entries.push({ file: `evidence/runs/${name}`, data });
    } catch {
      /* ignore unreadable run file */
    }
  }
  entries.sort((a, b) => String(a.data.timestamp).localeCompare(String(b.data.timestamp)) || a.file.localeCompare(b.file));
  for (const { file, data } of entries) {
    const kind = data.kind === "fixflip" ? "fixflip" : data.split;
    if (kind !== "fixflip" && kind !== "tuning" && kind !== "heldout") continue;
    const pass = Boolean(data.pass);
    agg.history.push({ kind, runAt: data.timestamp, commit: data.commit, pass, file, rerunReason: data.rerunReason ?? null });
    if (kind === "fixflip") {
      agg.latest.fixflip = {
        file,
        runAt: data.timestamp,
        commit: data.commit,
        pass,
        steps: (data.steps ?? []).map((s: any) => ({
          id: s.id,
          exact: s.exact,
          diff: s.diff,
          missing: s.missing,
          unexpected: s.unexpected,
          regressions: s.regressions,
          changedCitationsVerified: s.changedCitationsVerified,
        })),
        preFixMatchesTruth: data.preFix?.matchesTruth ?? null,
        newlyMetCitationsVerified: Boolean(data.newlyMetCitationsVerified),
        perf: data.perf ?? null,
      };
    } else {
      agg.latest[kind] = {
        file,
        runAt: data.timestamp,
        commit: data.commit,
        pass,
        criteria: data.criteria ?? [],
        metrics: data.engine?.metrics ?? null,
        baselineMetrics: data.baseline?.metrics ?? null,
        perf: data.engine?.perf ?? null,
      };
    }
  }
  return agg;
}

function computeOverall(agg: any): any {
  const t = agg.latest?.tuning;
  const h = agg.latest?.heldout;
  const f = agg.latest?.fixflip;
  if (!t || !h || !f) return null;
  const falseReadyAnywhere = (t.metrics?.falseReady ?? 0) + (h.metrics?.falseReady ?? 0) === 0;
  const decidingPass = Boolean(t.pass && h.pass && f.pass && falseReadyAnywhere);
  return {
    decidingTestPass: decidingPass,
    checkedAt: new Date().toISOString(),
    tuningPass: Boolean(t.pass),
    heldoutPass: Boolean(h.pass),
    fixflipPass: Boolean(f.pass),
    falseReadyAnywhere,
    separateCriteria: [
      { id: "role-scope-leaks-zero", status: "tracked separately (T12/T15 evidence; scripts/scope-test.ts)" },
      { id: "voice-round-trip", status: "tracked separately (T13/T14 evidence/voice-*.json)" },
      { id: "zero-provider-keys", status: "tracked separately (scripts/zero-keys.sh)" },
    ],
  };
}

function escapeCell(s: unknown): string {
  return String(s ?? "").replace(/\|/g, "\\|").replace(/\n+/g, " ").trim();
}

function shortRationale(v: VerdictLike): string {
  const e = v.evidence ?? {};
  const bits: string[] = [];
  if (e.documentName) bits.push(`doc ${e.documentName}`);
  if (typeof e.pineconeScore === "number") bits.push(`score ${e.pineconeScore.toFixed(2)}`);
  if (e.jev && typeof e.jev.satisfies === "number") bits.push(`jev s=${e.jev.satisfies.toFixed(2)} c=${Number(e.jev.contradiction).toFixed(2)}`);
  return bits.join("; ");
}

function renderMarkdown(agg: any): string {
  const lines: string[] = [];
  lines.push("# Deciding test — evidence summary");
  lines.push("");
  lines.push("Generated from `evidence/deciding-test.json` and `evidence/runs/*.json` by `scripts/deciding-test.ts`. Do not hand-edit.");
  lines.push("");
  const overall = agg.overall;
  lines.push("## Overall");
  lines.push("");
  if (!overall) {
    lines.push("Not all three parts (tuning split, held-out split, fix-flip) have run yet.");
  } else {
    lines.push(`- **Deciding test pass:** ${overall.decidingTestPass ? "YES" : "NO"} (as of ${overall.checkedAt})`);
    lines.push(`- Tuning split pass: ${overall.tuningPass ? "yes" : "no"} · Held-out split pass: ${overall.heldoutPass ? "yes" : "no"} · Fix-flip exactness pass: ${overall.fixflipPass ? "yes" : "no"} · No false-ready anywhere: ${overall.falseReadyAnywhere ? "yes" : "no"}`);
    lines.push(`- Other TESTPLAN criteria tracked separately: ${overall.separateCriteria.map((c: any) => c.id).join(", ")}.`);
  }
  lines.push("");
  for (const split of ["tuning", "heldout"] as const) {
    const latest = agg.latest?.[split];
    if (!latest) continue;
    const run = JSON.parse(fs.readFileSync(path.join(ROOT, latest.file), "utf8"));
    lines.push(`## ${split === "tuning" ? "Tuning" : "Held-out"} split — ${run.pass ? "PASS" : "FAIL"}`);
    lines.push("");
    lines.push(`Run: ${run.timestamp} · commit \`${run.commit}\` · base URL ${run.baseUrl}${run.rerunReason ? ` · rerun reason: ${run.rerunReason}` : ""}`);
    lines.push("");
    lines.push(`Pins: Jev \`${run.pins.jevModel}\` · Pinecone index \`${run.pins.pineconeIndex}\` (namespaces ${Object.values(run.pins.pineconeNamespaces).join("/")}) · OpenRouter baseline model requested \`${run.pins.openrouterModel}\` · thresholds satisfies≥${run.pins.thresholds.jevSatisfiesMet}, contradiction≤${run.pins.thresholds.jevContradictionMax}, unmet≤${run.pins.thresholds.jevSatisfiesUnmetMax}.`);
    lines.push("");
    const m = run.engine.metrics;
    lines.push(`Counts: expected MET ${m.expected.met} / UNMET ${m.expected.unmet} / UNKNOWN ${m.expected.unknown}; actual MET ${m.actual.met} / UNMET ${m.actual.unmet} / UNKNOWN ${m.actual.unknown}; matched ${m.matches}/${m.total} (${(m.accuracy * 100).toFixed(1)}%).`);
    lines.push("");
    lines.push("| Criterion | Result | Detail |");
    lines.push("|---|---|---|");
    for (const c of run.criteria) lines.push(`| ${escapeCell(c.id)} | ${c.pass ? "PASS" : "FAIL"} | ${escapeCell(c.detail)} |`);
    lines.push("");
    lines.push(`Perf: median drill run ${run.engine.perf.medianMs} ms, slowest ${run.engine.perf.maxMs} ms (per-drill: ${run.engine.runs.map((r: any) => `${r.drillKey} ${r.durationMs} ms`).join(", ")}).`);
    lines.push("");
    lines.push("| Key | Expected | Actual | Match | Why / evidence | MET citation (Box download) | Baseline LLM |");
    lines.push("|---|---|---|---|---|---|---|");
    for (const key of run.keys) {
      const req = run.engine.requirements[key];
      const b = run.baseline?.requirements?.[key];
      const cit = req.citation ? (req.citation.verified ? "verified" : `FAILED: ${req.citation.reason}`) : "—";
      lines.push(
        `| ${key} | ${req.expected} | ${req.actual} | ${req.matches ? "yes" : "**NO**"} | ${escapeCell(req.rationale)}${req.evidenceSummary ? ` _(${escapeCell(req.evidenceSummary)})_` : ""} | ${escapeCell(cit)} | ${escapeCell(b?.verdict ?? "—")}${b?.citationVerified ? " (cited)" : ""} |`,
      );
    }
    lines.push("");
    const bm = run.baseline?.metrics;
    if (bm) {
      lines.push(`Generic LLM baseline on this split: MET ${bm.actual.met} / UNMET ${bm.actual.unmet} / UNKNOWN ${bm.actual.unknown}${bm.actual.error ? ` / error ${bm.actual.error}` : ""}; matched ${bm.matches}/${bm.total}; UNMET recall ${bm.unmetHits}/${bm.unmetTotal} (${(bm.unmetRecall * 100).toFixed(1)}%); false-ready ${bm.falseReady}; UNKNOWN correct ${bm.unknownHits}/${bm.unknownTotal}; model(s) seen: ${(run.baseline.modelsSeen ?? []).join(", ") || "—"}.`);
      lines.push("");
    }
  }
  const f = agg.latest?.fixflip;
  if (f) {
    const run = JSON.parse(fs.readFileSync(path.join(ROOT, f.file), "utf8"));
    lines.push(`## Fix-flip on the seeded demo — ${run.pass ? "PASS" : "FAIL"}`);
    lines.push("");
    lines.push(`Run: ${run.timestamp} · commit \`${run.commit}\` · base URL ${run.baseUrl}${run.rerunReason ? ` · rerun reason: ${run.rerunReason}` : ""}`);
    lines.push("");
    lines.push(`Pre-fix verdicts match ground truth: ${run.preFix.matchesTruth ? "yes" : `no (missed ${run.preFix.missedKeys.join(", ")})`}.`);
    lines.push("");
    lines.push("| Step | Fix | Changed verdicts | Expected | Exact | Regressions | Missing | Unexpected |");
    lines.push("|---|---|---|---|---|---|---|---|");
    for (const step of run.steps) {
      const changed = Object.entries<StatusDiffEntry>(step.diff).map(([k, v]) => `${k} ${v.from}→${v.to}`).join(", ") || "(none)";
      lines.push(
        `| ${step.id} | ${escapeCell(step.label)} | ${escapeCell(changed)} | ${escapeCell(step.expectedChanged.join(", ") || "(none)")} | ${step.exact ? "yes" : "**NO**"} | ${escapeCell(step.regressions.join(", ") || "none")} | ${escapeCell(step.missing.join(", ") || "none")} | ${escapeCell(step.unexpected.join(", ") || "none")} |`,
      );
    }
    lines.push("");
    lines.push(`Newly MET citations verified against Box downloads: ${run.newlyMetCitationsVerified ? "yes" : "no"}. Total fix-flip drill runs: ${run.steps.reduce((n: number, s: any) => n + s.runs.length, 0)} (+ pre-fix ${run.preFix.runs.length}).`);
    lines.push("");
  }
  lines.push("## History (append-only run files)");
  lines.push("");
  lines.push("| When | Kind | Commit | Pass | File |");
  lines.push("|---|---|---|---|---|");
  for (const h of agg.history ?? []) {
    lines.push(`| ${h.runAt} | ${h.kind} | ${h.commit} | ${h.pass ? "yes" : "no"} | \`${h.file}\` |`);
  }
  lines.push("");
  return lines.join("\n");
}

function writeAggregate(): void {
  const agg = loadAggregate();
  agg.updatedAt = new Date().toISOString();
  agg.overall = computeOverall(agg);
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  fs.writeFileSync(AGGREGATE_PATH, JSON.stringify(agg, null, 2) + "\n");
  fs.writeFileSync(MARKDOWN_PATH, renderMarkdown(agg) + "\n");
}

// ---------------- split mode ----------------

async function runSplitMode(opts: ReturnType<typeof parseArgs>, split: "tuning" | "heldout"): Promise<void> {
  const fx = loadFixtures();
  const agg = loadAggregate();
  if (agg.latest?.[split] && !opts.rerunReason) {
    throw new Error(
      `evidence for split "${split}" already exists (${agg.latest[split].file}). Refusing to overwrite history silently — pass --rerun-reason="why" if this rerun is intentional.`,
    );
  }
  const config = loadConfig();
  const db = openDb(config.dataDir);
  try {
    const state = checkInitialDemoState(db);
    if (!state.ok) {
      throw new Error(`demo household is not in its freshly seeded state (${state.issues.join("; ")}). Run scripts/reset-demo.ts first.`);
    }
    const householdId = state.householdId as number;
    const client = new ApiClient(opts.baseUrl, config.appUrl);
    const health = await client.request<{ ok: boolean; commit: string; version: string }>("GET", "/api/health");
    await client.loginDemoOwner();
    const baseline = loadBaseline(fx, split);
    if (!baseline) {
      throw new Error(`missing generic-LLM baseline for split "${split}" in evidence/baseline-llm.json — run scripts/baseline-llm.ts --split=${split} first`);
    }
    const box = new BoxService(createGateway(config), config.boxRootFolderId);
    const verifier = makeCitationVerifier(db, householdId, box);

    const { runs, wallMs } = await runSplit(client, split);
    const keys = fx.ground.splits[split];
    const truth = truthForSplit(fx, split);
    const actual: Record<string, { status: ActualStatus }> = {};
    const citation: Record<string, CitationVerdict> = {};
    const requirements: Record<string, any> = {};
    for (const run of runs) {
      const verified = await verifier.verifyVerdicts(run.verdicts);
      for (const v of run.verdicts) {
        actual[v.requirementKey] = { status: v.status };
        if (v.status === "met") citation[v.requirementKey] = verified[v.requirementKey] ?? { verified: false, reason: "not_checked" };
      }
    }
    const citationFlags: Record<string, boolean> = {};
    for (const [k, c] of Object.entries(citation)) citationFlags[k] = c.verified === true;
    const metrics = computeSplitMetrics(truth, actual, citationFlags);
    for (const key of keys) {
      const from = objectiveFromRuns(runs, key);
      const t = fx.ground.requirements[key];
      const c = citation[key];
      const citFlag = c ? c.verified === true : undefined;
      requirements[key] = {
        expected: t.truth,
        actual: from?.status ?? "missing",
        matches: (from?.status ?? "missing") === t.truth,
        rationale: from?.rationale ?? "",
        evidence: from?.evidence ?? null,
        evidenceSummary: from ? shortRationale(from) : "",
        jev: from?.evidence?.jev ?? null,
        ruleHits: from?.evidence?.ruleHits ?? [],
        citation: c ? { verified: c.verified, reason: c.reason, boxFileId: from?.evidence?.boxFileId ?? null, quote: from?.evidence?.quote ?? null, documentName: from?.evidence?.documentName ?? null } : null,
        baseline: baseline.requirements[key]
          ? {
              verdict: baseline.requirements[key].verdict,
              citationDoc: baseline.requirements[key].citationDoc,
              quote: baseline.requirements[key].quote,
              citationVerified: baseline.requirements[key].citationVerified,
              reason: baseline.requirements[key].reason,
              error: baseline.requirements[key].error,
              modelUsed: baseline.requirements[key].modelUsed,
              attempts: baseline.requirements[key].attempts,
            }
          : null,
      };
    }
    const durations = runs.map(runDurationMs);
    const perf = { medianMs: median(durations), maxMs: durations.length ? Math.max(...durations) : 0 };
    const criteria = judgeSplitCriteria({ split, metrics, baselineMetrics: baseline.metrics, perf });
    const pass = criteria.every((c) => c.pass);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const runFileRel = `evidence/runs/deciding-${stamp}-${split}.json`;
    const runRecord = {
      kind: "split",
      split,
      timestamp: new Date().toISOString(),
      commit: health.commit,
      baseUrl: opts.baseUrl,
      rerunReason: opts.rerunReason || null,
      householdId,
      generation: state.generation,
      pins: {
        jevModel: config.jevModel,
        openrouterModel: config.openrouterModel,
        openrouterFallbackModels: config.openrouterFallbackModels,
        pineconeIndex: config.pineconeIndex,
        pineconeNamespaces: config.pineconeNamespaces,
        thresholds: { ...THRESHOLDS },
        sttModel: config.deepgramSttModel,
        ttsModel: config.deepgramTtsModel,
      },
      keys,
      engine: {
        runs: runs.map((r, i) => ({
          drillKey: r.drillKey,
          runId: r.runId,
          startedAt: r.startedAt,
          finishedAt: r.finishedAt,
          durationMs: durations[i],
          wallMs: wallMs[i],
          summary: r.summary,
          verdicts: r.verdicts,
        })),
        requirements,
        metrics,
        perf: { ...perf, perDrillMs: Object.fromEntries(runs.map((r, i) => [r.drillKey, durations[i]])), wallMs },
        boxFilesDownloaded: verifier.boxFilesDownloaded(),
      },
      baseline: {
        file: baseline.file,
        modelRequested: baseline.modelRequested,
        modelsSeen: baseline.modelsSeen,
        generatedAt: baseline.generatedAt,
        requirements: baseline.requirements,
        metrics: baseline.metrics,
      },
      staticChecklist: summarizeStaticChecklist(fx, split),
      criteria,
      pass,
      missedKeys: metrics.missedKeys,
    };
    fs.mkdirSync(RUNS_DIR, { recursive: true });
    fs.writeFileSync(path.join(ROOT, runFileRel), JSON.stringify(runRecord, null, 2) + "\n");
    writeAggregate();
    console.log(JSON.stringify({ event: "deciding-test", kind: split, pass, file: runFileRel, commit: runRecord.commit, metrics, criteria }));
  } finally {
    db.close();
  }
}

function objectiveFromRuns(runs: RunLike[], key: string): VerdictLike | null {
  for (const run of runs) {
    const v = run.verdicts.find((x) => x.requirementKey === key);
    if (v) return v;
  }
  return null;
}

function summarizeStaticChecklist(fx: FixtureContext, split: "tuning" | "heldout") {
  const keys = fx.ground.splits[split];
  const addressed = keys.filter((k) => fx.staticChecklist.requirements[k]?.addressed);
  return {
    addressedCount: addressed.length,
    total: keys.length,
    coverage: keys.length ? addressed.length / keys.length : 0,
    householdSpecificGapsFound: 0,
    note: "A static ready.gov/FEMA checklist covers topics but cannot check this household's documents, dates, conflicts or access; treated as topic coverage only.",
  };
}

// ---------------- fix-flip mode ----------------

async function runFixFlipMode(opts: ReturnType<typeof parseArgs>): Promise<void> {
  const fx = loadFixtures();
  const agg = loadAggregate();
  if (agg.latest?.fixflip && !opts.rerunReason) {
    throw new Error(
      `fix-flip evidence already exists (${agg.latest.fixflip.file}). Refusing to overwrite history silently — pass --rerun-reason="why" if this rerun is intentional.`,
    );
  }
  const config = loadConfig();
  const db = openDb(config.dataDir);
  try {
    const state = checkInitialDemoState(db);
    if (!state.ok) {
      throw new Error(`demo household is not in its freshly seeded state (${state.issues.join("; ")}). Run scripts/reset-demo.ts first.`);
    }
    const householdId = state.householdId as number;
    const client = new ApiClient(opts.baseUrl, config.appUrl);
    const health = await client.request<{ ok: boolean; commit: string }>("GET", "/api/health");
    await client.loginDemoOwner();
    const box = new BoxService(createGateway(config), config.boxRootFolderId);
    const verifier = makeCitationVerifier(db, householdId, box);

    // Resolve the three fix targets from the local DB (IDs only; every mutation goes through the HTTP API).
    const conflict = db.get<{ id: number }>(
      "SELECT id FROM conflicts WHERE household_id = ? AND status = 'open' AND predicate = 'pediatrician_phone' ORDER BY id LIMIT 1",
      householdId,
    );
    if (!conflict) throw new Error("open pediatrician_phone conflict not found");
    const phoneFacts = db.all<{ id: number; value: string }>(
      "SELECT id, value FROM facts WHERE household_id = ? AND status = 'active' AND predicate = 'pediatrician_phone' ORDER BY id",
      householdId,
    );
    const winner = phoneFacts.find((f) => f.value.includes("010-2233"));
    if (!winner) throw new Error("winning pediatrician phone fact (555) 010-2233 not found");
    const henderson = db.get<{ id: number; subject: string; value: string }>(
      "SELECT id, subject, value FROM facts WHERE household_id = ? AND status = 'active' AND predicate = 'emergency_contact' AND lower(subject) LIKE '%henderson%' LIMIT 1",
      householdId,
    );
    if (!henderson) throw new Error("Henderson emergency contact fact not found");

    const keyOrder = fx.ground.splits.tuning.concat(fx.ground.splits.heldout);
    const truthMap: Record<string, VerdictStatus> = {};
    for (const k of keyOrder) truthMap[k] = fx.ground.requirements[k].truth;

    const pre = await runAllDrills(client);
    const preStatuses = statusMapFromRuns(pre.runs);
    const preMissed = keyOrder.filter((k) => preStatuses[k] !== truthMap[k]);

    const steps: any[] = [];
    let prev = preStatuses;
    let newlyMetCitationsVerified = true;
    const fixes = [
      {
        id: "fix1",
        label: "Resolve pediatrician conflict in favor of (555) 010-2233",
        path: `/api/facts/${winner.id}/resolve-conflict`,
        body: { conflictId: conflict.id },
        expected: EXPECTED_FLIPS.fix1,
      },
      {
        id: "fix2",
        label: "Activate/invite sitter role (Jules)",
        path: "/api/demo/people/activate-sitter",
        body: {},
        expected: EXPECTED_FLIPS.fix2,
      },
      {
        id: "fix3",
        label: `Verify ${henderson.subject} contact`,
        path: `/api/facts/${henderson.id}/verify`,
        body: {},
        expected: EXPECTED_FLIPS.fix3,
      },
    ];

    let allDurations: number[] = pre.runs.map(runDurationMs);
    for (const fix of fixes) {
      const apiResult = await client.request<any>("POST", fix.path, fix.body);
      const after = await runAllDrills(client);
      allDurations = allDurations.concat(after.runs.map(runDurationMs));
      const statuses = statusMapFromRuns(after.runs);
      const diff = diffStatuses(prev, statuses);
      const judged = judgeFixFlipStep(diff, fix.expected);
      const changedKeys = Object.keys(diff);
      const changedVerdicts: Record<string, any> = {};
      let stepCitationsVerified = true;
      for (const run of after.runs) {
        for (const v of run.verdicts) {
          if (!changedKeys.includes(v.requirementKey)) continue;
          const cit = await verifier.verifyVerdicts([v]);
          const c = cit[v.requirementKey] ?? null;
          if (v.status === "met" && !(c?.verified === true)) {
            stepCitationsVerified = false;
            newlyMetCitationsVerified = false;
          }
          changedVerdicts[v.requirementKey] = {
            status: v.status,
            rationale: v.rationale,
            evidence: v.evidence,
            citation: c,
          };
        }
      }
      steps.push({
        id: fix.id,
        label: fix.label,
        request: { method: "POST", path: fix.path, body: fix.body },
        apiResponse: apiResult,
        runs: after.runs.map((r) => ({ drillKey: r.drillKey, runId: r.runId, startedAt: r.startedAt, finishedAt: r.finishedAt, durationMs: runDurationMs(r), summary: r.summary })),
        statuses,
        diff,
        expected: fix.expected,
        expectedChanged: Object.entries(fix.expected).map(([k, v]) => `${k} ${v.from}→${v.to}`),
        exact: judged.exact,
        missing: judged.missing,
        unexpected: judged.unexpected,
        regressions: judged.regressions,
        changedVerdicts,
        changedCitationsVerified: stepCitationsVerified,
      });
      prev = statuses;
    }

    const pass = steps.every((s) => s.exact) && newlyMetCitationsVerified;
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const runFileRel = `evidence/runs/deciding-${stamp}-fixflip.json`;
    const runRecord = {
      kind: "fixflip",
      timestamp: new Date().toISOString(),
      commit: health.commit,
      baseUrl: opts.baseUrl,
      rerunReason: opts.rerunReason || null,
      householdId,
      generation: state.generation,
      pins: {
        jevModel: config.jevModel,
        pineconeIndex: config.pineconeIndex,
        pineconeNamespaces: config.pineconeNamespaces,
        thresholds: { ...THRESHOLDS },
      },
      preFix: {
        runs: pre.runs.map((r) => ({
          drillKey: r.drillKey,
          runId: r.runId,
          startedAt: r.startedAt,
          finishedAt: r.finishedAt,
          durationMs: runDurationMs(r),
          summary: r.summary,
          verdicts: r.verdicts,
        })),
        statuses: preStatuses,
        matchesTruth: preMissed.length === 0,
        missedKeys: preMissed,
      },
      steps,
      newlyMetCitationsVerified,
      perf: { medianMs: median(allDurations), maxMs: allDurations.length ? Math.max(...allDurations) : 0, count: allDurations.length },
      pass,
    };
    fs.mkdirSync(RUNS_DIR, { recursive: true });
    fs.writeFileSync(path.join(ROOT, runFileRel), JSON.stringify(runRecord, null, 2) + "\n");
    writeAggregate();
    console.log(
      JSON.stringify({
        event: "deciding-test-fixflip",
        pass,
        file: runFileRel,
        commit: runRecord.commit,
        preFixMatchesTruth: runRecord.preFix.matchesTruth,
        preFixMissed: preMissed,
        steps: steps.map((s) => ({ id: s.id, exact: s.exact, diff: s.diff, missing: s.missing, unexpected: s.unexpected, regressions: s.regressions, changedCitationsVerified: s.changedCitationsVerified })),
        newlyMetCitationsVerified,
      }),
    );
  } finally {
    db.close();
  }
}

const isMain = process.argv[1] ? path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) : false;
if (isMain) {
  const opts = parseArgs(process.argv.slice(2));
  const run = async () => {
    if (opts.fixflip) return runFixFlipMode(opts);
    if (opts.split !== "tuning" && opts.split !== "heldout") {
      throw new Error("usage: deciding-test.ts --api --split=tuning|heldout [--base-url=...] [--rerun-reason=...] | --api --fixflip");
    }
    return runSplitMode(opts, opts.split);
  };
  run().catch((e) => {
    console.error(JSON.stringify({ event: "deciding-test-error", message: String(e?.message ?? e).slice(0, 400) }));
    process.exit(1);
  });
}
