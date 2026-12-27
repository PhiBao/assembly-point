import { describe, expect, it } from "vitest";
import type { Hono } from "hono";
import { createApp, createContext, type AppContext } from "../server/src/app";
import { parseConfig, type AppConfig } from "../server/src/config";
import { openDb, type Db } from "../server/src/db";
import type { AppEnv } from "../server/src/auth/middleware";
import type { WorkOsAuth, WorkOsIdentity } from "../server/src/auth/workos";
import type { Role } from "../shared/src/types";
import { wipeDemo } from "../server/src/services/demo";
import { insertDocument } from "../server/src/services/facts";

const APP_URL = "http://localhost:8080";
const SECRET = "test-session-secret-0123456789abcdef";
const COOKIE_PW = "test-cookie-password-0123456789abcdef";

function testConfig(overrides: Record<string, string> = {}): AppConfig {
  return parseConfig({
    APP_URL,
    SESSION_SECRET: SECRET,
    WORKOS_COOKIE_PASSWORD: COOKIE_PW,
    WORKOS_CLIENT_ID: "client_test",
    WORKOS_ORGANIZATION_ID: "org_test",
    WORKOS_CONNECTION_ID: "conn_workos",
    WORKOS_REDIRECT_URI: `${APP_URL}/auth/callback`,
    DEMO_MODE: "1",
    DATA_DIR: "./data-test-unused",
    ...overrides,
  });
}

class FakeWorkOs {
  enabled = true;
  configuredOrganizationId = "org_test";
  authUrl = { url: "https://api.workos.com/user_management/authorize?provider=authkit&state=st", state: "st", codeVerifier: "ver" };
  sessionIdentity: WorkOsIdentity | null = null;
  exchangeResult: { sealedSession: string; identity: WorkOsIdentity } | null = null;
  orgNames: Record<string, string> = {};
  sentInvitations: Array<{ email: string; roleSlug: Role; inviterUserId?: string }> = [];
  roleUpdates: Array<{ userId: string; roleSlug: Role }> = [];
  revoked: string[] = [];
  orgMemberships: Array<{ userId: string; organizationId: string; roleSlug: string; status?: string }> = [];
  orgMembershipCalls = 0;
  membershipCheckFails = false;
  private membershipRole = new Map<string, Role>();

  async getAuthorizationUrl() {
    return this.authUrl;
  }
  async exchangeCode(code: string, codeVerifier: string) {
    if (!this.exchangeResult || code !== "good-code" || codeVerifier !== "ver") {
      const err = new Error("exchange_failed") as Error & { code?: string };
      err.code = "exchange_failed";
      throw err;
    }
    return this.exchangeResult;
  }
  sessions: Record<string, WorkOsIdentity> = {};
  async authenticateSession(sealed: string): Promise<WorkOsIdentity | null> {
    if (this.sessions[sealed]) return this.sessions[sealed];
    if (sealed === "sealed-test") return this.sessionIdentity;
    return null;
  }
  async getOrganizationName(orgId: string): Promise<string | null> {
    return this.orgNames[orgId] ?? null;
  }
  async sendInvitation(input: { email: string; roleSlug: Role; inviterUserId?: string }) {
    this.sentInvitations.push(input);
    return { id: "inv_test_1", email: input.email, state: "pending", expiresAt: "2027-01-03T00:00:00.000Z" };
  }
  async updateMembershipRole(input: { userId: string; roleSlug: Role }) {
    this.roleUpdates.push(input);
    this.membershipRole.set(input.userId, input.roleSlug);
    return { membershipId: "om_test", organizationId: this.configuredOrganizationId };
  }
  async revokeSession(sessionId: string) {
    this.revoked.push(sessionId);
  }
  async findOrgMembership(userId: string, organizationId: string) {
    this.orgMembershipCalls += 1;
    if (this.membershipCheckFails) throw new Error("workos down");
    const m = this.orgMemberships.find(
      (x) => x.userId === userId && x.organizationId === organizationId && (x.status ?? "active") !== "inactive",
    );
    if (!m) return null;
    return { id: "om_iso", organizationId: m.organizationId, roleSlug: m.roleSlug, status: m.status ?? "active" };
  }
}

