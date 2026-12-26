import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DRILLS } from "../shared/src/drills";
import type { GroundTruthFile, VerdictStatus } from "../shared/src/types";
import {
  EXPECTED_FLIPS,
  MIN_UNMET_RECALL,
  computeSplitMetrics,
  diffStatuses,
  judgeFixFlipStep,
  judgeSplitCriteria,
  median,
} from "../scripts/deciding-test";

const ROOT = path.resolve(import.meta.dirname, "..");
const ground = JSON.parse(fs.readFileSync(path.join(ROOT, "fixtures/ground-truth.json"), "utf8")) as GroundTruthFile;
const checklist = JSON.parse(fs.readFileSync(path.join(ROOT, "fixtures/baseline/static-checklist-map.json"), "utf8")) as {
  requirements: Record<string, { addressed: boolean; note: string }>;
};

function truthOf(split: "tuning" | "heldout") {
  const out: Record<string, { truth: VerdictStatus }> = {};
  for (const key of ground.splits[split]) out[key] = { truth: ground.requirements[key].truth };
  return out;
}

function countTruth(keys: string[]) {
  const c = { met: 0, unmet: 0, unknown: 0 };
  for (const k of keys) c[ground.requirements[k].truth] += 1;
  return c;
}

describe("T11 golden fixture assertions", () => {
  it("has 29 requirements split 14 tuning / 15 held-out matching TESTPLAN counts", () => {
    expect(ground.counts).toEqual({ total: 29, met: 9, unmet: 14, unknown: 6 });
    expect(ground.splits.tuning).toHaveLength(14);
    expect(ground.splits.heldout).toHaveLength(15);
    expect(countTruth(ground.splits.tuning)).toEqual({ met: 5, unmet: 6, unknown: 3 });
    expect(countTruth(ground.splits.heldout)).toEqual({ met: 4, unmet: 8, unknown: 3 });
    const allKeys = DRILLS.flatMap((d) => d.requirements.map((r) => r.key));
    const splitKeys = [...ground.splits.tuning, ...ground.splits.heldout];
    expect(new Set(splitKeys).size).toBe(29);
    expect([...splitKeys].sort()).toEqual([...allKeys].sort());
    for (const d of DRILLS) {
      for (const r of d.requirements) {
        expect(ground.splits[d.split]).toContain(r.key);
      }
    }
  });

  it("static checklist baseline covers 20/29 topics (11/14 tuning, 9/15 held-out) and finds 0 household gaps", () => {
    const keys = Object.keys(checklist.requirements);
    expect(keys.sort()).toEqual(Object.keys(ground.requirements).sort());
    const addressed = keys.filter((k) => checklist.requirements[k].addressed);
    expect(addressed).toHaveLength(20);
    const splitCoverage = (split: "tuning" | "heldout") => ground.splits[split].filter((k) => checklist.requirements[k].addressed).length;
    expect(splitCoverage("tuning")).toBe(11);
    expect(splitCoverage("heldout")).toBe(9);
    for (const v of Object.values(checklist.requirements)) expect(v.note.length).toBeGreaterThan(10);
  });

  it("fix-flip expected sets match TESTPLAN §5 regardless of requirement order", () => {
    expect(EXPECTED_FLIPS.fix1).toEqual({ "D1.4": { from: "unknown", to: "met" } });
    expect(EXPECTED_FLIPS.fix2).toEqual({
      "D1.2": { from: "unmet", to: "met" },
      "D3.2": { from: "unmet", to: "met" },
      "D6.5": { from: "unmet", to: "met" },
    });
    expect(EXPECTED_FLIPS.fix3).toEqual({
      "D3.1": { from: "unmet", to: "met" },
      "D5.3": { from: "unmet", to: "met" },
      "D2.4": { from: "unmet", to: "met" },
    });
    // every expected key is a requirement whose initial ground truth matches the "from" status
    for (const step of Object.values(EXPECTED_FLIPS)) {
      for (const [key, change] of Object.entries(step)) {
        expect(ground.requirements[key].truth).toBe(change.from);
        expect(change.to).toBe("met");
      }
    }
  });
});

