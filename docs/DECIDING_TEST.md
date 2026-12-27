# Deciding test — Wave 2 result: PASS on `0f3da09` (Wave 3 recheck: see `docs/RECHECK.md`)

> **Update (T28, 2026-12-27):** this file records the Wave 2 release evidence on `0f3da09`. The post-Wave-3 recheck on build `3ee0fc2` is in `docs/RECHECK.md` and `evidence/recheck-wave3.{json,md}`; new runs are appended to `evidence/runs/` and `evidence/deciding-test.json` (history preserved).

Run date: 2026-12-27 (UTC). Build under test: commit `0f3da09` (deployed on Sprite `assembly-point`, https://assembly-point-hl3m.sprites.app, real Box / Pinecone / TypeSafe Jev / OpenRouter connectors, egress locked down to `api.workos.com` + `api.box.com` with `*` denied). The original pass was on `c431676`; T23 re-ran the full deciding test on the Wave 2 release build through the deployed HTTP API with a real demo owner session (Origin + CSRF) after a clean demo reset. Thresholds were never changed from D10: **MET** requires deterministic checks pass + Box-verified citation quote + Jev `satisfies ≥ 0.85` and `contradiction ≤ 0.10`; UNMET on hard deterministic failure or `satisfies ≤ 0.20`; otherwise UNKNOWN.

Machine-readable evidence: `evidence/deciding-test.json` (latest pointer + history; 16 runs kept), `evidence/runs/deciding-2026-12-27T02-06-53-337Z-tuning.json`, `evidence/runs/deciding-2026-12-27T02-07-01-102Z-heldout.json`, `evidence/runs/deciding-2026-12-27T02-07-20-773Z-fixflip.json`; human summary `evidence/deciding-test.md`; baselines `evidence/baseline-llm.json`, `fixtures/baseline/static-checklist-map.json`.

## Result summary (release `0f3da09`, via deployed API)

| Part | Result | Numbers |
|---|---|---|
| Generic LLM baseline (OpenRouter `nvidia/nemotron-3.5-super-vl:free`, fallback `nvidia/nemotron-3.5-lightning:free`; temp 0; 12 fixture docs + one requirement per call; no rules, no Jev, no app) | measured (T11 baseline retained) | Tuning: MET 3/5, UNMET recall 5/6 (83.3%), UNKNOWN 0/3, **false-ready 1** (D3.4). Held-out: MET 2/4, UNMET recall 6/8 (75.0%), UNKNOWN 2/3, false-ready 0. |
| Static checklist baseline (`fixtures/baseline/static-checklist-map.json`) | measured | 20/29 topics addressed (11/14 tuning, 9/15 held-out). Cannot check this household's documents, dates, conflicts or access → 0 household-specific gaps found. |
| Tuning split engine (D1–D3, 14 requirements) — `0f3da09` | **PASS** | 14/14 exact (MET 5, UNMET 6, UNKNOWN 3); false-ready 0; UNMET 6/6 vs baseline 5/6; UNKNOWN 3/3; 5/5 MET citations verified by downloading the Box file (SHA-256 match + quote substring); drill runs 164–464 ms (median 393 ms). |
| Held-out split engine (D4–D6, 15 requirements) — `0f3da09`, run once | **PASS** (all fixed criteria) | 14/15 exact; false-ready 0; UNMET 8/8 vs baseline 6/8; UNKNOWN 3/3; 3/3 MET citations Box-verified; drill runs 143–321 ms (median 187 ms). One miss: **D4.2 expected MET → UNKNOWN** (Jev satisfies 0.39, contradiction 0.08; both required documents passed deterministic checks, Jev was not confident both copies are present). Not a false-ready; recorded and not tuned. |
| Fix-flip on the freshly seeded demo (pre-fix + 3 fixes × 6 drills = 24 drill runs) — `0f3da09` | **PASS** | All three steps exact; 7 expected flips; 0 regressions; 0 unlisted flips; all changed MET citations Box-verified; 24 runs median 286 ms / max 671 ms. Pre-fix verdicts 28/29 match ground truth (only the held-out D4.2 miss). |
| Scope test (`scripts/scope-test.ts --api`, release `0f3da09`) | **PASS** | 114 probes (73 in-process two-household + 41 live API probes at `https://assembly-point-hl3m.sprites.app`): 0 leaks, 0 failures (`evidence/scope-test.txt`). |
| Voice round-trip (TESTPLAN §5.7, release `0f3da09`, via local API) | **PASS** | 5/5 intelligible transcripts; 4/4 grounded answers with Box-verified citations; 1 unknown refused + logged → owner answered → re-ask answered citing record; TTS playable; Ask median 149 ms (`evidence/voice-roundtrip.json`). |
| Zero provider keys (`scripts/zero-keys.sh`, release tree + Sprite env) | **PASS** | 0 forbidden provider keys (`evidence/zero-keys.txt`). |

**Overall deciding-test criteria: PASS** (false-ready = 0 anywhere; tuning pass; held-out pass; fix-flip exactness pass).

## Hold-out criterion checklist (`0f3da09`)

| Criterion | Required | Result | Pass |
|---|---|---|---|
| False-ready | 0 | 0 (tuning 0, held-out 0) | yes |
| UNMET recall (held-out) | ≥ 7/8 and > generic LLM baseline | 8/8 (100%) vs baseline 6/8 (75%) | yes |
| UNMET recall (tuning) | ≥ 5/6 and > baseline | 6/6 (100%) vs baseline 5/6 (83.3%) | yes |
| UNKNOWN correctness (held-out / tuning) | ≥ 2/3 | 3/3 (100%) / 3/3 (100%) | yes |
| Citation accuracy | 100% of MET verdicts cite a Box doc with quote substring | 3/3 held-out, 5/5 tuning (each verified by Box connector download: SHA-256 equals stored doc SHA-256 and quote is normalized substring) | yes |
| Fix-flip exactness | exact expected sets per step; no regressions; no unlisted flips | exact on all 3 steps | yes |
| Drill performance | median ≤ 30 s, max ≤ 90 s | held-out median 187 ms / max 321 ms; tuning 393 / 464 ms; fix-flip 24 runs median 286 ms / max 671 ms | yes |

## Held-out split D4–D6 (`0f3da09`, run once)

| Key | Expected | Actual | Doc / evidence | Jev s/c | Citation | Note |
|---|---|---|---|---|---|---|
| D4.1 | unmet | unmet | — | — | — | Passport expires 2027-04-15, before required 2027-09-01 (deterministic). |
| D4.2 | met | **unknown** | `passport-maya.md` | 0.39 / 0.08 | — | Miss: Jev not confident both copies are present; not false-ready. |
| D4.3 | unmet | unmet | — | — | — | No phone-provider/bank numbers (deterministic). |
| D4.4 | unmet | unmet | — | — | — | No itinerary/booking details (deterministic). |
| D4.5 | unknown | unknown | — | — | — | No secondary way to reach Maya documented (deterministic, onFail unknown). |
| D5.1 | met | met | `house-notes.md` | 0.96 / 0.02 | verified | Water main shutoff location quote. |
| D5.2 | met | met | `renters-insurance.md` | 0.97 / 0.02 | verified | Policy PR-2299-1 + claims line. |
| D5.3 | unmet | unmet | — | — | — | Henderson contact stale (deterministic). |
| D5.4 | unmet | unmet | — | — | — | No emergency plumber (deterministic). |
| D5.5 | unknown | unknown | — | — | — | No home inventory noted (deterministic). |
| D6.1 | unmet | unmet | — | — | — | No meeting place / out-of-area contact (deterministic). |
| D6.2 | met | met | `vet-record-milo.md` | 0.96 / 0.03 | verified | Rabies vaccination valid through 2027-08-14. |
| D6.3 | unmet | unmet | — | — | — | No go-bag / pet carrier plan (deterministic). |
| D6.4 | unknown | unknown | — | — | — | No birth-certificate copies recorded (deterministic). |
| D6.5 | unmet | unmet | — | — | — | No active sitter (deterministic). |

## Tuning split D1–D3 (`0f3da09`)

14/14 exact. MET verdicts: D1.3 `health-insurance-card.md` (0.97/0.02), D1.5 `allergy-action-plan.md` (0.96/0.06), D2.2 `utility-bill.md` (0.98/0.01), D2.5 `medication-list.md` (0.94/0.04), D3.3 `house-notes.md` (0.93/0.03) — all 5 citations Box-verified. Deterministic UNMETs: D1.1 (Jules not in pickup authorization), D1.2 (no active sitter), D2.1 (no go-bag), D2.4 (only 1 verified contact), D3.1 (Henderson stale), D3.2 (no active sitter). Deterministic UNKNOWNs: D1.4 (open pediatrician conflict), D2.3 (no cold-weather plan), D3.4 (no backup contact).

## Fix-flip on the seeded demo (`0f3da09`, real HTTP routes)

All fix actions went through the real demo routes (`POST /api/facts/<winner>/resolve-conflict`, `POST /api/demo/people/activate-sitter`, `POST /api/facts/<henderson>/verify`) with demo owner session + Origin + CSRF; each fix creates a Box-backed record in `Assembly Point/Records` and waits until the record chunk is retrievable from Pinecone before responding.

| Step | Fix | Expected changed verdicts | Actual changed verdicts | Exact | Jev s/c of newly MET | Citations |
|---|---|---|---|---|---|---|
| 1 | Resolve `pediatrician_phone` conflict → `(555) 010-2233` | D1.4 UNKNOWN→MET | D1.4 UNKNOWN→MET | yes | 0.98 / 0.01 | Box-verified (conflict record) |
| 2 | Activate sitter role (Jules) | D1.2, D3.2, D6.5 UNMET→MET | D1.2, D3.2, D6.5 UNMET→MET | yes | 0.97/0.01, 0.97/0.01, 0.96/0.01 | Box-verified (access record) |
| 3 | Verify Henderson family contact | D2.4, D3.1, D5.3 UNMET→MET | D2.4, D3.1, D5.3 UNMET→MET | yes | 0.98/0.05, 0.98/0.03, 0.99/0.02 | Box-verified (verification record) |

- No MET→UNMET regressions, no unlisted flips; D5.3 and D2.4 flip only in step 3 as specified.
- Pre-fix baseline reproduced 28/29 ground truth (D4.2 still UNKNOWN across all rounds).
- Demo reset afterward (`scripts/reset-demo.ts`): live house back to seeded state (12 documents, 12 facts, 1 open conflict, sitter inactive; 6 initial drill runs), then watch run refreshed.

## What changed after the first pass (founder-approved rule fixes, no threshold changes)

First pass (`15d940c`): tuning 14/14 and held-out 14/15 passed, but fix-flip failed (0/3 exact) → stopped and asked the founder. Founder selected **option (a): fix clear rule bugs, new build, one held-out re-run per build**. Changes applied (test-only vs product rule noted):

1. **Test-harness fix:** citation verifier reloads document rows before each verification pass so new record docs are checked.
2. **Record-authoritative evidence state (rule fix):** generated fix records near the top (`kind === "record"`) state the current truth and supersede older source-document text for record-based requirements (`fixKind` resolve-conflict / invite-helper / verify-contact / answer-voice / add-fact). Document-upload requirements ignore records entirely and records are removed **before** the relative relevance floor is computed (so a record can never displace their documents, e.g. D4.2). State and citation use the authoritative match.
3. **Pinecone freshness wait:** `createEvidenceRecord` polls until the new record's first chunk is searchable (up to 20 s, filter by `doc_id`) so an immediate drill re-run sees the fix instead of stale evidence.
4. **Current-state record wording:** conflict-resolution records state the single current value + source line; contact-verification records list all emergency contacts verified within 12 months; access records state Dev's active family access.
5. **Jev question wording (single-fact questions; no threshold change):** D1.3 contradiction wording, D1.4 contradiction covering missing/ambiguous phone, D1.2/D3.2 aligned with access record, D3.1/D5.3 "verified within 12 months" phrasing, D6.5 single atomic family-access question plus deterministic `activeRole: sitter`.
6. **History fix:** `scripts/deciding-test.ts` rebuilds `evidence/deciding-test.json` + MD from append-only `evidence/runs/*.json`.

Run history (all 16 run files kept in `evidence/runs/`):

| When (UTC) | Commit | Tuning | Held-out | Fix-flip | Note |
|---|---|---|---|---|---|
| 2026-12-26 23:03–23:04 | `15d940c` | pass (14/14) | pass (14/15, D4.2) | **fail** (0/3) | first pass; stopped for founder |
| 2026-12-27 00:01 | `67e4918` | pass (14/14) | pass (14/15) | **fail** | rule v1; record pulled into upload-document requirement |
| 2026-12-27 00:02 | `a7d2560` | pass (13/14, D1.3 flake) | not run | not run | fixKind scoping; D1.3 flake found |
| 2026-12-27 00:06 | `7e7a917` | pass (14/14) | pass (14/15) | **fail** | wording v2; floor computed before record filtering |
| 2026-12-27 00:09 | `c431676` | **pass (14/14)** | **pass (14/15)** | **pass (3/3 exact)** | original T11 deciding test |
| 2026-12-27 02:06–02:07 | `0f3da09` | **pass (14/14)** | **pass (14/15, D4.2)** | **pass (3/3 exact)** | **T23 Wave 2 release re-run via deployed API; all criteria pass** |

## Pins and parameters (unchanged)

- Jev model `jev-latest` (TypeSafe System One); thresholds `satisfies ≥ 0.85`, `contradiction ≤ 0.10`, `satisfies ≤ 0.20 → UNMET`, retrieval floor `≥ 95% of top score`, max 3 chunks (records only for record-based fix kinds), max 2 records.
- Pinecone index `assembly-point`, namespaces `docs`/`facts`/`answers`/`drills`, retrieval topK 5, filter household + generation + role-visible sensitivity.
- Generic LLM baseline: OpenRouter managed connector, primary `nvidia/nemotron-3.5-super-vl:free`, fallback `nvidia/nemotron-3.5-lightning:free`, temperature 0.
- Deepgram pins `nova-3` / `aura-2-thalia-en`. Box root folder `Assembly Point`, vault categories + `Records`.

## Limits and what stays unproven

- Synthetic household and documents only (fictional names, 555 numbers, example.com emails); passing shows the mechanism works on this fixture, not that every real household is covered. Text-like documents only (no OCR).
- Verdicts include a probabilistic component (Jev + embeddings). Citations, deterministic rules and the UNKNOWN default reduce but do not eliminate error. **D4.2 is a real miss** (expected MET → UNKNOWN) and is reported, not hidden.
- Record-freshness wait is bounded at 20 s; a slower Pinecone ingestion could still yield a stale first read.
- Generic LLM baseline is one model/prompt family (T11 run retained; not re-run in T23); a stronger baseline could score differently. Static checklist is topic coverage, not a graded app.
- T23 re-ran deciding test, fix-flip, scope test (live API + in-process), voice round-trip and zero-key scan on `0f3da09`. Post-Wave-3 re-run is T28.
