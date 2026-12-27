import { describe, expect, it } from "vitest";
import type { CheckContext, DrillEngineDeps } from "../server/src/services/drills";
import { evaluateRequirement } from "../server/src/services/drills";
import { OpenRouterService } from "../server/src/services/openrouter";
import { FactError, extractFactsWithModel } from "../server/src/services/facts";
import type { DocumentRow, FactRow, PersonRow, ConflictRow } from "../server/src/services/facts";
import type { PineconeMatch } from "../server/src/services/pinecone";
import type { EvidenceRetriever } from "../server/src/services/retrieval";
import type { RequirementSpec } from "../shared/src/types";

const NOW = new Date("2026-12-27T00:00:00.000Z");
const DOC_TEXT = "Water main shutoff: front yard, left of the porch, under the blue valve cover.";
const DOC: DocumentRow = {
  id: 1,
  household_id: 1,
  box_file_id: "box-notes",
  name: "house-notes.md",
  category: "home",
  sensitivity: "household",
  mime: "text/markdown",
  sha256: null,
  extracted_text: DOC_TEXT,
  expires_on: null,
  status: "parsed",
  source: "fixture",
  uploaded_by: "seed",
  created_at: NOW.toISOString(),
  updated_at: NOW.toISOString(),
};

const REQUIREMENT: RequirementSpec = {
  key: "T1",
  title: "The water shutoff is documented.",
  jevSatisfies: "Does the evidence document the water shutoff?",
  jevContradiction: "Does the evidence contradict the water shutoff being documented?",
  retrievalQuery: "water main shutoff",
  checks: [],
  fixKind: "answer-voice",
  fixHint: "Add the shutoff location.",
  source: "test",
};
const SEARCH_CTX = { householdId: 1, generation: "gen1", role: "owner" as const };
const NAMESPACES = { docs: "docs", facts: "facts", answers: "answers", drills: "drills" };

function match(overrides: Partial<PineconeMatch> = {}): PineconeMatch {
  return {
    id: "doc-1-00",
    score: 0.92,
    text: DOC_TEXT,
    metadata: {
      household_id: 1,
      generation: "gen1",
      sensitivity: "household",
      doc_id: "1",
      doc_name: "house-notes.md",
      kind: "doc",
    },
    ...overrides,
  };
}

function retrieverReturning(matches: PineconeMatch[]): EvidenceRetriever {
  return { searchDocuments: async () => matches };
}

function ctxWith(overrides: Partial<CheckContext> = {}): CheckContext {
  return { docs: [DOC], facts: [] as FactRow[], people: [] as PersonRow[], conflicts: [] as ConflictRow[], now: NOW, ...overrides };
}

function deps(overrides: Partial<DrillEngineDeps> = {}): DrillEngineDeps {
  return {
    db: null as any,
    retriever: retrieverReturning([match()]),
    decision: { ask: async () => ({ model: "mock-jev", answers: { satisfies: 0.93, contradiction: 0.03 }, ms: 1 }) },
    namespaces: NAMESPACES,
    now: () => NOW,
    ...overrides,
  };
}

const highJev = (satisfies = 0.95, contradiction = 0.01) => ({
  ask: async () => ({ model: "mock", answers: { satisfies, contradiction }, ms: 1 }),
});