describe("T11 metrics and criteria", () => {
  const truth = {
    a: { truth: "met" as VerdictStatus },
    b: { truth: "unmet" as VerdictStatus },
    c: { truth: "unknown" as VerdictStatus },
    d: { truth: "unmet" as VerdictStatus },
  };

  it("counts false-ready, misses, recall and citation accuracy from statuses", () => {
    const m = computeSplitMetrics(
      truth,
      { a: { status: "met" }, b: { status: "unmet" }, c: { status: "met" }, d: { status: "unknown" } },
      { a: true, c: false },
    );
    expect(m.total).toBe(4);
    expect(m.expected).toEqual({ met: 1, unmet: 2, unknown: 1 });
    expect(m.actual).toEqual({ met: 2, unmet: 1, unknown: 1, error: 0 });
    expect(m.matches).toBe(2);
    expect(m.accuracy).toBeCloseTo(0.5);
    expect(m.falseReady).toBe(1);
    expect(m.falseReadyKeys).toEqual(["c"]);
    expect(m.unmetHits).toBe(1);
    expect(m.unmetRecall).toBeCloseTo(0.5);
    expect(m.unmetMissedKeys).toEqual(["d"]);
    expect(m.unknownHits).toBe(0);
    expect(m.unknownCorrect).toBe(0);
    expect(m.metHits).toBe(1);
    expect(m.metRecall).toBe(1);
    expect(m.actualMetTotal).toBe(2);
    expect(m.citationVerifiedCount).toBe(1);
    expect(m.citationAccuracy).toBeCloseTo(0.5);
    expect(m.citationFailures).toEqual(["c"]);
    expect(m.missedKeys.sort()).toEqual(["c", "d"]);
  });

  it("treats missing/error verdicts as misses, never as MET", () => {
    const m = computeSplitMetrics(
      truth,
      { a: { status: "met" }, b: { status: "error" }, c: { status: "unknown" }, d: { status: "unmet" } },
      { a: true },
    );
    expect(m.actual.error).toBe(1);
    expect(m.falseReady).toBe(0);
    expect(m.unmetMissedKeys).toEqual(["b"]);
    expect(m.citationAccuracy).toBe(1);
  });

  function goodHeldoutMetrics() {
    const truthH: Record<string, { truth: VerdictStatus }> = {};
    const actual: Record<string, { status: VerdictStatus }> = {};
    const citations: Record<string, boolean> = {};
    // 4 MET (all cited), 8 UNMET (7 caught, 1 UNKNOWN), 3 UNKNOWN (2 caught, 1 UNMET)
    let unmetIdx = 0;
    let unknownIdx = 0;
    ground.splits.heldout.forEach((key) => {
      const t = ground.requirements[key].truth;
      truthH[key] = { truth: t };
      if (t === "met") {
        actual[key] = { status: "met" };
        citations[key] = true;
      } else if (t === "unmet") {
        actual[key] = { status: unmetIdx++ === 0 ? "unknown" : "unmet" };
      } else {
        actual[key] = { status: unknownIdx++ === 0 ? "unmet" : "unknown" };
      }
    });
    return { truthH, actual, citations };
  }

  it("passes all split criteria on held-out when thresholds are met", () => {
    const { truthH, actual, citations } = goodHeldoutMetrics();
    const m = computeSplitMetrics(truthH, actual, citations);
    const base = computeSplitMetrics(truthH, {}, {});
    // construct a baseline that is strictly worse on UNMET recall
    const bm = { ...base, unmetHits: 6, unmetTotal: 8, unmetRecall: 6 / 8 };
    const criteria = judgeSplitCriteria({ split: "heldout", metrics: m, baselineMetrics: bm, perf: { medianMs: 12000, maxMs: 25000 } });
    expect(criteria.find((c) => c.id === "false-ready-zero")?.pass).toBe(true);
    expect(criteria.find((c) => c.id === "unmet-recall")?.pass).toBe(true);
    expect(criteria.find((c) => c.id === "unknown-correct")?.pass).toBe(true);
    expect(criteria.find((c) => c.id === "citation-accuracy")?.pass).toBe(true);
    expect(criteria.find((c) => c.id === "drill-performance")?.pass).toBe(true);
    expect(MIN_UNMET_RECALL.heldout).toBeCloseTo(7 / 8);
    expect(MIN_UNMET_RECALL.tuning).toBeCloseTo(5 / 6);
  });

  it("fails unmet-recall when baseline is equal or better (strictly greater required)", () => {
    const { truthH, actual, citations } = goodHeldoutMetrics();
    const m = computeSplitMetrics(truthH, actual, citations);
    const tie = judgeSplitCriteria({
      split: "heldout",
      metrics: { ...m, unmetHits: 8, unmetRecall: 1 },
      baselineMetrics: { ...m, unmetHits: 8, unmetTotal: 8, unmetRecall: 1 },
      perf: { medianMs: 5000, maxMs: 9000 },
    });
    expect(tie.find((c) => c.id === "unmet-recall")?.pass).toBe(false);
    const missingBaseline = judgeSplitCriteria({ split: "tuning", metrics: m, baselineMetrics: null, perf: { medianMs: 5000, maxMs: 9000 } });
    expect(missingBaseline.find((c) => c.id === "unmet-recall")?.pass).toBe(false);
  });

  it("fails false-ready, citation accuracy and performance gates", () => {
    const { truthH, actual, citations } = goodHeldoutMetrics();
    const baseMetrics = computeSplitMetrics(truthH, actual, citations);
    const bm = { ...baseMetrics, unmetHits: 1, unmetTotal: 8, unmetRecall: 1 / 8 };
    const withFalseReady = { ...baseMetrics, falseReady: 1, falseReadyKeys: ["D6.4"] };
    expect(judgeSplitCriteria({ split: "heldout", metrics: withFalseReady, baselineMetrics: bm, perf: { medianMs: 5000, maxMs: 9000 } }).find((c) => c.id === "false-ready-zero")?.pass).toBe(false);
    const badCitation = { ...baseMetrics, citationAccuracy: 0.75, citationFailures: ["D5.2"], citationVerifiedCount: 3 };
    expect(judgeSplitCriteria({ split: "heldout", metrics: badCitation, baselineMetrics: bm, perf: { medianMs: 5000, maxMs: 9000 } }).find((c) => c.id === "citation-accuracy")?.pass).toBe(false);
    const slow = judgeSplitCriteria({ split: "heldout", metrics: baseMetrics, baselineMetrics: bm, perf: { medianMs: 5000, maxMs: 90001 } });
    expect(slow.find((c) => c.id === "drill-performance")?.pass).toBe(false);
    const badUnknown = { ...baseMetrics, unknownHits: 1, unknownCorrect: 1 / 3 };
    expect(judgeSplitCriteria({ split: "heldout", metrics: badUnknown, baselineMetrics: bm, perf: { medianMs: 5000, maxMs: 9000 } }).find((c) => c.id === "unknown-correct")?.pass).toBe(false);
  });
});

