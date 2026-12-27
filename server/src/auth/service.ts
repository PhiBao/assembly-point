import type { AppConfig } from "../config";
import crypto from "node:crypto";
import { Db, getSetting, nowIso, setSetting } from "../db";
import type { Role } from "../../../shared/src/types";
import { getDemoHousehold, getHousehold, getPerson, HouseholdRow, PersonRow } from "../services/facts";
import { logAudit } from "../services/audit";
import { readDemoToken } from "./demo";
import { asRole, WorkOsAuth, WorkOsIdentity } from "./workos";

/**
 * Resolved session identity attached to each request.
 * Demo sessions (`kind: "demo"`) represent a public visitor viewing the demo household as Maya or Jules.
 */
export interface AuthSession {
  kind: "demo" | "workos";
  sessionId: string;
  householdId: number;
  householdName: string;
  householdIsDemo: boolean;
  /** True only for a signed demo cookie (public demo visitor restrictions apply). */
  isDemo: boolean;
  role: Role;
  personId: number | null;
  displayName: string;
  email: string | null;
  workosUserId?: string;
  workosOrgId?: string;
  expiresAt?: string;
}

export type ResolvedWorkOsIdentity =
  | { ok: true; household: HouseholdRow; person: PersonRow | null; role: Role }
  | { ok: false; error: string };

function orgKey(orgId: string): string {
  return `workos.org_household.${orgId}`;
}

function householdOrgKey(householdId: number): string {
  return `household.workos_org.${householdId}`;
}

export class AuthService {
  readonly workos: WorkOsAuth;
  private orgNameCache = new Map<string, string | null>();

  constructor(
    private readonly deps: { db: Db; config: AppConfig; workos: WorkOsAuth },
  ) {
    this.workos = deps.workos;
  }

  private get db(): Db {
    return this.deps.db;
  }

  private get config(): AppConfig {
    return this.deps.config;
  }

  /** Resolve a signed demo cookie into a demo session (12 h, demo household only). */
  resolveDemoToken(token: string | undefined | null): AuthSession | null {
    if (!this.config.demoMode) return null;
    const p = readDemoToken(token, this.config.sessionSecret);
    if (!p) return null;
    const household = getDemoHousehold(this.db);
    if (!household || household.id !== p.h) return null;
    const person = getPerson(this.db, household.id, p.p);
    if (!person) return null;
    if (p.view === "owner" && !(person.role === "owner" && person.active === 1)) return null;
    if (p.view === "sitter" && person.role !== "sitter") return null;
    return {
      kind: "demo",
      sessionId: `demo:${p.jti}`,
      householdId: household.id,
      householdName: household.name,
      householdIsDemo: household.is_demo === 1,
      isDemo: true,
      role: p.view === "owner" ? "owner" : "sitter",
      personId: person.id,
      displayName: person.display_name,
      email: person.email,
      expiresAt: new Date(p.exp).toISOString(),
    };
  }

  /** Verify a sealed WorkOS session cookie and resolve its household + role. */
  async resolveWorkOsCookie(sealed: string | undefined | null): Promise<{ session: AuthSession | null; error: string | null }> {
    if (!sealed) return { session: null, error: null };
    let identity: WorkOsIdentity | null;
    try {
      identity = await this.workos.authenticateSession(sealed);
    } catch {
      return { session: null, error: "session_check_failed" };
    }
    if (!identity) return { session: null, error: "session_invalid" };
    const resolved = await this.resolveWorkOsIdentity(identity);
    if (!resolved.ok) return { session: null, error: resolved.error };
    return { session: this.sessionFromIdentity(identity, resolved), error: null };
  }

  sessionFromIdentity(
    identity: WorkOsIdentity,
    resolved: { ok: true; household: HouseholdRow; person: PersonRow | null; role: Role },
  ): AuthSession {
    const { household, person, role } = resolved;
    return {
      kind: "workos",
      sessionId: identity.sessionId || `workos:${identity.user.id}`,
      householdId: household.id,
      householdName: household.name,
      householdIsDemo: household.is_demo === 1,
      isDemo: false,
      role,
      personId: person?.id ?? null,
      displayName: person?.display_name ?? identity.user.name,
      email: identity.user.email,
      workosUserId: identity.user.id,
      workosOrgId: identity.organizationId ?? undefined,
    };
  }

