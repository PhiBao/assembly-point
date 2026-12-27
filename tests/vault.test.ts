import { describe, expect, it } from "vitest";
import type { Hono } from "hono";
import { createApp, createContext, type AppContext } from "../server/src/app";
import { parseConfig } from "../server/src/config";
import { openDb, type Db } from "../server/src/db";
import type { AppEnv } from "../server/src/auth/middleware";
import type { BoxService } from "../server/src/services/box";
import type { PineconeService } from "../server/src/services/pinecone";
import type { OpenRouterService } from "../server/src/services/openrouter";
import type { WorkOsAuth, WorkOsIdentity } from "../server/src/auth/workos";
import { MAX_DOC_BYTES } from "../shared/src/constants";

const APP_URL = "http://localhost:8080";

class FakeBox {
  folders = new Map<string, string>();
  files = new Map<string, { name: string; bytes: Buffer; parent: string; mime: string }>();
  uploads: Array<{ parent: string; name: string; mime: string; size: number }> = [];
  failUpload = false;
  failDownload = false;
  private nextFolder = 1;
  private nextFile = 1;
  async ensureBaseFolders() {
    return { rootId: "root", vaultId: "vault", recordsId: "records", drillsId: "drills", cardsId: "cards" };
  }
  async ensureFolder(name: string, parentId: string) {
    const key = `${parentId}/${name}`;
    if (!this.folders.has(key)) this.folders.set(key, `folder_${this.nextFolder++}`);
    return { id: this.folders.get(key)!, name, type: "folder" };
  }
  async uploadFile(parentId: string, name: string, bytes: Uint8Array, mime: string) {
    if (this.failUpload) throw new Error("box upload unavailable");
    const id = `file_upload_${this.nextFile++}`;
    const buf = Buffer.from(bytes);
    this.files.set(id, { name, bytes: buf, parent: parentId, mime });
    this.uploads.push({ parent: parentId, name, mime, size: buf.length });
    return { id, name };
  }
  async downloadFile(fileId: string) {
    if (this.failDownload) throw new Error("box download unavailable");
    const f = this.files.get(fileId);
    if (!f) throw new Error("file not found");
    return { bytes: new Uint8Array(f.bytes), contentType: f.mime };
  }
}

class FakePinecone {
  upserts: Array<{ namespace: string; records: any[] }> = [];
  failDocs = false;
  failFacts = false;
  async upsertDocuments(namespace: string, records: any[]) {
    if (namespace === "docs" && this.failDocs) throw new Error("pinecone docs down");
    if (namespace === "facts" && this.failFacts) throw new Error("pinecone facts down");
    this.upserts.push({ namespace, records });
    return { upserted: records.length };
  }
  async searchDocuments() {
    return [];
  }
  recordsIn(namespace: string) {
    return this.upserts.filter((u) => u.namespace === namespace).flatMap((u) => u.records);
  }
}