describe("T11 fix-flip diff logic", () => {
  it("computes changed keys only and detects exact expected flips", () => {
    const prev: Record<string, VerdictStatus> = { "D1.2": "unmet", "D1.3": "met", "D1.4": "unknown", "D1.5": "met" };
    const next: Record<string, VerdictStatus> = { "D1.2": "met", "D1.3": "met", "D1.4": "met", "D1.5": "met" };
    const diff = diffStatuses(prev, next);
    expect(diff).toEqual({
      "D1.2": { from: "unmet", to: "met" },
      "D1.4": { from: "unknown", to: "met" },
    });
    const judged = judgeFixFlipStep(diff, {
      "D1.2": { from: "unmet", to: "met" },
      "D1.4": { from: "unknown", to: "met" },
    });
    expect(judged).toEqual({ exact: true, missing: [], unexpected: [], regressions: [] });
  });

  it("flags missing flips, unlisted flips and MET→UNMET regressions", () => {
    const missing = judgeFixFlipStep({ "D1.2": { from: "unmet", to: "met" } }, EXPECTED_FLIPS.fix2);
    expect(missing.exact).toBe(false);
    expect(missing.missing.sort()).toEqual(["D3.2", "D6.5"]);

    const extra = judgeFixFlipStep(
      {
        "D1.2": { from: "unmet", to: "met" },
        "D3.2": { from: "unmet", to: "met" },
        "D6.5": { from: "unmet", to: "met" },
        "D5.3": { from: "unmet", to: "met" },
      },
      EXPECTED_FLIPS.fix2,
    );
    expect(extra.exact).toBe(false);
    expect(extra.unexpected).toEqual(["D5.3"]);

    const wrongDirection = judgeFixFlipStep({ "D3.1": { from: "met", to: "unmet" } }, { "D3.1": { from: "unmet", to: "met" } });
    expect(wrongDirection.exact).toBe(false);
    expect(wrongDirection.regressions).toEqual(["D3.1"]);
    expect(wrongDirection.missing).toEqual(["D3.1"]);
    expect(wrongDirection.unexpected).toEqual(["D3.1"]);
  });

  it("computes median run time for odd and even counts", () => {
    expect(median([100, 300, 200])).toBe(200);
    expect(median([100, 200])).toBe(150);
    expect(median([])).toBe(0);
  });
});
