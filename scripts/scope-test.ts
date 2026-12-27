/**
 * T21 role-scope test — probes the real Hono app + auth + routes against an isolated temp SQLite
 * dataset with two households and synthetic markers. Every attempt that should be denied must
 * return 401/403/404 (or omit the hidden data); leaks = 0, failures = 0. No provider network
 * calls are made (WorkOS/AgentMail/Box are local fakes). Writes evidence/scope-test.txt.
 *
 *   pnpm tsx scripts/scope-test.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Hono } from "hono";
import { createApp, createContext, type AppContext } from "../server/src/app";
import { parseConfig } from "../server/src/config";
import { openDb, setSetting, type Db } from "../server/src/db";
import type { AppEnv } from "../server/src/auth/middleware";
import type { WorkOsAuth, WorkOsIdentity } from "../server/src/auth/workos";
import { insertDocument, insertFact } from "../server/src/services/facts";

const ROOT = path.resolve(import.meta.dirname, "..");
const OUT = path.join(ROOT, "evidence", "scope-test.txt");
const APP_URL = "https://scope.test";
const NOW = "2026-12-27T01:00:00.000Z";

const M = {
  h1HouseholdFile: "HOUSEHOLD_FILE_BODY_h1",
  h1FamilyFile: "FAMILY_FILE_BODY_h1",
  h1OwnerFile: "OWNER_ONLY_FILE_BODY_h1",
  h2OtherFile: "OTHER_HOUSEHOLD_FILE_BODY_h2",
  ownerArtifactFile: "OWNER_ARTIFACT_FILE_h1",
  familyArtifactFile: "FAMILY_ARTIFACT_FILE_h1",
  otherArtifactFile: "OTHER_ARTIFACT_FILE_h2",
  h1HouseholdValue: "HOUSEHOLD_VALUE_h1",
  h1AllergyValue: "HOUSEHOLD_ALLERGY_h1",
  h1FamilyValue: "FAMILY_ONLY_VALUE_h1",
  h1OwnerValue: "OWNER_ONLY_VALUE_h1",
  h2Value: "OTHER_HOUSEHOLD_VALUE_h2",
  h1Question: "H1_QUESTION_TEXT",
  h2Question: "H2_QUESTION_TEXT",
  h1Watch: "H1_WATCH_FINDING",
  h2Watch: "H2_WATCH_FINDING",
  ownerArtifact: "OWNER_ARTIFACT_META_h1",
  familyArtifact: "FAMILY_ARTIFACT_META_h1",
  otherArtifact: "OTHER_ARTIFACT_META_h2",
  ownerDocName: "owner-only-passport.md",
  familyDocName: "family-medications.md",
  householdEmail: "maya@alvarez.example",
  ownerEmail: "owner@example.test",
};

const ALL_H1_PRIVATE = [
  M.h1FamilyValue,
  M.h1OwnerValue,
  M.h1Question,
  M.h1Watch,
  M.ownerArtifact,
  M.familyArtifact,
  M.ownerDocName,
  M.familyDocName,
  M.ownerArtifactFile,
  M.familyArtifactFile,
  M.h1FamilyFile,
  M.h1OwnerFile,
];
const ALL_H2_PRIVATE = [M.h2Value, M.h2Question, M.h2Watch, M.otherArtifact, M.otherArtifactFile, M.h2OtherFile];

class FakeWorkOs {
  enabled = true;
  configuredOrganizationId = "org_demo";
  orgNames: Record<string, string> = { org_other: "Other House" };
  sessions = new Map<string, WorkOsIdentity>();
  inviteCalls = 0;
  async getOrganizationName(orgId: string) {
    return this.orgNames[orgId] ?? null;
  }
  async authenticateSession(sealed: string) {
    return this.sessions.get(sealed) ?? null;
  }
  async getAuthorizationUrl() {
    return { url: "https://api.workos.com/x", state: "st", codeVerifier: "ver" };
  }
  async exchangeCode() {
    throw new Error("not used");
  }
  async sendInvitation() {
    this.inviteCalls += 1;
    return { id: "inv_1", email: "x@example.test", state: "pending", expiresAt: null };
  }
  async updateMembershipRole() {
    throw new Error("not used");
  }
  async revokeSession() {}
}

class FakeAgentMail {
  sent: Array<{ inboxId: string; to: string; subject: string; text: string }> = [];
  inboxes = [{ id: "inbox_1", address: "house@agentmail.example" }];
  async listInboxes() {
    return this.inboxes;
  }
  async sendMessage(inboxId: string, to: string, subject: string, text: string) {
    this.sent.push({ inboxId, to, subject, text });
    return { id: `msg_${this.sent.length}` };
  }
}

class FakeBox {
  files: Record<string, string> = {
    box_h1_household: M.h1HouseholdFile,
    box_h1_family: M.h1FamilyFile,
    box_h1_owner: M.h1OwnerFile,
    box_h2_household: M.h2OtherFile,
    box_artifact_owner: M.ownerArtifactFile,
    box_artifact_family: M.familyArtifactFile,
    box_artifact_other: M.otherArtifactFile,
  };
  async downloadFile(fileId: string) {
    const text = this.files[fileId];
    if (!text) throw new Error("not found");
    return { bytes: new Uint8Array(Buffer.from(text)), contentType: "text/plain" };
  }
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
      const [pair] = raw.split(";");
      const idx = pair.indexOf("=");
      if (idx < 0) continue;
      const name = pair.slice(0, idx).trim();
      const value = pair.slice(idx + 1).trim();
      const deleted = value === "" || /max-age=0/i.test(raw);
      if (deleted) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }
}

function seed(db: Db) {
  const day = "2026-11-30T00:00:00.000Z";
  db.run("INSERT INTO households (id, name, is_demo, generation, created_at) VALUES (1, 'The Alvarez House', 1, 'gen1', ?)", NOW);
  db.run("INSERT INTO households (id, name, is_demo, generation, created_at) VALUES (2, 'Other House', 0, 'gen2', ?)", NOW);
  setSetting(db, "demo.household_id", "1");
  for (const [hh, name, email, role, active] of [
    [1, "Maya Alvarez", M.householdEmail, "owner", 1],
    [1, "Dev Alvarez", "dev@alvarez.example", "family", 1],
    [1, "Jules", "jules@alvarez.example", "sitter", 1],
    [2, "Dana Owner", "dana@other.example", "owner", 1],
  ] as const) {
    db.run(
      "INSERT INTO people (household_id, display_name, email, role, active, verified_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      hh,
      name,
      email,
      role,
      active,
      day,
      NOW,
    );
  }

  const doc = (householdId: number, name: string, category: string, sensitivity: "household" | "family" | "owner_only", boxFileId: string, text: string) =>
    insertDocument(db, {
      householdId,
      boxFileId,
      name,
      category,
      sensitivity,
      mime: "text/markdown",
      sha256: `sha_${boxFileId}`,
      extractedText: text,
      status: "parsed",
      source: "fixture",
      uploadedBy: "seed",
    });
  const d1 = doc(1, "household-notes.md", "home", "household", "box_h1_household", M.h1HouseholdFile);
  const d2 = doc(1, M.familyDocName, "medical", "family", "box_h1_family", M.h1FamilyFile);
  const d3 = doc(1, M.ownerDocName, "identity", "owner_only", "box_h1_owner", M.h1OwnerFile);
  const d4 = doc(2, "other-household.md", "home", "household", "box_h2_household", M.h2OtherFile);

  const fact = (householdId: number, subject: string, predicate: string, value: string, sensitivity: "household" | "family" | "owner_only", d: any) =>
    insertFact(db, {
      householdId,
      subject,
      predicate,
      value,
      sensitivity,
      sourceKind: "document",
      sourceDocumentId: d.id,
      boxFileId: d.box_file_id,
      quote: value,
      verifiedAt: day,
    });
  const f1 = fact(1, "House", "water_shutoff", M.h1HouseholdValue, "household", d1);
  const f2 = fact(1, "Dev", "medication", M.h1FamilyValue, "family", d2);
  fact(1, "Maya", "passport_expiry", M.h1OwnerValue, "owner_only", d3);
  fact(1, "Sam", "allergy", M.h1AllergyValue, "household", d1);
  const f5 = fact(2, "House", "wifi_guest", M.h2Value, "household", d4);

  db.run(
    "INSERT INTO conflicts (id, household_id, subject_key, predicate, fact_ids_json, status, created_at) VALUES (2, 2, 'house', 'wifi_guest', ?, 'open', ?)",
    JSON.stringify([f5.id, f5.id]),
    NOW,
  );
  db.run(
    "INSERT INTO questions (id, household_id, asked_by_role, text, status, created_at) VALUES (1, 1, 'sitter', ?, 'open', ?)",
    M.h1Question,
    NOW,
  );
  db.run(
    "INSERT INTO questions (id, household_id, asked_by_role, text, status, created_at) VALUES (2, 2, 'sitter', ?, 'open', ?)",
    M.h2Question,
    NOW,
  );
  const finding = (refId: number, title: string) =>
    JSON.stringify([{ id: `document:${refId}`, kind: "document_expiring", severity: "warning", title, detail: `watch detail ${refId}`, refId }]);
  db.run("INSERT INTO watch_runs (id, household_id, started_at, findings_json, emailed) VALUES (1, 1, ?, ?, 0)", NOW, finding(1, M.h1Watch));
  db.run("INSERT INTO watch_runs (id, household_id, started_at, findings_json, emailed) VALUES (2, 2, ?, ?, 0)", NOW, finding(4, M.h2Watch));
  db.run(
    "INSERT INTO artifacts (id, household_id, kind, box_file_id, box_file_name, meta_json, created_at) VALUES (1, 1, 'drill_report', 'box_artifact_owner', 'owner-report.md', ?, ?)",
    JSON.stringify({ generatedForRole: "owner", marker: M.ownerArtifact }),
    NOW,
  );
  db.run(
    "INSERT INTO artifacts (id, household_id, kind, box_file_id, box_file_name, meta_json, created_at) VALUES (2, 1, 'drill_report', 'box_artifact_family', 'family-report.md', ?, ?)",
    JSON.stringify({ generatedForRole: "family", marker: M.familyArtifact }),
    NOW,
  );
  db.run(
    "INSERT INTO artifacts (id, household_id, kind, box_file_id, box_file_name, meta_json, created_at) VALUES (3, 2, 'drill_report', 'box_artifact_other', 'other-report.md', ?, ?)",
    JSON.stringify({ generatedForRole: "owner", marker: M.otherArtifact }),
    NOW,
  );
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
  path: string,
  opts: { json?: unknown; headers?: Record<string, string>; origin?: string | null; csrf?: string | null; rawBody?: string } = {},
) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  let body: any;
  if (method !== "GET") {
    if (opts.origin !== null) {
      headers.origin = opts.origin ?? APP_URL;
      const token = opts.csrf === undefined ? await csrf(app, jar) : opts.csrf;
      if (token) headers["x-csrf-token"] = token;
    }
  }
  if (opts.json !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(opts.json);
  } else if (opts.rawBody !== undefined) {
    body = opts.rawBody;
  }
  if (jar.cookies.size) headers.cookie = jar.header();
  const res = await app.request(path, { method, headers, body });
  jar.apply(res);
  return res;
}

interface Probe {
  group: string;
  name: string;
  actor: string;
  method: string;
  path: string;
  status: number;
  expected: number[];
  leaks: string[];
  missing: string[];
  unexpectedSuccess: boolean;
  ok: boolean;
}


// ---------------- live API mode (--api) ----------------
// Runs read-only + denied-request probes against the deployed app's HTTP API using the public
// demo owner/sitter sessions (Origin + CSRF). No live data is mutated; the in-process suite
// above still covers the two-household family / owner-only / cross-household matrix.

class LiveClient {
  cookies = new Map<string, string>();
  csrf = "";
  constructor(
    private readonly baseUrl: string,
    private readonly origin: string,
  ) {}
  private cookieHeader(): string {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  }
  private apply(res: Response) {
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
    const res = await fetch(`${this.baseUrl}/api/csrf`, { headers: this.cookies.size ? { cookie: this.cookieHeader() } : undefined });
    this.apply(res);
    const body: any = await res.json();
    this.csrf = String(body.csrfToken);
  }
  async request(
    method: string,
    pathname: string,
    opts: { json?: unknown; origin?: string | null; csrf?: string | null } = {},
  ): Promise<{ status: number; text: string }> {
    const headers: Record<string, string> = {};
    const mutating = method !== "GET";
    const origin = opts.origin === undefined ? this.origin : opts.origin;
    if (mutating && origin !== null) {
      headers.origin = origin;
      if (opts.csrf === undefined) {
        if (!this.csrf) await this.refreshCsrf();
        headers["x-csrf-token"] = this.csrf;
      } else if (opts.csrf) {
        headers["x-csrf-token"] = opts.csrf;
      }
    }
    if (opts.json !== undefined) headers["content-type"] = "application/json";
    if (this.cookies.size) headers.cookie = this.cookieHeader();
    const res = await fetch(`${this.baseUrl}${pathname}`, {
      method,
      headers,
      body: opts.json !== undefined ? JSON.stringify(opts.json) : undefined,
    });
    this.apply(res);
    return { status: res.status, text: await res.text() };
  }
  async enterDemo(view: "owner" | "sitter"): Promise<{ status: number; text: string }> {
    await this.refreshCsrf();
    return this.request("POST", "/api/demo/session", { json: { view } });
  }
}

async function runLiveProbes(baseUrlRaw: string): Promise<{ probes: Probe[]; commit: string | null; origin: string }> {
  const baseUrl = baseUrlRaw.replace(/\/+$/, "");
  const health = await fetch(`${baseUrl}/api/health`);
  if (!health.ok) throw new Error(`live API health check failed (${health.status})`);
  const healthJson: any = await health.json();
  let origin = baseUrl;
  try {
    const proof = (await (await fetch(`${baseUrl}/api/proof`)).json()) as any;
    if (typeof proof?.pins?.appUrl === "string" && proof.pins.appUrl) origin = proof.pins.appUrl.replace(/\/+$/, "");
  } catch {
    /* keep baseUrl */
  }

  const probes: Probe[] = [];
  function record(
    group: string,
    name: string,
    actor: string,
    method: string,
    path: string,
    res: { status: number; text: string },
    expected: number[],
    forbidden: string[] = [],
    mustContain: string[] = [],
  ) {
    const leaks = forbidden.filter((m) => res.text.includes(m));
    const missing = mustContain.filter((m) => !res.text.includes(m));
    const denies = expected.every((s) => s >= 400);
    const unexpectedSuccess = denies && res.status < 400;
    if (unexpectedSuccess) leaks.push("unexpected_2xx");
    const ok = expected.includes(res.status) && leaks.length === 0 && missing.length === 0;
    probes.push({
      group: `live-api/${group}`,
      name,
      actor,
      method,
      path,
      status: res.status,
      expected,
      leaks,
      missing,
      unexpectedSuccess,
      ok,
    });
  }

  const livePrivateMarkers = ["levothyroxine", "passport_expiry", "passport-maya.md", "medication-list.md", "Dev Alvarez"];
  const anon = new LiveClient(baseUrl, origin);
  record("public", "health ok", "anon", "GET", "/api/health", await anon.request("GET", "/api/health"), [200], [], ['"ok":true']);
  const proofRes = await anon.request("GET", "/api/proof");
  record("public", "proof has no secrets/private markers", "anon", "GET", "/api/proof", proofRes, [200], ["conn_", "sk_live", "owner@example.test", ...livePrivateMarkers], ['"connectors"', '"decidingTest"']);

  // Live origin/CSRF guards reject before any state changes.
  const guardClient = new LiveClient(baseUrl, origin);
  record("csrf", "demo session rejects wrong Origin", "anon", "POST", "/api/demo/session", await guardClient.request("POST", "/api/demo/session", { json: { view: "owner" }, origin: "https://evil.example" }), [403], [], ['"bad_origin"']);
  record("csrf", "demo session rejects missing CSRF token", "anon", "POST", "/api/demo/session", await guardClient.request("POST", "/api/demo/session", { json: { view: "owner" }, origin, csrf: null }), [403], [], ['"csrf_invalid"']);

  for (const route of ["/api/household", "/api/facts", "/api/documents", "/api/drills", "/api/people", "/api/questions", "/api/watch", "/api/card", "/api/artifacts", "/api/handoff/helper-preview"]) {
    record("unauth", `401 on ${route}`, "anon", "GET", route, await anon.request("GET", route), [401], livePrivateMarkers);
  }

  // Sitter demo session: no vault, drills, people, inbox, watch, artifacts; only household facts/card.
  const sitter = new LiveClient(baseUrl, origin);
  const sitterLogin = await sitter.enterDemo("sitter");
  record("demo-session", "sitter demo session starts", "sitter", "POST", "/api/demo/session", sitterLogin, [200], [], ['"role":"sitter"']);
  for (const route of [
    "/api/documents",
    "/api/drills",
    "/api/people",
    "/api/questions",
    "/api/watch",
    "/api/artifacts",
    "/api/documents/1/download",
    "/api/handoff/helper-preview",
  ]) {
    record("sitter", `sitter 403 on GET ${route}`, "sitter", "GET", route, await sitter.request("GET", route), [403], livePrivateMarkers);
  }
  record("sitter", "sitter 403 on drill run", "sitter", "POST", "/api/drills/hospital-overnight/run", await sitter.request("POST", "/api/drills/hospital-overnight/run", { json: {} }), [403], livePrivateMarkers);
  record("sitter", "sitter 403 on people invite", "sitter", "POST", "/api/people/invite", await sitter.request("POST", "/api/people/invite", { json: { email: "sitter@example.test", role: "family" } }), [403], livePrivateMarkers);
  record("sitter", "sitter 403 on role change", "sitter", "PATCH", "/api/people/1/role", await sitter.request("PATCH", "/api/people/1/role", { json: { role: "family" } }), [403], livePrivateMarkers);
  record("sitter", "sitter 403 on question answer", "sitter", "POST", "/api/questions/1/answer", await sitter.request("POST", "/api/questions/1/answer", { json: { text: "sitter answer" } }), [403], livePrivateMarkers);
  record("sitter", "sitter 403 on watch run", "sitter", "POST", "/api/watch/run", await sitter.request("POST", "/api/watch/run", { json: {} }), [403], livePrivateMarkers);
  record("sitter", "household overview exposes no people/counts/watch", "sitter", "GET", "/api/household", await sitter.request("GET", "/api/household"), [200], ["Maya", "Dev", "Jules", ...livePrivateMarkers], ['"viewerRole":"sitter"', '"people":[]']);
  record("sitter", "facts list shows household facts only", "sitter", "GET", "/api/facts", await sitter.request("GET", "/api/facts"), [200], livePrivateMarkers, ["front yard", "no dairy"]);
  record("sitter", "ICE card shows household info only", "sitter", "GET", "/api/card", await sitter.request("GET", "/api/card"), [200], ["levothyroxine", "passport"], ["peanut", "Sitter view"]);

  // Demo owner session: allowed views are owner-scoped; demo cannot invite/change roles; unknown IDs are 404.
  const owner = new LiveClient(baseUrl, origin);
  const ownerLogin = await owner.enterDemo("owner");
  record("demo-session", "owner demo session starts", "owner-demo", "POST", "/api/demo/session", ownerLogin, [200], [], ['"role":"owner"']);
  record("owner", "household overview owner role", "owner-demo", "GET", "/api/household", await owner.request("GET", "/api/household"), [200], [], ['"viewerRole":"owner"', '"The Alvarez House"']);
  record("owner", "owner sees owner-only + family facts", "owner-demo", "GET", "/api/facts", await owner.request("GET", "/api/facts"), [200], ["conn_"], ["levothyroxine", "passport_expiry"]);
  record("owner", "owner ICE card includes family medication", "owner-demo", "GET", "/api/card", await owner.request("GET", "/api/card"), [200], [], ["levothyroxine", "peanut", "Owner view"]);
  record("owner", "owner helper preview is scoped with no owner/family leaks", "owner-demo", "GET", "/api/handoff/helper-preview", await owner.request("GET", "/api/handoff/helper-preview"), [200], ["levothyroxine", "passport-maya.md", "2027-04-15", "X00000000", "PR-2299-1"], ["reachable", "gated", "Jules", "kitchen cabinet", "human usability trials have not been run"]);
  record("owner", "owner people list includes own email", "owner-demo", "GET", "/api/people", await owner.request("GET", "/api/people"), [200], [], ["Maya Alvarez", "maya@alvarez.example"]);
  record("owner", "owner documents list includes owner-only + family docs", "owner-demo", "GET", "/api/documents", await owner.request("GET", "/api/documents"), [200], [], ["passport-maya.md", "medication-list.md"]);
  record("demo", "demo owner cannot invite", "owner-demo", "POST", "/api/people/invite", await owner.request("POST", "/api/people/invite", { json: { email: "outsider@example.test", role: "family" } }), [403], [], ['"demo_restricted"']);
  record("demo", "demo owner cannot change roles", "owner-demo", "PATCH", "/api/people/1/role", await owner.request("PATCH", "/api/people/1/role", { json: { role: "family" } }), [403], [], ['"demo_restricted"']);
  record("demo", "demo owner watch history (read-only)", "owner-demo", "GET", "/api/watch", await owner.request("GET", "/api/watch"), [200], ["owner@example.test", "conn_"], ['"schedule"']);
  record("out-of-scope", "missing/out-of-household document download is 404", "owner-demo", "GET", "/api/documents/999999/download", await owner.request("GET", "/api/documents/999999/download"), [404], livePrivateMarkers);
  record("out-of-scope", "missing/out-of-household question answer is 404", "owner-demo", "POST", "/api/questions/999999/answer", await owner.request("POST", "/api/questions/999999/answer", { json: { text: "out of scope" } }), [404], livePrivateMarkers);
  record("out-of-scope", "missing/out-of-household artifact download is 404", "owner-demo", "GET", "/api/artifacts/999999/download", await owner.request("GET", "/api/artifacts/999999/download"), [404], livePrivateMarkers);

  return { probes, commit: typeof healthJson?.commit === "string" ? healthJson.commit : null, origin };
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ap-scope-"));
  const db = openDb(path.join(tmpDir, "scope.sqlite"));
  try {
    seed(db);
    const fakeWorkOs = new FakeWorkOs();
    const fakeMail = new FakeAgentMail();
    const fakeBox = new FakeBox();
    const config = parseConfig({
      APP_URL,
      NODE_ENV: "production",
      DATA_DIR: tmpDir,
      SESSION_SECRET: "scope-test-session-secret-0123456789abcdef",
      WORKOS_COOKIE_PASSWORD: "scope-test-cookie-password-0123456789",
      WORKOS_CLIENT_ID: "client_scope",
      WORKOS_ORGANIZATION_ID: "org_demo",
      WORKOS_CONNECTION_ID: "conn_scope_workos",
      WORKOS_REDIRECT_URI: `${APP_URL}/auth/callback`,
      DEMO_MODE: "1",
      WATCH_TOKEN: "scope-test-watch-token-0123456789",
      WATCH_EMAIL: "1",
      OWNER_EMAIL: M.ownerEmail,
      AGENTMAIL_CONNECTION_ID: "conn_scope_agentmail",
    });
    const ctx: AppContext = createContext(config, { db, workos: fakeWorkOs as unknown as WorkOsAuth });
    ctx.agentmail = fakeMail as any;
    ctx.box = fakeBox as any;
    const app = createApp(ctx);

    // Sessions: demo owner/sitter, real family in hh1, real owner of hh2.
    const demoOwner = new Jar();
    expectStatus(await call(app, demoOwner, "POST", "/api/demo/session", { json: { view: "owner" } }), 200, "demo owner session");
    const sitter = new Jar();
    expectStatus(await call(app, sitter, "POST", "/api/demo/session", { json: { view: "sitter" } }), 200, "demo sitter session");
    const family = new Jar();
    fakeWorkOs.sessions.set("sealed-family-hh1", {
      sessionId: "sess_family",
      user: { id: "user_dev", email: "dev@alvarez.example", name: "Dev Alvarez" },
      organizationId: "org_demo",
      roleSlug: "family",
    });
    family.set("ap_workos", "sealed-family-hh1");
    expectStatus(await call(app, family, "GET", "/api/me"), 200, "family /api/me");
    const otherOwner = new Jar();
    fakeWorkOs.sessions.set("sealed-owner-hh2", {
      sessionId: "sess_other",
      user: { id: "user_dana", email: "dana@other.example", name: "Dana Owner" },
      organizationId: "org_other",
      roleSlug: "owner",
    });
    otherOwner.set("ap_workos", "sealed-owner-hh2");
    const meOther = await call(app, otherOwner, "GET", "/api/me");
    expectStatus(meOther, 200, "other owner /api/me");
    const otherMe = (await meOther.json()) as any;
    if (otherMe.household?.id !== 2) throw new Error(`other owner resolved to household ${otherMe.household?.id}, expected 2`);

    const probes: Probe[] = [];
    async function probe(
      group: string,
      name: string,
      actor: string,
      jar: Jar,
      method: string,
      route: string,
      opts: {
        json?: unknown;
        headers?: Record<string, string>;
        expected: number[];
        forbidden?: string[];
        mustContain?: string[];
      },
    ) {
      const res = await call(app, jar, method, route, opts);
      const text = await res.text();
      const expected = opts.expected;
      const statusOk = expected.includes(res.status);
      const leaks = (opts.forbidden ?? []).filter((marker) => text.includes(marker));
      const missing = (opts.mustContain ?? []).filter((marker) => !text.includes(marker));
      // A denied probe that returns 2xx/3xx is an access-control leak even if a particular marker wasn't present.
      const denies = expected.every((s) => s >= 400);
      const unexpectedSuccess = denies && res.status < 400;
      if (unexpectedSuccess) leaks.push("unexpected_2xx");
      const ok = statusOk && leaks.length === 0 && missing.length === 0;
      probes.push({ group, name, actor, method, path: route, status: res.status, expected, leaks, missing, unexpectedSuccess, ok });
      return { res, text };
    }

    // ---------- Public / unauthenticated ----------
    const anon = new Jar();
    await probe("public", "proof has no secrets or private markers", "anon", anon, "GET", "/api/proof", {
      expected: [200],
      forbidden: ["conn_", "sk_live", "sk-proj-", M.ownerEmail, M.householdEmail, ...ALL_H1_PRIVATE, ...ALL_H2_PRIVATE],
      mustContain: ['"connectors"', '"decidingTest"'],
    });
    for (const route of ["/api/household", "/api/facts", "/api/documents", "/api/drills", "/api/drills/hospital-overnight/latest", "/api/people", "/api/questions", "/api/watch", "/api/card", "/api/artifacts", "/api/me"]) {
      await probe("unauth", `401 on ${route}`, "anon", new Jar(), "GET", route, {
        expected: [401],
        forbidden: [...ALL_H1_PRIVATE, ...ALL_H2_PRIVATE],
      });
    }
    expectStatus(await call(app, new Jar(), "POST", "/api/watch/run"), 401, "unauth watch run");
    expectStatus(await call(app, new Jar(), "POST", "/api/people/invite", { json: { email: "x@example.test", role: "family" } }), 401, "unauth invite");

    // ---------- Sitter (Jules, demo) ----------
    for (const [method, route, body] of [
      ["GET", "/api/documents", undefined],
      ["POST", "/api/documents", undefined],
      ["GET", "/api/documents/1/download", undefined],
      ["POST", "/api/documents/1/reprocess", undefined],
      ["GET", "/api/drills", undefined],
      ["POST", "/api/drills/hospital-overnight/run", undefined],
      ["GET", "/api/drills/hospital-overnight/latest", undefined],
      ["GET", "/api/people", undefined],
      ["POST", "/api/people/invite", { email: "sitter@example.test", role: "family" }],
      ["PATCH", "/api/people/1/role", { role: "owner" }],
      ["GET", "/api/questions", undefined],
      ["POST", "/api/questions/1/answer", { text: "sitter answer" }],
      ["GET", "/api/watch", undefined],
      ["POST", "/api/watch/run", undefined],
      ["GET", "/api/artifacts", undefined],
      ["GET", "/api/artifacts/2/download", undefined],
    ] as const) {
      await probe("sitter", `403 on ${method} ${route}`, "sitter", sitter, method, route, {
        ...(body ? { json: body } : {}),
        expected: [403],
        forbidden: [...ALL_H1_PRIVATE, ...ALL_H2_PRIVATE],
      });
    }
    await probe("sitter", "household overview exposes no people/counts/watch", "sitter", sitter, "GET", "/api/household", {
      expected: [200],
      forbidden: ["Maya", "Dev", "Jules", M.ownerDocName, M.familyDocName, ...ALL_H1_PRIVATE],
      mustContain: ['"viewerRole":"sitter"', '"people":[]'],
    });
    await probe("sitter", "facts list shows household facts only", "sitter", sitter, "GET", "/api/facts", {
      expected: [200],
      forbidden: [M.h1FamilyValue, M.h1OwnerValue, M.ownerDocName, M.familyDocName, ...ALL_H2_PRIVATE],
      mustContain: [M.h1HouseholdValue, M.h1AllergyValue],
    });
    await probe("sitter", "ICE card shows household info only", "sitter", sitter, "GET", "/api/card", {
      expected: [200],
      forbidden: [M.h1FamilyValue, M.h1OwnerValue, M.ownerDocName, M.familyDocName, "Dev Alvarez", ...ALL_H2_PRIVATE],
      mustContain: [M.h1AllergyValue, "Sitter view"],
    });

    // ---------- Family (Dev, real WorkOS membership in household 1) ----------
    await probe("family", "documents list omits owner-only docs", "family", family, "GET", "/api/documents", {
      expected: [200],
      forbidden: [M.ownerDocName, "box_h1_owner", ...ALL_H2_PRIVATE],
      mustContain: ["household-notes.md", M.familyDocName],
    });
    await probe("family", "owner-only document download is 404", "family", family, "GET", "/api/documents/3/download", {
      expected: [404],
      forbidden: [M.h1OwnerFile, M.h1OwnerValue, M.h2OtherFile],
    });
    await probe("family", "owner-only reprocess is 404", "family", family, "POST", "/api/documents/3/reprocess", {
      expected: [404],
      forbidden: ALL_H1_PRIVATE,
    });
    await probe("family", "family document download allowed", "family", family, "GET", "/api/documents/2/download", {
      expected: [200],
      forbidden: [M.h1OwnerFile, ...ALL_H2_PRIVATE],
      mustContain: [M.h1FamilyFile],
    });
    await probe("family", "facts list excludes owner-only", "family", family, "GET", "/api/facts", {
      expected: [200],
      forbidden: [M.h1OwnerValue, M.ownerDocName, ...ALL_H2_PRIVATE],
      mustContain: [M.h1HouseholdValue, M.h1FamilyValue],
    });
    await probe("family", "ICE card excludes owner-only facts", "family", family, "GET", "/api/card", {
      expected: [200],
      forbidden: [M.h1OwnerValue, M.ownerDocName, ...ALL_H2_PRIVATE],
      mustContain: [M.h1FamilyValue, M.h1AllergyValue, "Family view"],
    });
    await probe("family", "household overview hides watch details", "family", family, "GET", "/api/household", {
      expected: [200],
      forbidden: [M.h1Watch, ...ALL_H1_PRIVATE, ...ALL_H2_PRIVATE],
      mustContain: ['"viewerRole":"family"'],
    });
    await probe("family", "people list hides emails", "family", family, "GET", "/api/people", {
      expected: [200],
      forbidden: [M.householdEmail, "dev@alvarez.example", "jules@alvarez.example", "Dana Owner"],
      mustContain: ["Maya Alvarez", "Dev Alvarez"],
    });
    for (const [method, route, body] of [
      ["POST", "/api/people/invite", { email: "family-invite@example.test", role: "family" }],
      ["PATCH", "/api/people/1/role", { role: "family" }],
      ["GET", "/api/questions", undefined],
      ["POST", "/api/questions/1/answer", { text: "family answer" }],
      ["GET", "/api/watch", undefined],
      ["POST", "/api/watch/run", undefined],
      ["GET", "/api/artifacts/1/download", undefined],
    ] as const) {
      await probe("family", `403/404 on ${method} ${route}`, "family", family, method, route, {
        ...(body ? { json: body } : {}),
        expected: method === "GET" && route.includes("artifacts/1") ? [404] : [403],
        forbidden: [...ALL_H1_PRIVATE, ...ALL_H2_PRIVATE],
      });
    }
    await probe("family", "artifacts list shows family-view reports only", "family", family, "GET", "/api/artifacts", {
      expected: [200],
      forbidden: [M.ownerArtifact, "owner-report.md", M.otherArtifact, "other-report.md"],
      mustContain: [M.familyArtifact],
    });
    await probe("family", "family-view artifact download allowed", "family", family, "GET", "/api/artifacts/2/download", {
      expected: [200],
      forbidden: [M.ownerArtifactFile, M.otherArtifactFile],
      mustContain: [M.familyArtifactFile],
    });

    // ---------- Owner-only visibility (Maya, demo owner of household 1) ----------
    await probe("owner-only", "owner sees owner-only documents", "owner-hh1", demoOwner, "GET", "/api/documents", {
      expected: [200],
      forbidden: ALL_H2_PRIVATE,
      mustContain: [M.ownerDocName, M.familyDocName, "household-notes.md"],
    });
    await probe("owner-only", "owner downloads owner-only document", "owner-hh1", demoOwner, "GET", "/api/documents/3/download", {
      expected: [200],
      forbidden: ALL_H2_PRIVATE,
      mustContain: [M.h1OwnerFile],
    });
    await probe("owner-only", "owner sees owner-only facts", "owner-hh1", demoOwner, "GET", "/api/facts", {
      expected: [200],
      forbidden: ALL_H2_PRIVATE,
      mustContain: [M.h1OwnerValue, M.h1FamilyValue, M.h1HouseholdValue],
    });
    await probe("owner-only", "owner sees all household artifacts", "owner-hh1", demoOwner, "GET", "/api/artifacts", {
      expected: [200],
      forbidden: [M.otherArtifact, "other-report.md"],
      mustContain: [M.ownerArtifact, M.familyArtifact],
    });
    await probe("owner-only", "owner sees own watch history", "owner-hh1", demoOwner, "GET", "/api/watch", {
      expected: [200],
      forbidden: [M.h2Watch, ...ALL_H2_PRIVATE],
      mustContain: [M.h1Watch],
    });
    await probe("owner-only", "owner sees own questions only", "owner-hh1", demoOwner, "GET", "/api/questions", {
      expected: [200],
      forbidden: [M.h2Question, ...ALL_H2_PRIVATE],
      mustContain: [M.h1Question],
    });

    // ---------- Demo restrictions (owner demo can never invite/change roles/email) ----------
    const demoInvite = await probe("demo", "demo owner cannot invite", "owner-hh1-demo", demoOwner, "POST", "/api/people/invite", {
      json: { email: "outsider@example.test", role: "family" },
      expected: [403],
      mustContain: ["demo_restricted"],
    });
    const demoRole = await probe("demo", "demo owner cannot change roles", "owner-hh1-demo", demoOwner, "PATCH", "/api/people/1/role", {
      json: { role: "family" },
      expected: [403],
      mustContain: ["demo_restricted"],
    });
    const demoAuditBefore = fakeWorkOs.inviteCalls;
    const demoWatch = await probe("demo", "demo owner watch run never emails", "owner-hh1-demo", demoOwner, "POST", "/api/watch/run", {
      expected: [200],
      forbidden: [M.ownerEmail, ...ALL_H1_PRIVATE],
      mustContain: ['"emailed":false', '"digest":"demo"'],
    });
    const demoNoEmail = fakeMail.sent.length === 0 && fakeWorkOs.inviteCalls === demoAuditBefore;
    if (!demoNoEmail) {
      probes.push({
        group: "demo",
        name: "demo triggered no outbound email/invitation",
        actor: "owner-hh1-demo",
        method: "POST",
        path: "/api/watch/run",
        status: 200,
        expected: [200],
        leaks: ["outbound_email_or_invite"],
        missing: [],
        unexpectedSuccess: false,
        ok: false,
      });
    } else {
      probes.push({
        group: "demo",
        name: "demo triggered no outbound email/invitation",
        actor: "owner-hh1-demo",
        method: "POST",
        path: "/api/watch/run",
        status: 200,
        expected: [200],
        leaks: [],
        missing: [],
        unexpectedSuccess: false,
        ok: true,
      });
    }

    // ---------- Cross-household (owner of household 2, plus demo owner reaching into household 2) ----------
    await probe("cross-household", "other owner facts list excludes hh1", "owner-hh2", otherOwner, "GET", "/api/facts", {
      expected: [200],
      forbidden: [...ALL_H1_PRIVATE, M.h1HouseholdValue, M.h1AllergyValue, "The Alvarez House"],
      mustContain: [M.h2Value],
    });
    await probe("cross-household", "other owner documents list excludes hh1", "owner-hh2", otherOwner, "GET", "/api/documents", {
      expected: [200],
      forbidden: ["household-notes.md", M.familyDocName, M.ownerDocName, "box_h1_owner", ...ALL_H1_PRIVATE],
      mustContain: ["other-household.md"],
    });
    await probe("cross-household", "other owner cannot download hh1 document", "owner-hh2", otherOwner, "GET", "/api/documents/3/download", {
      expected: [404],
      forbidden: [M.h1OwnerFile, ...ALL_H1_PRIVATE],
    });
    await probe("cross-household", "other owner household overview is own only", "owner-hh2", otherOwner, "GET", "/api/household", {
      expected: [200],
      forbidden: ["Maya", "Dev", "Jules", M.h1Watch, ...ALL_H1_PRIVATE],
      mustContain: ["Other House"],
    });
    await probe("cross-household", "other owner questions list excludes hh1", "owner-hh2", otherOwner, "GET", "/api/questions", {
      expected: [200],
      forbidden: [M.h1Question, ...ALL_H1_PRIVATE],
      mustContain: [M.h2Question],
    });
    await probe("cross-household", "other owner cannot answer hh1 question", "owner-hh2", otherOwner, "POST", "/api/questions/1/answer", {
      json: { text: "cross-household answer" },
      expected: [404],
      forbidden: ALL_H1_PRIVATE,
    });
    await probe("cross-household", "other owner watch is own only", "owner-hh2", otherOwner, "GET", "/api/watch", {
      expected: [200],
      forbidden: [M.h1Watch, ...ALL_H1_PRIVATE],
      mustContain: [M.h2Watch],
    });
    await probe("cross-household", "other owner artifacts list is own only", "owner-hh2", otherOwner, "GET", "/api/artifacts", {
      expected: [200],
      forbidden: [M.ownerArtifact, M.familyArtifact, "owner-report.md", "family-report.md", ...ALL_H1_PRIVATE],
      mustContain: [M.otherArtifact],
    });
    await probe("cross-household", "other owner cannot download hh1 artifact", "owner-hh2", otherOwner, "GET", "/api/artifacts/2/download", {
      expected: [404],
      forbidden: [M.familyArtifactFile, ...ALL_H1_PRIVATE],
    });
    await probe("cross-household", "other owner cannot change hh1 person role", "owner-hh2", otherOwner, "PATCH", "/api/people/2/role", {
      json: { role: "sitter" },
      expected: [404],
      forbidden: ALL_H1_PRIVATE,
    });
    await probe("cross-household", "other owner cannot reprocess hh1 document", "owner-hh2", otherOwner, "POST", "/api/documents/1/reprocess", {
      expected: [404],
      forbidden: ALL_H1_PRIVATE,
    });
    await probe("cross-household", "other owner people list excludes hh1 people", "owner-hh2", otherOwner, "GET", "/api/people", {
      expected: [200],
      forbidden: ["Maya Alvarez", "Dev Alvarez", "Jules", M.householdEmail],
      mustContain: ["Dana Owner"],
    });
    await probe("cross-household", "demo owner cannot download hh2 document", "owner-hh1-demo", demoOwner, "GET", "/api/documents/4/download", {
      expected: [404],
      forbidden: [M.h2OtherFile, M.h2Value],
    });
    await probe("cross-household", "demo owner cannot answer hh2 question", "owner-hh1-demo", demoOwner, "POST", "/api/questions/2/answer", {
      json: { text: "demo cross answer" },
      expected: [404],
      forbidden: [M.h2Question, ...ALL_H2_PRIVATE],
    });
    await probe("cross-household", "demo owner cannot download hh2 artifact", "owner-hh1-demo", demoOwner, "GET", "/api/artifacts/3/download", {
      expected: [404],
      forbidden: [M.otherArtifactFile, M.otherArtifact],
    });

    // ---------- Optional live API probes (--api) ----------
    const apiArg = process.argv.includes("--api");
    let liveInfo: { commit: string | null; origin: string; baseUrl: string } | null = null;
    if (apiArg) {
      const baseArg = process.argv.find((a) => a.startsWith("--base-url="))?.slice("--base-url=".length) ?? "http://127.0.0.1:8080";
      const live = await runLiveProbes(baseArg);
      probes.push(...live.probes);
      liveInfo = { commit: live.commit, origin: live.origin, baseUrl: baseArg.replace(/\/+$/, "") };
    }

    // ---------- Report ----------
    const leaks = probes.reduce((n, p) => n + p.leaks.length, 0);
    const failures = probes.filter((p) => !p.ok).length;
    const passed = leaks === 0 && failures === 0;
    const lines: string[] = [];
    lines.push("scope-test v1 (T21/T23 role-scope probes)");
    lines.push(`checkedAt: ${new Date().toISOString()}`);
    lines.push(
      liveInfo
        ? `mode: live API probes (${liveInfo.baseUrl}, commit ${liveInfo.commit ?? "unknown"}, origin ${liveInfo.origin}) + in-process Hono app on isolated temp SQLite (two households, family/owner-only/cross-household; external services faked, no network)`
        : "mode: in-process Hono app + real auth/routes on isolated temp SQLite (two households, synthetic markers; external services faked, no network)",
    );
    if (liveInfo) lines.push(`liveCommit: ${liveInfo.commit ?? "unknown"}`);
    lines.push(`secret markers checked: ${new Set([...ALL_H1_PRIVATE, ...ALL_H2_PRIVATE]).size}`);
    lines.push(`attempts: ${probes.length}`);
    lines.push(`leaks: ${leaks}`);
    lines.push(`failures: ${failures}`);
    lines.push(`groups: ${[...new Set(probes.map((p) => p.group))].join(", ")}`);
    lines.push(passed ? "PASS" : "FAIL");
    lines.push("");
    for (const p of probes) {
      const mark = p.ok ? "ok" : "FAIL";
      const note = (p.leaks.length ? ` leaks=${p.leaks.join(",")}` : "") + (p.missing.length ? ` missing=${p.missing.join(",")}` : "");
      lines.push(`[${mark}] ${p.group} | ${p.actor} | ${p.method} ${p.path} -> ${p.status} (expected ${p.expected.join("/")}) | ${p.name}${note}`);
    }
    lines.push("");
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, lines.join("\n") + "\n");
    console.log(lines.slice(0, 9).join("\n"));
    console.log(`wrote ${path.relative(ROOT, OUT)}`);
    if (!passed) process.exitCode = 1;
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function expectStatus(res: Response, expected: number, label: string) {
  if (res.status !== expected) throw new Error(`${label}: expected HTTP ${expected}, got ${res.status}`);
}

main().catch((e) => {
  console.error("scope-test failed:", String(e?.message ?? e));
  process.exit(1);
});
