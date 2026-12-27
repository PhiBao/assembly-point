import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Hono } from "hono";
import { createApp, createContext, type AppContext } from "../server/src/app";
import { parseConfig } from "../server/src/config";
import { openDb, setSetting, type Db } from "../server/src/db";
import type { AppEnv } from "../server/src/auth/middleware";
import { detectConflicts, insertDocument, insertFact, listDocuments, listFacts, listOpenConflicts } from "../server/src/services/facts";
import { chunkDocumentText, docChunkId } from "../server/src/services/retrieval";
import type { FixtureManifest } from "../shared/src/types";

const ROOT = path.resolve(import.meta.dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "fixtures/household-manifest.json"), "utf8")) as FixtureManifest;
const APP_URL = "http://localhost:8080";
const GEN = "failure-gen";

const STOP = new Set(["the", "and", "for", "with", "that", "this", "from", "into", "has", "are", "was", "have", "about", "after", "your", "you"]);
function tokens(s: string): string[] {
  return [...new Set(s.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 2 && !STOP.has(t)))];
}

class FakePinecone {
  upserts: Array<{ namespace: string; records: any[] }> = [];
  failSearch = false;
  failUpserts = false;
  forceNoMatch = false;
  constructor(private readonly db: Db) {}
  async upsertDocuments(namespace: string, records: any[]) {
    if (this.failUpserts) throw new Error("pinecone upsert down");
    this.upserts.push({ namespace, records });
    return { upserted: records.length };
  }
  async searchDocuments(namespace: string, query: string, opts: any = {}) {
    if (this.failSearch) throw new Error("pinecone search down");
    if (this.forceNoMatch || namespace !== "docs") return [];
    const qTokens = tokens(query);
    const hh = this.db.get<{ generation: string }>("SELECT generation FROM households WHERE id = 1")!;
    const chunks: any[] = [];
    for (const d of listDocuments(this.db, 1)) {
      for (const [i, text] of chunkDocumentText(d.extracted_text ?? "").entries()) {
        const lower = text.toLowerCase();
        const hits = qTokens.filter((t) => lower.includes(t)).length;
        const score = hits > 0 ? Number((0.35 + (0.55 * hits) / Math.max(qTokens.length, 1)).toFixed(4)) : 0;
        chunks.push({
          id: docChunkId(d.id, i),
          score,
          text,
          metadata: {
            household_id: d.household_id,
            generation: hh.generation,
            sensitivity: d.sensitivity,
            doc_id: String(d.id),
            doc_name: d.name,
            category: d.category,
            kind: d.source === "record" ? "record" : "doc",
          },
        });
      }
    }
    return chunks
      .filter((c) => c.score > 0 && (!opts?.postFilter || opts.postFilter(c)))
      .sort((a, b) => b.score - a.score)
      .slice(0, opts?.topK ?? 5);
  }
}

class FakeBox {
  failUpload = false;
  uploads = 0;
  private n = 1;
  async ensureBaseFolders() {
    return { rootId: "root", vaultId: "vault", recordsId: "records-folder", drillsId: "drills-folder", cardsId: "cards-folder" };
  }
  async ensureFolder(name: string, parentId: string) {
    return { id: `${parentId}/${name}`, name, type: "folder" };
  }
  async uploadFile(parentId: string, name: string, bytes: Uint8Array, mime: string) {
    if (this.failUpload) throw new Error("box unavailable");
    this.uploads += 1;
    return { id: `file_${this.n++}`, name };
  }
  async downloadFile(fileId: string) {
    return { bytes: new Uint8Array(Buffer.from("downloaded")), contentType: "text/plain" };
  }
}

class FakeOpenRouter {
  mode: "ok" | "bad_json" = "ok";
  async chatJson(messages: any[], validate: (v: unknown) => any) {
    if (this.mode === "bad_json") throw new Error("model output failed validation: invalid JSON");
    return { value: validate({ facts: [] }), result: { modelUsed: "fake-or", ms: 2 } };
  }
}