  /**
   * Map a WorkOS user + membership to one household and role.
   * - Linked person by workos_user_id wins.
   * - Otherwise the WorkOS organization must be bound to a household (one org per household). The configured
   *   organization binds to the demo household on first successful owner/member sign-in; other organizations bind
   *   by exact household name if still unbound.
   * - The membership role slug must be owner, family or sitter.
   * - If a household person row has the same email, it is linked to this WorkOS user and its role updated.
   */
  async resolveWorkOsIdentity(identity: WorkOsIdentity): Promise<ResolvedWorkOsIdentity> {
    const user = identity.user;
    let membershipRole = asRole(identity.roleSlug);

    if (this.config.isolateHouseholds) {
      // Real households are isolated from the synthetic demo preview and require an exact active org membership.
      // Re-check with WorkOS on every request (and at callback) rather than trusting the sealed session's cached role.
      const orgId = identity.organizationId;
      if (!orgId) return { ok: false, error: "no_organization" };
      let membership;
      try {
        membership = await this.workos.findOrgMembership(user.id, orgId);
      } catch {
        return { ok: false, error: "membership_check_failed" };
      }
      if (!membership) return { ok: false, error: "membership_inactive" };
      membershipRole = asRole(membership.roleSlug);
      if (!membershipRole) return { ok: false, error: "role_not_allowed" };
      const household = await this.householdForOrganization(orgId);
      if (!household) return { ok: false, error: "org_not_linked" };
      if (household.is_demo === 1) return { ok: false, error: "org_not_linked" };
      const boundOrg = getSetting(this.db, householdOrgKey(household.id));
      if (boundOrg && boundOrg !== orgId) return { ok: false, error: "org_not_linked" };

      // Find or provision this user's person row inside the isolated household only.
      let person =
        this.db.get<PersonRow>(
          "SELECT * FROM people WHERE household_id = ? AND workos_user_id = ? ORDER BY id LIMIT 1",
          household.id,
          user.id,
        ) ??
        this.db.get<PersonRow>(
          "SELECT * FROM people WHERE household_id = ? AND lower(email) = lower(?) AND (workos_user_id IS NULL OR workos_user_id = ?) ORDER BY id LIMIT 1",
          household.id,
          user.email,
          user.id,
        );
      if (person) {
        if (person.role !== membershipRole || person.active !== 1 || person.workos_user_id !== user.id) {
          this.db.run(
            "UPDATE people SET role = ?, active = 1, workos_user_id = ?, verified_at = COALESCE(verified_at, ?) WHERE household_id = ? AND id = ?",
            membershipRole,
            user.id,
            nowIso(),
            household.id,
            person.id,
          );
          person = getPerson(this.db, household.id, person.id) ?? person;
        }
      } else {
        const role = membershipRole;
        const now = nowIso();
        const inserted = this.db.run(
          "INSERT INTO people (household_id, workos_user_id, display_name, email, role, active, verified_at, created_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)",
          household.id,
          user.id,
          user.name,
          user.email,
          role,
          now,
          now,
        );
        person = getPerson(this.db, household.id, inserted.lastInsertRowid);
        logAudit(this.db, {
          householdId: household.id,
          actorKind: "system",
          action: "auth.person_provisioned",
          target: String(person?.id ?? inserted.lastInsertRowid),
          meta: { role },
        });
      }
      return { ok: true, household, person: person ?? null, role: membershipRole };
    }

    const linked = this.db.get<PersonRow>("SELECT * FROM people WHERE workos_user_id = ? ORDER BY id LIMIT 1", user.id);
    if (linked) {
      const household = getHousehold(this.db, linked.household_id);
      if (!household) return { ok: false, error: "household_missing" };
      const role = membershipRole ?? linked.role;
      if (role !== linked.role) {
        this.db.run("UPDATE people SET role = ? WHERE id = ?", role, linked.id);
        linked.role = role;
      }
      return { ok: true, household, person: linked, role };
    }

    if (!membershipRole) return { ok: false, error: "role_not_allowed" };
    const orgId = identity.organizationId;
    if (!orgId) return { ok: false, error: "no_organization" };

    let household = await this.householdForOrganization(orgId);
    if (!household) return { ok: false, error: "org_not_linked" };

    // Link a matching household person by email (invitee / member), if the slot is free.
    let person = this.db.get<PersonRow>(
      "SELECT * FROM people WHERE household_id = ? AND lower(email) = lower(?) AND (workos_user_id IS NULL OR workos_user_id = ?) ORDER BY id LIMIT 1",
      household.id,
      user.email,
      user.id,
    );
    if (person) {
      this.db.run("UPDATE people SET workos_user_id = ?, role = ?, active = 1 WHERE id = ?", user.id, membershipRole, person.id);
      person = getPerson(this.db, household.id, person.id) ?? person;
      logAudit(this.db, {
        householdId: household.id,
        actorKind: "system",
        action: "auth.person_linked",
        target: String(person.id),
        meta: { role: membershipRole },
      });
    }
    return { ok: true, household, person: person ?? null, role: membershipRole };
  }

