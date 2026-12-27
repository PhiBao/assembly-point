import { describe, expect, it } from "vitest";
import { conflictValueKey, groupConflictFacts } from "../web/src/lib/conflicts";

describe("T27.8 conflict UI grouping", () => {
  it("groups duplicate identical conflict values (two 2233 sources) with per-source facts and keeps distinct values separate", () => {
    const facts = [
      { id: 1, value: "(555) 010-2233", documentName: "pediatric-record-2026.md", quote: "Pediatrician: Dr. Priya Shah — (555) 010-2233" },
      { id: 2, value: "(555) 010-2233", documentName: "health-insurance-card.md", quote: "PCP: Dr. Priya Shah — (555) 010-2233" },
      { id: 3, value: "(555) 010-2299", documentName: "allergy-action-plan.md", quote: "Contact: pediatrician Dr. Priya Shah at (555) 010-2299." },
    ];
    const groups = groupConflictFacts(facts);
    expect(groups).toHaveLength(2);
    expect(groups[0].value).toBe("(555) 010-2233");
    expect(groups[0].facts.map((f) => f.id)).toEqual([1, 2]);
    expect(groups[0].facts.map((f) => f.documentName)).toEqual(["pediatric-record-2026.md", "health-insurance-card.md"]);
    expect(groups[0].facts.map((f) => f.quote)).toEqual([
      "Pediatrician: Dr. Priya Shah — (555) 010-2233",
      "PCP: Dr. Priya Shah — (555) 010-2233",
    ]);
    expect(groups[1].value).toBe("(555) 010-2299");
    expect(groups[1].facts).toHaveLength(1);
  });

  it("normalizes phone formatting variants into one value group and collapses whitespace on text values", () => {
    expect(conflictValueKey("(555) 010-2233")).toBe(conflictValueKey("555-010-2233"));
    expect(conflictValueKey("(555) 010-2233")).toBe("phone:5550102233");
    expect(conflictValueKey("  A   Value ")).toBe("a value");
    const groups = groupConflictFacts([
      { value: "(555) 010-2233", source: "a" },
      { value: "555.010.2233", source: "b" },
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].facts).toHaveLength(2);
  });
});
