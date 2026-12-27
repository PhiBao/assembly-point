import type { Role } from "../../../shared/src/types";
import { Db } from "../db";
import { getPerson, HouseholdRow, listPeople, PersonRow } from "./facts";
import { logAudit } from "./audit";
import type { WorkOsAuth } from "../auth/workos";

export const ROLE_ACCESS_SUMMARY: Record<Role, string> = {
  owner: "Owner · everything: people, vault, drills, fixes, questions",
  family: "Family · plan + drills, adds facts/docs; no people or owner-only",
  sitter: "Sitter · ask + emergency info only",
};

export const ROLE_MATRIX: Array<{ role: Role; label: string; can: string[] }> = [
  { role: "owner", label: "Owner", can: ["Manage people and roles", "Vault: every document", "Run drills and apply fixes", "Answer open questions", "Ask the house"] },
  { role: "family", label: "Family", can: ["Vault: household + family documents", "Run drills and apply fixes", "Add facts and documents", "Ask the house"] },
  { role: "sitter", label: "Sitter", can: ["Ask the house (household-visible info)", "Emergency card, sitter view"] },
];

export class PeopleError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "PeopleError";
    this.code = code;
    this.status = status;
  }
}

export interface PeopleDeps {
  db: Db;
  workos: WorkOsAuth;
}

export interface PeopleActor {
  householdId: number;
  role: Role;
  isDemo: boolean;
  workosUserId?: string;
}

export function listHouseholdPeople(deps: PeopleDeps, actor: PeopleActor) {
  const showEmails = actor.role === "owner";
  return listPeople(deps.db, actor.householdId).map((p) => ({
    id: p.id,
    name: p.display_name,
    role: p.role,
    active: p.active === 1,
    verifiedAt: p.verified_at,
    linked: Boolean(p.workos_user_id),
    access: ROLE_ACCESS_SUMMARY[p.role],
    ...(showEmails ? { email: p.email } : {}),
  }));
}

/** Owner-only invitation through WorkOS. Demo sessions and households without a WorkOS organization are refused. */
export async function invitePerson(
  deps: PeopleDeps,
  actor: PeopleActor,
  household: HouseholdRow,
  input: { email: string; role: Role },
): Promise<{ id: string; email: string; state: string; expiresAt: string | null }> {
  if (actor.isDemo) {
    throw new PeopleError(403, "demo_restricted", "Demo mode cannot invite people. Sign in to manage people.");
  }
  if (actor.role !== "owner") throw new PeopleError(403, "forbidden", "Only an owner can invite people.");
  if (!deps.workos.enabled || !deps.workos.configuredOrganizationId) {
    throw new PeopleError(409, "no_workos_org", "This household is not linked to a WorkOS organization yet.");
  }
  try {
    const invitation = await deps.workos.sendInvitation({
      email: input.email,
      roleSlug: input.role,
      inviterUserId: actor.workosUserId,
    });
    logAudit(deps.db, {
      householdId: household.id,
      actorKind: "person",
      actorRole: "owner",
      action: "person.invite",
      target: invitation.id,
      meta: { role: input.role },
    });
    return invitation;
  } catch (e: any) {
    if (e instanceof PeopleError) throw e;
    const code = typeof e?.code === "string" ? e.code : "invite_failed";
    const message = code === "no_workos_org" ? e.message : "WorkOS could not send the invitation. Nothing was changed.";
    throw new PeopleError(502, code === "no_workos_org" ? "no_workos_org" : "invite_failed", message);
  }
}

/** Owner-only role change. Updates the WorkOS membership first when the person is linked, then the local row. */
export async function changePersonRole(
  deps: PeopleDeps,
  actor: PeopleActor,
  personId: number,
  role: Role,
): Promise<{ person: PersonRow; previousRole: Role; workosUpdated: boolean }> {
  if (actor.isDemo) {
    throw new PeopleError(403, "demo_restricted", "Demo mode cannot change roles. Sign in to manage people.");
  }
  if (actor.role !== "owner") throw new PeopleError(403, "forbidden", "Only an owner can change roles.");
  const person = getPerson(deps.db, actor.householdId, personId);
  if (!person) throw new PeopleError(404, "not_found", "That person is not in this household.");
  const previousRole = person.role;
  if (previousRole === role) return { person, previousRole, workosUpdated: false };

  if (previousRole === "owner" && person.active === 1) {
    const owners = deps.db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM people WHERE household_id = ? AND role = 'owner' AND active = 1",
      actor.householdId,
    )?.n ?? 0;
    if (owners <= 1) throw new PeopleError(409, "last_owner", "A household needs at least one active owner.");
  }

  let workosUpdated = false;
  if (person.workos_user_id) {
    try {
      await deps.workos.updateMembershipRole({ userId: person.workos_user_id, roleSlug: role });
      workosUpdated = true;
    } catch (e: any) {
      throw new PeopleError(502, "workos_unavailable", "WorkOS could not be updated. Nothing was changed.");
    }
  }

  deps.db.run("UPDATE people SET role = ? WHERE household_id = ? AND id = ?", role, actor.householdId, personId);
  logAudit(deps.db, {
    householdId: actor.householdId,
    actorKind: "person",
    actorRole: "owner",
    action: "person.role_change",
    target: String(personId),
    meta: { from: previousRole, to: role, workosUpdated },
  });
  return { person: getPerson(deps.db, actor.householdId, personId)!, previousRole, workosUpdated };
}
