# Post-Wave-3 recheck (T28)

Date: 2026-12-27 (UTC). Code under test: commit `3281402` (T27.8, all approved Wave 3 changes), deployed with
evidence/docs commit `3ee0fc2` on Sprite `assembly-point` (https://assembly-point-hl3m.sprites.app, real Box /
Pinecone / Jev / OpenRouter / Deepgram / WorkOS connectors). Thresholds were **not changed** (MET requires
deterministic pass + Box-verified quote + Jev `satisfies ≥ 0.85`, `contradiction ≤ 0.10`; UNMET at
`satisfies ≤ 0.20`; otherwise UNKNOWN). This recheck was run once per split on the post-Wave-3 build; no
further fix round was started.

Machine-readable summary: `evidence/recheck-wave3.json` (human `evidence/recheck-wave3.md`). Deciding-test
history (append-only): `evidence/runs/deciding-2026-12-27T03-41-14-317Z-tuning.json`,
`evidence/runs/deciding-2026-12-27T03-41-21-729Z-heldout.json`,
`evidence/runs/deciding-2026-12-27T03-41-52-188Z-fixflip.json`; aggregate `evidence/deciding-test.json` (19 runs
kept). Scope: `evidence/scope-test.txt` (117 probes). Voice: `evidence/voice-roundtrip.json`. Journeys:
`evidence/recheck-journeys.json`. UI/helper/isolation: `evidence/conflict-ui.json`,
`evidence/helper-preview-live.json`, `evidence/isolation-live.json`.

## Before vs after

| Check | Before Wave 3 (`418b0b0` reviewed; T23 evidence `0f3da09`) | After Wave 3 (`3281402` / deployed `3ee0fc2`) | Result |
| --- | --- | --- | --- |
| Tuning split | 14/14 exact (MET 5, UNMET 6, UNKNOWN 3), false-ready 0, citations 5/5, median 393 ms | **13/14 exact** (MET 4, UNMET 6, UNKNOWN 4), false-ready 0, UNMET 6/6 vs baseline 5/6, UNKNOWN 3/3, citations 4/4, median 381 ms / max 386 ms | Criteria pass; **D1.5 regression** (expected MET → UNKNOWN) |
| Held-out split | 14/15 exact (MET 3, UNMET 8, UNKNOWN 4), false-ready 0, UNMET 8/8 vs baseline 6/8, UNKNOWN 3/3, citations 3/3, median 187 ms | **14/15 exact** (MET 3, UNMET 8, UNKNOWN 4), false-ready 0, UNMET 8/8 vs baseline 6/8, UNKNOWN 3/3, citations 3/3, median 199 ms / max 338 ms | Criteria pass; **D4.2 remains UNKNOWN** (expected MET) |
| Fix-flip (real HTTP routes, clean reset) | 3/3 steps exact, 7 expected flips, 0 regressions, 0 unlisted, newly MET citations verified, 24 runs median 286 ms | **3/3 steps exact**, 7 expected flips (D1.4; D1.2/D3.2/D6.5; D2.4/D3.1/D5.3), 0 regressions, 0 unlisted, newly MET citations verified, 24 runs median 281 ms / max 617 ms | PASS; pre-fix misses D1.5/D4.2 |
| Role-scope test (`scope-test.ts --api`) | 114 probes, 0 leaks, 0 failures | **117 probes, 0 leaks, 0 failures** (+3 live helper-preview probes; in-process seed conflict removed because conflicts now withhold those facts from the card) | PASS |
| Voice round-trip (§5.7) | 5/5 transcripts, 4/4 grounded, unknown refused/logged→owner answer→re-ask cited, TTS playable, median 149 ms | **5/5 transcripts, 4/4 grounded, unknown loop, TTS playable, median 129 ms** (129/112/120/184/203) | PASS |
| Zero provider keys | 0 | **0** (`scripts/zero-keys.sh`) | PASS |
| Automated tests | 169 passing / 18 files | **196 passing / 19 files** | PASS (+27) |

