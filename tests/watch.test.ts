import { describe, expect, it, vi } from "vitest";
import type { Hono } from "hono";
import { createApp, createContext, type AppContext } from "../server/src/app";
import { parseConfig } from "../server/src/config";
import { openDb, setSetting, type Db } from "../server/src/db";
import type { AppEnv } from "../server/src/auth/middleware";
import type { WorkOsAuth, WorkOsIdentity } from "../server/src/auth/workos";
import { insertDocument, insertFact, type HouseholdRow } from "../server/src/services/facts";
import {
  computeWatchFindings,
  latestWatchSummary,
  OPEN_QUESTION_AGE_HOURS,
  runWatchForHousehold,
} from "../server/src/services/watch";

const APP_URL = "http://localhost:8080";
const WATCH_TOKEN = "test-watch-token-0123456789";
const FIXED_NOW = new Date("2026-12-27T13:00:00.000Z");

class FakeWorkOs {
  enabled = true;
  configuredOrganizationId = "org_demo";
  orgNames: Record<string, string> = { org_other: "Our Real House" };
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

class FakeAgentMail {
  inboxes = [{ id: "inbox_1", address: "house@agentmail.example" }];
  sent: Array<{ inboxId: string; to: string; subject: string; text: string }> = [];
  failList = false;
  failSend = false;
  async listInboxes() {
    if (this.failList) throw new Error("agentmail list down");
    return this.inboxes;
  }
  async sendMessage(inboxId: string, to: string, subject: string, text: string) {
    if (this.failSend) throw new Error("agentmail send down");
    this.sent.push({ inboxId, to, subject, text });
    return { id: `msg_${this.sent.length}` };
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
  db.run("INSERT INTO households (id, name, is_demo, generation, created_at) VALUES (1, ?, 1, 'gen1', ?)", "The Alvarez House", now);
  db.run("INSERT INTO households (id, name, is_demo, generation, created_at) VALUES (2, ?, 0, 'gen2', ?)", "Our Real House", now);
  for (const [name, email, role, active] of [
    ["Maya Alvarez", "maya@alvarez.example", "owner", 1],
    ["Dev Alvarez", "dev@alvarez.example", "family", 1],
    ["Jules", "jules@alvarez.example", "sitter", 1],
  ] as const) {
    db.run(
      "INSERT INTO people (household_id, display_name, email, role, active, verified_at, created_at) VALUES (1, ?, ?, ?, ?, ?, ?)",
      name,
      email,
      role,
      active,
      now,
      now,
    );
  }
  setSetting(db, "demo.household_id", "1");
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
    WATCH_TOKEN,
    AGENTMAIL_CONNECTION_ID: "conn_agentmail",
    ...env,
  });
  const db = seedDb();
  const fakeWorkOs = new FakeWorkOs();
  const fakeMail = new FakeAgentMail();
  const ctx: AppContext = createContext(config, { db, workos: fakeWorkOs as unknown as WorkOsAuth });
  ctx.agentmail = fakeMail as any;
  const app: Hono<AppEnv> = createApp(ctx);
  return { app, ctx, db, fakeWorkOs, fakeMail };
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
  opts: { json?: unknown; headers?: Record<string, string>; origin?: string | null; csrf?: string | null } = {},
) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (method !== "GET" && opts.origin !== null) {
    headers.origin = opts.origin ?? APP_URL;
    const token = opts.csrf === undefined ? await csrf(app, jar) : opts.csrf;
    if (token) headers["x-csrf-token"] = token;
  }
  if (opts.json !== undefined) headers["content-type"] = "application/json";
  if (jar.cookies.size) headers.cookie = jar.header();
  const res = await app.request(path, { method, headers, body: opts.json !== undefined ? JSON.stringify(opts.json) : undefined });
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
    sessionId: "session_family",
    user: { id: "user_dev", email: "dev@example.test", name: "Dev" },
    organizationId: "org_demo",
    roleSlug: "family",
  };
  const jar = new Jar();
  jar.cookies.set("ap_workos", "sealed-test");
  expect((await call(app, jar, "GET", "/api/me")).status).toBe(200);
  return jar;
}

