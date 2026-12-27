import { WorkOS } from "@workos-inc/node";
import type { Gateway } from "../gateway";
import type { Role } from "../../../shared/src/types";

export class WorkOsAuthError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "WorkOsAuthError";
    this.code = code;
  }
}

export function asRole(slug: string | null | undefined): Role | null {
  return slug === "owner" || slug === "family" || slug === "sitter" ? slug : null;
}

export interface WorkOsUser {
  id: string;
  email: string;
  name: string;
}

export interface WorkOsIdentity {
  sessionId: string;
  user: WorkOsUser;
  organizationId: string | null;
  roleSlug: string | null;
}

export interface WorkOsMembership {
  id: string;
  organizationId: string;
  roleSlug: string | null;
  status: string;
}

export interface WorkOsAuthOptions {
  gateway: Gateway;
  connectionId: string;
  clientId: string;
  organizationId?: string;
  cookiePassword: string;
  redirectUri: string;
  fetchImpl?: typeof fetch;
}

function displayName(user: any): string {
  const first = typeof user?.firstName === "string" ? user.firstName : "";
  const last = typeof user?.lastName === "string" ? user.lastName : "";
  const full = `${first} ${last}`.trim();
  return full || (typeof user?.name === "string" && user.name.trim()) || String(user?.email ?? "Member");
}

function toIso(value: any): string | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * WorkOS AuthKit through the Sprites Custom API connector.
 * The SDK is pointed at the gateway with a placeholder key; the gateway attaches the real WorkOS key.
 * No WorkOS API key exists on the Sprite or in the repo.
 */
export class WorkOsAuth {
  private readonly admin: WorkOS;
  private readonly pub: WorkOS;

  constructor(private readonly opts: WorkOsAuthOptions) {
    const doFetch = opts.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
    const gatewayFetch = (async (input: any, init?: any): Promise<Response> => {
      const req = input instanceof Request ? input : null;
      const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const u = new URL(urlStr);
      if (u.hostname !== "api.workos.com") return doFetch(input as any, init);
      const target = opts.gateway.url("workos", `${u.pathname.replace(/^\/+/, "")}${u.search}`);
      const headers = new Headers(init?.headers ?? req?.headers);
      headers.delete("authorization");
      let body: any = init?.body ?? undefined;
      const method = (init?.method ?? req?.method ?? "GET").toUpperCase();
      if (body === undefined && req && method !== "GET" && method !== "HEAD") body = await req.clone().arrayBuffer();
      return doFetch(target, { method, headers, body, signal: init?.signal });
    }) as typeof fetch;
    this.admin = new WorkOS({ apiKey: "gateway-placeholder", clientId: opts.clientId, fetchFn: gatewayFetch, maxRetries: 0 });
    this.pub = new WorkOS({ clientId: opts.clientId, fetchFn: gatewayFetch, maxRetries: 0 });
  }

  get enabled(): boolean {
    return Boolean(this.opts.connectionId && this.opts.clientId);
  }

  get configuredOrganizationId(): string {
    return this.opts.organizationId ?? "";
  }

  get clientId(): string {
    return this.opts.clientId;
  }

  async getAuthorizationUrl(): Promise<{ url: string; state: string; codeVerifier: string }> {
    if (!this.enabled) throw new WorkOsAuthError("workos_not_configured", "WorkOS is not configured.");
    const res = await this.pub.userManagement.getAuthorizationUrlWithPKCE({
      provider: "authkit",
      clientId: this.opts.clientId,
      redirectUri: this.opts.redirectUri,
      ...(this.opts.organizationId ? { organizationId: this.opts.organizationId } : {}),
    });
    return { url: res.url, state: res.state, codeVerifier: res.codeVerifier };
  }

  async exchangeCode(code: string, codeVerifier: string): Promise<{ sealedSession: string; identity: WorkOsIdentity }> {
    if (!this.enabled) throw new WorkOsAuthError("workos_not_configured", "WorkOS is not configured.");
    let res: any;
    try {
      // Public PKCE exchange: authenticateWithCodeAndVerifier sends client_id + code_verifier with no client secret.
      // Sealing is done locally by the SDK (the admin client's placeholder key enables sealing and is stripped by the gateway fetch).
      res = await this.admin.userManagement.authenticateWithCodeAndVerifier({
        code,
        codeVerifier,
        clientId: this.opts.clientId,
        session: { sealSession: true, cookiePassword: this.opts.cookiePassword },
      });
    } catch (e: any) {
      throw new WorkOsAuthError("exchange_failed", `Sign-in could not be completed (${String(e?.message ?? "WorkOS error").slice(0, 140)}).`);
    }
    if (!res?.sealedSession || !res?.user?.id) throw new WorkOsAuthError("exchange_failed", "WorkOS did not return a session.");
    const user: WorkOsUser = { id: res.user.id, email: res.user.email, name: displayName(res.user) };
    const identity: WorkOsIdentity = {
      sessionId: "",
      user,
      organizationId: res.organizationId ?? this.opts.organizationId ?? null,
      roleSlug: null,
    };
    try {
      const loaded = await this.authenticateSession(res.sealedSession);
      if (loaded) {
        identity.sessionId = loaded.sessionId;
        identity.organizationId = loaded.organizationId ?? identity.organizationId;
        identity.roleSlug = loaded.roleSlug;
      }
    } catch {
      /* fall through to membership lookup below */
    }
    if (!identity.roleSlug) {
      const m = await this.findMembership(user.id, identity.organizationId ?? this.opts.organizationId ?? null);
      if (m) {
        identity.roleSlug = asRole(m.roleSlug);
        identity.organizationId = identity.organizationId ?? m.organizationId;
      }
    }
    return { sealedSession: res.sealedSession, identity };
  }

