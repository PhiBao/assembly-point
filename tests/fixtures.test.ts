import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { DRILLS, getAllRequirements } from "../shared/src/drills";
import { quoteIsSubstring } from "../shared/src/text";
import type { FixtureManifest, GroundTruthFile } from "../shared/src/types";

const ROOT = path.resolve(import.meta.dirname, "..");
const readJson = <T>(rel: string): T => JSON.parse(fs.readFileSync(path.join(ROOT, rel), "utf8")) as T;

const manifest = readJson<FixtureManifest>("fixtures/household-manifest.json");
const ground = readJson<GroundTruthFile>("fixtures/ground-truth.json");
const staticMap = readJson<{
  requirements: Record<string, { addressed: boolean; note: string }>;
}>("fixtures/baseline/static-checklist-map.json");

const requirements = getAllRequirements();
const reqKeys = requirements.map((r) => r.key);

describe("golden household manifest", () => {
  it("has 12 documents, 3 people, and 6 drills / 29 requirements", () => {
    expect(manifest.documents).toHaveLength(12);
    expect(manifest.people.map((p) => p.name)).toEqual(["Maya Alvarez", "Dev Alvarez", "Jules"]);
    expect(manifest.people.find((p) => p.name === "Jules")?.active).toBe(false);
    expect(manifest.people.find((p) => p.role === "sitter")?.active).toBe(false);
    expect(DRILLS).toHaveLength(6);
    expect(requirements).toHaveLength(29);
    expect(new Set(reqKeys).size).toBe(29);
  });

  it("every document file exists and its path matches the manifest", () => {
    for (const d of manifest.documents) {
      const full = path.join(ROOT, d.sourcePath);
      expect(fs.existsSync(full), d.sourcePath).toBe(true);
      expect(d.sourcePath.endsWith(d.name), d.name).toBe(true);
      const text = fs.readFileSync(full, "utf8");
      expect(text.length).toBeGreaterThan(80);
    }
  });

  it("every fact is doc-backed with an exact quote and inherits document sensitivity", () => {
    const docs = new Map(manifest.documents.map((d) => [d.name, d]));
    for (const f of manifest.facts) {
      const d = docs.get(f.document);
      expect(d, `doc for fact ${f.predicate}`).toBeTruthy();
      const text = fs.readFileSync(path.join(ROOT, d!.sourcePath), "utf8");
      expect(quoteIsSubstring(f.quote, text), `quote for ${f.predicate}: ${f.quote}`).toBe(true);
      expect(f.sensitivity).toBe(d!.sensitivity);
    }
  });

  it("contains only synthetic PII (555 phones, .example emails, placeholders)", () => {
    for (const d of manifest.documents) {
      const text = fs.readFileSync(path.join(ROOT, d.sourcePath), "utf8");
      expect(text).not.toMatch(/@/);
      const phones = text.match(/\(\d{3}\) \d{3}-\d{4}/g) ?? [];
      for (const p of phones) expect(p.startsWith("(555) ")).toBe(true);
      expect(text.toLowerCase()).not.toContain("kiter");
      expect(text.toLowerCase()).not.toContain("gmail");
    }
    for (const p of manifest.people) expect(p.email.endsWith(".example")).toBe(true);
  });

  it("does not contain fix keywords that would flip gaps before any fix", () => {
    const forbidden = [
      "jules",
      "backup",
      "carrier",
      "blanket",
      "secondary",
      "inventory",
      "birth certificate",
      "plumber",
      "itinerary",
      "booking",
      "phone provider",
      "bank",
      "meeting place",
      "out-of-area",
      "go-bag",
    ];
    const all = manifest.documents
      .map((d) => fs.readFileSync(path.join(ROOT, d.sourcePath), "utf8"))
      .join("\n")
      .toLowerCase();
    for (const k of forbidden) expect(all, `keyword present initially: ${k}`).not.toContain(k);
  });
});

describe("drill catalog vs ground truth", () => {
  it("has every requirement, source, retrieval query, Jev question, check and fix hint", () => {
    for (const r of requirements) {
      expect(r.title.length).toBeGreaterThan(10);
      expect(r.retrievalQuery.length).toBeGreaterThan(8);
      expect(r.jevSatisfies.length).toBeGreaterThan(8);
      expect(r.jevContradiction.length).toBeGreaterThan(8);
      expect(r.checks.length).toBeGreaterThan(0);
      expect(r.fixHint.length).toBeGreaterThan(5);
      expect(r.source.length).toBeGreaterThan(5);
    }
    expect(new Set(DRILLS.map((d) => d.key)).size).toBe(6);
  });

  it("matches ground-truth keys, splits and counts", () => {
    expect(Object.keys(ground.requirements).sort()).toEqual([...reqKeys].sort());
    const tuning = requirements.filter((r) => DRILLS.find((d) => d.requirements.some((x) => x.key === r.key))?.split === "tuning");
    expect(tuning.map((r) => r.key)).toEqual(ground.splits.tuning);
    expect(tuning).toHaveLength(14);
    expect(ground.splits.heldout).toHaveLength(15);
    const keys = requirements.map((r) => r.key);
    expect(ground.splits.tuning.every((k) => k.startsWith("D1") || k.startsWith("D2") || k.startsWith("D3"))).toBe(true);
    expect(ground.splits.heldout.every((k) => k.startsWith("D4") || k.startsWith("D5") || k.startsWith("D6"))).toBe(true);
    expect(ground.splits.tuning.length + ground.splits.heldout.length).toBe(keys.length);

    const counts = { total: reqKeys.length, met: 0, unmet: 0, unknown: 0 };
    for (const k of reqKeys) {
      const t = ground.requirements[k].truth;
      expect(["met", "unmet", "unknown"], k).toContain(t);
      counts[t] += 1;
    }
    expect(counts).toEqual({ total: 29, met: 9, unmet: 14, unknown: 6 });
    expect(ground.counts).toEqual(counts);
  });

  it("evidenceDoc references a fixture document (or none)", () => {
    const names = new Set(manifest.documents.map((d) => d.name));
    for (const k of reqKeys) {
      const e = ground.requirements[k];
      if (e.evidenceDoc !== "none") expect(names.has(e.evidenceDoc), `${k}: ${e.evidenceDoc}`).toBe(true);
      expect(e.reason.length).toBeGreaterThan(10);
    }
  });

  it("static checklist map covers every requirement", () => {
    expect(Object.keys(staticMap.requirements).sort()).toEqual([...reqKeys].sort());
    for (const k of reqKeys) expect(typeof staticMap.requirements[k].addressed).toBe("boolean");
  });

  it("fix hints for unmet/unknown requirements are actionable", () => {
    for (const k of reqKeys) {
      const truth = ground.requirements[k].truth;
      if (truth === "unmet") {
        const req = requirements.find((r) => r.key === k)!;
        expect(["answer-voice", "upload-document", "add-fact", "invite-helper", "verify-contact", "resolve-conflict"]).toContain(
          req.fixKind,
        );
      }
    }
  });
});