## Verdict details and residual gaps

### 1. Held-out D4.2 — still a live miss (not improved in verdict, evidence improved)
Expected MET; returned **UNKNOWN** with Jev `satisfies 0.46`, `contradiction 0.03` (before: 0.39 / 0.08). Both
deterministic document checks passed, and the verdict evidence now contains **both** required chunks and
**two verified citations** (`passport-maya.md` and `health-insurance-card.md`, quotes verified against the Box
documents; see `evidence/runs/deciding-...heldout.json`). With unchanged thresholds and Jev confidence below
0.85, the engine correctly refuses to call it ready. Unit tests prove the multi-source path attaches two
citations and flips to MET when the decision model scores it positively, and removing either document blocks
MET (`tests/drills.test.ts`, `tests/engine.test.ts`); the live model score is the remaining bottleneck.

### 2. Tuning D1.5 — regression to UNKNOWN (expected MET)
Before Wave 3: MET with Jev 0.96/0.02. After Wave 3: **UNKNOWN** with Jev `satisfies 0.95`,
`contradiction 0.19` (> 0.10). Deterministic checks pass: allergy information and both epinephrine locations
are reachable in the sitter handoff; the live helper preview reports D1.5 reachable; `evidence/recheck-journeys.json`
shows both epinephrine locations in the sitter card and Ask answer. The most likely cause is the T27.4/T27.5
profile-resolved wording/retrieval query change ("Sam's allergy ... caring for Sam" / `Sam allergy epinephrine…`)
shifting the Jev evidence chunk to `pediatric-record-2026.md` and the contradiction score from 0.06 to 0.19.
This run was not tuned; a single live run cannot distinguish stable wording effect from model variance.
**Flagged for founder decision** — it is not a false-ready and all stated criteria still pass, but it is an
honest completeness drop (tuning exactness 14/14 → 13/14).

### 3. What improved (verified by evidence and tests)
- **Conflict handling (P0.1):** seeded pediatrician conflict refuses all three sitter phrasings (text and
  audio in unit tests) with no number leaked, no question logged; owner sees both values with sources; after
  resolving to either number only that value is served across Ask/TTS/card/D1.4; card hides conflicted facts.
  Live journey: `evidence/recheck-journeys.json`.
- **Role-filtered handoff (P0.2):** full signed pickup adults (Maya/Dev/Rosa, no truncation), both
  epinephrine locations, allergies, contacts with source quotes; owner voice/text pickup claim stays pending
  and never authorizes; D1.1 requires a signed form naming the sitter; D1.5 requires allergy + epinephrine
  reachability. Live journey + new `tests/ask.test.ts` / `tests/drills.test.ts` cases.
- **Isolation (P0.3):** `ISOLATE_HOUSEHOLDS=1` live on Sprite; WorkOS sign-in lands in an isolated real
  household (id 27), never the demo; demo stayed synthetic with its own household; legacy org→demo binding
  migrated; per-request active membership/role revalidation; reset-demo leaves real households intact
  (`evidence/isolation-live.json`, `tests/authz.test.ts`).
- **Portable D1 (P1.1):** checks derive child/helper/insurer/member ID/dependent/pickup/epinephrine from
  documents/roles (no Pinewood/AP-8842/health-insurance-card literals); two unseen synthetic households created
  through the upload route detect planted missing-helper pickup and missing-member-ID insurance gaps and fix
  only D1.1 / D1.3. D2–D6 carry "Sample drill" tags in UI and `/api/drills` (`portable:false`).
- **Field-complete + multi-source (P1.2):** D2.1 requires chargers; missing fields are named in rationale and
  VoiceFixPanel blocks save until transcript/typed answer includes them; D4.2 requires every required document
  chunk in the Jev state and one verified citation per source on MET (unit-tested; live verdict remains
  UNKNOWN as above). MET citation accuracy 100% (4/4 tuning, 3/3 held-out); all citations verified by Box
  download SHA + quote substring, including the new multi-source verifier in `scripts/deciding-test.ts`.
