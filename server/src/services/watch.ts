import type { AppContext } from "../app";
import { logAudit } from "./audit";
import type { HouseholdRow } from "./facts";
import type { WatchFinding, WatchFindingKind, WatchRunView, WatchSummary } from "../../../shared/src/types";
import { THRESHOLDS } from "../../../shared/src/constants";

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
export const OPEN_QUESTION_AGE_HOURS = 24;

export const WATCH_SCHEDULE = {
  cron: "0 13 * * *",
  timezone: "UTC",
  description: "The house checks its own paperwork every day at 13:00 UTC.",
} as const;

export type WatchTrigger = "owner" | "loopback" | "test";
export type DigestOutcome = "sent" | "disabled" | "demo" | "no_recipient" | "agentmail_unavailable";

export interface WatchRunOptions {
  trigger: WatchTrigger;
  now?: Date;
  demoSession?: boolean;
  skipDigest?: boolean;
}

export interface WatchRunOutcome {
  householdId: number;
  householdName: string;
  isDemo: boolean;
  runId: number;
  startedAt: string;
  findings: WatchFinding[];
  findingsCount: number;
  emailed: boolean;
  digest: DigestOutcome;
  error: string | null;
}

function startOfUtcDay(now: Date): number {
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
}

function parseDateOnly(value: string | null | undefined): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec((value ?? "").trim());
  if (!m) return null;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isFinite(t) ? t : null;
}

function daysBetween(fromDayMs: number, toDayMs: number): number {
  return Math.round((toDayMs - fromDayMs) / DAY_MS);
}

function dayLabel(days: number): string {
  const n = Math.abs(days);
  return `${n} ${n === 1 ? "day" : "days"}`;
}

/** Add calendar months in UTC (overflow rolls naturally, matching date-only comparisons). */
function addUtcMonths(now: Date, months: number): number {
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + months, now.getUTCDate());
}

function severityRank(severity: WatchFinding["severity"]): number {
  return severity === "urgent" ? 0 : 1;
}

const KIND_ORDER: Record<WatchFindingKind, number> = {
  document_expiring: 0,
  passport_expiry: 1,
  contact_stale: 2,
  open_conflict: 3,
  open_question: 4,
};

