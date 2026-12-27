import type { Hono } from "hono";
import type { AppContext } from "../app";
import { sessionRequired, type AppEnv } from "../auth/middleware";
import { CAN_READ_SENSITIVITY, THRESHOLDS } from "../../../shared/src/constants";
import { listDocuments, listFacts, listOpenConflicts, listPeople, parseConflictFactIds } from "../services/facts";
import type { CardSection, CardView, Role } from "../../../shared/src/types";

function excerpt(text: string | null, maxLines = 4, maxChars = 420): string[] {
  if (!text) return [];
  const lines = text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.replace(/^#{1,6}\s*/, "").replace(/^[-*•]\s+/, "").trim())
    .filter((l) => l.length > 0 && !/^\(placeholder\)$/i.test(l));
  const out: string[] = [];
  let total = 0;
  for (const line of lines) {
    if (out.length >= maxLines || total + line.length > maxChars) break;
    out.push(line);
    total += line.length;
  }
  return out;
}

function isFreshContact(iso: string | null, nowMs: number): boolean {
  if (!iso) return false;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return false;
  const diff = (nowMs - t) / 86400000;
  return diff >= -0.01 && diff <= THRESHOLDS.contactVerifiedDays;
}

/** Role-scoped ICE card data: only documents/facts visible to the caller's role are included. */
export function buildCardView(ctx: AppContext, input: { role: Role; displayName: string; isDemo: boolean; householdId: number; householdName: string }): CardView {
  const now = new Date();
  const nowMs = now.getTime();
  const allowed = CAN_READ_SENSITIVITY[input.role];
  const docs = listDocuments(ctx.db, input.householdId).filter((d) => allowed.includes(d.sensitivity));
  const openConflicts = listOpenConflicts(ctx.db, input.householdId);
  const conflictedFactIds = new Set(openConflicts.flatMap((c) => parseConflictFactIds(c)));
  const facts = listFacts(ctx.db, input.householdId, { activeOnly: true }).filter(
    (f) => allowed.includes(f.sensitivity) && !conflictedFactIds.has(f.id),
  );

  const contacts = facts
    .filter((f) => f.predicate === "emergency_contact")
    .map((f) => ({ name: f.subject, phone: f.value, verifiedAt: f.verified_at, fresh: isFreshContact(f.verified_at, nowMs) }))
    .sort((a, b) => Number(b.fresh) - Number(a.fresh) || (b.verifiedAt ?? "").localeCompare(a.verifiedAt ?? ""));
  const reachUs = contacts.slice(0, 3).map((c, i) => `${i + 1}. ${c.name} — ${c.phone}${c.verifiedAt ? ` (${c.fresh ? "verified" : "last verified"} ${c.verifiedAt.slice(0, 10)})` : ""}`);

  const sections: CardSection[] = [];

  const allergyLines = facts
    .filter((f) => f.predicate === "allergy")
    .map((f) => `${f.subject}: ${f.value}`);
  if (allergyLines.length > 0) {
    sections.push({
      key: "allergies",
      title: "Allergies & medical",
      lines: allergyLines,
      sources: [...new Set(facts.filter((f) => f.predicate === "allergy").map((f) => docs.find((d) => d.id === f.source_document_id)?.name).filter((x): x is string => Boolean(x)))],
    });
  }

  // Family-visible medication facts only appear for owner/family (sitter never sees family-sensitivity facts).
  const medLines = facts.filter((f) => f.predicate === "medication").map((f) => `${f.subject}: ${f.value}`);
  if (medLines.length > 0) {
    const sec = sections.find((s) => s.key === "allergies");
    if (sec) {
      sec.lines.push(...medLines);
      sec.sources = [...new Set([...sec.sources, ...facts.filter((f) => f.predicate === "medication").map((f) => docs.find((d) => d.id === f.source_document_id)?.name).filter((x): x is string => Boolean(x))])];
    } else {
      sections.push({ key: "allergies", title: "Allergies & medical", lines: medLines, sources: [] });
    }
  }

  const pickupDoc = docs.find((d) => d.name.toLowerCase().includes("pickup-authorization"));
  if (pickupDoc) {
    sections.push({ key: "pickup", title: "School pickup", lines: excerpt(pickupDoc.extracted_text, 4), sources: [pickupDoc.name] });
  }

  const vetDoc = docs.find((d) => d.name.toLowerCase().includes("vet-record-milo"));
  const petFactLines = facts.filter((f) => f.subject.toLowerCase().includes("milo")).map((f) => `${f.subject}: ${f.predicate.replace(/_/g, " ")} — ${f.value}`);
  if (vetDoc || petFactLines.length > 0) {
    const lines = [...excerpt(vetDoc?.extracted_text ?? null, 4), ...petFactLines];
    sections.push({ key: "pets", title: "Milo (dog)", lines: [...new Set(lines)], sources: vetDoc ? [vetDoc.name] : [] });
  }

  const insuranceDocs = docs.filter((d) => d.category === "insurance");
  if (insuranceDocs.length > 0) {
    sections.push({
      key: "insurance",
      title: "Insurance",
      lines: insuranceDocs.flatMap((d) => excerpt(d.extracted_text, 3)).slice(0, 6),
      sources: insuranceDocs.map((d) => d.name),
    });
  }

  const homeFacts = facts.filter((f) => ["water_shutoff"].includes(f.predicate)).map((f) => `${f.predicate.replace(/_/g, " ")}: ${f.value}`);
  if (homeFacts.length > 0) {
    sections.push({
      key: "home",
      title: "Home basics",
      lines: homeFacts,
      sources: [...new Set(facts.filter((f) => f.predicate === "water_shutoff").map((f) => docs.find((d) => d.id === f.source_document_id)?.name).filter((x): x is string => Boolean(x)))],
    });
  }

  // Sitter/family never get owner-only facts or documents; the scope note states it plainly.
  const scopeNote =
    input.role === "owner"
      ? "Owner view — every visible section is included, including owner-only facts where relevant."
      : input.role === "family"
        ? "Family view — owner-only documents and facts stay private and are not shown on this card."
        : "Sitter view — owner-only and family-only documents stay private. This card shows household-visible information only.";

  return {
    householdName: input.householdName,
    generatedAt: now.toISOString(),
    viewerRole: input.role,
    viewerName: input.displayName,
    isDemoSession: input.isDemo,
    scopeNote,
    contacts,
    reachUs,
    sections,
    askUrl: `${ctx.config.appUrl}/ask`,
    footer: "Generated by Assembly Point from sources in Box — verify with the household. Not medical, legal or emergency advice; for an emergency call 911.",
  };
}

export function registerCardRoutes(app: Hono<AppEnv>, ctx: AppContext): void {
  app.get("/api/card", (c) => {
    const auth = sessionRequired(c);
    if (auth instanceof Response) return auth;
    const view = buildCardView(ctx, {
      role: auth.role,
      displayName: auth.displayName,
      isDemo: auth.isDemo,
      householdId: auth.householdId,
      householdName: auth.householdName,
    });
    c.header("Cache-Control", "no-store");
    return c.json(view);
  });
}

// people list kept available for future card sections (e.g., verified people row); avoids unused import.
export function cardPeopleCount(ctx: AppContext, householdId: number): number {
  return listPeople(ctx.db, householdId).filter((p) => p.active === 1).length;
}