/** Populate household 1 with documents/facts/conflict/questions for watch checks. */
function addWatchFixtures(db: Db) {
  const doc = (name: string, category: string, expiresOn: string | null, sensitivity: "household" | "family" | "owner_only" = "household") =>
    insertDocument(db, {
      householdId: 1,
      boxFileId: `box_${name}`,
      name,
      category,
      sensitivity,
      mime: "text/markdown",
      sha256: `sha_${name}`,
      extractedText: `Private body text for ${name} that must never appear in watch findings.`,
      expiresOn,
      status: "parsed",
      source: "fixture",
      uploadedBy: "seed",
    });
  // 24 days out -> flagged; 73 days out -> not flagged; already expired -> flagged urgent.
  doc("renters-insurance.md", "insurance", "2027-01-20");
  doc("health-insurance-card.md", "insurance", "2027-03-10");
  doc("old-utility-bill.md", "utilities", "2026-12-01");
  // Passport is within 6 months -> flagged once via the fact (the doc with the same expiry is deduped).
  doc("passport-maya.md", "identity", "2027-05-01", "owner_only");
  doc("passport-dev.md", "identity", "2028-01-01", "owner_only");
  const med = doc("medication-list.md", "medical", null, "family");

  const fact = (subject: string, predicate: string, value: string, verifiedAt: string | null) =>
    insertFact(db, {
      householdId: 1,
      subject,
      predicate,
      value,
      sensitivity: "owner_only",
      sourceKind: "document",
      sourceDocumentId: med.id,
      boxFileId: med.box_file_id,
      quote: "quote",
      verifiedAt,
    });
  // Stale (>365d) + never verified -> flagged; fresh -> not flagged.
  fact("Henderson family", "emergency_contact", "(555) 010-6622", "2025-10-01T00:00:00.000Z");
  fact("Old Neighbor", "emergency_contact", "(555) 010-0000", null);
  fact("Rosa Alvarez", "emergency_contact", "(555) 010-5501", "2026-12-01T00:00:00.000Z");
  fact("Maya", "passport_expiry", "2027-05-01", "2026-12-01T00:00:00.000Z");
  fact("Dev", "passport_expiry", "2028-02-01", "2026-12-01T00:00:00.000Z");

  db.run(
    "INSERT INTO conflicts (household_id, subject_key, predicate, fact_ids_json, status, created_at) VALUES (1, 'sam', 'pediatrician_phone', '[1,2]', 'open', ?)",
    FIXED_NOW.toISOString(),
  );
  db.run(
    "INSERT INTO conflicts (household_id, subject_key, predicate, fact_ids_json, status, created_at) VALUES (1, 'sam', 'school', '[3,4]', 'resolved', ?)",
    FIXED_NOW.toISOString(),
  );
  // Old open question -> flagged; recent open and old answered -> not flagged.
  db.run(
    "INSERT INTO questions (household_id, asked_by_role, text, status, created_at) VALUES (1, 'sitter', 'SECRET-QUESTION-TEXT-xyz', 'open', ?)",
    "2026-12-25T09:00:00.000Z",
  );
  db.run(
    "INSERT INTO questions (household_id, asked_by_role, text, status, created_at) VALUES (1, 'sitter', 'Recent question', 'open', ?)",
    "2026-12-27T00:00:00.000Z",
  );
  db.run(
    "INSERT INTO questions (household_id, asked_by_role, text, status, created_at, answered_at) VALUES (1, 'sitter', 'Old answered', 'answered', ?, ?)",
    "2026-12-20T09:00:00.000Z",
    "2026-12-20T10:00:00.000Z",
  );
}