/** Pure readiness checks against the household's current book. Findings carry refs + metadata, not private text. */
export function computeWatchFindings(db: AppContext["db"], householdId: number, now: Date = new Date()): WatchFinding[] {
  const findings: WatchFinding[] = [];
  const today = startOfUtcDay(now);
  const nowMs = now.getTime();

  // 1. Documents expiring within 60 days (including already-expired documents).
  const docs = db.all<{ id: number; name: string; category: string; expires_on: string | null }>(
    "SELECT id, name, category, expires_on FROM documents WHERE household_id = ? AND expires_on IS NOT NULL AND expires_on <> '' ORDER BY expires_on, id",
    householdId,
  );
  for (const doc of docs) {
    const expires = parseDateOnly(doc.expires_on);
    if (expires === null) continue;
    const daysLeft = daysBetween(today, expires);
    if (daysLeft > THRESHOLDS.docExpiryWarnDays) continue;
    const title =
      daysLeft < 0
        ? `Expired ${dayLabel(daysLeft)} ago`
        : daysLeft === 0
          ? "Expires today"
          : `Expires in ${dayLabel(daysLeft)}`;
    findings.push({
      id: `document:${doc.id}`,
      kind: "document_expiring",
      severity: daysLeft <= 7 ? "urgent" : "warning",
      title,
      detail: `${doc.name} · expires ${doc.expires_on}`,
      refId: doc.id,
      daysLeft,
    });
  }

  // 2. Passports expiring within 6 months (from active passport_expiry facts, with a document fallback).
  const cutoff = addUtcMonths(now, THRESHOLDS.passportMonthsAfterReturn);
  const passportFacts = db.all<{ id: number; subject: string; value: string }>(
    "SELECT id, subject, value FROM facts WHERE household_id = ? AND status = 'active' AND predicate = 'passport_expiry' ORDER BY id",
    householdId,
  );
  const passportExpiries = new Set<string>();
  for (const fact of passportFacts) {
    const dateStr = /(\d{4}-\d{2}-\d{2})/.exec(fact.value)?.[1] ?? null;
    const expires = parseDateOnly(dateStr);
    if (expires === null || dateStr === null) continue;
    if (expires > cutoff) continue;
    passportExpiries.add(dateStr);
    const daysLeft = daysBetween(today, expires);
    findings.push({
      id: `passport:fact:${fact.id}`,
      kind: "passport_expiry",
      severity: daysLeft <= 30 ? "urgent" : "warning",
      title:
        daysLeft < 0
          ? `Passport expired ${dayLabel(daysLeft)} ago`
          : daysLeft === 0
            ? "Passport expires today"
            : `Passport expires in ${dayLabel(daysLeft)}`,
      detail: `${fact.subject} · expires ${dateStr} · needs ${THRESHOLDS.passportMonthsAfterReturn} months validity after return`,
      refId: fact.id,
      daysLeft,
    });
  }
  const passportDocs = db.all<{ id: number; name: string; expires_on: string | null }>(
    "SELECT id, name, expires_on FROM documents WHERE household_id = ? AND lower(category) = 'identity' AND lower(name) LIKE '%passport%' AND expires_on IS NOT NULL AND expires_on <> '' ORDER BY id",
    householdId,
  );
  for (const doc of passportDocs) {
    const expires = parseDateOnly(doc.expires_on);
    if (expires === null || expires > cutoff || !doc.expires_on) continue;
    if (passportExpiries.has(doc.expires_on)) continue;
    passportExpiries.add(doc.expires_on);
    const daysLeft = daysBetween(today, expires);
    const subject = doc.name.replace(/\.[a-z0-9]+$/i, "").replace(/[-_]+/g, " ");
    findings.push({
      id: `passport:doc:${doc.id}`,
      kind: "passport_expiry",
      severity: daysLeft <= 30 ? "urgent" : "warning",
      title:
        daysLeft < 0
          ? `Passport expired ${dayLabel(daysLeft)} ago`
          : daysLeft === 0
            ? "Passport expires today"
            : `Passport expires in ${dayLabel(daysLeft)}`,
      detail: `${subject} · expires ${doc.expires_on} · needs ${THRESHOLDS.passportMonthsAfterReturn} months validity after return`,
      refId: doc.id,
      daysLeft,
    });
  }

  // 3. Emergency contacts not verified in 365 days (or never verified).
  const contacts = db.all<{ id: number; subject: string; verified_at: string | null }>(
    "SELECT id, subject, verified_at FROM facts WHERE household_id = ? AND status = 'active' AND predicate = 'emergency_contact' ORDER BY id",
    householdId,
  );
  for (const contact of contacts) {
    const verifiedMs = contact.verified_at ? Date.parse(contact.verified_at) : NaN;
    const daysStale = Number.isFinite(verifiedMs) ? Math.max(0, Math.floor((nowMs - verifiedMs) / DAY_MS)) : null;
    if (daysStale !== null && daysStale <= THRESHOLDS.contactVerifiedDays) continue;
    findings.push({
      id: `contact:${contact.id}`,
      kind: "contact_stale",
      severity: "warning",
      title: "Emergency contact needs re-verification",
      detail:
        daysStale === null
          ? `${contact.subject} · never verified`
          : `${contact.subject} · last verified ${contact.verified_at!.slice(0, 10)} (${dayLabel(daysStale)} ago)`,
      refId: contact.id,
      ...(daysStale === null ? {} : { daysStale }),
    });
  }

  // 4. Open conflicts.
  const conflicts = db.all<{ id: number; subject_key: string; predicate: string }>(
    "SELECT id, subject_key, predicate FROM conflicts WHERE household_id = ? AND status = 'open' ORDER BY id",
    householdId,
  );
  for (const conflict of conflicts) {
    findings.push({
      id: `conflict:${conflict.id}`,
      kind: "open_conflict",
      severity: "warning",
      title: "Open conflict needs an owner decision",
      detail: `${conflict.subject_key} · ${conflict.predicate.replace(/_/g, " ")} — records disagree`,
      refId: conflict.id,
    });
  }

  // 5. Open questions older than 24 hours (no question text copied into the finding).
  const cutoffIso = new Date(nowMs - OPEN_QUESTION_AGE_HOURS * HOUR_MS).toISOString();
  const questions = db.all<{ id: number; asked_by_role: string; created_at: string }>(
    "SELECT id, asked_by_role, created_at FROM questions WHERE household_id = ? AND status = 'open' AND created_at < ? ORDER BY created_at, id",
    householdId,
    cutoffIso,
  );
  for (const question of questions) {
    const createdMs = Date.parse(question.created_at);
    if (!Number.isFinite(createdMs)) continue;
    const hoursOpen = Math.floor((nowMs - createdMs) / HOUR_MS);
    if (hoursOpen < OPEN_QUESTION_AGE_HOURS) continue;
    findings.push({
      id: `question:${question.id}`,
      kind: "open_question",
      severity: "warning",
      title: `Open question is ${hoursOpen} h old`,
      detail: `Asked by ${question.asked_by_role} · waiting for an owner answer`,
      refId: question.id,
      hoursOpen,
    });
  }

  return findings.sort(
    (a, b) =>
      severityRank(a.severity) - severityRank(b.severity) ||
      KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
      a.id.localeCompare(b.id),
  );
}