class FakeJev {
  mode: "ok" | "down" = "ok";
  async ask(_state: string, questions: Record<string, any>) {
    if (this.mode === "down") throw new Error("jev unavailable");
    const answers: Record<string, number> = {};
    for (const key of Object.keys(questions)) {
      if (key === "satisfies") answers[key] = 0.93;
      else if (key === "contradiction") answers[key] = 0.03;
      else if (key === "supported") answers[key] = 0.96;
      else if (key === "answers_question") answers[key] = 0.94;
      else if (/^c\d+$/.test(key)) answers[key] = key === "c0" ? 0.95 : 0.08;
      else answers[key] = 0.05;
    }
    // Prefer the candidate sentence that actually answers the stroller question (like the real Jev candidate gate).
    for (const line of String(_state ?? "").split("\n")) {
      const m = /^\[c(\d+)\]/.exec(line);
      if (m && /spare stroller is in the garage loft/i.test(line)) answers[`c${m[1]}`] = 0.97;
      else if (m) answers[`c${m[1]}`] = Math.min(answers[`c${m[1]}`] ?? 0.08, 0.08);
    }
    return { model: "fake-jev", answers, ms: 1 };
  }
}

class FakeAgentMail {
  sent: any[] = [];
  async listInboxes() {
    return [{ id: "inbox_1", address: "house@agentmail.example" }];
  }
  async sendMessage(inboxId: string, to: string, subject: string, text: string) {
    this.sent.push({ inboxId, to, subject, text });
    return { id: "msg_1" };
  }
}