function householdRow(db: Db, id: number): HouseholdRow {
  return db.get<HouseholdRow>("SELECT * FROM households WHERE id = ?", id)!;
}

describe("T20 readiness watch — findings", () => {
  it("finds expiring documents, passports, stale contacts, open conflicts and stale open questions with safe metadata", () => {
    const { db } = setup();
    addWatchFixtures(db);
    const findings = computeWatchFindings(db, 1, FIXED_NOW);
    const byKind = (kind: string) => findings.filter((f) => f.kind === kind);

    // Documents within 60 days: 24-day doc + already-expired doc.
    expect(byKind("document_expiring").map((f) => f.detail)).toEqual([
      "old-utility-bill.md · expires 2026-12-01",
      "renters-insurance.md · expires 2027-01-20",
    ]);
    expect(byKind("document_expiring").find((f) => f.refId === 3)?.severity).toBe("urgent");
    expect(byKind("document_expiring").find((f) => f.refId === 1)?.daysLeft).toBe(24);

    // Passport within 6 months once (fact wins; duplicate document expiry is deduped); 2028 passport ignored.
    const passports = byKind("passport_expiry");
    expect(passports).toHaveLength(1);
    expect(passports[0]).toMatchObject({ id: "passport:fact:4", severity: "warning", daysLeft: 125 });
    expect(passports[0].detail).toContain("2027-05-01");

    // Contacts: stale Henderson + never-verified Old Neighbor; fresh Rosa ignored.
    const contacts = byKind("contact_stale");
    expect(contacts).toHaveLength(2);
    expect(contacts.map((f) => f.detail).join(" | ")).toContain("Henderson family · last verified 2025-10-01");
    expect(contacts.map((f) => f.detail).join(" | ")).toContain("Old Neighbor · never verified");
    expect(contacts.some((f) => f.detail.includes("Rosa"))).toBe(false);

    // Open conflict only (resolved conflict ignored).
    expect(byKind("open_conflict")).toHaveLength(1);
    expect(byKind("open_conflict")[0].detail).toContain("pediatrician phone");

    // Open question older than 24h only; text never copied.
    const questions = byKind("open_question");
    expect(questions).toHaveLength(1);
    expect(questions[0].hoursOpen).toBeGreaterThanOrEqual(OPEN_QUESTION_AGE_HOURS);
    expect(questions[0].detail).toBe("Asked by sitter · waiting for an owner answer");

    // Urgent findings sort before warnings.
    expect(findings[0].severity).toBe("urgent");

    // Privacy: no question text, phone values, or document body text in findings.
    const raw = JSON.stringify(findings);
    expect(raw).not.toContain("SECRET-QUESTION-TEXT-xyz");
    expect(raw).not.toContain("(555) 010-6622");
    expect(raw).not.toContain("(555) 010-5501");
    expect(raw).not.toContain("Private body text");
  });

  it("falls back to passport documents when no passport_expiry fact exists", () => {
    const { db } = setup();
    insertDocument(db, {
      householdId: 1,
      boxFileId: "box_passport_doc",
      name: "passport-maya.md",
      category: "identity",
      sensitivity: "owner_only",
      mime: "text/markdown",
      sha256: "sha_passport_doc",
      extractedText: "Passport",
      expiresOn: "2027-04-15",
      status: "parsed",
      source: "fixture",
      uploadedBy: "seed",
    });
    const findings = computeWatchFindings(db, 1, FIXED_NOW);
    expect(findings.filter((f) => f.kind === "passport_expiry")).toHaveLength(1);
    expect(findings.find((f) => f.kind === "passport_expiry")?.detail).toContain("2027-04-15");
  });
});