- **Ordering/idempotency (P1.3):** conflict resolution and demo sitter activation file the Box record before
  mutating conflict/people state; Box failure returns 502 and leaves state/docs/audit unchanged; retry creates
  one logical record; index failure is surfaced as `searchable:false`/`indexed:false` with retry note;
  duplicate identical record retries reuse the existing record (`tests/facts.test.ts`, `tests/drills.test.ts`,
  `tests/records.test.ts`).
- **Helper preview + disclosure (P1.4):** owner-only `GET /api/handoff/helper-preview` and Drill Run
  "Test as helper" panel show reachable vs gated data from the same sitter handoff, with sources, before/after
  difference after fixes, and the explicit note that human usability trials have not been run by the builder
  (`docs/EVALUATION.md`, `tests/drills.test.ts`, `evidence/helper-preview-live.json`).
- **UI clarity (P2.1):** Cabinet conflict card groups identical values (two 2233 records grouped with both
  sources, 2299 separate) with one Use per distinct value; AnswerCard groups duplicate conflict values;
  RequirementRow labels "Open conflict in the book — not evidence", "No matching record", owner-only
  inaccessible state, and lists all verified Box sources. 360px keyboard audit passed
  (`evidence/conflict-ui.json`).

### 4. Not improved / deferred / uncertain
- D4.2 live MET remains unachieved (see above).
- D1.5 tuning regression (see above).
- No human usability trials were run by the builder; no user-research or validation claim is made.
  Any founder-collected feedback belongs in `docs/VALIDATION.md` with real quotes (none yet).
- P2.2 broad OCR/PDF extraction remains deferred per the founder decision; PDFs/images stay `needs_facts`.
- D2–D6 remain sample/fixture-shaped drills marked "Sample drill"; only D1 is profile-portable.
- Formal ablation study of rules vs model vs UI was not run; the evaluation notes in `docs/EVALUATION.md`
  limit claims to what the deciding test and unit/integration tests actually measure.
- Egress policy: on a later Box OAuth access-token refresh during T28, the prior `api.box.com`-only rule failed
  with `oauth_unreachable` even though direct access to `api.box.com` worked; allowing `*.box.com` (still only
  Box domains, credentials never in the Sprite, all provider calls via `sprite.internal` gateway) restored
  Box folder/list/upload/reset. Final policy now `api.workos.com` + `*.box.com` + deny `*`; see
  `docs/SECURITY.md` §8 and `evidence/egress.txt`. This is a deliberate, documented widening within Box only.

## Criteria checklist (after Wave 3)

| Criterion | Required | Result | Pass |
| --- | --- | --- | --- |
| False-ready | 0 | 0 tuning, 0 held-out | yes |
| UNMET recall (held-out / tuning) | ≥7/8 and > baseline / ≥5/6 and > baseline | 8/8 vs 6/8; 6/6 vs 5/6 | yes |
| UNKNOWN correctness | ≥2/3 both splits | 3/3 both | yes |
| Citation accuracy | 100% of MET | 4/4 tuning, 3/3 held-out (Box SHA + quote); D4.2 two citations present on UNKNOWN | yes |
| Fix-flip exactness | exact expected sets, 0 regressions/unlisted | 3/3 exact, 7 flips, 0 regressions | yes |
| Performance | median ≤30 s / max ≤90 s | tuning 381/386 ms; held-out 199/338 ms; fix-flip 281/617 ms | yes |
| Role scope | 0 leaks / 0 failures | 117 probes, 0/0 | yes |
| Voice round-trip | transcripts, grounded, unknown loop, TTS | 5/5, 4/4, yes, yes; median 129 ms | yes |
| Zero provider keys | 0 | 0 | yes |

**Decision:** all stated gates pass on the post-Wave-3 build, with two documented misses (D4.2 UNKNOWN,
D1.5 UNKNOWN) and no unapproved fix round. Founder should review the D1.5 regression and D4.2 residual before
Gate 3A; no threshold change or fixture edit was made.
