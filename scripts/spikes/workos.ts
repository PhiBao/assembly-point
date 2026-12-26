/**
 * T05 spike — WorkOS AuthKit API via a Sprites Custom API connector.
 * The WorkOS SDK is pointed at the gateway with a placeholder key; the gateway attaches the real key.
 * Run inside the Sprite: cd /home/sprite/assembly-point && node --env-file-if-exists=.env --import tsx scripts/spikes/workos.ts
 * Never prints keys, tokens or full URLs with state.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { WorkOS } from "@workos-inc/node";

const ROOT = path.resolve(import.meta.dirname, "../..");
const envFile = path.join(ROOT, ".env");
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`missing env ${name}`);
  return v;
}

function upsertEnv(key: string, value: string): void {
  if (!fs.existsSync(envFile)) return;
  let text = fs.readFileSync(envFile, "utf8");
  const re = new RegExp(`^${key}=.*$`, "m");
  if (re.test(text)) text = text.replace(re, `${key}=${value}`);
  else text += `${key}=${value}\n`;
  fs.writeFileSync(envFile, text, { mode: 0o600 });
}

const CONN = need("WORKOS_CONNECTION_ID");
const CLIENT_ID = need("WORKOS_CLIENT_ID");
const COOKIE_PASSWORD = need("WORKOS_COOKIE_PASSWORD");
const REDIRECT_URI = process.env.WORKOS_REDIRECT_URI ?? `${process.env.APP_URL ?? ""}/auth/callback`;
const GW_BASE = process.env.GATEWAY_BASE ?? "http://sprite.internal/v1/gateway";
const WORKOS_GW = `${GW_BASE}/custom_api/${CONN}`;

const calls: string[] = [];

/** Custom fetch for the WorkOS SDK: rewrite api.workos.com to the Sprites gateway and strip the placeholder Authorization header. */
const gatewayFetch = (async (input: any, init?: any): Promise<Response> => {
  const req = input instanceof Request ? input : null;
  const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  const u = new URL(urlStr);
  if (u.hostname !== "api.workos.com") {
    return fetch(input as any, init);
  }
  const target = `${WORKOS_GW}/${u.pathname.replace(/^\/+/, "")}${u.search}`;
  const headers = new Headers(init?.headers ?? req?.headers);
  headers.delete("authorization");
  let body: any = init?.body ?? undefined;
  const method = (init?.method ?? req?.method ?? "GET").toUpperCase();
  if (body === undefined && req && method !== "GET" && method !== "HEAD") {
    body = await req.clone().arrayBuffer();
  }
  calls.push(`${method} ${u.pathname}`);
  return fetch(target, { method, headers, body, signal: init?.signal });
}) as typeof fetch;

type Out = Record<string, any>;
const result: Out = { steps: [] as Out[] };
function log(name: string, data: Out = {}) {
  result.steps.push({ name, ...data });
  console.log(`STEP ${name} ${JSON.stringify(data)}`);
}
function errMsg(e: any): string {
  const status = e?.status ?? e?.response?.status ?? "";
  const msg = String(e?.message ?? e).slice(0, 240);
  const code = e?.code ?? e?.error ?? "";
  return `${status ? `HTTP ${status} ` : ""}${code ? `[${code}] ` : ""}${msg}`;
}