describe("T22 verdict safety — a failed or unverified check is never MET", () => {
  it("returns MET only when deterministic checks pass, Jev clears thresholds, and a Box citation verifies", async () => {
    const result = await evaluateRequirement(REQUIREMENT, ctxWith(), deps(), SEARCH_CTX);
    expect(result.status).toBe("met");
    expect(result.evidence).toMatchObject({
      documentId: 1,
      documentName: "house-notes.md",
      boxFileId: "box-notes",
      quote: DOC_TEXT,
      quoteVerified: true,
      jev: { satisfies: 0.93, contradiction: 0.03 },
    });
  });

  it("honours the fixed Jev thresholds exactly and never METs below them or with high contradiction", async () => {
    const run = async (satisfies: number, contradiction: number) =>
      (await evaluateRequirement(REQUIREMENT, ctxWith(), deps({ decision: highJev(satisfies, contradiction) }), SEARCH_CTX)).status;
    expect(await run(0.85, 0.1)).toBe("met");
    expect(await run(0.8499, 0.05)).toBe("unknown");
    expect(await run(0.9, 0.1001)).toBe("unknown");
    expect(await run(0.2, 0.05)).toBe("unmet");
    expect(await run(0.21, 0.05)).toBe("unknown");
  });

  it("never returns MET when the citation is missing, unbacked, or does not verify inside the Box document", async () => {
    const cases: Array<[string, Partial<DrillEngineDeps>, Partial<CheckContext>?]> = [
      ["no matching evidence", { retriever: retrieverReturning([]) }],
      ["doc id not in household", { retriever: retrieverReturning([match({ metadata: { ...match().metadata, doc_id: "999" } })]) }],
      ["document has no Box file", { retriever: retrieverReturning([match()]) }, { docs: [{ ...DOC, box_file_id: null }] }],
      ["chunk text not in document", { retriever: retrieverReturning([match({ text: "A sentence that is not in the Box copy at all." })]) }],
      ["empty chunk text", { retriever: retrieverReturning([match({ text: "" })]) }],
    ];
    for (const [label, d, c] of cases) {
      const result = await evaluateRequirement(REQUIREMENT, ctxWith(c), deps(d), SEARCH_CTX);
      expect(result.status, label).toBe("unknown");
      expect(result.evidence.documentName, label).toBeUndefined();
    }
  });

  it("never returns MET when Jev is down, times out via exception, or returns unusable values", async () => {
    const failing = await evaluateRequirement(
      REQUIREMENT,
      ctxWith(),
      deps({ decision: { ask: async () => { throw new Error("Jev timeout"); } } }),
      SEARCH_CTX,
    );
    expect(failing.status).toBe("unknown");
    expect(failing.rationale).toMatch(/decision check failed/i);
    expect(failing.ruleHits).toContain("decision:unavailable");

    const invalidShapes = [
      { satisfies: Number.NaN, contradiction: 0.01 },
      { satisfies: 0.95, contradiction: Number.NaN },
      { satisfies: undefined as any, contradiction: 0.01 },
    ];
    for (const answers of invalidShapes) {
      const result = await evaluateRequirement(
        REQUIREMENT,
        ctxWith(),
        deps({ decision: { ask: async () => ({ model: "bad", answers }) } }),
        SEARCH_CTX,
      );
      expect(result.status).toBe("unknown");
      expect(result.ruleHits).toContain("decision:invalid");
    }
  });

  it("never returns MET when Pinecone/retrieval is down or absent", async () => {
    let decisionCalls = 0;
    const countingDecision = {
      ask: async () => {
        decisionCalls += 1;
        return { model: "mock", answers: { satisfies: 0.99, contradiction: 0 }, ms: 1 };
      },
    };
    const throwing: EvidenceRetriever = {
      searchDocuments: async () => {
        throw new Error("pinecone 503");
      },
    };
    const down = await evaluateRequirement(REQUIREMENT, ctxWith(), deps({ retriever: throwing, decision: countingDecision }), SEARCH_CTX);
    expect(down.status).toBe("unknown");
    expect(down.rationale).toMatch(/search is unavailable/i);
    expect(down.ruleHits).toContain("retrieval:unavailable");
    expect(decisionCalls).toBe(0);

    const absent = await evaluateRequirement(REQUIREMENT, ctxWith(), deps({ retriever: null, decision: countingDecision }), SEARCH_CTX);
    expect(absent.status).toBe("unknown");
    expect(absent.ruleHits).toContain("retrieval:unavailable");
  });

  it("keeps deterministic hard failures UNMET even if Jev is down or would say yes", async () => {
    const hardFail: RequirementSpec = {
      ...REQUIREMENT,
      checks: [{ type: "docPresent", nameIncludes: "go-bag", onFail: "unmet" }],
    };
    let called = false;
    const decision = {
      ask: async () => {
        called = true;
        return { model: "mock", answers: { satisfies: 0.99, contradiction: 0 }, ms: 1 };
      },
    };
    const result = await evaluateRequirement(hardFail, ctxWith(), deps({ decision }), SEARCH_CTX);
    expect(result.status).toBe("unmet");
    expect(result.rationale).toMatch(/Missing a document/i);
    expect(called).toBe(false);
  });
});

describe("T22 model-output validation — malformed LLM output yields no facts and never MET", () => {
  function gatewayWith(replies: Array<{ content?: string; status?: number }>) {
    let i = 0;
    return {
      request: async () => {
        const r = replies[Math.min(i++, replies.length - 1)];
        return { status: r.status ?? 200, ok: true, json: { choices: [{ message: { content: r.content ?? "" } }] }, text: "", ms: 5 };
      },
    } as any;
  }

  it("rejects invalid JSON and schema-invalid extraction output across fallback models", async () => {
    const svc = new OpenRouterService(gatewayWith([{ content: "not json at all" }, { content: "{\"facts\":\"wrong\"}" }]), {
      primaryModel: "primary",
      fallbackModels: ["fallback"],
    });
    const strict = (v: any) => {
      if (!v || !Array.isArray(v.facts)) throw new Error("facts array required");
      return v;
    };
    await expect(svc.chatJson([{ role: "user", content: "x" }], strict)).rejects.toThrow(/failed validation/i);

    const wrongShape = new OpenRouterService(gatewayWith([{ content: "{\"facts\":[{\"subject\":\"\"}]}" }]), {
      primaryModel: "primary",
      fallbackModels: [],
    });
    const strictFacts = (v: any) => {
      if (!v || !Array.isArray(v.facts) || v.facts.some((f: any) => typeof f?.subject !== "string" || !f.subject.trim())) {
        throw new Error("invalid fact shape");
      }
      return v;
    };
    await expect(wrongShape.chatJson([{ role: "user", content: "x" }], strictFacts)).rejects.toThrow(/failed validation/i);
  });

  it("drops all facts when the extraction model returns unusable JSON (stays not-ready)", async () => {
    const badChat = {
      chatJson: async () => {
        throw new Error("model output failed validation: invalid JSON");
      },
    };
    await expect(extractFactsWithModel(badChat, DOC_TEXT)).rejects.toBeInstanceOf(FactError);
    // Without facts (or with a fabricated quote) a requirement can only stay UNKNOWN, never MET.
    const fabricated = await extractFactsWithModel(
      {
        chatJson: async (_m, validate) => ({
          value: validate({
            facts: [{ subject: "House", predicate: "water_shutoff", value: "front yard", quote: "This quote is not in the document." }],
          }),
          result: { modelUsed: "fake", ms: 1 },
        }),
      },
      DOC_TEXT,
    );
    expect(fabricated.accepted).toHaveLength(0);
    expect(fabricated.rejected).toHaveLength(1);
  });
});