  private async getOrgName(orgId: string): Promise<string | null> {
    if (this.orgNameCache.has(orgId)) return this.orgNameCache.get(orgId) ?? null;
    const name = await this.workos.getOrganizationName(orgId);
    this.orgNameCache.set(orgId, name);
    return name;
  }

  private async householdForOrganization(orgId: string): Promise<HouseholdRow | null> {
    const mappedId = getSetting(this.db, orgKey(orgId));
    if (mappedId) {
      const id = Number(mappedId);
      const mapped = Number.isInteger(id) ? getHousehold(this.db, id) ?? null : null;
      if (mapped && !(this.config.isolateHouseholds && mapped.is_demo === 1)) return mapped;
      if (this.config.isolateHouseholds && mapped?.is_demo === 1) {
        // Legacy demo binding: detach it so the real org gets its own non-demo household.
        this.db.run("DELETE FROM settings WHERE key = ?", orgKey(orgId));
        this.db.run("DELETE FROM settings WHERE key = ? AND value = ?", householdOrgKey(mapped.id), orgId);
      }
    }

    let orgName = await this.getOrgName(orgId);

    if (this.config.isolateHouseholds) {
      // Never bind a real organization to the synthetic demo preview.
      let candidate = orgName
        ? this.db.get<HouseholdRow>(
            "SELECT * FROM households WHERE is_demo = 0 AND lower(name) = lower(?) ORDER BY id LIMIT 1",
            orgName,
          )
        : undefined;
      if (!candidate) {
        const base = orgName ?? `Household ${orgId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 24)}`;
        let name = base;
        let suffix = 1;
        while (this.db.get<{ id: number }>("SELECT id FROM households WHERE lower(name) = lower(?) LIMIT 1", name)) {
          suffix += 1;
          name = `${base} (${suffix})`;
        }
        const now = nowIso();
        const generation = crypto.randomBytes(6).toString("hex");
        const inserted = this.db.run(
          "INSERT INTO households (name, is_demo, generation, created_at) VALUES (?, 0, ?, ?)",
          name,
          generation,
          now,
        );
        candidate = getHousehold(this.db, inserted.lastInsertRowid)!;
        logAudit(this.db, {
          householdId: candidate.id,
          actorKind: "system",
          action: "auth.org_provisioned",
          target: candidate.id.toString(),
          meta: { organizationId: orgId },
        });
      }
      const existingOrg = getSetting(this.db, householdOrgKey(candidate.id));
      if (existingOrg && existingOrg !== orgId) return null;
      setSetting(this.db, orgKey(orgId), String(candidate.id));
      setSetting(this.db, householdOrgKey(candidate.id), orgId);
      logAudit(this.db, {
        householdId: candidate.id,
        actorKind: "system",
        action: "auth.org_bound",
        target: candidate.id.toString(),
        meta: { organizationId: orgId },
      });
      return candidate;
    }

    // Legacy single-household behaviour (tests/local): configured org binds to the demo household.
    let candidate: HouseholdRow | undefined;
    if (this.config.workosOrganizationId && orgId === this.config.workosOrganizationId) {
      const demo = getDemoHousehold(this.db);
      if (demo) candidate = demo;
    }
    if (!candidate && orgName) {
      candidate = this.db.get<HouseholdRow>("SELECT * FROM households WHERE lower(name) = lower(?) ORDER BY id LIMIT 1", orgName);
    }
    if (!candidate) return null;

    const existingOrg = getSetting(this.db, householdOrgKey(candidate.id));
    if (existingOrg && existingOrg !== orgId) return null;
    setSetting(this.db, orgKey(orgId), String(candidate.id));
    setSetting(this.db, householdOrgKey(candidate.id), orgId);
    logAudit(this.db, {
      householdId: candidate.id,
      actorKind: "system",
      action: "auth.org_bound",
      target: candidate.id.toString(),
      meta: { organizationId: orgId },
    });
    return candidate;
  }
}
