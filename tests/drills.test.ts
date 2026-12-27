import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Hono } from "hono";
import { createApp, createContext, type AppContext } from "../server/src/app";
import { parseConfig } from "../server/src/config";
import { openDb, setSetting, type Db } from "../server/src/db";
import type { AppEnv } from "../server/src/auth/middleware";
import type { BoxService } from "../server/src/services/box";
import type { PineconeService } from "../server/src/services/pinecone";
import type { OpenRouterService } from "../server/src/services/openrouter";
import type { WorkOsAuth, WorkOsIdentity } from "../server/src/auth/workos";
import {
  detectConflicts,
  insertDocument,
  insertFact,
  listDocuments,
  listFacts,
  listOpenConflicts,
  listPeople,
} from "../server/src/services/facts";
import { chunkDocumentText, docChunkId } from "../server/src/services/retrieval";
import type { FixtureManifest, GroundTruthFile, VerdictStatus } from "../shared/src/types";

const ROOT = path.resolve(import.meta.dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "fixtures/household-manifest.json"), "utf8")) as FixtureManifest;
const ground = JSON.parse(fs.readFileSync(path.join(ROOT, "fixtures/ground-truth.json"), "utf8")) as GroundTruthFile;
const APP_URL = "http://localhost:8080";
const GEN = "gen1";

const STOP = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "has", "are", "was", "have", "about", "after", "your", "you",
  "who", "what", "when", "where", "will", "not", "but", "can", "all", "any", "its", "his", "her", "their", "our", "out",
  "one", "two", "does", "did", "how", "why", "they", "them", "then", "than", "also", "should", "would", "could",
]);
function tokens(s: string): string[] {
  return [...new Set(s.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 2 && !STOP.has(t)))];
}

