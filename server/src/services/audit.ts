import { Db, nowIso } from "../db";

export interface AuditEvent {
  householdId?: number | null;
  actorKind?: string;
  actorRole?: string;
  action: string;
  target?: string;
  meta?: Record<string, unknown>;
}

/** Record an audit event. Callers must never pass secrets, raw document text, transcripts or emails. */
export function logAudit(db: Db, event: AuditEvent): void {
  db.run(
    `INSERT INTO audit_events (household_id, actor_kind, actor_role, action, target, meta_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    event.householdId ?? null,
    event.actorKind ?? null,
    event.actorRole ?? null,
    event.action,
    event.target ?? null,
    event.meta ? JSON.stringify(event.meta).slice(0, 1000) : null,
    nowIso(),
  );
}

export function listAudit(db: Db, householdId: number, limit = 50): Array<Record<string, unknown>> {
  return db.all(
    `SELECT id, actor_kind, actor_role, action, target, meta_json, created_at
     FROM audit_events WHERE household_id = ? ORDER BY id DESC LIMIT ?`,
    householdId,
    limit,
  );
}