class Jar {
  cookies = new Map<string, string>();
  header(): string {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  }
  set(name: string, value: string) {
    this.cookies.set(name, value);
  }
  get(name: string): string | undefined {
    return this.cookies.get(name);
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
  db.run("INSERT INTO households (id, name, is_demo, generation, created_at) VALUES (1, ?, 1, ?, ?)", "The Alvarez House", "gen-demo", now);
  db.run("INSERT INTO households (id, name, is_demo, generation, created_at) VALUES (2, ?, 0, ?, ?)", "Other House", "gen-other", now);
  const people: Array<[number, string, string | null, Role, number, string | null]> = [
    [1, "Maya Alvarez", "maya@alvarez.example", "owner", 1, "2026-11-30T00:00:00Z"],
    [1, "Dev Alvarez", "dev@alvarez.example", "family", 1, "2026-11-30T00:00:00Z"],
    [1, "Jules", "jules@alvarez.example", "sitter", 0, null],
    [2, "Dana Owner", "dana@other.example", "owner", 1, "2026-12-01T00:00:00Z"],
    [2, "Eli Family", "eli@other.example", "family", 1, "2026-12-01T00:00:00Z"],
  ];
  for (const [hh, name, email, role, active, verified] of people) {
    db.run(
      "INSERT INTO people (household_id, display_name, email, role, active, verified_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      hh,
      name,
      email,
      role,
      active,
      verified,
      now,
    );
  }
  // A door for the family/sitter demo tests to reach a drill endpoint is not needed; no docs required here.
  return db;
}

function setup(overrides: Record<string, string> = {}) {
  const config = testConfig(overrides);
  const db = seedDb();
  const fake = new FakeWorkOs();
  const ctx: AppContext = createContext(config, { db, workos: fake as unknown as WorkOsAuth });
  const app: Hono<AppEnv> = createApp(ctx);
  return { app, ctx, db, fake, config };
}

async function getCsrf(app: Hono<AppEnv>, jar: Jar): Promise<string> {
  const res = await app.request("/api/csrf", { headers: jar.cookies.size ? { cookie: jar.header() } : {} });
  jar.apply(res);
  expect(res.status).toBe(200);
  const body = (await res.json()) as { csrfToken: string };
  return body.csrfToken;
}

async function apiFetch(
  app: Hono<AppEnv>,
  jar: Jar,
  method: string,
  path: string,
  opts: { body?: unknown; origin?: string | null; csrf?: string | null; headers?: Record<string, string> } = {},
): Promise<Response> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (method !== "GET" && method !== "HEAD") {
    if (opts.origin !== null) headers.origin = opts.origin ?? APP_URL;
    const token = opts.csrf === undefined ? await getCsrf(app, jar) : opts.csrf;
    if (token) headers["x-csrf-token"] = token;
    if (opts.body !== undefined) headers["content-type"] = "application/json";
  }
  // Read cookies after getCsrf(): the token request may have set ap_cid / ap_csrf on the jar.
  if (jar.cookies.size) headers.cookie = jar.header();
  const res = await app.request(path, {
    method,
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  jar.apply(res);
  return res;
}

async function enterDemo(app: Hono<AppEnv>, appJar: Jar, view: "owner" | "sitter") {
  const res = await apiFetch(app, appJar, "POST", "/api/demo/session", { body: { view } });
  expect(res.status, await res.clone().text()).toBe(200);
  return res;
}

const IDENTITY = {
  ownerHousehold1: { sessionId: "session_owner", user: { id: "user_owner", email: "kiter0211+assembly-owner@gmail.com", name: "Maya Test" }, organizationId: "org_test", roleSlug: "owner" } as WorkOsIdentity,
  familyHousehold2: { sessionId: "session_family", user: { id: "user_eli", email: "eli@other.example", name: "Eli Family" }, organizationId: "org_other", roleSlug: "family" } as WorkOsIdentity,
  sitterHousehold2: { sessionId: "session_sitter", user: { id: "user_sit", email: "sit@other.example", name: "Sam Sitter" }, organizationId: "org_other", roleSlug: "sitter" } as WorkOsIdentity,
  ownerHousehold2: { sessionId: "session_dana", user: { id: "user_dana", email: "dana@other.example", name: "Dana Owner" }, organizationId: "org_other", roleSlug: "owner" } as WorkOsIdentity,
  viewerHousehold2: { sessionId: "session_view", user: { id: "user_view", email: "viewer@other.example", name: "Viewer" }, organizationId: "org_other", roleSlug: "member" } as WorkOsIdentity,
  unknownOrg: { sessionId: "session_unknown", user: { id: "user_unknown", email: "u@else.example", name: "Unknown" }, organizationId: "org_unknown", roleSlug: "owner" } as WorkOsIdentity,
};

async function workosOwner(app: Hono<AppEnv>, fake: FakeWorkOs, identity = IDENTITY.ownerHousehold1) {
  fake.sessionIdentity = identity;
  if (identity.organizationId === "org_other") fake.orgNames["org_other"] = "Other House";
  const jar = new Jar();
  jar.set("ap_workos", "sealed-test");
  return jar;
}

describe("T12 demo sessions and CSRF/origin", () => {
  it("enters the demo as Maya (owner) and Jules (sitter), with role-scoped access and exit", async () => {
    const { app } = setup();
    const jar = new Jar();
    await enterDemo(app, jar, "owner");
    expect(jar.get("ap_demo")).toBeTruthy();

    const me = await (await apiFetch(app, jar, "GET", "/api/me")).json() as any;
    expect(me.role).toBe("owner");
    expect(me.isDemo).toBe(true);
    expect(me.kind).toBe("demo");
    expect(me.household.name).toBe("The Alvarez House");

    const hh = await (await apiFetch(app, jar, "GET", "/api/household")).json() as any;
    expect(hh.viewerRole).toBe("owner");
    expect(hh.isDemoSession).toBe(true);
    expect(hh.people.map((p: any) => p.name)).toContain("Maya Alvarez");

    const drillsRes = await apiFetch(app, jar, "GET", "/api/drills");
    expect(drillsRes.status).toBe(200);
    expect(((await drillsRes.json()) as any).drills).toHaveLength(6);

    // Switch to sitter view with the same CSRF token / browser id.
    const sit = await apiFetch(app, jar, "POST", "/api/demo/session", { body: { view: "sitter" } });
    expect(sit.status).toBe(200);
    const me2 = await (await apiFetch(app, jar, "GET", "/api/me")).json() as any;
    expect(me2.role).toBe("sitter");
    expect(me2.person.name).toBe("Jules");

    // Sitter is blocked from drills, people, and fixes and gets no counts in the household view.
    expect((await apiFetch(app, jar, "GET", "/api/drills")).status).toBe(403);
    expect((await apiFetch(app, jar, "POST", "/api/drills/hospital-overnight/run")).status).toBe(403);
    expect((await apiFetch(app, jar, "GET", "/api/people")).status).toBe(403);
    expect((await apiFetch(app, jar, "POST", "/api/facts/1/verify")).status).toBe(403);
    const sitterHh = await (await apiFetch(app, jar, "GET", "/api/household")).json() as any;
    expect(sitterHh.people).toEqual([]);
    expect(sitterHh.counts).toEqual({ documents: 0, facts: 0, openQuestions: 0 });

    const exit = await apiFetch(app, jar, "POST", "/api/demo/exit");
    expect(exit.status).toBe(200);
    expect(jar.get("ap_demo")).toBeUndefined();
    expect((await apiFetch(app, jar, "GET", "/api/me")).status).toBe(401);
  });

  it("rejects wrong/missing Origin and missing/wrong CSRF token on state-changing calls", async () => {
    const { app } = setup();
    const jar = new Jar();
    // No Origin → 403 bad_origin
    let res = await apiFetch(app, jar, "POST", "/api/demo/session", { body: { view: "owner" }, origin: null });
    expect(res.status).toBe(403);
    expect(((await res.json()) as any).error.code).toBe("bad_origin");
    // Wrong Origin
    res = await apiFetch(app, jar, "POST", "/api/demo/session", { body: { view: "owner" }, origin: "https://evil.example" });
    expect(res.status).toBe(403);
    // Missing CSRF token
    res = await apiFetch(app, jar, "POST", "/api/demo/session", { body: { view: "owner" }, csrf: null });
    expect(res.status).toBe(403);
    expect(((await res.json()) as any).error.code).toBe("csrf_invalid");
    // Wrong CSRF token
    res = await apiFetch(app, jar, "POST", "/api/demo/session", { body: { view: "owner" }, csrf: "not-a-token" });
    expect(res.status).toBe(403);
    // Valid request succeeds, and GET /api/csrf tokens are httpOnly cookies
    const csrfRes = await app.request("/api/csrf");
    const setCookies = (csrfRes.headers as any).getSetCookie() as string[];
    expect(setCookies.some((c) => c.startsWith("ap_cid=") && /HttpOnly/i.test(c))).toBe(true);
    expect(setCookies.some((c) => c.startsWith("ap_csrf=") && /HttpOnly/i.test(c))).toBe(true);
    res = await apiFetch(app, jar, "POST", "/api/demo/session", { body: { view: "owner" } });
    expect(res.status).toBe(200);
    // Logout requires CSRF; GET /auth/logout does not exist.
    expect((await apiFetch(app, jar, "GET", "/auth/logout")).status).toBe(405);
    expect((await apiFetch(app, jar, "POST", "/auth/logout", { csrf: null })).status).toBe(403);
    expect((await apiFetch(app, jar, "POST", "/auth/logout")).status).toBe(200);
  });

  it("demo mode can be disabled by config", async () => {
    const { app } = setup({ DEMO_MODE: "0" });
    const jar = new Jar();
    const res = await apiFetch(app, jar, "POST", "/api/demo/session", { body: { view: "owner" } });
    expect(res.status).toBe(403);
    expect(((await res.json()) as any).error.code).toBe("demo_disabled");
  });
});

describe("T12 role matrix, people API and demo restrictions", () => {
  it("demo owner can list people (with email) but cannot invite or change roles", async () => {
    const { app } = setup();
    const jar = new Jar();
    await enterDemo(app, jar, "owner");
    const list = await apiFetch(app, jar, "GET", "/api/people");
    expect(list.status).toBe(200);
    const view = (await list.json()) as any;
    expect(view.demo).toBe(true);
    expect(view.canManage).toBe(false);
    expect(view.invitationsEnabled).toBe(false);
    expect(view.note).toMatch(/Demo/i);
    expect(view.people.find((p: any) => p.name === "Maya Alvarez").email).toBe("maya@alvarez.example");
    expect(view.roleMatrix).toHaveLength(3);
    expect(view.people[0].access).toMatch(/Owner/);

    const invite = await apiFetch(app, jar, "POST", "/api/people/invite", { body: { email: "friend@example.com", role: "family" } });
    expect(invite.status).toBe(403);
    expect(((await invite.json()) as any).error.code).toBe("demo_restricted");
    const patch = await apiFetch(app, jar, "PATCH", "/api/people/2/role", { body: { role: "sitter" } });
    expect(patch.status).toBe(403);
  });

  it("family sees people without emails and cannot manage people", async () => {
    const { app, fake } = setup();
    fake.orgNames["org_other"] = "Other House";
    const jar = await workosOwner(app, fake, IDENTITY.familyHousehold2);
    const list = await apiFetch(app, jar, "GET", "/api/people");
    expect(list.status).toBe(200);
    const view = (await list.json()) as any;
    expect(view.canManage).toBe(false);
    expect(view.demo).toBe(false);
    expect(view.people.every((p: any) => p.email === undefined)).toBe(true);
    expect(view.people).toHaveLength(2);
    const invite = await apiFetch(app, jar, "POST", "/api/people/invite", { body: { email: "friend@example.com", role: "family" } });
    expect(invite.status).toBe(403);
    const patch = await apiFetch(app, jar, "PATCH", "/api/people/4/role", { body: { role: "sitter" } });
    expect(patch.status).toBe(403);
    // Family can still see their household.
    const hh = await apiFetch(app, jar, "GET", "/api/household");
    expect(hh.status).toBe(200);
    expect(((await hh.json()) as any).name).toBe("Other House");
  });

  it("sitter is blocked from people, drills and fixes", async () => {
    const { app, fake } = setup();
    fake.orgNames["org_other"] = "Other House";
    const jar = await workosOwner(app, fake, IDENTITY.sitterHousehold2);
    expect((await apiFetch(app, jar, "GET", "/api/people")).status).toBe(403);
    expect((await apiFetch(app, jar, "GET", "/api/drills")).status).toBe(403);
    expect((await apiFetch(app, jar, "GET", "/api/household")).status).toBe(200);
    expect((await apiFetch(app, jar, "POST", "/api/drills/pipe-burst/run")).status).toBe(403);
  });

  it("real owner can invite through WorkOS and change roles; other households get 404; last owner is protected", async () => {
    const { app, db, fake } = setup();
    fake.orgNames["org_other"] = "Other House";
    const jar = await workosOwner(app, fake, IDENTITY.ownerHousehold2);
    const me = await (await apiFetch(app, jar, "GET", "/api/me")).json() as any;
    expect(me.role).toBe("owner");
    expect(me.isDemo).toBe(false);
    expect(me.kind).toBe("workos");
    expect(me.household.name).toBe("Other House");
    expect(me.person.name).toBe("Dana Owner");

    const bad = await apiFetch(app, jar, "POST", "/api/people/invite", { body: { email: "not-an-email", role: "family" } });
    expect(bad.status).toBe(400);
    const invite = await apiFetch(app, jar, "POST", "/api/people/invite", { body: { email: "friend@example.com", role: "family" } });
    expect(invite.status).toBe(201);
    expect(fake.sentInvitations).toEqual([{ email: "friend@example.com", roleSlug: "family", inviterUserId: "user_dana" }]);
    expect(((await invite.json()) as any).invitation.id).toBe("inv_test_1");

    // Role change for Eli (id 5) family -> sitter updates the DB and audits.
    const patch = await apiFetch(app, jar, "PATCH", "/api/people/5/role", { body: { role: "sitter" } });
    expect(patch.status).toBe(200);
    const patched = (await patch.json()) as any;
    expect(patched.person.role).toBe("sitter");
    expect(patched.previousRole).toBe("family");
    expect(patched.workosUpdated).toBe(false); // Eli is not linked to a WorkOS user
    const eli = db.get<{ role: string }>("SELECT role FROM people WHERE id = 5")!;
    expect(eli.role).toBe("sitter");
    expect(patched.person.linked).toBe(false);

    // Cross-household target → 404 (Maya id 1 belongs to household 1).
    expect((await apiFetch(app, jar, "PATCH", "/api/people/1/role", { body: { role: "family" } })).status).toBe(404);
    // Cross-household conflict/fix → 404.
    expect((await apiFetch(app, jar, "POST", "/api/facts/1/resolve-conflict", { body: { conflictId: 1 } })).status).toBe(404);
    expect((await apiFetch(app, jar, "POST", "/api/facts/1/verify")).status).toBe(404);
    // Last active owner cannot be demoted.
    const last = await apiFetch(app, jar, "PATCH", "/api/people/4/role", { body: { role: "family" } });
    expect(last.status).toBe(409);
    expect(((await last.json()) as any).error.code).toBe("last_owner");
    // Invalid role → 400.
    expect((await apiFetch(app, jar, "PATCH", "/api/people/5/role", { body: { role: "admin" } })).status).toBe(400);
  });

  it("linked WorkOS people update their membership role before the local role", async () => {
    const { app, db, fake } = setup();
    fake.orgNames["org_other"] = "Other House";
    const jar = await workosOwner(app, fake, IDENTITY.familyHousehold2);
    db.run("UPDATE people SET workos_user_id = 'user_eli' WHERE id = 5");
    const ownerJar = await workosOwner(app, fake, IDENTITY.ownerHousehold2);
    const res = await apiFetch(app, ownerJar, "PATCH", "/api/people/5/role", { body: { role: "owner" } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.workosUpdated).toBe(true);
    expect(fake.roleUpdates).toEqual([{ userId: "user_eli", roleSlug: "owner" }]);
    expect(db.get<{ role: string }>("SELECT role FROM people WHERE id = 5")!.role).toBe("owner");
    // Give Eli another household link check? (jar variable kept for clarity)
    expect(jar).toBeTruthy();
  });
});

describe("T12 WorkOS AuthKit routes and session resolution", () => {
  it("/auth/login redirects to WorkOS with PKCE and stores a short-lived sealed state cookie", async () => {
    const { app, fake } = setup();
    const res = await app.request("/auth/login");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(fake.authUrl.url);
    const setCookies = (res.headers as any).getSetCookie() as string[];
    expect(setCookies.some((c) => c.startsWith("ap_oauth=") && /HttpOnly/i.test(c) && /Max-Age=600/i.test(c))).toBe(true);
  });

  it("callback exchanges the code, seals the session cookie, redirects to /house and binds the org to the household", async () => {
    const { app, db, fake } = setup();
    fake.exchangeResult = { sealedSession: "sealed-test", identity: IDENTITY.ownerHousehold1 };
    fake.sessionIdentity = IDENTITY.ownerHousehold1;
    const jar = new Jar();
    const login = await app.request("/auth/login");
    jar.apply(login);
    const res = await app.request(`/auth/callback?code=good-code&state=st`, { headers: { cookie: jar.header() } });
    jar.apply(res);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/house");
    expect(jar.get("ap_workos")).toBe("sealed-test");
    expect(jar.get("ap_oauth")).toBeUndefined();

    const me = await (await apiFetch(app, jar, "GET", "/api/me")).json() as any;
    expect(me.role).toBe("owner");
    expect(me.kind).toBe("workos");
    expect(me.isDemo).toBe(false);
    expect(me.household.name).toBe("The Alvarez House");
    expect(me.person.name).toBe("Maya Test");
    // The configured org was bound to the demo household (one org per household).
    const orgMapping = db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'workos.org_household.org_test'");
    expect(orgMapping?.value).toBe("1");
    expect(db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'household.workos_org.1'")?.value).toBe("org_test");

    // Real owner (not demo) can invite through WorkOS.
    const invite = await apiFetch(app, jar, "POST", "/api/people/invite", { body: { email: "new@example.com", role: "family" } });
    expect(invite.status).toBe(201);
    expect(fake.sentInvitations[0]).toMatchObject({ email: "new@example.com", roleSlug: "family", inviterUserId: "user_owner" });

    // Logout revokes the WorkOS session and clears cookies.
    const logout = await apiFetch(app, jar, "POST", "/auth/logout");
    expect(logout.status).toBe(200);
    expect(fake.revoked).toEqual(["session_owner"]);
    expect(jar.get("ap_workos")).toBeUndefined();
    expect((await apiFetch(app, jar, "GET", "/api/me")).status).toBe(401);
  });

  it("callback rejects mismatched state, missing state, failed exchange and unlinked roles", async () => {
    const { app, fake } = setup();
    fake.exchangeResult = { sealedSession: "sealed-test", identity: IDENTITY.ownerHousehold1 };
    fake.sessionIdentity = IDENTITY.ownerHousehold1;
    const jar = new Jar();
    jar.apply(await app.request("/auth/login"));

    let res = await app.request(`/auth/callback?code=good-code&state=wrong`, { headers: { cookie: jar.header() } });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/?auth_error=state_mismatch");
    expect((res.headers as any).getSetCookie().some((c: string) => c.startsWith("ap_workos="))).toBe(false);

    // New login state for further attempts.
    jar.apply(await app.request("/auth/login"));
    res = await app.request(`/auth/callback?code=good-code&state=st`, { headers: {} });
    expect(res.headers.get("location")).toBe("/?auth_error=state_mismatch");

    jar.apply(await app.request("/auth/login"));
    res = await app.request(`/auth/callback?code=bad-code&state=st`, { headers: { cookie: jar.header() } });
    expect(res.headers.get("location")).toBe("/?auth_error=exchange_failed");

    jar.apply(await app.request("/auth/login"));
    fake.exchangeResult = { sealedSession: "sealed-test", identity: IDENTITY.viewerHousehold2 };
    fake.orgNames["org_other"] = "Other House";
    res = await app.request(`/auth/callback?code=good-code&state=st`, { headers: { cookie: jar.header() } });
    expect(res.headers.get("location")).toBe("/?auth_error=role_not_allowed");

    jar.apply(await app.request("/auth/login"));
    fake.exchangeResult = { sealedSession: "sealed-test", identity: IDENTITY.unknownOrg };
    res = await app.request(`/auth/callback?code=good-code&state=st`, { headers: { cookie: jar.header() } });
    expect(res.headers.get("location")).toBe("/?auth_error=org_not_linked");
  });

  it("clears WorkOS org bindings when the demo household is wiped so a reset demo can re-bind", async () => {
    const { ctx, db } = setup();
    expect(db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'workos.org_household.org_test'")).toBeUndefined();
    // Bind via a WorkOS identity resolving to the configured org's demo household.
    const resolved = await ctx.auth.resolveWorkOsIdentity(IDENTITY.ownerHousehold1);
    expect(resolved.ok).toBe(true);
    expect(db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'workos.org_household.org_test'")?.value).toBe("1");
    expect(db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'household.workos_org.1'")?.value).toBe("org_test");
    db.run("INSERT INTO settings (key, value, updated_at) VALUES ('workos.org_household.org_other', '2', '2026-12-27T00:00:00Z')");
    const out = await wipeDemo(ctx);
    expect(out.wiped).toBe(true);
    expect(db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'workos.org_household.org_test'")).toBeUndefined();
    expect(db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'household.workos_org.1'")).toBeUndefined();
    // Bindings for other households are left alone.
    expect(db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'workos.org_household.org_other'")?.value).toBe("2");
  });

  it("invalid or unknown WorkOS cookies yield 401 and do not fall back to demo", async () => {
    const { app, fake } = setup();
    const jar = new Jar();
    jar.set("ap_workos", "sealed-unknown");
    expect((await apiFetch(app, jar, "GET", "/api/me")).status).toBe(401);
    fake.sessionIdentity = IDENTITY.unknownOrg;
    jar.set("ap_workos", "sealed-test");
    expect((await apiFetch(app, jar, "GET", "/api/me")).status).toBe(401);
    // Demo session still works alongside an invalid WorkOS cookie.
    await enterDemo(app, jar, "owner");
    const me = await (await apiFetch(app, jar, "GET", "/api/me")).json() as any;
    expect(me.kind).toBe("demo");
    expect(me.role).toBe("owner");
  });
});


describe("T27.3 isolated real households (ISOLATE_HOUSEHOLDS=1)", () => {
  it("migrates a legacy org→demo binding to a fresh non-demo household and leaves the demo untouched", async () => {
    const { app, db, fake } = setup({ ISOLATE_HOUSEHOLDS: "1" });
    // Legacy state from before isolation: org_test was bound to the synthetic demo household.
    db.run("INSERT INTO settings (key, value, updated_at) VALUES ('workos.org_household.org_test', '1', '2026-12-27T00:00:00.000Z')");
    db.run("INSERT INTO settings (key, value, updated_at) VALUES ('household.workos_org.1', 'org_test', '2026-12-27T00:00:00.000Z')");
    fake.orgNames["org_test"] = "Kiter Real House";
    fake.sessionIdentity = IDENTITY.ownerHousehold1;
    fake.orgMemberships = [{ userId: "user_owner", organizationId: "org_test", roleSlug: "owner" }];
    const jar = new Jar();
    jar.set("ap_workos", "sealed-test");

    const meRes = await apiFetch(app, jar, "GET", "/api/me");
    expect(meRes.status, await meRes.clone().text()).toBe(200);
    const me = (await meRes.json()) as any;
    expect(me.kind).toBe("workos");
    expect(me.isDemo).toBe(false);
    expect(me.household.isDemo).toBe(false);
    expect(me.household.name).toBe("Kiter Real House");
    expect(me.household.id).not.toBe(1);
    expect(me.role).toBe("owner");
    expect(me.person.name).toBe("Maya Test");

    // Demo household still exists with its synthetic people and drill fixtures untouched.
    const demo = db.get<any>("SELECT * FROM households WHERE id = 1")!;
    expect(demo.is_demo).toBe(1);
    expect(demo.name).toBe("The Alvarez House");
    const demoPeople = db.all<any>("SELECT display_name, role FROM people WHERE household_id = 1 ORDER BY id");
    expect(demoPeople.map((p) => `${p.display_name}:${p.role}`)).toEqual([
      "Maya Alvarez:owner",
      "Dev Alvarez:family",
      "Jules:sitter",
    ]);
    // The old bindings are detached and the org now points only at the new isolated household.
    const newHouseholdId = me.household.id as number;
    expect(db.get<any>("SELECT value FROM settings WHERE key = 'workos.org_household.org_test'")?.value).toBe(String(newHouseholdId));
    expect(db.get<any>("SELECT value FROM settings WHERE key = 'household.workos_org.1'")).toBeUndefined();
    expect(db.get<any>("SELECT value FROM settings WHERE key = ?", `household.workos_org.${newHouseholdId}`)?.value).toBe("org_test");
    const isolatedPeople = db.all<any>("SELECT * FROM people WHERE household_id = ?", newHouseholdId);
    expect(isolatedPeople).toHaveLength(1);
    expect(isolatedPeople[0]).toMatchObject({ workos_user_id: "user_owner", role: "owner", active: 1 });

    // Demo sessions remain synthetic-only and unaffected by the real household.
    const demoJar = new Jar();
    const enter = await apiFetch(app, demoJar, "POST", "/api/demo/session", { body: { view: "owner" } });
    expect(enter.status).toBe(200);
    const demoMe = (await (await apiFetch(app, demoJar, "GET", "/api/me")).json()) as any;
    expect(demoMe.isDemo).toBe(true);
    expect(demoMe.household.name).toBe("The Alvarez House");
    expect(demoMe.household.id).toBe(1);

    // Wiping the demo household leaves the isolated real household intact.
    const { wipeDemo } = await import("../server/src/services/demo");
    const ctx = createContext(testConfig({ ISOLATE_HOUSEHOLDS: "1" }), { db, workos: fake as unknown as WorkOsAuth });
    await wipeDemo(ctx);
    expect(db.get<any>("SELECT * FROM households WHERE id = ?", newHouseholdId)).toBeTruthy();
    expect(db.get<any>("SELECT * FROM people WHERE workos_user_id = 'user_owner'")?.household_id).toBe(newHouseholdId);
  });

  it("re-checks active WorkOS membership on every request and reflects role changes without re-login", async () => {
    const { app, ctx, db, fake } = setup({ ISOLATE_HOUSEHOLDS: "1" });
    fake.orgNames["org_test"] = "The Alvarez House"; // same name as demo must not collide with demo
    fake.sessionIdentity = IDENTITY.ownerHousehold1;
    fake.orgMemberships = [{ userId: "user_owner", organizationId: "org_test", roleSlug: "owner" }];
    const jar = new Jar();
    jar.set("ap_workos", "sealed-test");

    const me1 = (await (await apiFetch(app, jar, "GET", "/api/me")).json()) as any;
    expect(me1.household.name).toBe("The Alvarez House (2)");
    expect(me1.role).toBe("owner");
    const householdId = me1.household.id;
    expect(householdId).not.toBe(1);
    expect(fake.orgMembershipCalls).toBe(1);

    // Role change in WorkOS (owner → sitter) takes effect on the next request, no stale owner powers.
    fake.orgMemberships = [{ userId: "user_owner", organizationId: "org_test", roleSlug: "sitter" }];
    const me2Res = await apiFetch(app, jar, "GET", "/api/me");
    expect(me2Res.status).toBe(200);
    const me2 = (await me2Res.json()) as any;
    expect(me2.role).toBe("sitter");
    expect((await apiFetch(app, jar, "GET", "/api/drills")).status).toBe(403);
    expect(db.get<any>("SELECT role FROM people WHERE household_id = ? AND workos_user_id = 'user_owner'", householdId)?.role).toBe("sitter");

    // Membership set inactive → rejected on the next request; no write occurs.
    fake.orgMemberships = [{ userId: "user_owner", organizationId: "org_test", roleSlug: "owner", status: "inactive" }];
    const dead = await apiFetch(app, jar, "GET", "/api/me");
    expect(dead.status).toBe(401);
    expect(((await dead.json()) as any).error.code).toBe("unauthenticated");
    expect((await ctx.auth.resolveWorkOsCookie("sealed-test")).error).toBe("membership_inactive");

    // Membership in a different org only → rejected (exact org match required).
    fake.orgMemberships = [{ userId: "user_owner", organizationId: "org_other", roleSlug: "owner" }];
    const wrongOrg = await apiFetch(app, jar, "GET", "/api/me");
    expect(wrongOrg.status).toBe(401);
    expect((await ctx.auth.resolveWorkOsCookie("sealed-test")).error).toBe("membership_inactive");

    // Disallowed role slug → rejected.
    fake.orgMemberships = [{ userId: "user_owner", organizationId: "org_test", roleSlug: "member" }];
    const badRole = await apiFetch(app, jar, "GET", "/api/me");
    expect(badRole.status).toBe(401);
    expect((await ctx.auth.resolveWorkOsCookie("sealed-test")).error).toBe("role_not_allowed");

    // WorkOS membership check failure → rejected without falling back.
    fake.orgMemberships = [{ userId: "user_owner", organizationId: "org_test", roleSlug: "owner" }];
    fake.membershipCheckFails = true;
    const failed = await apiFetch(app, jar, "GET", "/api/me");
    expect(failed.status).toBe(401);
    expect((await ctx.auth.resolveWorkOsCookie("sealed-test")).error).toBe("membership_check_failed");
    expect(fake.orgMembershipCalls).toBeGreaterThanOrEqual(8);
    // No partial writes from rejected requests: the isolated person keeps the last known role only from the successful check.
    expect(db.get<any>("SELECT role FROM people WHERE household_id = ? AND workos_user_id = 'user_owner'", householdId)?.role).toBe("sitter");
  });

  it("never binds a real org to the demo household even with no legacy mapping; unknown orgs stay unlinked", async () => {
    const { app, db, fake } = setup({ ISOLATE_HOUSEHOLDS: "1" });
    fake.orgNames["org_test"] = null as any;
    fake.sessionIdentity = IDENTITY.ownerHousehold1;
    fake.orgMemberships = [{ userId: "user_owner", organizationId: "org_test", roleSlug: "owner" }];
    const jar = new Jar();
    jar.set("ap_workos", "sealed-test");
    const me = (await (await apiFetch(app, jar, "GET", "/api/me")).json()) as any;
    expect(me.household.name).toBe("Household org_test");
    expect(me.household.id).not.toBe(1);
    const rows = db.all<any>("SELECT id, is_demo FROM households WHERE is_demo = 0 ORDER BY id");
    expect(rows.length).toBe(2);
    // Demo household is never linked to an org.
    expect(db.get<any>("SELECT value FROM settings WHERE key = 'household.workos_org.1'")).toBeUndefined();
  });


  it("keeps two isolated orgs and the demo separate; an accepted helper reaches only its own household and card", async () => {
    const { app, db, fake } = setup({ ISOLATE_HOUSEHOLDS: "1" });
    fake.orgNames["org_a"] = "Alpha House";
    fake.orgNames["org_b"] = "Bravo House";
    fake.orgMemberships = [
      { userId: "user_a", organizationId: "org_a", roleSlug: "owner" },
      { userId: "user_b", organizationId: "org_b", roleSlug: "sitter" },
    ];
    fake.sessions["sealed-a"] = {
      sessionId: "session_a",
      user: { id: "user_a", email: "alice@alpha.test", name: "Alice Alpha" },
      organizationId: "org_a",
      roleSlug: "owner",
    };
    const jarA = new Jar();
    jarA.set("ap_workos", "sealed-a");
    const meA = (await (await apiFetch(app, jarA, "GET", "/api/me")).json()) as any;
    expect(meA.household.name).toBe("Alpha House");
    expect(meA.household.id).not.toBe(1);

    fake.sessions["sealed-b"] = {
      sessionId: "session_b",
      user: { id: "user_b", email: "ben@bravo.test", name: "Ben Bravo" },
      organizationId: "org_b",
      roleSlug: "sitter",
    };
    const jarB = new Jar();
    jarB.set("ap_workos", "sealed-b");
    const meB = (await (await apiFetch(app, jarB, "GET", "/api/me")).json()) as any;
    expect(meB.household.name).toBe("Bravo House");
    expect(meB.role).toBe("sitter");
    expect(meB.household.id).not.toBe(meA.household.id);

    insertDocument(db, {
      householdId: meA.household.id,
      boxFileId: "box_a_ins",
      name: "org-a-insurance.md",
      category: "insurance",
      sensitivity: "household",
      mime: "text/markdown",
      sha256: "sha_a",
      extractedText: "Alpha House renters insurance policy ALPHA-ONLY-9971.",
      status: "parsed",
      source: "upload",
      uploadedBy: "seed",
    });
    insertDocument(db, {
      householdId: meB.household.id,
      boxFileId: "box_b_ins",
      name: "org-b-insurance.md",
      category: "insurance",
      sensitivity: "household",
      mime: "text/markdown",
      sha256: "sha_b",
      extractedText: "Bravo House renters insurance policy BRAVO-ONLY-8822.",
      status: "parsed",
      source: "upload",
      uploadedBy: "seed",
    });
    insertDocument(db, {
      householdId: meB.household.id,
      boxFileId: "box_b_fam",
      name: "org-b-family-meds.md",
      category: "insurance",
      sensitivity: "family",
      mime: "text/markdown",
      sha256: "sha_b2",
      extractedText: "FAMILY-ONLY-LEVOTHYROXINE details.",
      status: "parsed",
      source: "upload",
      uploadedBy: "seed",
    });

    const cardARes = await apiFetch(app, jarA, "GET", "/api/card");
    expect(cardARes.status).toBe(200);
    const cardA = (await cardARes.json()) as any;
    const sourcesA = cardA.sections.flatMap((s: any) => s.sources).join(" | ");
    expect(sourcesA).toContain("org-a-insurance.md");
    expect(sourcesA).not.toContain("org-b-insurance.md");
    expect(JSON.stringify(cardA)).toContain("ALPHA-ONLY-9971");
    expect(JSON.stringify(cardA)).not.toContain("BRAVO-ONLY-8822");

    const cardBRes = await apiFetch(app, jarB, "GET", "/api/card");
    expect(cardBRes.status).toBe(200);
    const cardB = (await cardBRes.json()) as any;
    const sourcesB = cardB.sections.flatMap((s: any) => s.sources).join(" | ");
    expect(sourcesB).toContain("org-b-insurance.md");
    expect(sourcesB).not.toContain("org-b-family-meds.md");
    expect(JSON.stringify(cardB)).toContain("BRAVO-ONLY-8822");
    expect(JSON.stringify(cardB)).not.toContain("ALPHA-ONLY-9971");
    expect(JSON.stringify(cardB)).not.toContain("FAMILY-ONLY-LEVOTHYROXINE");

    // Sitter in org B has no drills/people access; owner in org A cannot touch household B people.
    expect((await apiFetch(app, jarB, "GET", "/api/drills")).status).toBe(403);
    expect((await apiFetch(app, jarB, "GET", "/api/people")).status).toBe(403);
    expect((await apiFetch(app, jarA, "PATCH", "/api/people/4/role", { body: { role: "family" } })).status).toBe(404);

    // Demo preview remains synthetic-only and never sees either isolated household's records.
    const demoJar = new Jar();
    await enterDemo(app, demoJar, "owner");
    const demoCard = (await (await apiFetch(app, demoJar, "GET", "/api/card")).json()) as any;
    expect(JSON.stringify(demoCard)).not.toContain("ALPHA-ONLY-9971");
    expect(JSON.stringify(demoCard)).not.toContain("BRAVO-ONLY-8822");
    expect(demoCard.householdName).toBe("The Alvarez House");

    // Pending/rejected membership on org B is reflected on the very next request.
    fake.orgMemberships = [{ userId: "user_b", organizationId: "org_b", roleSlug: "sitter", status: "inactive" }];
    expect((await apiFetch(app, jarB, "GET", "/api/card")).status).toBe(401);
  });
});