  /** Verify a sealed AuthKit session cookie and resolve the user's organization + role. */
  async authenticateSession(sealedSession: string): Promise<WorkOsIdentity | null> {
    if (!this.enabled || !sealedSession) return null;
    try {
      const session = this.admin.userManagement.loadSealedSession({
        sessionData: sealedSession,
        cookiePassword: this.opts.cookiePassword,
      });
      const auth = await session.authenticate();
      if (!auth.authenticated) return null;
      const user: WorkOsUser = { id: auth.user.id, email: auth.user.email, name: displayName(auth.user) };
      let roleSlug = asRole((auth as any).role ?? null) ?? asRole(((auth as any).roles ?? [])[0] ?? null);
      let organizationId = auth.organizationId ?? null;
      if (!roleSlug) {
        const m = await this.findMembership(user.id, organizationId ?? this.opts.organizationId ?? null);
        if (m) {
          roleSlug = asRole(m.roleSlug);
          organizationId = organizationId ?? m.organizationId;
        }
      }
      return { sessionId: auth.sessionId, user, organizationId, roleSlug };
    } catch (e: any) {
      throw new WorkOsAuthError("session_check_failed", `Session could not be verified (${String(e?.message ?? "WorkOS error").slice(0, 140)}).`);
    }
  }

  /** Strict per-request membership check for isolation mode: exact org, active, allowed role. */
  async findOrgMembership(userId: string, organizationId: string): Promise<WorkOsMembership | null> {
    if (!this.enabled || !userId || !organizationId) return null;
    try {
      const list = await this.admin.userManagement.listOrganizationMemberships({ userId, limit: 100 });
      const active = (list.data ?? [])
        .map((m: any) => ({
          id: String(m.id ?? ""),
          organizationId: String(m.organizationId ?? ""),
          roleSlug: m.role?.slug ?? null,
          status: String(m.status ?? "active"),
        }))
        .filter((m) => m.organizationId === organizationId && m.status !== "inactive" && asRole(m.roleSlug));
      return active[0] ?? null;
    } catch {
      throw new WorkOsAuthError("membership_check_failed", "Membership could not be verified.");
    }
  }

  async findMembership(userId: string, preferredOrgId: string | null): Promise<WorkOsMembership | null> {
    try {
      const list = await this.admin.userManagement.listOrganizationMemberships({ userId, limit: 50 });
      const memberships: WorkOsMembership[] = (list.data ?? []).map((m: any) => ({
        id: m.id,
        organizationId: m.organizationId,
        roleSlug: m.role?.slug ?? null,
        status: String(m.status ?? "active"),
      }));
      const active = memberships.filter((m) => m.status !== "inactive");
      const preferred = preferredOrgId
        ? active.find((m) => m.organizationId === preferredOrgId && asRole(m.roleSlug))
        : undefined;
      return preferred ?? active.find((m) => asRole(m.roleSlug)) ?? active[0] ?? null;
    } catch {
      return null;
    }
  }

  async getOrganizationName(organizationId: string): Promise<string | null> {
    if (!this.enabled || !organizationId) return null;
    try {
      const org: any = await this.admin.organizations.getOrganization(organizationId);
      return typeof org?.name === "string" ? org.name : null;
    } catch {
      return null;
    }
  }

  async sendInvitation(input: { email: string; roleSlug: Role; inviterUserId?: string }): Promise<{
    id: string;
    email: string;
    state: string;
    expiresAt: string | null;
  }> {
    if (!this.enabled) throw new WorkOsAuthError("workos_not_configured", "WorkOS is not configured.");
    if (!this.opts.organizationId) throw new WorkOsAuthError("no_workos_org", "No WorkOS organization is linked to this household.");
    const inv: any = await this.admin.userManagement.sendInvitation({
      email: input.email,
      organizationId: this.opts.organizationId,
      roleSlug: input.roleSlug,
      ...(input.inviterUserId ? { inviterUserId: input.inviterUserId } : {}),
    });
    return {
      id: String(inv.id),
      email: String(inv.email),
      state: String(inv.state ?? "pending"),
      expiresAt: toIso(inv.expiresAt),
    };
  }

  async updateMembershipRole(input: { userId: string; roleSlug: Role }): Promise<{ membershipId: string; organizationId: string }> {
    if (!this.enabled) throw new WorkOsAuthError("workos_not_configured", "WorkOS is not configured.");
    if (!this.opts.organizationId) throw new WorkOsAuthError("no_workos_org", "No WorkOS organization is linked to this household.");
    const list = await this.admin.userManagement.listOrganizationMemberships({
      userId: input.userId,
      organizationId: this.opts.organizationId,
      limit: 10,
    });
    const existing = (list.data ?? [])[0];
    if (existing) {
      const updated: any = await this.admin.userManagement.updateOrganizationMembership(existing.id, { roleSlug: input.roleSlug });
      return { membershipId: String(updated.id), organizationId: String(updated.organizationId) };
    }
    const created: any = await this.admin.userManagement.createOrganizationMembership({
      userId: input.userId,
      organizationId: this.opts.organizationId,
      roleSlug: input.roleSlug,
    });
    return { membershipId: String(created.id), organizationId: String(created.organizationId) };
  }

  async revokeSession(sessionId: string): Promise<void> {
    if (!this.enabled || !sessionId) return;
    await this.admin.userManagement.revokeSession({ sessionId });
  }
}
