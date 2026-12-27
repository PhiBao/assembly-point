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
import { DRILLS } from "../shared/src/drills";
import { evaluateDeterministicChecks } from "../server/src/services/drills";

const APP_URL = "http://localhost:8080";

class FakeBox {
  files = new Map<string, { name: string; bytes: Buffer; parent: string; mime: string }>();
  uploads: Array<{ parent: string; name: string; mime: string }> = [];
  failUpload = false;
  private nextFile = 1;
  async ensureBaseFolders() {
    return { rootId: "root", vaultId: "vault", recordsId: "records", drillsId: "drills", cardsId: "cards" };
  }
  async ensureFolder(name: string, parentId: string) {
    return { id: `${parentId}/${name}`, name, type: "folder" };
  }
  async uploadFile(parentId: string, name: string, bytes: Uint8Array, mime: string) {
    if (this.failUpload) throw new Error("box upload failed");
    const id = `file_rec_${this.nextFile++}`;
    this.files.set(id, { name, bytes: Buffer.from(bytes), parent: parentId, mime });
    this.uploads.push({ parent: parentId, name, mime });
    return { id, name };
  }
  async downloadFile(fileId: string) {
    const f = this.files.get(fileId);
    if (!f) throw new Error("not found");
    return { bytes: new Uint8Array(f.bytes), contentType: f.mime };
  }
}