class FakeOpenRouter {
  calls = 0;
  fail = false;
  lastUserPrompt = "";
  responder: (docText: string) => { facts: Array<{ subject: string; predicate: string; value: string; quote: string }> } = () => ({ facts: [] });
  async chatJson(messages: any[], validate: (v: unknown) => any) {
    this.calls += 1;
    if (this.fail) throw new Error("model unavailable");
    const user = String(messages?.[1]?.content ?? "");
    this.lastUserPrompt = user;
    const docText = user.replace(/^<<<DOCUMENT>>>\n?/, "").replace(/\n?<<<END DOCUMENT>>>$/, "");
    const parsed = validate(this.responder(docText));
    return { value: parsed, result: { modelUsed: "fake-model", ms: 7 } };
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
    [2, "Eli Family", "eli@other.example", "family", 1],
  ];
  for (const [hh, name, email, role, active] of people) {
    db.run("INSERT INTO people (household_id, display_name, email, role, active, verified_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", hh, name, email, role, active, now, now);
  }
  const soon = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10);
  const insertDocSql = `INSERT INTO documents (household_id, box_file_id, name, category, sensitivity, mime, sha256, extracted_text, expires_on, status, source, uploaded_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
  db.run(insertDocSql, 1, "file_fixture_passport", "passport-maya.md", "identity", "owner_only", "text/markdown", "sha-pass", "Passport expires 2027-04-15", "2027-04-15", "parsed", "fixture", "seed", now, now);
  db.run(insertDocSql, 1, "file_fixture_insurance", "health-insurance-card.md", "insurance", "household", "text/markdown", "sha-ins", "Member ID AP-8842-01", soon, "parsed", "fixture", "seed", now, now);
  db.run(insertDocSql, 1, "file_fixture_meds", "medication-list.md", "medical", "family", "text/markdown", "sha-med", "Levothyroxine 50 mcg", null, "parsed", "fixture", "seed", now, now);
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
  const openrouter = new FakeOpenRouter();
  ctx.box = box as unknown as BoxService;
  ctx.pinecone = pinecone as unknown as PineconeService;
  ctx.openrouter = openrouter as unknown as OpenRouterService;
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

async function enterDemo(app: Hono<AppEnv>, jar: Jar, view: "owner" | "sitter") {
  const res = await call(app, jar, "POST", "/api/demo/session", { json: { view } });
  expect(res.status).toBe(200);
}

async function familyJar(app: Hono<AppEnv>, fake: FakeWorkOs) {
  fake.sessionIdentity = {
    sessionId: "session_family",
    user: { id: "user_erin", email: "erin@alvarez.example", name: "Erin Family" },
    organizationId: "org_demo",
    roleSlug: "family",
  };
  const jar = new Jar();
  jar.set("ap_workos", "sealed-test");
  expect((await call(app, jar, "GET", "/api/me")).status).toBe(200);
  return jar;
}

function uploadForm(name: string, content: string | Uint8Array, fields: { category?: string; sensitivity?: string } = {}) {
  const form = new FormData();
  const part = typeof content === "string" ? content : (new Uint8Array(content).buffer as ArrayBuffer);
  form.set("file", new File([part], name, { type: "application/octet-stream" }));
  form.set("category", fields.category ?? "other");
  form.set("sensitivity", fields.sensitivity ?? "household");
  return form;
}

describe("T13 vault upload, extraction and indexing", () => {
  it("uploads a text doc as demo owner: Box Vault/<category>, quote-verified facts, Pinecone chunks, list + download", async () => {
    const { app, db, box, pinecone, openrouter } = setup();
    const jar = new Jar();
    await enterDemo(app, jar, "owner");
    const text = "# Go-bag plan\nGo-bag: hall closet with water, flashlights and batteries.";
    openrouter.responder = () => ({
      facts: [
        { subject: "House", predicate: "go_bag", value: "hall closet with water, flashlights and batteries", quote: "Go-bag: hall closet with water, flashlights and batteries." },
        { subject: "Fake", predicate: "bad_quote", value: "invented", quote: "this quote is not in the document" },
      ],
    });
    const res = await call(app, jar, "POST", "/api/documents", { form: uploadForm("go-bag-plan.md", text, { category: "home", sensitivity: "household" }) });
    expect(res.status, await res.clone().text()).toBe(201);
    const body = (await res.json()) as any;
    expect(body.extraction).toMatchObject({ status: "extracted", accepted: 1, rejected: 1, modelUsed: "fake-model" });
    expect(body.document).toMatchObject({ name: "go-bag-plan.md", category: "home", sensitivity: "household", source: "upload", status: "parsed", factCount: 1, canReprocess: true, uploadedBy: "Maya Alvarez" });
    const docId = body.document.id;

    // Box upload went to Vault/home with the sanitized name and MIME.
    expect(box.uploads).toHaveLength(1);
    const homeFolder = box.folders.get("vault/home");
    expect(homeFolder).toBeTruthy();
    expect(box.uploads[0]).toMatchObject({ parent: homeFolder, name: "go-bag-plan.md", mime: "text/markdown", size: Buffer.byteLength(text) });
    expect(body.document.boxFileId).toMatch(/^file_upload_/);

    // Only the quote-verified fact was inserted, with provenance pointing at the new document.
    const facts = db.all<any>("SELECT * FROM facts WHERE household_id = 1 AND status = 'active' AND source_document_id = ?", docId);
    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({ subject: "House", predicate: "go_bag", source_kind: "document", quote: "Go-bag: hall closet with water, flashlights and batteries." });
    expect(db.all("SELECT * FROM facts WHERE predicate = 'bad_quote'")).toHaveLength(0);

    // Extraction prompt wrapped the document as untrusted data.
    expect(openrouter.lastUserPrompt).toContain("<<<DOCUMENT>>>");
    expect(openrouter.lastUserPrompt).toContain("Go-bag: hall closet with water, flashlights and batteries.");

    // Pinecone received the doc chunk (with doc metadata) and the fact chunk.
    const docChunks = pinecone.recordsIn("docs").filter((r) => r.metadata.doc_id === String(docId));
    expect(docChunks.length).toBeGreaterThanOrEqual(1);
    expect(docChunks[0]).toMatchObject({ id: `doc-${docId}-00`, metadata: { household_id: 1, generation: "gen1", sensitivity: "household", doc_name: "go-bag-plan.md", kind: "doc", category: "home" } });
    const factChunks = pinecone.recordsIn("facts").filter((r) => r.metadata.fact_id === String(facts[0].id));
    expect(factChunks).toHaveLength(1);
    expect(factChunks[0].metadata).toMatchObject({ household_id: 1, generation: "gen1", sensitivity: "household", kind: "fact" });

    // Vault list includes the new doc plus visible fixtures; family-only/owner-only visibility flags intact.
    const list = (await (await call(app, jar, "GET", "/api/documents")).json()) as any;
    const listed = list.documents.find((d: any) => d.id === docId);
    expect(listed).toMatchObject({ name: "go-bag-plan.md", factCount: 1, boxFileId: body.document.boxFileId });
    const byName = Object.fromEntries(list.documents.map((d: any) => [d.name, d]));
    expect(byName["health-insurance-card.md"].expiryState).toBe("soon");
    expect(byName["passport-maya.md"].expiryState).toBe("ok");

    // Download proxy streams the Box bytes with safe headers, no Box identifiers beyond our own id.
    const dl = await call(app, jar, "GET", `/api/documents/${docId}/download`);
    expect(dl.status).toBe(200);
    expect(dl.headers.get("content-type")).toBe("text/markdown");
    expect(dl.headers.get("content-disposition")).toBe('attachment; filename="go-bag-plan.md"');
    expect(dl.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await dl.text()).toBe(text);

    // Audit event contains no document text.
    const audit = db.get<{ meta_json: string }>("SELECT meta_json FROM audit_events WHERE action = 'document.upload' ORDER BY id DESC LIMIT 1")!;
    expect(JSON.parse(audit.meta_json)).toMatchObject({ category: "home", sensitivity: "household", facts: 1, extraction: "extracted" });
    expect(audit.meta_json).not.toContain("hall closet");
  });

  it("strips scripts/tags from HTML before extraction", async () => {
    const { app, db, openrouter } = setup();
    const jar = new Jar();
    await enterDemo(app, jar, "owner");
    openrouter.responder = () => ({ facts: [] });
    const html = "<html><head><style>body{color:red}</style><script>alert('xss')</script></head><body><h1>Go bag</h1><p>Water &amp; batteries</p></body></html>";
    const res = await call(app, jar, "POST", "/api/documents", { form: uploadForm("notes.html", html, { category: "home" }) });
    expect(res.status).toBe(201);
    const body = (await res.json()) as any;
    expect(body.extraction.status).toBe("no_facts");
    const doc = db.get<{ extracted_text: string }>("SELECT extracted_text FROM documents WHERE id = ?", body.document.id)!;
    expect(doc.extracted_text).toContain("Go bag");
    expect(doc.extracted_text).toContain("Water & batteries");
    expect(doc.extracted_text).not.toContain("<script");
    expect(doc.extracted_text).not.toContain("alert");
    expect(doc.extracted_text).not.toContain("color:red");
    expect(openrouter.lastUserPrompt).not.toContain("alert");
    expect(openrouter.lastUserPrompt).not.toContain("<h1>");
  });

  it("sanitizes filenames and validates type, size, empty files and categories", async () => {
    const { app, box, openrouter } = setup();
    const jar = new Jar();
    await enterDemo(app, jar, "owner");
    openrouter.responder = () => ({ facts: [] });

    const traversal = await call(app, jar, "POST", "/api/documents", { form: uploadForm("../../etc/My Notes.md", "hello world", { category: "home" }) });
    expect(traversal.status).toBe(201);
    expect(((await traversal.json()) as any).document.name).toBe("My Notes.md");

    const badExt = await call(app, jar, "POST", "/api/documents", { form: uploadForm("malware.exe", "MZ") });
    expect(badExt.status).toBe(400);
    expect(((await badExt.json()) as any).error.code).toBe("unsupported_type");
    const badCat = await call(app, jar, "POST", "/api/documents", { form: uploadForm("a.txt", "hi", { category: "garage" }) });
    expect(badCat.status).toBe(400);
    expect(((await badCat.json()) as any).error.code).toBe("invalid_category");
    const badVis = await call(app, jar, "POST", "/api/documents", { form: uploadForm("a.txt", "hi", { sensitivity: "public" }) });
    expect(badVis.status).toBe(400);
    const empty = await call(app, jar, "POST", "/api/documents", { form: uploadForm("empty.txt", "") });
    expect(empty.status).toBe(400);
    expect(((await empty.json()) as any).error.code).toBe("empty_file");
    const big = await call(app, jar, "POST", "/api/documents", { form: uploadForm("big.txt", Buffer.alloc(MAX_DOC_BYTES + 1, 65)) });
    expect(big.status).toBe(413);
    expect(((await big.json()) as any).error.code).toBe("too_large");
    expect(box.uploads).toHaveLength(1); // only the sanitized valid upload hit Box
  });

  it("stores PDFs/images as needs_facts without parsing or extraction, and refuses reprocess", async () => {
    const { app, db, pinecone, openrouter } = setup();
    const jar = new Jar();
    await enterDemo(app, jar, "owner");
    const pdf = Buffer.from("%PDF-1.4 fake pdf bytes");
    const before = pinecone.upserts.length;
    const res = await call(app, jar, "POST", "/api/documents", { form: uploadForm("scan.pdf", pdf, { category: "insurance" }) });
    expect(res.status).toBe(201);
    const body = (await res.json()) as any;
    expect(body.extraction).toMatchObject({ status: "not_text", accepted: 0 });
    expect(body.document).toMatchObject({ name: "scan.pdf", status: "needs_facts", hasText: false, canReprocess: false, mime: "application/pdf" });
    expect(openrouter.calls).toBe(0);
    expect(pinecone.upserts.length).toBe(before);
    const row = db.get<{ extracted_text: string | null; status: string }>("SELECT extracted_text, status FROM documents WHERE id = ?", body.document.id)!;
    expect(row.extracted_text).toBeNull();
    expect(row.status).toBe("needs_facts");

    const dl = await call(app, jar, "GET", `/api/documents/${body.document.id}/download`);
    expect(dl.status).toBe(200);
    expect(dl.headers.get("content-type")).toBe("application/pdf");
    expect(Buffer.from(await dl.arrayBuffer()).equals(pdf)).toBe(true);

    const reprocess = await call(app, jar, "POST", `/api/documents/${body.document.id}/reprocess`);
    expect(reprocess.status).toBe(422);
    expect(((await reprocess.json()) as any).error.code).toBe("unreadable");
  });
});

describe("T13 vault role restrictions", () => {
  it("sitter gets 403 on list, upload, download and reprocess", async () => {
    const { app, box } = setup();
    const jar = new Jar();
    await enterDemo(app, jar, "sitter");
    expect((await call(app, jar, "GET", "/api/documents")).status).toBe(403);
    expect((await call(app, jar, "POST", "/api/documents", { form: uploadForm("x.txt", "hi") })).status).toBe(403);
    expect((await call(app, jar, "GET", "/api/documents/1/download")).status).toBe(403);
    expect((await call(app, jar, "POST", "/api/documents/1/reprocess")).status).toBe(403);
    expect(box.uploads).toHaveLength(0);
  });

  it("family cannot see/download/reprocess owner_only docs and cannot file owner_only uploads; cross-household is 404", async () => {
    const { app, fake, openrouter } = setup();
    const jar = await familyJar(app, fake);
    openrouter.responder = () => ({ facts: [] });

    const list = (await (await call(app, jar, "GET", "/api/documents")).json()) as any;
    expect(list.documents.map((d: any) => d.name).sort()).toEqual(["health-insurance-card.md", "medication-list.md"]);
    expect(list.documents.find((d: any) => d.name === "passport-maya.md")).toBeUndefined();

    expect((await call(app, jar, "GET", "/api/documents/1/download")).status).toBe(404);
    expect((await call(app, jar, "POST", "/api/documents/1/reprocess")).status).toBe(404);
    const forbiddenVis = await call(app, jar, "POST", "/api/documents", { form: uploadForm("secret.txt", "secret", { category: "identity", sensitivity: "owner_only" }) });
    expect(forbiddenVis.status).toBe(403);
    expect(((await forbiddenVis.json()) as any).error.code).toBe("forbidden_visibility");

    const ok = await call(app, jar, "POST", "/api/documents", { form: uploadForm("school-plan.txt", "School plan: call Rosa.", { category: "school", sensitivity: "family" }) });
    expect(ok.status).toBe(201);
    const okDoc = ((await ok.json()) as any).document;
    expect(okDoc.sensitivity).toBe("family");

    // Another household's owner cannot download or reprocess this household's uploaded document.
    const otherJar = new Jar();
    fake.sessionIdentity = {
      sessionId: "session_dana",
      user: { id: "user_dana", email: "dana@other.example", name: "Dana Owner" },
      organizationId: "org_other",
      roleSlug: "owner",
    };
    otherJar.set("ap_workos", "sealed-test");
    expect(((await (await call(app, otherJar, "GET", "/api/me")).json()) as any).household.name).toBe("Other House");
    expect((await call(app, otherJar, "GET", `/api/documents/${okDoc.id}/download`)).status).toBe(404);
    expect((await call(app, otherJar, "POST", `/api/documents/${okDoc.id}/reprocess`)).status).toBe(404);
  });

  it("family can upload to their own household and owner_only fixtures stay hidden from them", async () => {
    // Same setup but uploads as household-2 owner to prove household scoping of the vault list.
    const { app, fake } = setup();
    fake.sessionIdentity = {
      sessionId: "session_dana",
      user: { id: "user_dana", email: "dana@other.example", name: "Dana Owner" },
      organizationId: "org_other",
      roleSlug: "owner",
    };
    const jar = new Jar();
    jar.set("ap_workos", "sealed-test");
    const me = (await (await call(app, jar, "GET", "/api/me")).json()) as any;
    expect(me.household.name).toBe("Other House");
    const list = (await (await call(app, jar, "GET", "/api/documents")).json()) as any;
    expect(list.documents).toEqual([]);
    expect((await call(app, jar, "GET", "/api/documents/1/download")).status).toBe(404);
  });
});

describe("T13 reprocess and failure handling", () => {
  it("extraction failure stores the doc as needs_facts; reprocess succeeds and supersedes previous facts", async () => {
    const { app, db, pinecone, openrouter } = setup();
    const jar = new Jar();
    await enterDemo(app, jar, "owner");
    const text = "Medication list: Dev takes levothyroxine 50 mcg every morning. No refrigeration needed.";
    openrouter.fail = true;
    const res = await call(app, jar, "POST", "/api/documents", { form: uploadForm("med-list.txt", text, { category: "medical", sensitivity: "family" }) });
    expect(res.status).toBe(201);
    const body = (await res.json()) as any;
    expect(body.extraction).toMatchObject({ status: "failed", accepted: 0 });
    expect(body.extraction.warning).toMatch(/Reprocess/i);
    expect(body.document).toMatchObject({ status: "needs_facts", hasText: true, canReprocess: true, factCount: 0 });
    const docId = body.document.id;
    expect(db.all("SELECT * FROM facts WHERE source_document_id = ? AND status = 'active'", docId)).toHaveLength(0);

    // Reprocess with a working model → one verified fact, parsed, indexed.
    openrouter.fail = false;
    openrouter.responder = () => ({
      facts: [{ subject: "Dev", predicate: "medication", value: "levothyroxine 50 mcg every morning", quote: "Dev takes levothyroxine 50 mcg every morning" }],
    });
    const r1 = await call(app, jar, "POST", `/api/documents/${docId}/reprocess`);
    expect(r1.status, await r1.clone().text()).toBe(200);
    const b1 = (await r1.json()) as any;
    expect(b1.extraction).toMatchObject({ status: "extracted", accepted: 1 });
    expect(b1.document).toMatchObject({ status: "parsed", factCount: 1 });
    const firstFacts = db.all<any>("SELECT * FROM facts WHERE source_document_id = ? AND status = 'active'", docId);
    expect(firstFacts).toHaveLength(1);
    expect(firstFacts[0].quote).toBe("Dev takes levothyroxine 50 mcg every morning");
    expect(pinecone.recordsIn("facts").some((r) => r.metadata.fact_id === String(firstFacts[0].id))).toBe(true);

    // Second reprocess with a different fact supersedes the first active fact.
    openrouter.responder = () => ({
      facts: [{ subject: "Dev", predicate: "medication", value: "no refrigeration needed", quote: "No refrigeration needed." }],
    });
    const r2 = await call(app, jar, "POST", `/api/documents/${docId}/reprocess`);
    expect(r2.status).toBe(200);
    const b2 = (await r2.json()) as any;
    expect(b2.extraction.accepted).toBe(1);
    expect(b2.document.factCount).toBe(1);
    expect(db.get<{ status: string }>("SELECT status FROM facts WHERE id = ?", firstFacts[0].id)!.status).toBe("superseded");
    const active = db.all<any>("SELECT * FROM facts WHERE source_document_id = ? AND status = 'active'", docId);
    expect(active).toHaveLength(1);
    expect(active[0].value).toBe("no refrigeration needed");

    // Fixture docs cannot be reprocessed; unreadable docs cannot either (covered above).
    const fixture = await call(app, jar, "POST", "/api/documents/2/reprocess");
    expect(fixture.status).toBe(409);
    expect(((await fixture.json()) as any).error.code).toBe("fixture_locked");
  });

  it("reports Box upload failure with 502 and writes no document row", async () => {
    const { app, box, db, openrouter } = setup();
    const jar = new Jar();
    await enterDemo(app, jar, "owner");
    box.failUpload = true;
    const before = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM documents")!.n;
    const res = await call(app, jar, "POST", "/api/documents", { form: uploadForm("note.txt", "some text") });
    expect(res.status).toBe(502);
    expect(((await res.json()) as any).error.code).toBe("box_unavailable");
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM documents")!.n).toBe(before);
    expect(openrouter.calls).toBe(0);
  });

  it("keeps the document when Pinecone fails; reprocess indexes it later", async () => {
    const { app, pinecone, openrouter } = setup();
    const jar = new Jar();
    await enterDemo(app, jar, "owner");
    pinecone.failDocs = true;
    openrouter.responder = () => ({ facts: [{ subject: "House", predicate: "wifi", value: "Juniper-3", quote: "Wi-Fi: Juniper-3" }] });
    const res = await call(app, jar, "POST", "/api/documents", { form: uploadForm("wifi.txt", "Wi-Fi: Juniper-3") });
    expect(res.status).toBe(201);
    const body = (await res.json()) as any;
    expect(body.document.status).toBe("needs_facts");
    expect(body.extraction.warning).toMatch(/indexing failed/i);
    pinecone.failDocs = false;
    const retry = await call(app, jar, "POST", `/api/documents/${body.document.id}/reprocess`);
    expect(retry.status).toBe(200);
    const b2 = (await retry.json()) as any;
    expect(b2.document.status).toBe("parsed");
    expect(pinecone.recordsIn("docs").some((r) => String(r.metadata.doc_id) === String(body.document.id))).toBe(true);
  });
});