function parseFindings(raw: string | null | undefined): WatchFinding[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (f): f is WatchFinding =>
        f &&
        typeof f === "object" &&
        typeof f.id === "string" &&
        typeof f.kind === "string" &&
        typeof f.severity === "string" &&
        typeof f.title === "string" &&
        typeof f.detail === "string" &&
        typeof f.refId === "number",
    );
  } catch {
    return [];
  }
}

export function emptyWatchSummary(): WatchSummary {
  return { lastRunAt: null, findingsCount: null, findings: [], lastError: null };
}

/** Latest effective watch state: last successful run, plus a warning if the most recent attempt failed. */
export function latestWatchSummary(db: AppContext["db"], householdId: number): WatchSummary {
  const latest = db.get<{ started_at: string; findings_json: string; error: string | null }>(
    "SELECT started_at, findings_json, error FROM watch_runs WHERE household_id = ? ORDER BY id DESC LIMIT 1",
    householdId,
  );
  if (!latest) return emptyWatchSummary();
  if (latest.error) {
    const lastSuccess = db.get<{ started_at: string; findings_json: string }>(
      "SELECT started_at, findings_json FROM watch_runs WHERE household_id = ? AND error IS NULL ORDER BY id DESC LIMIT 1",
      householdId,
    );
    const findings = lastSuccess ? parseFindings(lastSuccess.findings_json) : [];
    return {
      lastRunAt: lastSuccess?.started_at ?? null,
      findingsCount: lastSuccess ? findings.length : null,
      findings,
      lastError: { startedAt: latest.started_at, message: "The last watch run failed; showing the last successful run." },
    };
  }
  const findings = parseFindings(latest.findings_json);
  return { lastRunAt: latest.started_at, findingsCount: findings.length, findings, lastError: null };
}

export function listWatchRuns(db: AppContext["db"], householdId: number, limit = 20): WatchRunView[] {
  const rows = db.all<{
    id: number;
    started_at: string;
    findings_json: string;
    emailed: number;
    error: string | null;
  }>(
    "SELECT id, started_at, findings_json, emailed, error FROM watch_runs WHERE household_id = ? ORDER BY id DESC LIMIT ?",
    householdId,
    limit,
  );
  return rows.map((row) => {
    const findings = parseFindings(row.findings_json);
    return {
      id: row.id,
      startedAt: row.started_at,
      findings,
      findingsCount: findings.length,
      emailed: row.emailed === 1,
      error: row.error,
    };
  });
}

function countKinds(findings: WatchFinding[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const f of findings) out[f.kind] = (out[f.kind] ?? 0) + 1;
  return out;
}

function buildDigest(householdName: string, findings: WatchFinding[], now: Date, appUrl: string): { subject: string; text: string } {
  const n = findings.length;
  const subject = `Assembly Point watch — ${n} readiness finding${n === 1 ? "" : "s"} for ${householdName}`;
  const lines = findings.map((f) => `- [${f.severity.toUpperCase()}] ${f.title} — ${f.detail}`);
  const text = [
    "Assembly Point readiness watch",
    "",
    `Household: ${householdName}`,
    `Checked: ${now.toISOString()}`,
    "",
    n === 0 ? "No readiness gaps found. The house's book is current." : `${n} finding${n === 1 ? "" : "s"}:`,
    ...(n === 0 ? [] : lines),
    "",
    `Open the house: ${appUrl}/house`,
    "",
    "This digest only lists readiness metadata, never document text or private answers. Sent because WATCH_EMAIL=1 is enabled for this household.",
  ].join("\n");
  return { subject, text };
}

