# Evaluation notes

Assembly Point is evaluated with automated, reproducible evidence first. This file states what was actually
tested, what was not, and which claims the team must not make.

## What is tested automatically

- **Deterministic rules + model gate.** Every drill requirement runs deterministic checks (document fields,
  signed pickup authorization naming the sitter, insurance member card fields, conflict state, contact
  verification age, access activation) and then a retrieval + Jev gate with fixed thresholds
  (`satisfies ≥ 0.85`, `contradiction ≤ 0.10`; `UNMET` at `satisfies ≤ 0.20`). MET additionally requires a
  verified Box-backed quote; multi-source requirements (D4.2) require one verified Box citation per source.
- **Deciding test.** Tuning and held-out splits plus route-level fix-flip sequences are re-run with
  `scripts/deciding-test.ts` and recorded under `evidence/` (history in `evidence/runs/`). Rules-only
  deterministic outcomes are also covered by unit and route tests (`tests/`).
- **Role scoping and isolation.** Sitter/family/owner visibility, redaction of owner-only citations, helper
  preview scope, demo-vs-real household isolation, and per-request WorkOS membership revalidation are covered
  by automated tests and `scripts/scope-test.ts`.
- **Failure honesty.** Box/Pinecone/Jev/provider failures are tested to degrade to UNKNOWN or a clear error,
  never a false MET (`tests/failure.test.ts`, `tests/fixflip.test.ts`, `tests/verdicts.test.ts`).

## Rules-only / ablation notes

- The product combines deterministic rules with a model check (Jev); it is **not** a pure LLM answer bot.
  Deterministic UNMET blocks retrieval/Jev entirely, and the Jev gate cannot turn a missing/conflicting/
  inaccessible record into MET.
- The deciding test records both the full system and a generic-LLM baseline (`evidence/baseline-llm.json`).
  We did not run a formal human-factors ablation study comparing UI variants; do not claim one in the README or
  submission. If a claim is made about what caused an improvement, point to the T28 recheck evidence and state
  the limits (small synthetic fixture, single tuning/held-out split).

## Human evaluation disclosure

- **No human usability trials have been run by the builder.** The builder never contacts people, posts, or
  records sessions. Automated browser checks verify screens, keyboard reachability, touch targets and failure
  states, but they are not human feedback.
- If the founder separately collects feedback from 3–5 people (D21), record role/date/quotes only with
  permission in `docs/VALIDATION.md`. Until such a file exists with real quotes, no user-research claim may
  appear in the README, `submission/`, or the proof page.
- The helper preview ("Test as helper") is a read-only inspection of the same role-filtered handoff a sitter
  receives. It is not a human trial and never widens access.

## Claim checklist

| Claim | Required evidence |
| --- | --- |
| MET verdicts cite Box-backed sources | `evidence/deciding-test.json` + `docs/RECHECK.md` |
| No false-ready on held-out split | `evidence/deciding-test.json` (`falseReady`, thresholds unchanged) |
| Conflicts never guessed | `tests/ask.test.ts` conflict suite + live demo reset check |
| Real households isolated from demo | `tests/authz.test.ts` + `evidence/isolation-live.json` |
| Voice round-trip works | `evidence/voice-roundtrip.json` at current commit |
| Human feedback | `docs/VALIDATION.md` with real quotes — currently none claimed |