async function main() {
  console.log("WORKOS SPIKE start; clientId prefix:", CLIENT_ID.slice(0, 5), "redirectHost:", new URL(REDIRECT_URI).host, "gateway:", GW_BASE);
  const admin = new WorkOS({ apiKey: "gateway-placeholder", clientId: CLIENT_ID, fetchFn: gatewayFetch, maxRetries: 0 });
  const pub = new WorkOS({ clientId: CLIENT_ID, fetchFn: gatewayFetch, maxRetries: 0 });

  // 1. list organizations through gateway
  try {
    const list = await admin.organizations.listOrganizations({ limit: 50 });
    log("listOrganizations", { ok: true, count: list.data.length });
  } catch (e) {
    log("listOrganizations", { ok: false, error: errMsg(e) });
    throw e;
  }

  // 2. ensure organization "Alvarez House"
  let org: any;
  try {
    const list = await admin.organizations.listOrganizations({ limit: 100 });
    org = list.data.find((o: any) => o.name === "Alvarez House");
    if (!org) {
      org = await admin.organizations.createOrganization({ name: "Alvarez House" });
      log("createOrganization", { ok: true, created: true });
    } else {
      log("createOrganization", { ok: true, created: false });
    }
    upsertEnv("WORKOS_ORGANIZATION_ID", org.id);
  } catch (e) {
    log("organization", { ok: false, error: errMsg(e) });
    throw e;
  }

  // 3. ensure RBAC env roles owner / family / sitter
  try {
    const roles = await admin.authorization.listEnvironmentRoles();
    const existing = new Set((roles.data ?? []).map((r: any) => r.slug));
    log("listEnvironmentRoles", { ok: true, slugs: [...existing].slice(0, 20) });
    for (const [slug, name] of [
      ["owner", "Owner"],
      ["family", "Family"],
      ["sitter", "Sitter"],
    ] as const) {
      if (!existing.has(slug)) {
        try {
          await admin.authorization.createEnvironmentRole({ slug, name });
          log(`createEnvironmentRole:${slug}`, { ok: true });
        } catch (e) {
          log(`createEnvironmentRole:${slug}`, { ok: false, error: errMsg(e) });
        }
      }
    }
    const after = await admin.authorization.listEnvironmentRoles();
    result.roles = (after.data ?? []).map((r: any) => r.slug);
    log("rolesFinal", { slugs: result.roles });
  } catch (e) {
    log("roles", { ok: false, error: errMsg(e) });
  }

  // 4. ensure a test user with a password (email is a plus-address on the founder mailbox; no email is sent)
  const testEmail = "kiter0211+assembly-owner@gmail.com";
  const password = crypto.randomBytes(18).toString("base64url") + "!Aa9";
  let user: any;
  try {
    const existing = await admin.userManagement.listUsers({ email: testEmail, limit: 10 });
    user = existing.data?.[0];
    if (!user) {
      user = await admin.userManagement.createUser({
        email: testEmail,
        password,
        firstName: "Maya",
        lastName: "Alvarez",
        emailVerified: true,
      });
      log("createUser", { ok: true, created: true, idPrefix: String(user.id).slice(0, 8) });
    } else {
      log("createUser", { ok: true, created: false });
    }
  } catch (e) {
    log("createUser", { ok: false, error: errMsg(e) });
    throw e;
  }

  // 5. ensure organization membership with roleSlug "owner"
  try {
    const memberships = await admin.userManagement.listOrganizationMemberships({
      organizationId: org.id,
      userId: user.id,
      limit: 10,
    });
    let m = memberships.data?.[0];
    if (!m) {
      m = await admin.userManagement.createOrganizationMembership({
        organizationId: org.id,
        userId: user.id,
        roleSlug: "owner",
      });
      log("createOrganizationMembership", { ok: true, created: true, roleSlug: m.role?.slug });
    } else {
      log("createOrganizationMembership", { ok: true, created: false, roleSlug: m.role?.slug });
    }
    const roleSlug = m.role?.slug;
    result.roleSlug = roleSlug;
    if (roleSlug !== "owner") {
      const updated = await admin.userManagement.updateOrganizationMembership(m.id, { roleSlug: "owner" });
      log("updateOrganizationMembership", { ok: true, roleSlug: updated.role?.slug });
      result.roleSlug = updated.role?.slug;
    }
  } catch (e) {
    log("membership", { ok: false, error: errMsg(e) });
  }

  // 6. authorization URL (PKCE, public client)
  try {
    const auth = await pub.userManagement.getAuthorizationUrlWithPKCE({
      provider: "authkit",
      clientId: CLIENT_ID,
      redirectUri: REDIRECT_URI,
      organizationId: org.id,
    });
    const u = new URL(auth.url);
    result.authUrlHost = u.host;
    result.authUrlPath = u.pathname;
    log("getAuthorizationUrlWithPKCE", {
      ok: true,
      host: u.host,
      path: u.pathname,
      paramKeys: [...u.searchParams.keys()],
      hasState: Boolean(auth.state),
      hasVerifier: Boolean(auth.codeVerifier),
    });
    try {
      const res = await fetch(auth.url, { redirect: "manual" });
      const loc = res.headers.get("location");
      let locHost = null;
      let locPath = null;
      if (loc) {
        try {
          const lu = new URL(loc);
          locHost = lu.host;
          locPath = lu.pathname;
        } catch {
          /* relative */
        }
      }
      log("authorizeUrlFetch", { status: res.status, locationHost: locHost, locationPath: locPath });
    } catch (e) {
      log("authorizeUrlFetch", { ok: false, error: errMsg(e) });
    }
  } catch (e) {
    log("authorizationUrl", { ok: false, error: errMsg(e) });
  }

  // 7. try password authentication (confidential client with placeholder secret, then public client)
  let sealed: string | undefined;
  for (const [label, client] of [
    ["confidential", admin],
    ["public", pub],
  ] as const) {
    try {
      const res = await client.userManagement.authenticateWithPassword({
        email: testEmail,
        password,
        clientId: CLIENT_ID,
        session: { sealSession: true, cookiePassword: COOKIE_PASSWORD },
      });
      sealed = res.sealedSession;
      log(`authenticateWithPassword:${label}`, {
        ok: true,
        hasSealedSession: Boolean(res.sealedSession),
        organizationId: res.organizationId ?? null,
        userPrefix: String(res.user?.id ?? "").slice(0, 8),
        hasAccessToken: Boolean(res.accessToken),
      });
      break;
    } catch (e) {
      log(`authenticateWithPassword:${label}`, { ok: false, error: errMsg(e) });
    }
  }

  // 8. sealed session load + claims + logout URL
  if (sealed) {
    try {
      const session = admin.userManagement.loadSealedSession({ sessionData: sealed, cookiePassword: COOKIE_PASSWORD });
      const auth = (await session.authenticate()) as any;
      log("sealedSession.authenticate", {
        authenticated: Boolean(auth?.authenticated),
        organizationId: auth?.organizationId ?? null,
        role: auth?.role ?? auth?.roles ?? null,
        permissions: auth?.permissions ?? null,
        userPrefix: String(auth?.user?.id ?? "").slice(0, 8),
      });
      try {
        const logout = await session.getLogoutUrl({ returnTo: process.env.APP_URL ?? "http://localhost:8080" });
        const lu = new URL(logout);
        log("getLogoutUrl", { ok: true, host: lu.host, path: lu.pathname });
      } catch (e) {
        log("getLogoutUrl", { ok: false, error: errMsg(e) });
      }
    } catch (e) {
      log("sealedSession.authenticate", { ok: false, error: errMsg(e) });
    }
  } else {
    log("sealedSession", { skipped: true, reason: "no sealed session obtained" });
  }

  result.calls = calls;
  result.pass = calls.length > 0 && Boolean(org?.id) && result.roleSlug === "owner" && Boolean(result.authUrlHost);
  console.log("WORKOS_CALLS " + JSON.stringify(calls.slice(0, 20)));
  console.log("SPIKE_RESULT " + JSON.stringify({ ...result, steps: undefined }));
  process.exitCode = result.pass ? 0 : 1;
}

main().catch((e) => {
  console.log("WORKOS FAIL " + errMsg(e));
  console.log("SPIKE_RESULT " + JSON.stringify({ ...result, pass: false }));
  process.exit(1);
});