class FakePinecone {
  upserts: Array<{ namespace: string; records: any[] }> = [];
  failDocs = false;
  failFacts = false;
  async upsertDocuments(namespace: string, records: any[]) {
    if (namespace === "docs" && this.failDocs) throw new Error("docs down");
    if (namespace === "facts" && this.failFacts) throw new Error("facts down");
    this.upserts.push({ namespace, records });
    return { upserted: records.length };
  }
  async searchDocuments(namespace: string, _query: string, opts: any = {}) {
    let matches = this.upserts
      .filter((u) => u.namespace === namespace)
      .flatMap((u) => u.records)
      .map((r) => ({ id: r.id, score: 0.99, text: r.text, metadata: { ...r.metadata } }));
    if (opts.postFilter) matches = matches.filter(opts.postFilter);
    return matches;
  }
  recordsIn(namespace: string) {
    return this.upserts.filter((u) => u.namespace === namespace).flatMap((u) => u.records);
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
    return { url: "https://api.workos.com/user_management/authorize?x=1", state: "st", codeVerifier: "ver" };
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

function seedDb(): Db {
  const db = openDb(":memory:");
  const now = "2026-12-27T00:00:00.000Z";
  db.run("INSERT INTO households (id, name, is_demo, generation, created_at) VALUES (1, ?, 1, ?, ?)", "The Alvarez House", "gen1", now);
  db.run("INSERT INTO households (id, name, is_demo, generation, created_at) VALUES (2, ?, 0, ?, ?)", "Other House", "gen2", now);
  const people: Array<[number, string, string, "owner" | "family" | "sitter", number]> = [
    [1, "Maya Alvarez", "maya@alvarez.example", "owner", 1],
    [1, "Dev Alvarez", "dev@alvarez.example", "family", 1],
    [1, "Jules", "jules@alvarez.example", "sitter", 0],
    [1, "Erin Family", "erin@alvarez.example", "family", 1],
    [2, "Dana Owner", "dana@other.example", "owner", 1],
  ];
  for (const [hh, name, email, role, active] of people) {
    db.run(
      "INSERT INTO people (household_id, display_name, email, role, active, verified_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      hh,
      name,
      email,
      role,
      active,
      now,
      now,
    );
  }
  const docs: Array<{ name: string; category: string; sensitivity: "household" | "family" | "owner_only"; box: string; expires?: string | null }> = [
    { name: "health-insurance-card.md", category: "insurance", sensitivity: "household", box: "file_fixture_ins" },
    { name: "pediatric-record-2026.md", category: "medical", sensitivity: "household", box: "file_fixture_ped" },
    { name: "allergy-action-plan.md", category: "medical", sensitivity: "household", box: "file_fixture_allergy" },
    { name: "passport-maya.md", category: "identity", sensitivity: "owner_only", box: "file_fixture_passport", expires: "2027-04-15" },
    { name: "medication-list.md", category: "medical", sensitivity: "family", box: "file_fixture_meds" },
    { name: "neighbor-key-note.md", category: "contacts", sensitivity: "household", box: "file_fixture_note" },
    { name: "emergency-contacts.md", category: "contacts", sensitivity: "household", box: "file_fixture_contacts" },
  ];
  for (const d of docs) {
    insertDocument(db, {
      householdId: 1,
      boxFileId: d.box,
      name: d.name,
      category: d.category,
      sensitivity: d.sensitivity,
      mime: "text/markdown",
      sha256: `sha-${d.name}`,
      extractedText: `Fixture text for ${d.name}`,
      expiresOn: d.expires ?? null,
      status: "parsed",
      source: "fixture",
      uploadedBy: "seed",
    });
  }
  const facts: Array<{
    subject: string;
    predicate: string;
    value: string;
    category: string;
    sensitivity: "household" | "family" | "owner_only";
    docId: number | null;
    quote: string | null;
    verifiedAt: string | null;
    expiresOn?: string | null;
    sourceKind?: "document" | "owner";
  }> = [
    { subject: "Sam", predicate: "pediatrician_phone", value: "(555) 010-2233", category: "medical", sensitivity: "household", docId: 1, quote: "PCP: Dr. Priya Shah — (555) 010-2233", verifiedAt: "2026-11-18T00:00:00.000Z" },
    { subject: "Sam", predicate: "pediatrician_phone", value: "(555) 010-2233", category: "medical", sensitivity: "household", docId: 2, quote: "Pediatrician: Dr. Priya Shah — (555) 010-2233", verifiedAt: "2026-11-18T00:00:00.000Z" },
    { subject: "Sam", predicate: "pediatrician_phone", value: "(555) 010-2299", category: "medical", sensitivity: "household", docId: 3, quote: "Contact: pediatrician Dr. Priya Shah at (555) 010-2299.", verifiedAt: "2025-03-01T00:00:00.000Z" },
    { subject: "Henderson family", predicate: "emergency_contact", value: "(555) 010-6622", category: "contacts", sensitivity: "household", docId: 6, quote: "Henderson family (neighbors with the spare key) — (555) 010-6622 — last verified 2024-09-10", verifiedAt: "2024-09-10T00:00:00.000Z" },
    { subject: "Rosa Alvarez", predicate: "emergency_contact", value: "(555) 010-5501", category: "contacts", sensitivity: "household", docId: 7, quote: "Rosa Alvarez (Grandma) — (555) 010-5501 — verified 2026-11-30", verifiedAt: "2026-11-30T00:00:00.000Z" },
    { subject: "Maya", predicate: "passport_expiry", value: "2027-04-15", category: "identity", sensitivity: "owner_only", docId: 4, quote: "Expires: 2027-04-15", verifiedAt: "2026-12-01T00:00:00.000Z", expiresOn: "2027-04-15" },
    { subject: "Dev", predicate: "medication", value: "levothyroxine 50 mcg every morning", category: "medical", sensitivity: "family", docId: 5, quote: "Levothyroxine 50 mcg — one tablet every morning.", verifiedAt: "2026-12-01T00:00:00.000Z" },
    { subject: "House", predicate: "alarm_code", value: "0420", category: "home", sensitivity: "household", docId: 6, quote: 'Alarm: keypad code "0420" (placeholder)', verifiedAt: "2026-12-01T00:00:00.000Z" },
    { subject: "House", predicate: "alarm_code", value: "9999", category: "home", sensitivity: "owner_only", docId: null, quote: null, verifiedAt: "2026-12-01T00:00:00.000Z", sourceKind: "owner" },
  ];
  for (const f of facts) {
    insertFact(db, {
      householdId: 1,
      subject: f.subject,
      predicate: f.predicate,
      value: f.value,
      category: f.category,
      sensitivity: f.sensitivity,
      sourceKind: f.sourceKind ?? "document",
      sourceDocumentId: f.docId,
      boxFileId: f.docId ? `file_fixture_${f.docId}` : null,
      quote: f.quote,
      verifiedAt: f.verifiedAt,
      expiresOn: f.expiresOn ?? null,
    });
  }
  detectConflicts(db, 1);
  setSetting(db, "box.records_id", "records-folder");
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
  const db = seedDb();
  const fake = new FakeWorkOs();
  const ctx: AppContext = createContext(config, { db, workos: fake as unknown as WorkOsAuth });
  const box = new FakeBox();
  const pinecone = new FakePinecone();
  ctx.box = box as unknown as BoxService;
  ctx.pinecone = pinecone as unknown as PineconeService;
  ctx.openrouter = { chatJson: async () => ({ value: {}, result: { modelUsed: "unused", ms: 0 } }) } as unknown as OpenRouterService;
  const app: Hono<AppEnv> = createApp(ctx);
  return { app, ctx, db, box, pinecone, fake };
}

async function csrf(app: Hono<AppEnv>, jar: Jar): Promise<string> {
  const res = await app.request("/api/csrf", { headers: jar.cookies.size ? { cookie: jar.header() } : {} });
  jar.apply(res);
  return ((await res.json()) as any).csrfToken;
}

async function call(app: Hono<AppEnv>, jar: Jar, method: string, path: string, json?: unknown) {
  const headers: Record<string, string> = {};
  if (method !== "GET") {
    headers.origin = APP_URL;
    headers["x-csrf-token"] = await csrf(app, jar);
  }
  if (json !== undefined) headers["content-type"] = "application/json";
  if (jar.cookies.size) headers.cookie = jar.header();
  const res = await app.request(path, { method, headers, body: json !== undefined ? JSON.stringify(json) : undefined });
  jar.apply(res);
  return res;
}

async function demoJar(app: Hono<AppEnv>, view: "owner" | "sitter") {
  const jar = new Jar();
  const res = await call(app, jar, "POST", "/api/demo/session", { view });
  expect(res.status).toBe(200);
  return jar;
}

async function familyJar(app: Hono<AppEnv>, fake: FakeWorkOs) {
  fake.sessionIdentity = {
    sessionId: "session_erin",
    user: { id: "user_erin", email: "erin@alvarez.example", name: "Erin Family" },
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

function deterministicOutcomes(db: Db): Record<string, string> {
  const ctx = {
    docs: listDocuments(db, 1),
    facts: listFacts(db, 1, { activeOnly: true }),
    people: listPeople(db, 1),
    conflicts: listOpenConflicts(db, 1),
    now: new Date(),
  };
  const out: Record<string, string> = {};
  for (const drill of DRILLS) for (const req of drill.requirements) out[req.key] = evaluateDeterministicChecks(req.checks, ctx).outcome;
  return out;
}

describe("T14 role-scoped facts and conflicts", () => {
  it("returns visibility-filtered facts and conflicts per role, stripping provenance for sitters", async () => {
    const { app, fake } = setup();
    const owner = await demoJar(app, "owner");
    const ownerView = (await (await call(app, owner, "GET", "/api/facts")).json()) as any;
    expect(ownerView.counts).toEqual({ active: 9, conflicts: 2, stale: 1 });
    expect(ownerView.canManage).toBe(true);
    expect(ownerView.conflicts).toHaveLength(2);
    const ped = ownerView.conflicts.find((c: any) => c.predicate === "pediatrician_phone");
    expect(ped.facts).toHaveLength(3);
    expect(ped.facts.map((f: any) => f.value).sort()).toEqual(["(555) 010-2233", "(555) 010-2233", "(555) 010-2299"]);
    expect(ped.facts[0].quote).toBeTruthy();
    expect(ped.facts[0].documentName).toBeTruthy();
    expect(ped.facts.every((f: any) => typeof f.boxFileId === "string" && f.boxFileId.length > 0)).toBe(true);
    const passport = ownerView.facts.find((f: any) => f.predicate === "passport_expiry");
    expect(passport).toMatchObject({ sensitivity: "owner_only", quote: "Expires: 2027-04-15", documentName: "passport-maya.md", expiryState: "ok", staleness: "verified", conflict: false });
    const henderson = ownerView.facts.find((f: any) => f.subject === "Henderson family");
    expect(henderson).toMatchObject({ staleness: "stale", conflict: false, verifiedAt: "2024-09-10T00:00:00.000Z" });

    const family = await familyJar(app, fake);
    const famView = (await (await call(app, family, "GET", "/api/facts")).json()) as any;
    expect(famView.counts).toEqual({ active: 7, conflicts: 1, stale: 1 });
    expect(famView.canManage).toBe(false);
    expect(famView.conflicts).toHaveLength(1);
    expect(famView.conflicts[0].predicate).toBe("pediatrician_phone");
    expect(famView.facts.some((f: any) => f.predicate === "passport_expiry")).toBe(false);
    expect(famView.facts.some((f: any) => f.predicate === "alarm_code" && f.value === "9999")).toBe(false);
    const famAlarm = famView.facts.find((f: any) => f.predicate === "alarm_code");
    expect(famAlarm).toMatchObject({ value: "0420", conflict: false });
    const famJson = JSON.stringify(famView);
    expect(famJson).not.toContain("passport-maya.md");
    expect(famJson).not.toContain("2027-04-15");
    expect(famJson).not.toContain("9999");
    // Family still sees provenance for visible facts.
    expect(famView.facts.find((f: any) => f.predicate === "pediatrician_phone").quote).toBeTruthy();

    const sitter = await demoJar(app, "sitter");
    const sitView = (await (await call(app, sitter, "GET", "/api/facts")).json()) as any;
    expect(sitView.counts).toEqual({ active: 6, conflicts: 1, stale: 1 });
    expect(sitView.canManage).toBe(false);
    expect(sitView.facts.every((f: any) => f.sensitivity === "household")).toBe(true);
    expect(sitView.facts.some((f: any) => f.predicate === "medication")).toBe(false);
    for (const f of sitView.facts) {
      expect("quote" in f).toBe(false);
      expect("documentName" in f).toBe(false);
      expect("boxFileId" in f).toBe(false);
    }
    const sitJson = JSON.stringify(sitView);
    expect(sitJson).not.toContain("levothyroxine");
    expect(sitJson).not.toContain("passport");
    expect(sitJson).not.toContain("9999");
  });

  it("requires auth for facts", async () => {
    const { app } = setup();
    expect((await app.request("/api/facts")).status).toBe(401);
  });
});

describe("T14 adding facts by text", () => {
  it("owner/family add facts with quote provenance and indexing; conflicts are detected, not auto-resolved", async () => {
    const { app, db, pinecone, fake } = setup();
    const family = await familyJar(app, fake);
    const res = await call(app, family, "POST", "/api/facts", {
      subject: "Sam",
      predicate: "school_pickup",
      value: "Jules can collect Sam on Fridays",
      sensitivity: "family",
      category: "school",
    });
    expect(res.status, await res.clone().text()).toBe(201);
    const body = (await res.json()) as any;
    expect(body.indexed).toBe(true);
    expect(body.fact).toMatchObject({ subject: "Sam", predicate: "school_pickup", value: "Jules can collect Sam on Fridays", sensitivity: "family", sourceKind: "text", staleness: "verified", conflict: false });
    expect(body.fact.quote).toBe("Jules can collect Sam on Fridays");
    expect(body.fact.verifiedAt).toBeTruthy();
    const row = db.get<any>("SELECT * FROM facts WHERE id = ?", body.fact.id);
    expect(row).toMatchObject({ source_kind: "text", quote: "Jules can collect Sam on Fridays", status: "active" });
    expect(row.verified_at).toBeTruthy();
    expect(pinecone.recordsIn("facts").some((r) => r.metadata.fact_id === String(body.fact.id))).toBe(true);
    const audit = db.get<{ meta_json: string }>("SELECT meta_json FROM audit_events WHERE action = 'fact.add' ORDER BY id DESC LIMIT 1")!;
    expect(JSON.parse(audit.meta_json)).toMatchObject({ predicate: "school_pickup", sensitivity: "family", sourceKind: "text" });
    expect(audit.meta_json).not.toContain("Fridays");

    // Family cannot add owner-only facts.
    const forbidden = await call(app, family, "POST", "/api/facts", { subject: "Sam", predicate: "bank_pin", value: "0000", sensitivity: "owner_only" });
    expect(forbidden.status).toBe(403);
    expect(((await forbidden.json()) as any).error.code).toBe("forbidden_visibility");

    // Sitter cannot add facts; validation errors are rejected.
    const sitter = await demoJar(app, "sitter");
    expect((await call(app, sitter, "POST", "/api/facts", { subject: "X", predicate: "y", value: "z" })).status).toBe(403);
    const badPred = await call(app, family, "POST", "/api/facts", { subject: "X", predicate: "Not Snake", value: "z" });
    expect(badPred.status).toBe(400);
    const badDate = await call(app, family, "POST", "/api/facts", { subject: "X", predicate: "ok_pred", value: "z", expiresOn: "2027-02-30" });
    expect(badDate.status).toBe(400);
    const missing = await call(app, family, "POST", "/api/facts", { subject: "X", predicate: "ok_pred" });
    expect(missing.status).toBe(400);

    // Owner adds a differing pediatrician value → conflict opens, existing facts remain active (no auto-resolve).
    const owner = await demoJar(app, "owner");
    const beforeActive = db.all("SELECT id FROM facts WHERE predicate = 'pediatrician_phone' AND status = 'active'").length;
    const conflictRes = await call(app, owner, "POST", "/api/facts", {
      subject: "Sam",
      predicate: "pediatrician_phone",
      value: "(555) 010-4444",
      quote: "Dr. Shah's new after-hours line is (555) 010-4444",
      sensitivity: "household",
      expiresOn: "2027-12-31",
    });
    expect(conflictRes.status).toBe(201);
    const conflictBody = (await conflictRes.json()) as any;
    expect(conflictBody.fact).toMatchObject({ value: "(555) 010-4444", conflict: true, expiryState: "ok", sensitivity: "household" });
    expect(conflictBody.fact.conflictId).toBeTruthy();
    expect(db.all("SELECT id FROM facts WHERE predicate = 'pediatrician_phone' AND status = 'active'").length).toBe(beforeActive + 1);
    const openConflicts = listOpenConflicts(db, 1).filter((c) => c.predicate === "pediatrician_phone");
    expect(openConflicts).toHaveLength(1);
    expect(JSON.parse(openConflicts[0].fact_ids_json)).toHaveLength(4);
  });
});

describe("T14 resolving conflicts", () => {
  it("blocks D1.4 until the owner resolves; resolving flips only D1.4 deterministic checks and supersedes losers", async () => {
    const { app, db, box, pinecone, fake } = setup();
    const before = deterministicOutcomes(db);
    expect(before["D1.4"]).toBe("unknown");
    expect(before["D3.1"]).toBe("unmet");

    const owner = await demoJar(app, "owner");
    const res = await call(app, owner, "POST", "/api/facts/1/resolve-conflict", { conflictId: 1 });
    expect(res.status, await res.clone().text()).toBe(200);
    const body = (await res.json()) as any;
    expect(body.conflict).toMatchObject({ id: 1, status: "resolved", resolvedFactId: 1 });
    expect(body.winningFact).toMatchObject({ id: 1, value: "(555) 010-2233" });
    expect(body.supersededIds.sort()).toEqual([2, 3]);

    // DB state: one active fact for the predicate; losers superseded; audit; Box record with current-value text.
    const active = db.all<any>("SELECT * FROM facts WHERE predicate = 'pediatrician_phone' AND status = 'active'");
    expect(active).toHaveLength(1);
    expect(active[0].id).toBe(1);
    expect(db.all<any>("SELECT id FROM facts WHERE id IN (2,3) AND status = 'superseded'")).toHaveLength(2);
    expect(db.get<any>("SELECT * FROM conflicts WHERE id = 1")).toMatchObject({ status: "resolved", resolved_fact_id: 1, resolved_by: "Maya Alvarez" });
    expect(db.get<any>("SELECT * FROM conflicts WHERE id = 2").status).toBe("open"); // unrelated conflict untouched
    expect(box.uploads.some((u) => u.name.startsWith("record-conflict-pediatrician-phone-"))).toBe(true);
    const recDoc = db.get<any>("SELECT * FROM documents WHERE id = ?", body.record.documentId);
    expect(recDoc.source).toBe("record");
    expect(recDoc.extracted_text).toContain("single current pediatrician phone");
    expect(recDoc.extracted_text).toContain("PCP: Dr. Priya Shah — (555) 010-2233");
    expect(recDoc.extracted_text).not.toContain("2299");
    expect(pinecone.recordsIn("docs").some((r) => r.metadata.doc_id === String(body.record.documentId))).toBe(true);
    expect(db.get<any>("SELECT * FROM audit_events WHERE action = 'fact.resolve_conflict' ORDER BY id DESC LIMIT 1")).toMatchObject({ actor_role: "owner", target: "1->1" });

    const after = deterministicOutcomes(db);
    const changed = Object.keys(after).filter((k) => after[k] !== before[k]);
    expect(changed).toEqual(["D1.4"]);
    expect(after["D1.4"]).toBe("pass");

    // Facts view reflects resolution and keeps the unrelated conflict for the owner.
    const view = (await (await call(app, owner, "GET", "/api/facts")).json()) as any;
    expect(view.conflicts.map((c: any) => c.predicate)).toEqual(["alarm_code"]);
    expect(view.facts.filter((f: any) => f.predicate === "pediatrician_phone")).toHaveLength(1);
    expect(view.facts.find((f: any) => f.predicate === "pediatrician_phone").conflict).toBe(false);

    // Already resolved → 409; winning fact from another conflict → 409.
    const again = await call(app, owner, "POST", "/api/facts/1/resolve-conflict", { conflictId: 1 });
    expect(again.status).toBe(409);
    expect(((await again.json()) as any).error.code).toBe("conflict_state");
    const mismatch = await call(app, owner, "POST", "/api/facts/5/resolve-conflict", { conflictId: 2 });
    expect(mismatch.status).toBe(409);

    // Family, sitter cannot resolve; another household gets 404; bad body gets 400.
    expect((await call(app, await familyJar(app, fake), "POST", "/api/facts/8/resolve-conflict", { conflictId: 2 })).status).toBe(403);
    expect((await call(app, await demoJar(app, "sitter"), "POST", "/api/facts/8/resolve-conflict", { conflictId: 2 })).status).toBe(403);
    expect((await call(app, await otherOwnerJar(app, fake), "POST", "/api/facts/8/resolve-conflict", { conflictId: 2 })).status).toBe(404);
    expect((await call(app, owner, "POST", "/api/facts/8/resolve-conflict", {})).status).toBe(400);
  });
});

describe("T14 verifying and renewing facts and documents", () => {
  it("verifies a stale contact, files a Box record, and flips staleness to verified", async () => {
    const { app, db, box } = setup();
    const owner = await demoJar(app, "owner");
    const pre = (await (await call(app, owner, "GET", "/api/facts")).json()) as any;
    expect(pre.facts.find((f: any) => f.subject === "Henderson family").staleness).toBe("stale");

    const res = await call(app, owner, "POST", "/api/facts/4/verify", {});
    expect(res.status, await res.clone().text()).toBe(200);
    const body = (await res.json()) as any;
    expect(body.fact.verifiedAt).toBeTruthy();
    const fact = db.get<any>("SELECT * FROM facts WHERE id = 4");
    expect(Date.parse(fact.verified_at)).toBeGreaterThan(Date.parse("2026-12-26T00:00:00Z"));
    const rec = db.get<any>("SELECT * FROM documents WHERE id = ?", body.record.documentId);
    expect(rec.extracted_text).toContain("Contact verification record.");
    expect(rec.extracted_text).toContain("Emergency contacts verified within the last 12 months: 2 total.");
    expect(rec.extracted_text).toContain("Rosa Alvarez — (555) 010-5501");
    expect(rec.extracted_text).toContain("Henderson family — (555) 010-6622");
    expect(rec.extracted_text).not.toContain("2024-09-10");
    expect(box.uploads.length).toBeGreaterThanOrEqual(1);
    expect(db.get<any>("SELECT * FROM audit_events WHERE action = 'fact.verify' ORDER BY id DESC LIMIT 1")).toMatchObject({ actor_role: "owner", target: "4" });

    const post = (await (await call(app, owner, "GET", "/api/facts")).json()) as any;
    const henderson = post.facts.find((f: any) => f.id === 4);
    expect(henderson.staleness).toBe("verified");
    expect(post.counts.stale).toBe(0);
  });

  it("renews a fact expiry and its linked document expiry; audits and records the date", async () => {
    const { app, db } = setup();
    const owner = await demoJar(app, "owner");
    const res = await call(app, owner, "POST", "/api/facts/6/verify", { expiresOn: "2028-09-15" });
    expect(res.status, await res.clone().text()).toBe(200);
    const body = (await res.json()) as any;
    expect(body.fact.expiresOn).toBe("2028-09-15");
    expect(db.get<any>("SELECT expires_on FROM facts WHERE id = 6").expires_on).toBe("2028-09-15");
    expect(db.get<any>("SELECT expires_on FROM documents WHERE id = 4").expires_on).toBe("2028-09-15");
    const rec = db.get<any>("SELECT * FROM documents WHERE id = ?", body.record.documentId);
    expect(rec.extracted_text).toContain("Verification record. On ");
    expect(rec.extracted_text).toContain("Valid through 2028-09-15.");
    expect(JSON.parse(db.get<any>("SELECT meta_json FROM audit_events WHERE action = 'fact.verify' ORDER BY id DESC LIMIT 1").meta_json)).toMatchObject({ expiresOn: "2028-09-15" });

    const bad = await call(app, owner, "POST", "/api/facts/6/verify", { expiresOn: "2028-13-40" });
    expect(bad.status).toBe(400);
    // Resolve the alarm conflict with fact 8; the loser (fact 9) can no longer be verified.
    expect((await call(app, owner, "POST", "/api/facts/8/resolve-conflict", { conflictId: 2 })).status).toBe(200);
    const superseded = await call(app, owner, "POST", "/api/facts/9/verify", {});
    expect(superseded.status).toBe(409);
  });

  it("verifies/renews a document expiry (owner only) and updates linked facts", async () => {
    const { app, db, fake } = setup();
    const owner = await demoJar(app, "owner");
    const res = await call(app, owner, "POST", "/api/documents/4/verify", { expiresOn: "2028-10-01" });
    expect(res.status, await res.clone().text()).toBe(200);
    const body = (await res.json()) as any;
    expect(body.ok).toBe(true);
    expect(body.document).toMatchObject({ id: 4, name: "passport-maya.md", expiresOn: "2028-10-01", expiryState: "ok" });
    expect(db.get<any>("SELECT expires_on FROM documents WHERE id = 4").expires_on).toBe("2028-10-01");
    expect(db.get<any>("SELECT expires_on FROM facts WHERE source_document_id = 4 AND status = 'active'").expires_on).toBe("2028-10-01");
    expect(db.get<any>("SELECT * FROM documents WHERE id = ?", body.record.documentId).extracted_text).toContain("Renewed through 2028-10-01.");
    expect(db.get<any>("SELECT * FROM audit_events WHERE action = 'document.verify' ORDER BY id DESC LIMIT 1")).toMatchObject({ actor_role: "owner", target: "4" });

    expect((await call(app, owner, "POST", "/api/documents/4/verify", { expiresOn: "nope" })).status).toBe(400);
    expect((await call(app, owner, "POST", "/api/documents/999/verify", {})).status).toBe(404);
    expect((await call(app, await familyJar(app, fake), "POST", "/api/documents/4/verify", {})).status).toBe(403);
    expect((await call(app, await demoJar(app, "sitter"), "POST", "/api/documents/4/verify", {})).status).toBe(403);
    expect((await call(app, await otherOwnerJar(app, fake), "POST", "/api/documents/4/verify", {})).status).toBe(404);
  });

  it("leaves facts unchanged when Box fails while verifying; cross-household verify is 404", async () => {
    const { app, db, box, fake } = setup();
    const owner = await demoJar(app, "owner");
    const before = db.get<any>("SELECT verified_at FROM facts WHERE id = 4").verified_at;
    box.failUpload = true;
    const res = await call(app, owner, "POST", "/api/facts/4/verify", {});
    expect(res.status).toBe(502);
    expect(db.get<any>("SELECT verified_at FROM facts WHERE id = 4").verified_at).toBe(before);
    box.failUpload = false;

    const other = await otherOwnerJar(app, fake);
    expect((await call(app, other, "POST", "/api/facts/4/verify", {})).status).toBe(404);
    expect((await call(app, await familyJar(app, fake), "POST", "/api/facts/4/verify", {})).status).toBe(403);
    expect((await call(app, await demoJar(app, "sitter"), "POST", "/api/facts/4/verify", {})).status).toBe(403);
    expect((await call(app, owner, "POST", "/api/facts/4/verify")).status).toBe(200);
  });
});

describe("T27.6 transactional conflict resolution", () => {
  it("Box failure during conflict resolve returns 502 with conflict/facts unchanged; retry resolves once with a searchable record", async () => {
    const { app, db, box } = setup();
    const owner = await demoJar(app, "owner");
    const conflict = listOpenConflicts(db, 1).find((c) => c.predicate === "pediatrician_phone")!;
    const activeBefore = db.all<any>("SELECT id, status FROM facts WHERE household_id = 1 AND predicate = 'pediatrician_phone' ORDER BY id");
    const docsBefore = listDocuments(db, 1).length;
    const auditBefore = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM audit_events WHERE action = 'fact.resolve_conflict'")!.n;

    box.failUpload = true;
    const failed = await call(app, owner, "POST", "/api/facts/1/resolve-conflict", { conflictId: conflict.id });
    expect(failed.status, await failed.clone().text()).toBe(502);
    expect(((await failed.json()) as any).error.code).toBe("box_unavailable");
    // Nothing changed: conflict still open, all facts still active, no record doc/audit.
    expect(db.get<any>("SELECT status, resolved_fact_id FROM conflicts WHERE id = ?", conflict.id)).toMatchObject({ status: "open", resolved_fact_id: null });
    expect(db.all<any>("SELECT id, status FROM facts WHERE household_id = 1 AND predicate = 'pediatrician_phone' ORDER BY id")).toEqual(activeBefore);
    expect(listDocuments(db, 1)).toHaveLength(docsBefore);
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM audit_events WHERE action = 'fact.resolve_conflict'")!.n).toBe(auditBefore);

    // Retry succeeds once, creating one logical Box record and surfacing search/index status.
    box.failUpload = false;
    const ok = await call(app, owner, "POST", "/api/facts/1/resolve-conflict", { conflictId: conflict.id });
    expect(ok.status, await ok.clone().text()).toBe(200);
    const body = (await ok.json()) as any;
    expect(body.conflict).toMatchObject({ status: "resolved", resolvedFactId: 1 });
    expect(body.record).toMatchObject({ searchable: true, indexed: true, reused: false });
    expect(body.indexed).toBe(true);
    expect(listDocuments(db, 1)).toHaveLength(docsBefore + 1);
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM documents WHERE household_id = 1 AND source = 'record' AND name LIKE 'record-conflict-pediatrician_phone-%'")!.n).toBe(1);
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM audit_events WHERE action = 'fact.resolve_conflict'")!.n).toBe(auditBefore + 1);

    // Double-submit/retry is rejected without a second record; deterministic D1.4 is resolved.
    const again = await call(app, owner, "POST", "/api/facts/1/resolve-conflict", { conflictId: conflict.id });
    expect(again.status).toBe(409);
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM documents WHERE household_id = 1 AND source = 'record' AND name LIKE 'record-conflict-pediatrician_phone-%'")!.n).toBe(1);
    expect(deterministicOutcomes(db)["D1.4"]).toBe("pass");
  });
});