class Jar {
  cookies = new Map<string, string>();
  header() {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  }
  apply(res: Response) {
    const list: string[] = typeof (res.headers as any).getSetCookie === "function" ? (res.headers as any).getSetCookie() : [];
    for (const raw of list) {
      const [pair] = raw.split(";");
      const idx = pair.indexOf("=");
      if (idx < 0) continue;
      const name = pair.slice(0, idx).trim();
      const value = pair.slice(idx + 1).trim();
      if (value === "" || /max-age=0/i.test(raw)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }
}

function seedGolden(): Db {
  const db = openDb(":memory:");
  const now = "2026-12-27T00:00:00.000Z";
  db.run("INSERT INTO households (id, name, is_demo, generation, created_at) VALUES (1, ?, 1, ?, ?)", manifest.householdName, GEN, now);
  for (const p of manifest.people) {
    db.run(
      "INSERT INTO people (household_id, display_name, email, role, active, verified_at, created_at) VALUES (1, ?, ?, ?, ?, ?, ?)",
      p.name,
      p.email,
      p.role,
      p.active ? 1 : 0,
      p.verifiedAt ?? null,
      now,
    );
  }
  const docs = new Map<string, any>();
  for (const d of manifest.documents) {
    const row = insertDocument(db, {
      householdId: 1,
      boxFileId: `box-${d.name}`,
      name: d.name,
      category: d.category,
      sensitivity: d.sensitivity,
      mime: d.mime,
      extractedText: fs.readFileSync(path.join(ROOT, d.sourcePath), "utf8"),
      expiresOn: d.expiresOn ?? null,
      status: "parsed",
      source: "fixture",
      uploadedBy: "seed",
    });
    docs.set(d.name, row);
  }
  for (const f of manifest.facts) {
    const doc = docs.get(f.document)!;
    insertFact(db, {
      householdId: 1,
      subject: f.subject,
      predicate: f.predicate,
      value: f.value,
      category: doc.category,
      sensitivity: f.sensitivity,
      sourceKind: "document",
      sourceDocumentId: doc.id,
      boxFileId: doc.box_file_id,
      quote: f.quote,
      verifiedAt: f.verifiedAt,
      expiresOn: f.expiresOn ?? null,
    });
  }
  detectConflicts(db, 1);
  setSetting(db, "box.records_id", "records-folder");
  setSetting(db, "box.drills_id", "drills-folder");
  return db;
}

function setup(env: Record<string, string> = {}) {
  const config = parseConfig({
    APP_URL,
    SESSION_SECRET: "test-session-secret-0123456789abcdef",
    WORKOS_COOKIE_PASSWORD: "test-cookie-password-0123456789abcdef",
    WORKOS_CLIENT_ID: "client_test",
    WORKOS_ORGANIZATION_ID: "org_demo",
    WORKOS_CONNECTION_ID: "conn_workos",
    WORKOS_REDIRECT_URI: `${APP_URL}/auth/callback`,
    DEMO_MODE: "1",
    DATA_DIR: "./data-test-unused",
    ...env,
  });
  const db = seedGolden();
  const ctx: AppContext = createContext(config, { db });
  const box = new FakeBox();
  const pinecone = new FakePinecone(db);
  const openrouter = new FakeOpenRouter();
  const jev = new FakeJev();
  const agentmail = new FakeAgentMail();
  ctx.box = box as any;
  ctx.pinecone = pinecone as any;
  ctx.openrouter = openrouter as any;
  ctx.jev = jev as any;
  ctx.agentmail = agentmail as any;
  const app: Hono<AppEnv> = createApp(ctx);
  return { app, ctx, db, box, pinecone, openrouter, jev, agentmail };
}

async function csrf(app: Hono<AppEnv>, jar: Jar): Promise<string> {
  const res = await app.request("/api/csrf", { headers: jar.cookies.size ? { cookie: jar.header() } : {} });
  jar.apply(res);
  return ((await res.json()) as any).csrfToken;
}

async function call(
  app: Hono<AppEnv>,
  jar: Jar,
  method: string,
  route: string,
  opts: { json?: unknown; form?: FormData; headers?: Record<string, string> } = {},
) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (method !== "GET") {
    headers.origin = APP_URL;
    headers["x-csrf-token"] = await csrf(app, jar);
  }
  if (opts.json !== undefined) headers["content-type"] = "application/json";
  if (jar.cookies.size) headers.cookie = jar.header();
  const res = await app.request(route, {
    method,
    headers,
    body: opts.form ?? (opts.json !== undefined ? JSON.stringify(opts.json) : undefined),
  });
  jar.apply(res);
  return res;
}

async function demoJar(app: Hono<AppEnv>, view: "owner" | "sitter") {
  const jar = new Jar();
  const res = await call(app, jar, "POST", "/api/demo/session", { json: { view } });
  expect(res.status).toBe(200);
  return jar;
}

async function runDrillRoute(app: Hono<AppEnv>, jar: Jar, key: string, headers: Record<string, string> = {}) {
  const res = await call(app, jar, "POST", `/api/drills/${key}/run`, { json: {}, headers });
  expect(res.status, await res.clone().text()).toBe(200);
  return (await res.json()) as any;
}

describe("T22 Box failure — an error is shown and nothing is claimed or half-saved", () => {
  it("rejects fact add, question answer, document upload and drill report with 502 and leaves state unchanged", async () => {
    const { app, db, box } = setup();
    const owner = await demoJar(app, "owner");
    // Seed an open question to answer.
    db.run("INSERT INTO questions (household_id, asked_by_role, text, status, created_at) VALUES (1, 'sitter', 'Where is the spare key?', 'open', ?)", "2026-12-26T22:00:00.000Z");
    const qid = db.get<{ id: number }>("SELECT id FROM questions WHERE household_id = 1 ORDER BY id DESC LIMIT 1")!.id;
    const factsBefore = listFacts(db, 1, { activeOnly: true }).length;
    const docsBefore = listDocuments(db, 1).length;
    box.failUpload = true;

    const addFact = await call(app, owner, "POST", "/api/facts", {
      json: { subject: "House", predicate: "spare_key", value: "under the blue pot", sensitivity: "household" },
    });
    expect(addFact.status).toBe(502);
    expect(((await addFact.json()) as any).error.code).toBe("box_unavailable");
    expect(listFacts(db, 1, { activeOnly: true })).toHaveLength(factsBefore);
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM audit_events WHERE action = 'fact.add'")!.n).toBe(0);

    const answer = await call(app, owner, "POST", `/api/questions/${qid}/answer`, { json: { text: "It is under the blue pot." } });
    expect(answer.status).toBe(502);
    expect(((await answer.json()) as any).error.code).toBe("box_unavailable");
    expect(db.get<any>("SELECT * FROM questions WHERE id = ?", qid)).toMatchObject({ status: "open", answer_text: null, answer_fact_id: null });
    expect(listFacts(db, 1, { activeOnly: true })).toHaveLength(factsBefore);

    const form = new FormData();
    form.set("file", new File(["Go bag: hall closet."], "go-bag.md", { type: "text/markdown" }));
    form.set("category", "home");
    form.set("sensitivity", "household");
    const upload = await call(app, owner, "POST", "/api/documents", { form });
    expect(upload.status).toBe(502);
    expect(((await upload.json()) as any).error.code).toBe("box_unavailable");
    expect(listDocuments(db, 1)).toHaveLength(docsBefore);

    // Generate an existing drill run first (Box working), then fail Box for the report.
    box.failUpload = false;
    await runDrillRoute(app, owner, "power-cut");
    box.failUpload = true;
    const report = await call(app, owner, "POST", "/api/artifacts/drill-report", { json: { drill_key: "power-cut" } });
    expect(report.status).toBe(502);
    expect(((await report.json()) as any).error.code).toBe("box_unavailable");
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM artifacts WHERE household_id = 1")!.n).toBe(0);
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM audit_events WHERE action = 'artifact.drill_report'")!.n).toBe(0);
  });
});

describe("T22 connector failures degrade — never MET, never a crash", () => {
  it("Jev down: drill run returns 200 with zero MET and UNKNOWN rationales", async () => {
    const { app, jev } = setup();
    const owner = await demoJar(app, "owner");
    jev.mode = "down";
    const run = await runDrillRoute(app, owner, "hospital-overnight");
    expect(run.summary.met).toBe(0);
    expect(run.verdicts.every((v: any) => v.status !== "met")).toBe(true);
    const blocked = run.verdicts.filter((v: any) => v.evidence.ruleHits?.includes("decision:unavailable"));
    expect(blocked.length).toBeGreaterThan(0);
    expect(blocked[0].status).toBe("unknown");
    expect(blocked[0].rationale).toMatch(/decision check failed/i);
  });

  it("Pinecone down: drill run returns 200 with zero MET and UNKNOWN search-unavailable rationales", async () => {
    const { app, pinecone } = setup();
    const owner = await demoJar(app, "owner");
    pinecone.failSearch = true;
    const run = await runDrillRoute(app, owner, "power-cut");
    expect(run.summary.met).toBe(0);
    const blocked = run.verdicts.filter((v: any) => v.evidence.ruleHits?.includes("retrieval:unavailable"));
    expect(blocked.length).toBeGreaterThan(0);
    for (const v of blocked) {
      expect(v.status).toBe("unknown");
      expect(v.rationale).toMatch(/search is unavailable/i);
    }
  });

  it("OpenRouter bad JSON: upload is stored for safekeeping with extraction failed and no facts; no false MET", async () => {
    const { app, db, openrouter } = setup();
    const owner = await demoJar(app, "owner");
    openrouter.mode = "bad_json";
    const factsBefore = listFacts(db, 1, { activeOnly: true }).length;
    const form = new FormData();
    form.set("file", new File(["Go bag: hall closet with water and flashlights."], "go-bag.md", { type: "text/markdown" }));
    form.set("category", "home");
    form.set("sensitivity", "household");
    const upload = await call(app, owner, "POST", "/api/documents", { form });
    expect(upload.status).toBe(201);
    const body = (await upload.json()) as any;
    expect(body.extraction).toMatchObject({ status: "failed", accepted: 0, rejected: 0 });
    expect(body.extraction.warning).toMatch(/facts could not be extracted/i);
    expect(body.document.status).toBe("needs_facts");
    expect(listFacts(db, 1, { activeOnly: true })).toHaveLength(factsBefore);
    const run = await runDrillRoute(app, owner, "power-cut");
    expect(run.verdicts.find((v: any) => v.requirementKey === "D2.1").status).not.toBe("met");
  });
});

describe("T22 abuse controls and demo restrictions", () => {
  it("rate-limits Ask with 429, Retry-After and a clear message", async () => {
    const { app, pinecone } = setup({ RATE_ASK_PER_HOUR_PER_IP: "1", RATE_ASK_GLOBAL_PER_DAY: "50" });
    const owner = await demoJar(app, "owner");
    pinecone.forceNoMatch = true;
    const headers = { "x-forwarded-for": "203.0.113.80" };
    const first = await call(app, owner, "POST", "/api/ask", { json: { text: "Where is the spare key?" }, headers });
    expect(first.status).toBe(200);
    const second = await call(app, owner, "POST", "/api/ask", { json: { text: "Where is the spare key?" }, headers });
    expect(second.status).toBe(429);
    expect(((await second.json()) as any).error).toMatchObject({ code: "rate_limited", message: expect.stringMatching(/Too many questions/i) });
    expect(Number(second.headers.get("retry-after"))).toBeGreaterThan(0);
    const otherIp = await call(app, owner, "POST", "/api/ask", { json: { text: "Where is the spare key?" }, headers: { "x-forwarded-for": "203.0.113.81" } });
    expect(otherIp.status).toBe(200);
  });

  it("blocks demo invites, role changes, sitter vault/drills, and demo watch email", async () => {
    const { app, agentmail } = setup({ WATCH_EMAIL: "1", OWNER_EMAIL: "owner@example.test" });
    const owner = await demoJar(app, "owner");
    const sitter = await demoJar(app, "sitter");
    for (const [method, route, json] of [
      ["POST", "/api/people/invite", { email: "friend@example.test", role: "family" }],
      ["PATCH", "/api/people/1/role", { role: "sitter" }],
    ] as const) {
      const res = await call(app, owner, method, route, { json });
      expect(res.status).toBe(403);
      expect(((await res.json()) as any).error.code).toBe("demo_restricted");
    }
    expect((await call(app, sitter, "GET", "/api/documents")).status).toBe(403);
    expect((await call(app, sitter, "GET", "/api/drills")).status).toBe(403);
    expect((await call(app, sitter, "POST", "/api/drills/power-cut/run", { json: {} })).status).toBe(403);
    const watch = await call(app, owner, "POST", "/api/watch/run", { json: {} });
    expect(watch.status).toBe(200);
    const wb = (await watch.json()) as any;
    expect(wb.run).toMatchObject({ emailed: false, digest: "demo" });
    expect(agentmail.sent).toHaveLength(0);
  });
});

describe("T22 unknown question loop — never guess; learn from the owner", () => {
  it("refuses unknown, logs an open question, accepts owner answer with Box record, and answers the re-ask with a verified citation", async () => {
    const { app, db, pinecone } = setup();
    const sitter = await demoJar(app, "sitter");
    const owner = await demoJar(app, "owner");
    pinecone.forceNoMatch = true;
    const unknownQ = "Where do we keep the spare stroller?";
    const first = await call(app, sitter, "POST", "/api/ask", { json: { text: unknownQ } });
    expect(first.status).toBe(200);
    const refused = (await first.json()) as any;
    expect(refused.status).toBe("refused");
    expect(refused.kind).toBe("unknown");
    expect(refused.answer).toMatch(/won't guess/i);
    expect(refused.citation).toBeNull();
    expect(typeof refused.questionId).toBe("number");
    const qid = refused.questionId as number;
    expect(db.get<any>("SELECT * FROM questions WHERE id = ?", qid)).toMatchObject({ status: "open", text: unknownQ, answer_fact_id: null });

    // Duplicate unknown question dedupes into the same open question (no question spam).
    const dup = (await (await call(app, sitter, "POST", "/api/ask", { json: { text: unknownQ } })).json()) as any;
    expect(dup.questionId).toBe(qid);
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM questions WHERE household_id = 1 AND status = 'open'")!.n).toBe(1);

    const inbox = (await (await call(app, owner, "GET", "/api/questions")).json()) as any;
    expect(inbox.questions.some((q: any) => q.id === qid && q.status === "open")).toBe(true);

    const answerText = "The spare stroller is in the garage loft behind the camping chairs.";
    // Search indexing is available again when the owner answers (record must become searchable).
    pinecone.forceNoMatch = false;
    const answer = await call(app, owner, "POST", `/api/questions/${qid}/answer`, { json: { text: answerText, visibility: "household" } });
    expect(answer.status, await answer.clone().text()).toBe(200);
    const answered = (await answer.json()) as any;
    expect(answered.fact).toMatchObject({ predicate: `answer_q${qid}`, value: answerText });
    expect(answered.fact.documentName).toMatch(new RegExp(`^record-answer-q${qid}-`));
    expect(db.get<any>("SELECT source_kind FROM facts WHERE id = ?", answered.fact.id)).toEqual({ source_kind: "owner" });
    expect(db.get<any>("SELECT * FROM questions WHERE id = ?", qid)).toMatchObject({ status: "answered", answer_fact_id: answered.fact.id });

    const reask = await call(app, sitter, "POST", "/api/ask", { json: { text: unknownQ } });
    expect(reask.status, await reask.clone().text()).toBe(200);
    const learned = (await reask.json()) as any;
    expect(learned.status).toBe("answered");
    expect(learned.citation.documentName).toBe(answered.fact.documentName);
    expect(learned.citation.quoteVerified).toBe(true);
    expect(learned.citation.quote).toContain(answerText);
  });
});
