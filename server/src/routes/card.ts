import type { Hono } from "hono";
import type { AppContext } from "../app";
import { sessionRequired, type AppEnv } from "../auth/middleware";
import { CAN_READ_SENSITIVITY, THRESHOLDS } from "../../../shared/src/constants";
import { listDocuments, listFacts, listOpenConflicts, listPeople, parseConflictFactIds } from "../services/facts";
import { buildHandoff } from "../services/handoff";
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

/** Role-scoped ICE card data: only documents/facts visible to the caller's role are included. */
export function buildCardView(ctx: AppContext, input: { role: Role; displayName: string; isDemo: boolean; householdId: number; householdName: string }): CardView {
  const now = new Date();
  const allowed = CAN_READ_SENSITIVITY[input.role];
  const handoff = buildHandoff(ctx.db, input.householdId, input.role, now);
  const docs = listDocuments(ctx.db, input.householdId).filter((d) => allowed.includes(d.sensitivity));
  const openConflicts = listOpenConflicts(ctx.db, input.householdId);
  const conflictedFactIds = new Set(openConflicts.flatMap((c) => parseConflictFactIds(c)));
  const facts = listFacts(ctx.db, input.householdId, { activeOnly: true }).filter(
    (f) => allowed.includes(f.sensitivity) && !conflictedFactIds.has(f.id),
  );

  const contacts = handoff.contacts;
  const reachUs = contacts.slice(0, 3).map((c, i) => `${i + 1}. ${c.name} — ${c.phone}${c.verifiedAt ? ` (${c.fresh ? "verified" : "last verified"} ${c.verifiedAt.slice(0, 10)})` : ""}`);
  const sections: CardSection[] = [];

  // Allergies, medications and epinephrine locations from the role-filtered handoff.
  const allergyLines = handoff.allergies.map((a) => `${a.subject}: ${a.value}`);
  const medLines = handoff.medications.map((m) => `${m.subject}: ${m.value}`);
  const epiLines = handoff.epinephrine.locations.length > 0
    ? [`Epinephrine auto-injectors: ${handoff.epinephrine.locations.map((l) => l.location).join("; ")}`]
    : [];
  if (allergyLines.length + medLines.length + epiLines.length > 0) {
    const sources = [
      ...new Set([
        ...handoff.allergies.map((a) => a.documentName),
        ...handoff.medications.map((m) => m.documentName),
        ...(handoff.epinephrine.locations.length > 0 ? [handoff.epinephrine.documentName] : []),
      ].filter((x): x is string => Boolean(x))),
    ];
    sections.push({
      key: "allergies",
      title: "Allergies & medical",
      lines: [...allergyLines, ...medLines, ...epiLines],
      sources,
    });
  }

  // Signed school pickup authorization: never truncate before the authorized adults list.
  if (handoff.pickup.documentName && handoff.pickup.quote) {
    const pickupLines = [`Signed authorization on file (${handoff.pickup.documentName})`];
    const quoteLines = handoff.pickup.quote
      .split(/\r?\n/)
      .map((l) => l.replace(/^[-*•]\s*/, "").trim())
      .filter(Boolean);
    pickupLines.push(...quoteLines);
    if (handoff.pickup.pendingOwnerStatements.length > 0) {
      pickupLines.push(
        ...handoff.pickup.pendingOwnerStatements.map((s) => `Owner note (not a signed authorization): ${s}`),
      );
    }
    sections.push({
      key: "pickup",
      title: "School pickup",
      lines: pickupLines,
      sources: [handoff.pickup.documentName],
    });
  }

  const vetDoc = docs.find((d) => /vet-record-milo|vet record|animal hospital/i.test(`${d.name} ${d.extracted_text ?? ""}`));
  const petFacts = facts.filter((f) => /milo/i.test(f.subject) && /^(diet|vet|pet_care)$/.test(f.predicate));
  if (vetDoc || petFacts.length > 0) {
    const lines = [...excerpt(vetDoc?.extracted_text ?? null, 8, 900), ...petFacts.map((f) => `${f.subject}: ${f.predicate.replace(/_/g, " ")} — ${f.value}`)];
    sections.push({ key: "pets", title: "Milo (dog)", lines: [...new Set(lines)], sources: vetDoc ? [vetDoc.name] : [] });
  }

  if (handoff.insuranceDocs.length > 0) {
    sections.push({
      key: "insurance",
      title: "Insurance",
      lines: handoff.insuranceDocs.flatMap((d) => excerpt(d.text, 3, 300)).slice(0, 8),
      sources: handoff.insuranceDocs.map((d) => d.name),
    });
  }

  if (handoff.waterShutoff.length > 0) {
    sections.push({
      key: "home",
      title: "Home basics",
      lines: handoff.waterShutoff.map((w) => `water shutoff: ${w.value}`),
      sources: [...new Set(handoff.waterShutoff.map((w) => w.documentName).filter((x): x is string => Boolean(x)))],
    });
  }

  const baseScope =
    input.role === "owner"
      ? "Owner view — every visible section is included, including owner-only facts where relevant."
      : input.role === "family"
        ? "Family view — owner-only documents and facts stay private and are not shown on this card."
        : "Sitter view — owner-only and family-only documents stay private. This card shows household-visible information only.";
  const scopeNote =
    handoff.omittedConflicts > 0
      ? `${baseScope} ${handoff.omittedConflicts} conflicting record set${handoff.omittedConflicts === 1 ? "" : "s"} hidden until Maya resolves ${handoff.omittedConflicts === 1 ? "it" : "them"} in the book.`
      : baseScope;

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
    footer:
      "Generated by Assembly Point from sources in Box — verify with the household. Not medical, legal or emergency advice; for an emergency call 911.",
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

// kept for potential future cards sections
export function cardPeopleCount(ctx: AppContext, householdId: number): number {
  return listPeople(ctx.db, householdId).filter((p) => p.active === 1).length;
}