class TestPinecone {
  upserts: Array<{ namespace: string; records: any[] }> = [];
  failUpserts = false;
  constructor(private readonly db: Db) {}
  async upsertDocuments(namespace: string, records: any[]) {
    if (this.failUpserts) throw new Error("pinecone down");
    this.upserts.push({ namespace, records });
    return { upserted: records.length };
  }
  async searchDocuments(namespace: string, query: string, opts: any = {}) {
    if (namespace !== "docs") return [];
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
  recordsIn(namespace: string) {
    return this.upserts.filter((u) => u.namespace === namespace).flatMap((u) => u.records);
  }
}

class FakeBox {
  folders = new Map<string, string>();
  files = new Map<string, { name: string; bytes: Buffer; parent: string; mime: string }>();
  uploads: Array<{ parent: string; name: string; mime: string }> = [];
  failUpload = false;
  private nextFile = 1;
  async ensureBaseFolders() {
    return { rootId: "root", vaultId: "vault", recordsId: "records-folder", drillsId: "drills-folder", cardsId: "cards-folder" };
  }
  async ensureFolder(name: string, parentId: string) {
    const key = `${parentId}/${name}`;
    if (!this.folders.has(key)) this.folders.set(key, `folder_${this.folders.size + 1}`);
    return { id: this.folders.get(key)!, name, type: "folder" };
  }
  async uploadFile(parentId: string, name: string, bytes: Uint8Array, mime: string) {
    if (this.failUpload) throw new Error("box upload failed");
    const id = `file_${this.nextFile++}`;
    this.files.set(id, { name, bytes: Buffer.from(bytes), parent: parentId, mime });
    this.uploads.push({ parent: parentId, name, mime });
    return { id, name };
  }
  async downloadFile(fileId: string) {
    const f = this.files.get(fileId);
    if (!f) throw new Error("file not found");
    return { bytes: new Uint8Array(f.bytes), contentType: f.mime };
  }
}

class FakeOpenRouter {
  calls = 0;
  lastUserPrompt = "";
  responder: (docText: string) => { facts: Array<{ subject: string; predicate: string; value: string; quote: string }> } = () => ({ facts: [] });
  async chatJson(messages: any[], validate: (v: unknown) => any) {
    this.calls += 1;
    const user = String(messages?.[1]?.content ?? "");
    this.lastUserPrompt = user;
    const docText = user.replace(/^<<<DOCUMENT>>>\n?/, "").replace(/\n?<<<END DOCUMENT>>>$/, "");
    return { value: validate(this.responder(docText)), result: { modelUsed: "fake-model", ms: 4 } };
  }
}

class FakeWorkOs {
  enabled = true;
  configuredOrganizationId = "org_demo";
  orgNames: Record<string, string> = { org_other: "Other House" };
  sessionIdentity: WorkOsIdentity | null = null;
  async getOrganizationName(orgId: string) {
    return this.orgNames[orgId] ?? null;
  }
  async authenticateSession(sealed: string) {
    return sealed === "sealed-test" ? this.sessionIdentity : null;
  }
  async getAuthorizationUrl() {
    return { url: "https://api.workos.com/x", state: "st", codeVerifier: "ver" };
  }
  async exchangeCode() {
    throw new Error("not used");
  }
  async sendInvitation() {
    throw new Error("not used");
  }
  async updateMembershipRole() {
    throw new Error("not used");
  }
  async revokeSession() {}
}

class Jar {
  cookies = new Map<string, string>();
  header() {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  }
  set(name: string, value: string) {
    this.cookies.set(name, value);
  }
  apply(res: Response) {
    const list: string[] = typeof (res.headers as any).getSetCookie === "function" ? (res.headers as any).getSetCookie() : [];
    for (const raw of list) {
      const [pair, ...attrs] = raw.split(";");
      const idx = pair.indexOf("=");
      if (idx < 0) continue;
      const name = pair.slice(0, idx).trim();
      const value = pair.slice(idx + 1).trim();
      const deleted = value === "" || attrs.some((a) => /^\s*max-age=0\s*$/i.test(a));
      if (deleted) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }
}

function seedGoldenDb(): Db {
  const db = openDb(":memory:");
  const now = "2026-12-27T00:00:00.000Z";
  db.run("INSERT INTO households (id, name, is_demo, generation, created_at) VALUES (1, ?, 1, ?, ?)", manifest.householdName, GEN, now);
  db.run("INSERT INTO households (id, name, is_demo, generation, created_at) VALUES (2, ?, 0, ?, ?)", "Other House", "gen2", now);
  for (const p of manifest.people) {
    db.run(
      "INSERT INTO people (household_id, display_name, email, role, active, verified_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      1,
      p.name,
      p.email,
      p.role,
      p.active ? 1 : 0,
      p.verifiedAt ?? null,
      now,
    );
  }
  db.run("INSERT INTO people (household_id, display_name, email, role, active, verified_at, created_at) VALUES (2, 'Dana Owner', 'dana@other.example', 'owner', 1, ?, ?)", now, now);
  const docsByName = new Map<string, any>();
  for (const d of manifest.documents) {
    const text = fs.readFileSync(path.join(ROOT, d.sourcePath), "utf8");
    const row = insertDocument(db, {
      householdId: 1,
      boxFileId: `box-${d.name}`,
      name: d.name,
      category: d.category,
      sensitivity: d.sensitivity,
      mime: d.mime,
      extractedText: text,
      expiresOn: d.expiresOn ?? null,
      status: "parsed",
      source: "fixture",
      uploadedBy: "seed",
    });
    docsByName.set(d.name, row);
  }
  for (const f of manifest.facts) {
    const doc = docsByName.get(f.document);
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
  setSetting(db, "box.vault_id", "vault");
  return db;
}

function setup() {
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
  });
  const db = seedGoldenDb();
  const fake = new FakeWorkOs();
  const ctx: AppContext = createContext(config, { db, workos: fake as unknown as WorkOsAuth });
  const box = new FakeBox();
  const pinecone = new TestPinecone(db);
  const openrouter = new FakeOpenRouter();
  ctx.box = box as unknown as BoxService;
  ctx.pinecone = pinecone as unknown as PineconeService;
  ctx.openrouter = openrouter as unknown as OpenRouterService;
  ctx.jev = { ask: async () => ({ model: "mock-jev", answers: { satisfies: 0.93, contradiction: 0.03 }, ms: 1 }) } as any;
  const app: Hono<AppEnv> = createApp(ctx);
  return { app, ctx, db, box, pinecone, openrouter, fake };
}

async function csrf(app: Hono<AppEnv>, jar: Jar): Promise<string> {
  const res = await app.request("/api/csrf", { headers: jar.cookies.size ? { cookie: jar.header() } : {} });
  jar.apply(res);
  return ((await res.json()) as any).csrfToken;
}

async function call(app: Hono<AppEnv>, jar: Jar, method: string, path: string, opts: { json?: unknown; form?: FormData } = {}) {
  const headers: Record<string, string> = {};
  if (method !== "GET") {
    headers.origin = APP_URL;
    headers["x-csrf-token"] = await csrf(app, jar);
  }
  if (opts.json !== undefined) headers["content-type"] = "application/json";
  if (jar.cookies.size) headers.cookie = jar.header();
  const res = await app.request(path, {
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

async function familyJar(app: Hono<AppEnv>, fake: FakeWorkOs) {
  fake.sessionIdentity = {
    sessionId: "session_dev",
    user: { id: "user_dev", email: "dev@alvarez.example", name: "Dev Alvarez" },
    organizationId: "org_demo",
    roleSlug: "family",
  };
  const jar = new Jar();
  jar.set("ap_workos", "sealed-test");
  expect((await call(app, jar, "GET", "/api/me")).status).toBe(200);
  return jar;
}

async function otherOwnerJar(app: Hono<AppEnv>, fake: FakeWorkOs) {
  fake.sessionIdentity = {
    sessionId: "session_dana",
    user: { id: "user_dana", email: "dana@other.example", name: "Dana Owner" },
    organizationId: "org_other",
    roleSlug: "owner",
  };
  const jar = new Jar();
  jar.set("ap_workos", "sealed-test");
  expect((await call(app, jar, "GET", "/api/me")).status).toBe(200);
  return jar;
}

async function runDrillRoute(app: Hono<AppEnv>, jar: Jar, key: string) {
  const res = await call(app, jar, "POST", `/api/drills/${key}/run`, { json: {} });
  expect(res.status, await res.clone().text()).toBe(200);
  return (await res.json()) as any;
}

const DRILLS_LIST = ["hospital-overnight", "power-cut", "sitter-locked-out", "phone-stolen", "pipe-burst", "storm-evacuation"];
const EXPECTED_SUMMARY: Record<string, { met: number; unmet: number; unknown: number; total: number }> = {
  "hospital-overnight": { met: 2, unmet: 2, unknown: 1, total: 5 },
  "power-cut": { met: 2, unmet: 2, unknown: 1, total: 5 },
  "sitter-locked-out": { met: 1, unmet: 2, unknown: 1, total: 4 },
  "phone-stolen": { met: 1, unmet: 3, unknown: 1, total: 5 },
  "pipe-burst": { met: 2, unmet: 2, unknown: 1, total: 5 },
  "storm-evacuation": { met: 1, unmet: 3, unknown: 1, total: 5 },
};

describe("T15 drill routes, diffs and role guards", () => {
  it("runs all six drills with the golden household, evidence shape and unchanged re-run diff", async () => {
    const { app } = setup();
    const owner = await demoJar(app, "owner");
    for (const key of DRILLS_LIST) {
      const run = await runDrillRoute(app, owner, key);
      expect(run.drillKey).toBe(key);
      expect(run.summary).toEqual(EXPECTED_SUMMARY[key]);
      expect(run.verdicts).toHaveLength(EXPECTED_SUMMARY[key].total);
      expect(run.previousRunId).toBeNull();
      expect(run.changes).toEqual([]);
      for (const v of run.verdicts) {
        expect(ground.requirements[v.requirementKey].truth).toBe(v.status);
        expect(v.source).toBeTruthy();
        expect(v.rationale).toBeTruthy();
        if (v.status === "met") {
          expect(v.evidence.documentName, v.requirementKey).toBeTruthy();
          expect(v.evidence.quote, v.requirementKey).toBeTruthy();
          expect(v.evidence.quoteVerified, v.requirementKey).toBe(true);
          expect(typeof v.evidence.pineconeScore, v.requirementKey).toBe("number");
          expect(v.evidence.jev.satisfies).toBeGreaterThanOrEqual(0.85);
          expect(v.evidence.jev.contradiction).toBeLessThanOrEqual(0.1);
          expect(Array.isArray(v.evidence.ruleHits)).toBe(true);
        }
      }
    }
    // Re-run with no changes: previousRunId set, changes empty.
    const first = await runDrillRoute(app, owner, "hospital-overnight");
    const second = await runDrillRoute(app, owner, "hospital-overnight");
    expect(second.previousRunId).toBe(first.runId);
    expect(second.changes).toEqual([]);
    expect(second.summary).toEqual(first.summary);

    const latest = (await (await call(app, owner, "GET", "/api/drills/hospital-overnight/latest")).json()) as any;
    expect(latest.runId).toBe(second.runId);
    expect(latest.previousRunId).toBe(first.runId);
    expect(latest.changes).toEqual([]);
    const catalog = (await (await call(app, owner, "GET", "/api/drills")).json()) as any;
    expect(catalog.drills).toHaveLength(6);
    expect(catalog.drills.find((d: any) => d.key === "hospital-overnight").latest.runId).toBe(second.runId);
  });

  it("enforces role guards and redacts owner-only evidence for family viewers", async () => {
    const { app, fake } = setup();
    const unauth = new Jar();
    expect((await call(app, unauth, "GET", "/api/drills")).status).toBe(401);
    expect((await call(app, unauth, "POST", "/api/drills/hospital-overnight/run", { json: {} })).status).toBe(401);
    expect((await call(app, unauth, "POST", "/api/artifacts/drill-report", { json: { drill_key: "hospital-overnight" } })).status).toBe(401);

    const sitter = await demoJar(app, "sitter");
    expect((await call(app, sitter, "GET", "/api/drills")).status).toBe(403);
    expect((await call(app, sitter, "POST", "/api/drills/hospital-overnight/run", { json: {} })).status).toBe(403);
    expect((await call(app, sitter, "GET", "/api/drills/hospital-overnight/latest")).status).toBe(403);

    const family = await familyJar(app, fake);
    expect((await call(app, family, "GET", "/api/drills")).status).toBe(200);
    const famRun = await runDrillRoute(app, family, "phone-stolen");
    expect(famRun.verdicts).toHaveLength(5);
    // Nothing owner-only may leak into a family viewer's response.
    const famJson = JSON.stringify(famRun);
    expect(famJson).not.toContain("X00000000");
    expect(famJson).not.toContain("2027-04-15");
    // Unknown drill → 404; drills latest before any run → 404 (fresh instance).
    expect((await call(app, family, "POST", "/api/drills/not-a-drill/run", { json: {} })).status).toBe(404);
    const fresh = setup();
    const f2 = await demoJar(fresh.app, "owner");
    expect((await call(fresh.app, f2, "GET", "/api/drills/pipe-burst/latest")).status).toBe(404);
  });
});

describe("T15 fix flows flip only the expected checks (route level, with diffs)", () => {
  it("walks conflict → sitter → verify → text answers → upload, checking exact diffs at each step", async () => {
    const { app, db, openrouter } = setup();
    const owner = await demoJar(app, "owner");
    const baseline: Record<string, any> = {};
    for (const key of DRILLS_LIST) baseline[key] = await runDrillRoute(app, owner, key);

    // Fix 1 — resolve pediatrician conflict.
    const conflict = listOpenConflicts(db, 1).find((c) => c.predicate === "pediatrician_phone")!;
    const winner = listFacts(db, 1, { activeOnly: true }).find((f) => f.predicate === "pediatrician_phone" && f.value.includes("2233"))!;
    const resolve = await call(app, owner, "POST", `/api/facts/${winner.id}/resolve-conflict`, { json: { conflictId: conflict.id } });
    expect(resolve.status).toBe(200);
    const d1AfterResolve = await runDrillRoute(app, owner, "hospital-overnight");
    expect(d1AfterResolve.previousRunId).toBe(baseline["hospital-overnight"].runId);
    expect(d1AfterResolve.changes).toEqual([{ requirementKey: "D1.4", title: expect.any(String), from: "unknown", to: "met" }]);
    expect(d1AfterResolve.summary).toEqual({ met: 3, unmet: 2, unknown: 0, total: 5 });

    // Fix 2 — activate sitter. Each drill that depends on access flips exactly its access requirement(s).
    const activate = await call(app, owner, "POST", "/api/demo/people/activate-sitter", { json: {} });
    expect(activate.status).toBe(200);
    const d1AfterSitter = await runDrillRoute(app, owner, "hospital-overnight");
    expect(d1AfterSitter.changes).toEqual([{ requirementKey: "D1.2", title: expect.any(String), from: "unmet", to: "met" }]);
    expect(d1AfterSitter.summary).toEqual({ met: 4, unmet: 1, unknown: 0, total: 5 });
    const d3AfterSitter = await runDrillRoute(app, owner, "sitter-locked-out");
    expect(d3AfterSitter.changes).toEqual([{ requirementKey: "D3.2", title: expect.any(String), from: "unmet", to: "met" }]);
    const d6AfterSitter = await runDrillRoute(app, owner, "storm-evacuation");
    expect(d6AfterSitter.changes).toEqual([{ requirementKey: "D6.5", title: expect.any(String), from: "unmet", to: "met" }]);
    const d5AfterSitter = await runDrillRoute(app, owner, "pipe-burst");
    expect(d5AfterSitter.changes).toEqual([]); // D5.3 still needs the verified contact

    // Fix 3 — verify Henderson contact.
    const henderson = listFacts(db, 1, { activeOnly: true }).find((f) => f.predicate === "emergency_contact" && f.subject.toLowerCase().includes("henderson"))!;
    const verify = await call(app, owner, "POST", `/api/facts/${henderson.id}/verify`, { json: {} });
    expect(verify.status, await verify.clone().text()).toBe(200);
    const d2AfterVerify = await runDrillRoute(app, owner, "power-cut");
    expect(d2AfterVerify.changes).toEqual([{ requirementKey: "D2.4", title: expect.any(String), from: "unmet", to: "met" }]);
    const d3AfterVerify = await runDrillRoute(app, owner, "sitter-locked-out");
    expect(d3AfterVerify.changes).toEqual([{ requirementKey: "D3.1", title: expect.any(String), from: "unmet", to: "met" }]);
    const d5AfterVerify = await runDrillRoute(app, owner, "pipe-burst");
    expect(d5AfterVerify.changes).toEqual([{ requirementKey: "D5.3", title: expect.any(String), from: "unmet", to: "met" }]);
    expect(d5AfterVerify.summary).toEqual({ met: 3, unmet: 1, unknown: 1, total: 5 });

    // Fix 4a — an owner-stated pickup claim is recorded as pending and does NOT flip D1.1.
    const pickup = await call(app, owner, "POST", "/api/facts", {
      json: {
        subject: "Sam",
        predicate: "pickup_authorized",
        value: "Jules is authorized to collect Sam from school",
        quote: "Jules is authorized to collect Sam from school",
        category: "school",
        sensitivity: "household",
      },
    });
    expect(pickup.status, await pickup.clone().text()).toBe(201);
    const pickupBody = (await pickup.json()) as any;
    expect(pickupBody.fact.sourceKind).toBe("text");
    expect(pickupBody.fact.documentName).toMatch(/^record-fact-pickup-authorized-/);
    const d1AfterNote = await runDrillRoute(app, owner, "hospital-overnight");
    expect(d1AfterNote.changes).toEqual([]);
    const d11Pending = d1AfterNote.verdicts.find((v: any) => v.requirementKey === "D1.1");
    expect(d11Pending.status).toBe("unmet");
    expect(d11Pending.rationale).toMatch(/owner note alone is not authorization/i);

    // Fix 4b — uploading the school's signed pickup authorization naming the sitter flips only D1.1.
    openrouter.responder = () => ({ facts: [] });
    const signedForm = new FormData();
    signedForm.set(
      "file",
      new File(
        [
          "Riverbend Elementary — Authorized Pickup Form\nDate signed: 2026-12-01\nAuthorized adults:\n- Maya Alvarez (mother)\n- Dev Alvarez (father)\n- Rosa Alvarez (grandmother)\n- Jules (sitter)\n",
        ],
        "signed-pickup-authorization.md",
        { type: "text/markdown" },
      ),
    );
    signedForm.set("category", "school");
    signedForm.set("sensitivity", "household");
    const uploadPickup = await call(app, owner, "POST", "/api/documents", { form: signedForm });
    expect(uploadPickup.status, await uploadPickup.clone().text()).toBe(201);
    const d1AfterPickup = await runDrillRoute(app, owner, "hospital-overnight");
    expect(d1AfterPickup.changes).toEqual([{ requirementKey: "D1.1", title: expect.any(String), from: "unmet", to: "met" }]);
    expect(d1AfterPickup.summary).toEqual({ met: 5, unmet: 0, unknown: 0, total: 5 });
    const d11 = d1AfterPickup.verdicts.find((v: any) => v.requirementKey === "D1.1");
    expect(d11.evidence.documentName).toBe("signed-pickup-authorization.md");
    expect(d11.evidence.quote).toMatch(/Authorized adults|Maya Alvarez|Jules/i);

    // Fix 5 — text answer for D2.1 (go-bag).
    const gobag = await call(app, owner, "POST", "/api/facts", {
      json: {
        subject: "House",
        predicate: "go_bag",
        value: "The go-bag is in the hall closet with water, flashlights and spare batteries",
        quote: "The go-bag is in the hall closet with water, flashlights and spare batteries",
        category: "home",
        sensitivity: "household",
      },
    });
    expect(gobag.status).toBe(201);
    const d2AfterGobag = await runDrillRoute(app, owner, "power-cut");
    expect(d2AfterGobag.changes).toEqual([{ requirementKey: "D2.1", title: expect.any(String), from: "unmet", to: "met" }]);
    expect(d2AfterGobag.summary).toEqual({ met: 4, unmet: 0, unknown: 1, total: 5 });

    // Fix 6 — upload a document for D4.4 (trip itinerary/booking details).
    openrouter.responder = () => ({ facts: [] });
    const form = new FormData();
    const content = "Trip itinerary and booking details: flight AP-2201 departs 2027-02-26, hotel booking confirmation H-88213.";
    form.set("file", new File([content], "trip-plan.txt", { type: "text/plain" }));
    form.set("category", "home");
    form.set("sensitivity", "household");
    const upload = await call(app, owner, "POST", "/api/documents", { form });
    expect(upload.status, await upload.clone().text()).toBe(201);
    const d4AfterUpload = await runDrillRoute(app, owner, "phone-stolen");
    expect(d4AfterUpload.changes).toEqual([{ requirementKey: "D4.4", title: expect.any(String), from: "unmet", to: "met" }]);
    const d44 = d4AfterUpload.verdicts.find((v: any) => v.requirementKey === "D4.4");
    expect(d44.evidence.documentName).toBe("trip-plan.txt");
  });
});

describe("T15 drill reports and artifacts", () => {
  it("uploads Markdown + JSON reports to Box Drills/, records the artifact, and downloads it", async () => {
    const { app, db, box, fake } = setup();
    const owner = await demoJar(app, "owner");
    const run = await runDrillRoute(app, owner, "hospital-overnight");
    const res = await call(app, owner, "POST", "/api/artifacts/drill-report", { json: { drill_key: "hospital-overnight", run_id: run.runId } });
    expect(res.status, await res.clone().text()).toBe(201);
    const body = (await res.json()) as any;
    expect(body.ok).toBe(true);
    expect(body.artifact.kind).toBe("drill_report");
    expect(body.artifact.name).toMatch(new RegExp(`^drill-report-hospital-overnight-run${run.runId}-\\d{14}\\.md$`));
    expect(body.boxFiles.markdown.name).toBe(body.artifact.name);
    expect(body.boxFiles.json.name).toBe(body.artifact.name.replace(/\.md$/, ".json"));
    expect(body.artifact.meta).toMatchObject({
      format: "md+json",
      drillKey: "hospital-overnight",
      runId: run.runId,
      summary: run.summary,
      generatedForRole: "owner",
      jsonBoxFileId: body.boxFiles.json.id,
    });

    // Both files went to the Box Drills folder with the expected contents.
    const mdUpload = box.uploads.find((u) => u.name === body.boxFiles.markdown.name)!;
    expect(mdUpload.parent).toBe("drills-folder");
    expect(mdUpload.mime).toBe("text/markdown");
    const jsonUpload = box.uploads.find((u) => u.name === body.boxFiles.json.name)!;
    expect(jsonUpload.parent).toBe("drills-folder");
    const mdFile = [...box.files.values()].find((f) => f.name === body.boxFiles.markdown.name)!;
    const jsonFile = [...box.files.values()].find((f) => f.name === body.boxFiles.json.name)!;
    const md = mdFile.bytes.toString("utf8");
    const reportJson = JSON.parse(jsonFile.bytes.toString("utf8"));
    expect(md).toContain("# Drill report — Hospital overnight");
    expect(md).toContain("**2 MET · 2 UNMET · 1 UNKNOWN** (of 5 requirements)");
    expect(md).toContain("### D1.3 — Sam's health insurance card with his member ID is in the vault and findable. — **MET**");
    expect(md).toContain("health-insurance-card.md");
    expect(md).toContain("Jev satisfies 0.93 · contradiction 0.03");
    expect(md).toContain("### D1.4 — Sam's pediatrician contact is recorded and unambiguous. — **UNKNOWN**");
    expect(md).toContain("Generated by Assembly Point from sources in Box");
    expect(reportJson).toMatchObject({ version: "drill-report-v1", drill: { key: "hospital-overnight" }, run: { runId: run.runId, summary: run.summary }, viewerRole: "owner" });
    expect(reportJson.run.verdicts).toHaveLength(5);

    // Artifact row + audit + list + download proxy.
    expect(db.all("SELECT * FROM artifacts WHERE household_id = 1")).toHaveLength(1);
    expect(db.get<any>("SELECT * FROM audit_events WHERE action = 'artifact.drill_report' ORDER BY id DESC LIMIT 1")).toMatchObject({ actor_role: "owner", target: body.artifact.name });
    const list = (await (await call(app, owner, "GET", "/api/artifacts")).json()) as any;
    expect(list.artifacts).toHaveLength(1);
    expect(list.artifacts[0].id).toBe(body.artifact.id);
    const dl = await call(app, owner, "GET", `/api/artifacts/${body.artifact.id}/download`);
    expect(dl.status).toBe(200);
    expect(dl.headers.get("content-type")).toBe("text/markdown");
    expect(await dl.text()).toBe(md);

    // Cross-household owner sees nothing and gets 404 on download.
    const other = await otherOwnerJar(app, fake);
    expect(((await (await call(app, other, "GET", "/api/artifacts")).json()) as any).artifacts).toEqual([]);
    expect((await call(app, other, "GET", `/api/artifacts/${body.artifact.id}/download`)).status).toBe(404);
  });

  it("scopes family artifacts to family-view reports and keeps owner-only data out of them", async () => {
    const { app, fake } = setup();
    const owner = await demoJar(app, "owner");
    const ownerRun = await runDrillRoute(app, owner, "hospital-overnight");
    const ownerReport = (await (await call(app, owner, "POST", "/api/artifacts/drill-report", { json: { drill_key: "hospital-overnight" } })).json()) as any;
    expect(ownerReport.artifact.meta.generatedForRole).toBe("owner");
    expect(ownerRun.runId).toBe(ownerReport.artifact.meta.runId);

    const family = await familyJar(app, fake);
    // Family cannot list or download the owner-view report.
    expect(((await (await call(app, family, "GET", "/api/artifacts")).json()) as any).artifacts).toEqual([]);
    expect((await call(app, family, "GET", `/api/artifacts/${ownerReport.artifact.id}/download`)).status).toBe(404);

    // Family runs phone-stolen and generates a family-view report; no owner-only values leak into it.
    const famRun = await runDrillRoute(app, family, "phone-stolen");
    const famReportRes = await call(app, family, "POST", "/api/artifacts/drill-report", { json: { drill_key: "phone-stolen", run_id: famRun.runId } });
    expect(famReportRes.status, await famReportRes.clone().text()).toBe(201);
    const famReport = (await famReportRes.json()) as any;
    expect(famReport.artifact.meta.generatedForRole).toBe("family");
    // Read the family report bytes through the download proxy.
    const dl = await call(app, family, "GET", `/api/artifacts/${famReport.artifact.id}/download`);
    expect(dl.status).toBe(200);
    const famMd = await dl.text();
    expect(famMd).toContain("# Drill report — Phone stolen on the way to the airport");
    expect(famMd).not.toContain("X00000000");
    expect(famMd).not.toContain("2027-04-15");
    expect(famMd).not.toContain("Passport number");

    // Family now sees only its own report; owner sees both.
    const famList = ((await (await call(app, family, "GET", "/api/artifacts")).json()) as any).artifacts;
    expect(famList.map((a: any) => a.id)).toEqual([famReport.artifact.id]);
    const ownerList = ((await (await call(app, owner, "GET", "/api/artifacts")).json()) as any).artifacts;
    expect(ownerList.map((a: any) => a.id).sort()).toEqual([ownerReport.artifact.id, famReport.artifact.id].sort());
    // Family cannot download the owner report even by id.
    expect((await call(app, family, "GET", `/api/artifacts/${ownerReport.artifact.id}/download`)).status).toBe(404);
  });

  it("fails closed on Box failure and validates requests", async () => {
    const empty = setup();
    const emptyOwner = await demoJar(empty.app, "owner");
    const noRun = await call(empty.app, emptyOwner, "POST", "/api/artifacts/drill-report", { json: { drill_key: "pipe-burst" } });
    expect(noRun.status).toBe(404);
    expect(((await noRun.json()) as any).error.code).toBe("no_run");

    const { app, db, box } = setup();
    const owner = await demoJar(app, "owner");
    const d1 = await runDrillRoute(app, owner, "hospital-overnight");
    await runDrillRoute(app, owner, "power-cut");
    // run_id from a different drill → 404
    const wrongRun = await call(app, owner, "POST", "/api/artifacts/drill-report", { json: { drill_key: "power-cut", run_id: d1.runId } });
    expect(wrongRun.status).toBe(404);
    expect((await call(app, owner, "POST", "/api/artifacts/drill-report", { json: { drill_key: "not-a-drill" } })).status).toBe(404);
    expect((await call(app, owner, "POST", "/api/artifacts/drill-report", { json: {} })).status).toBe(400);

    box.failUpload = true;
    const failed = await call(app, owner, "POST", "/api/artifacts/drill-report", { json: { drill_key: "hospital-overnight" } });
    expect(failed.status).toBe(502);
    expect(((await failed.json()) as any).error.code).toBe("box_unavailable");
    expect(db.all("SELECT * FROM artifacts")).toHaveLength(0);
    expect(db.all("SELECT * FROM audit_events WHERE action = 'artifact.drill_report'")).toHaveLength(0);
    box.failUpload = false;
    const ok = await call(app, owner, "POST", "/api/artifacts/drill-report", { json: { drill_key: "hospital-overnight" } });
    expect(ok.status).toBe(201);
  });

  it("blocks sitters and unauthenticated report/artifact calls", async () => {
    const { app } = setup();
    const owner = await demoJar(app, "owner");
    await runDrillRoute(app, owner, "hospital-overnight");
    const report = (await (await call(app, owner, "POST", "/api/artifacts/drill-report", { json: { drill_key: "hospital-overnight" } })).json()) as any;
    const sitter = await demoJar(app, "sitter");
    expect((await call(app, sitter, "POST", "/api/artifacts/drill-report", { json: { drill_key: "hospital-overnight" } })).status).toBe(403);
    expect((await call(app, sitter, "GET", "/api/artifacts")).status).toBe(403);
    expect((await call(app, sitter, "GET", `/api/artifacts/${report.artifact.id}/download`)).status).toBe(403);
    const unauth = new Jar();
    expect((await call(app, unauth, "GET", "/api/artifacts")).status).toBe(401);
    expect((await call(app, unauth, "GET", `/api/artifacts/${report.artifact.id}/download`)).status).toBe(401);
  });
});