describe("T20 readiness watch — run, digest, persistence and routes", () => {
  it("records findings + audit and never emails for the demo household even when WATCH_EMAIL=1", async () => {
    const { ctx, db, fakeMail } = setup({ WATCH_EMAIL: "1", OWNER_EMAIL: "owner@example.test" });
    addWatchFixtures(db);
    const outcome = await runWatchForHousehold(ctx, householdRow(db, 1), { trigger: "loopback", now: FIXED_NOW });
    expect(outcome.error).toBeNull();
    expect(outcome.digest).toBe("demo");
    expect(outcome.emailed).toBe(false);
    expect(outcome.findingsCount).toBe(7);
    expect(fakeMail.sent).toHaveLength(0);

    const row = db.get<any>("SELECT * FROM watch_runs WHERE id = ?", outcome.runId);
    expect(row).toMatchObject({ household_id: 1, emailed: 0, error: null });
    expect(JSON.parse(row.findings_json)).toHaveLength(7);
    const audit = db.get<any>("SELECT * FROM audit_events WHERE action = 'watch.run' ORDER BY id DESC LIMIT 1");
    expect(JSON.parse(audit.meta_json)).toMatchObject({ trigger: "loopback", findings: 7, emailed: false, digest: "demo" });
    expect(audit.meta_json).not.toContain("owner@example.test");
    expect(audit.meta_json).not.toContain("SECRET-QUESTION-TEXT-xyz");
    expect(latestWatchSummary(db, 1)).toMatchObject({
      lastRunAt: FIXED_NOW.toISOString(),
      findingsCount: 7,
      lastError: null,
    });
  });

  it("sends the owner digest only to OWNER_EMAIL for a non-demo household when WATCH_EMAIL=1", async () => {
    const { ctx, db, fakeMail } = setup({ WATCH_EMAIL: "1", OWNER_EMAIL: "owner@example.test" });
    addWatchFixtures(db);
    insertDocument(db, {
      householdId: 2,
      boxFileId: "box_real",
      name: "lease.md",
      category: "home",
      sensitivity: "household",
      mime: "text/markdown",
      sha256: "sha",
      extractedText: "Lease body text stays private.",
      expiresOn: "2027-01-10",
      status: "parsed",
      source: "upload",
      uploadedBy: "owner",
    });
    const outcome = await runWatchForHousehold(ctx, householdRow(db, 2), { trigger: "loopback", now: FIXED_NOW });
    expect(outcome.digest).toBe("sent");
    expect(outcome.emailed).toBe(true);
    expect(outcome.findingsCount).toBe(1);
    expect(fakeMail.sent).toHaveLength(1);
    expect(fakeMail.sent[0].inboxId).toBe("inbox_1");
    expect(fakeMail.sent[0].to).toBe("owner@example.test");
    expect(fakeMail.sent[0].subject).toContain("1 readiness finding");
    expect(fakeMail.sent[0].text).toContain("lease.md");
    expect(fakeMail.sent[0].text).toContain(`${APP_URL}/house`);
    expect(fakeMail.sent[0].text).not.toContain("Private body text");
    const row = db.get<any>("SELECT * FROM watch_runs WHERE id = ?", outcome.runId);
    expect(row.emailed).toBe(1);
    const actions = db.all<{ action: string }>("SELECT action FROM audit_events ORDER BY id").map((a) => a.action);
    expect(actions).toContain("watch.digest_sent");
    const audits = JSON.stringify(db.all("SELECT * FROM audit_events"));
    expect(audits).not.toContain("owner@example.test");

    // Demo household in the same deployment still never emails.
    const demoOutcome = await runWatchForHousehold(ctx, householdRow(db, 1), { trigger: "loopback", now: FIXED_NOW });
    expect(demoOutcome.digest).toBe("demo");
    expect(fakeMail.sent).toHaveLength(1);
  });

  it("skips the digest when WATCH_EMAIL=0, with no OWNER_EMAIL, or when AgentMail is down (run still succeeds)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const off = setup({ WATCH_EMAIL: "0", OWNER_EMAIL: "owner@example.test" });
      const offOutcome = await runWatchForHousehold(off.ctx, householdRow(off.db, 2), { trigger: "loopback", now: FIXED_NOW });
      expect(offOutcome).toMatchObject({ digest: "disabled", emailed: false, error: null });
      expect(off.fakeMail.sent).toHaveLength(0);

      const noRecipient = setup({ WATCH_EMAIL: "1", OWNER_EMAIL: "" });
      const noRecipientOutcome = await runWatchForHousehold(noRecipient.ctx, householdRow(noRecipient.db, 2), { trigger: "loopback", now: FIXED_NOW });
      expect(noRecipientOutcome).toMatchObject({ digest: "no_recipient", emailed: false, error: null });
      expect(noRecipient.fakeMail.sent).toHaveLength(0);

      const down = setup({ WATCH_EMAIL: "1", OWNER_EMAIL: "owner@example.test" });
      down.fakeMail.failSend = true;
      const downOutcome = await runWatchForHousehold(down.ctx, householdRow(down.db, 2), { trigger: "loopback", now: FIXED_NOW });
      expect(downOutcome).toMatchObject({ digest: "agentmail_unavailable", emailed: false, error: null });
      expect(down.fakeMail.sent).toHaveLength(0);
      const row = down.db.get<any>("SELECT * FROM watch_runs WHERE id = ?", downOutcome.runId);
      expect(row).toMatchObject({ emailed: 0, error: null });
      const skipped = down.db.get<any>("SELECT * FROM audit_events WHERE action = 'watch.digest_skipped' ORDER BY id DESC LIMIT 1");
      expect(JSON.parse(skipped.meta_json)).toMatchObject({ reason: "agentmail_unavailable" });
      expect(JSON.stringify(down.db.all("SELECT * FROM audit_events"))).not.toContain("owner@example.test");
    } finally {
      warn.mockRestore();
    }
  });

  it("logs a failed watch attempt while keeping the last successful summary", async () => {
    const { ctx, db } = setup();
    addWatchFixtures(db);
    const first = await runWatchForHousehold(ctx, householdRow(db, 1), { trigger: "loopback", now: FIXED_NOW });
    expect(first.error).toBeNull();
    db.run("ALTER TABLE documents RENAME TO documents_broken");
    const failed = await runWatchForHousehold(ctx, householdRow(db, 1), { trigger: "loopback", now: new Date(FIXED_NOW.getTime() + 60000) });
    expect(failed.error).toBe("watch_failed");
    const failedRow = db.get<any>("SELECT * FROM watch_runs WHERE id = ?", failed.runId);
    expect(failedRow.error).toMatch(/^watch_failed:/);
    expect(db.get<any>("SELECT * FROM audit_events WHERE action = 'watch.failed'")).toBeTruthy();
    const summary = latestWatchSummary(db, 1);
    expect(summary.lastRunAt).toBe(FIXED_NOW.toISOString());
    expect(summary.findingsCount).toBe(7);
    expect(summary.lastError).not.toBeNull();
    expect(summary.lastError?.message).toContain("last successful run");
  });

  it("routes: owner runs/reads watch, sitter and family are forbidden, and loopback token bypasses CSRF with loopback-only guard", async () => {
    const { app, db, fakeWorkOs } = setup();
    addWatchFixtures(db);

    // Unauthenticated guards.
    expect((await call(app, new Jar(), "GET", "/api/watch")).status).toBe(401);
    expect((await call(app, new Jar(), "POST", "/api/watch/run", { origin: null, csrf: null })).status).toBe(403);

    // Owner session: CSRF required, then run + read history.
    const owner = await demoJar(app, "owner");
    expect((await call(app, owner, "POST", "/api/watch/run", { csrf: null })).status).toBe(403);
    const run = await call(app, owner, "POST", "/api/watch/run");
    expect(run.status, await run.clone().text()).toBe(200);
    const runBody = (await run.json()) as any;
    expect(runBody).toMatchObject({ ok: true, trigger: "owner", schedule: { cron: "0 13 * * *", timezone: "UTC" } });
    expect(runBody.run).toMatchObject({ householdId: 1, isDemo: true, emailed: false, digest: "disabled" });
    expect(runBody.run.findingsCount).toBeGreaterThanOrEqual(7);

    const history = await call(app, owner, "GET", "/api/watch");
    expect(history.status).toBe(200);
    const historyBody = (await history.json()) as any;
    expect(historyBody.householdId).toBe(1);
    expect(historyBody.schedule.cron).toBe("0 13 * * *");
    expect(historyBody.runs[0].id).toBe(runBody.run.runId);
    expect(historyBody.latest.findingsCount).toBe(runBody.run.findingsCount);
    expect(historyBody.latest.lastError).toBeNull();

    // Household summary returns findings to owner, but sitter gets an empty watch summary.
    const ownerHouse = (await (await call(app, owner, "GET", "/api/household")).json()) as any;
    expect(ownerHouse.watch.findings.length).toBe(runBody.run.findingsCount);
    const sitter = await demoJar(app, "sitter");
    const sitterHouse = (await (await call(app, sitter, "GET", "/api/household")).json()) as any;
    expect(sitterHouse.watch).toMatchObject({ lastRunAt: null, findingsCount: null, findings: [], lastError: null });

    // Sitter and family cannot read watch or trigger runs.
    expect((await call(app, sitter, "GET", "/api/watch")).status).toBe(403);
    expect((await call(app, sitter, "POST", "/api/watch/run")).status).toBe(403);
    const family = await familyJar(app, fakeWorkOs);
    expect((await call(app, family, "GET", "/api/watch")).status).toBe(403);
    expect((await call(app, family, "POST", "/api/watch/run")).status).toBe(403);

    // Loopback token: no Origin/CSRF/cookie needed; runs all households.
    const loop = await call(app, new Jar(), "POST", "/api/watch/run", { headers: { "x-watch-token": WATCH_TOKEN }, origin: null, csrf: null });
    expect(loop.status, await loop.clone().text()).toBe(200);
    const loopBody = (await loop.json()) as any;
    expect(loopBody.ok).toBe(true);
    expect(loopBody.trigger).toBe("loopback");
    expect(loopBody.results.map((r: any) => r.householdId)).toEqual([1, 2]);
    expect(loopBody.results[0]).toMatchObject({ isDemo: true, emailed: false, digest: "disabled", error: null });
    expect(loopBody.results[1]).toMatchObject({ isDemo: false, emailed: false, digest: "disabled", error: null });

    // Wrong token -> 401; correct token through a proxied (non-loopback) request -> 403.
    const wrong = await call(app, new Jar(), "POST", "/api/watch/run", { headers: { "x-watch-token": "wrong-token-000000" }, origin: null, csrf: null });
    expect(wrong.status).toBe(401);
    expect(((await wrong.json()) as any).error.code).toBe("invalid_watch_token");
    const proxied = await call(app, new Jar(), "POST", "/api/watch/run", {
      headers: { "x-watch-token": WATCH_TOKEN, "x-forwarded-for": "203.0.113.9" },
      origin: null,
      csrf: null,
    });
    expect(proxied.status).toBe(403);
    expect(((await proxied.json()) as any).error.code).toBe("loopback_only");

    // Proof stays public and exposes only watch counts/times, never findings details.
    const proof = await call(app, new Jar(), "GET", "/api/proof");
    const proofBody = (await proof.json()) as any;
    expect(proofBody.watch.lastRunAt).toBeTruthy();
    expect(proofBody.watch.findingsCount).toBeGreaterThanOrEqual(7);
    expect(Object.keys(proofBody.watch).sort()).toEqual(["findingsCount", "lastRunAt"]);
  });
});