/**
 * Run the readiness watch for one household, persist the watch_runs row + audit, and optionally
 * send the owner digest. Digest is skipped when disabled, for demo households/sessions, when no
 * OWNER_EMAIL is configured, or when AgentMail is unavailable (logged and never fatal).
 */
export async function runWatchForHousehold(
  ctx: AppContext,
  household: HouseholdRow,
  opts: WatchRunOptions,
): Promise<WatchRunOutcome> {
  const now = opts.now ?? new Date();
  const startedAt = now.toISOString();
  let findings: WatchFinding[];
  try {
    findings = computeWatchFindings(ctx.db, household.id, now);
  } catch (e: any) {
    const errorType = e?.name ? String(e.name).slice(0, 60) : "Error";
    const ins = ctx.db.run(
      "INSERT INTO watch_runs (household_id, started_at, findings_json, emailed, error) VALUES (?, ?, '[]', 0, ?)",
      household.id,
      startedAt,
      `watch_failed:${errorType}`,
    );
    const runId = Number(ins.lastInsertRowid);
    logAudit(ctx.db, {
      householdId: household.id,
      actorKind: opts.trigger === "owner" ? "owner" : "system",
      actorRole: opts.trigger === "owner" ? "owner" : undefined,
      action: "watch.failed",
      target: String(runId),
      meta: { trigger: opts.trigger, errorType },
    });
    return {
      householdId: household.id,
      householdName: household.name,
      isDemo: household.is_demo === 1,
      runId,
      startedAt,
      findings: [],
      findingsCount: 0,
      emailed: false,
      digest: "disabled",
      error: "watch_failed",
    };
  }

  const ins = ctx.db.run(
    "INSERT INTO watch_runs (household_id, started_at, findings_json, emailed, error) VALUES (?, ?, ?, 0, NULL)",
    household.id,
    startedAt,
    JSON.stringify(findings),
  );
  const runId = Number(ins.lastInsertRowid);

  let emailed = false;
  let digest: DigestOutcome;
  if (opts.skipDigest) {
    digest = "disabled";
  } else if (!ctx.config.watchEmail) {
    digest = "disabled";
  } else if (household.is_demo === 1 || opts.demoSession) {
    digest = "demo";
  } else if (!ctx.config.ownerEmail) {
    digest = "no_recipient";
  } else {
    try {
      const inboxes = await ctx.agentmail.listInboxes();
      const inbox = inboxes[0];
      if (!inbox) {
        digest = "agentmail_unavailable";
        logAudit(ctx.db, {
          householdId: household.id,
          actorKind: "system",
          action: "watch.digest_skipped",
          target: String(runId),
          meta: { reason: "no_inbox" },
        });
        console.warn(JSON.stringify({ event: "watch_digest_skipped", householdId: household.id, reason: "no_inbox" }));
      } else {
        const digestBody = buildDigest(household.name, findings, now, ctx.config.appUrl);
        await ctx.agentmail.sendMessage(inbox.id, ctx.config.ownerEmail, digestBody.subject, digestBody.text);
        emailed = true;
        digest = "sent";
        ctx.db.run("UPDATE watch_runs SET emailed = 1 WHERE id = ?", runId);
        logAudit(ctx.db, {
          householdId: household.id,
          actorKind: "system",
          action: "watch.digest_sent",
          target: String(runId),
          meta: { findings: findings.length },
        });
      }
    } catch (e: any) {
      digest = "agentmail_unavailable";
      const reason = e?.name ? String(e.name).slice(0, 60) : "Error";
      logAudit(ctx.db, {
        householdId: household.id,
        actorKind: "system",
        action: "watch.digest_skipped",
        target: String(runId),
        meta: { reason: "agentmail_unavailable", errorType: reason },
      });
      console.warn(JSON.stringify({ event: "watch_digest_skipped", householdId: household.id, reason: "agentmail_unavailable", errorType: reason }));
    }
  }

  logAudit(ctx.db, {
    householdId: household.id,
    actorKind: opts.trigger === "owner" ? "owner" : "system",
    actorRole: opts.trigger === "owner" ? "owner" : undefined,
    action: "watch.run",
    target: String(runId),
    meta: { trigger: opts.trigger, findings: findings.length, kinds: countKinds(findings), emailed, digest },
  });

  return {
    householdId: household.id,
    householdName: household.name,
    isDemo: household.is_demo === 1,
    runId,
    startedAt,
    findings,
    findingsCount: findings.length,
    emailed,
    digest,
    error: null,
  };
}
