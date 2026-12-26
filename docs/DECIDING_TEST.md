# Deciding test — T11 status (STOPPED: fix-flip failed; founder decision pending)

Run date: 2026-12-26 (UTC). Commit under test: `15d940c` (engine unchanged from T10 tuning; no threshold changes: `satisfies ≥ 0.85`, `contradiction ≤ 0.10`, `satisfies ≤ 0.20 → UNMET`). All runs executed on Sprite `assembly-point` against `https://assembly-point-hl3m.sprites.app` with real Box, Pinecone and TypeSafe Jev connectors. Machine-readable evidence: `evidence/deciding-test.json`, `evidence/deciding-test.md`, `evidence/runs/*.json`, `evidence/baseline-llm.json`.

## Result summary

| Part | Result | Numbers |
|---|---|---|
| Generic LLM baseline (OpenRouter `nvidia/nemotron-3.5-super-vl:free`, fallback `nvidia/nemotron-3.5-lightning:free`; temp 0; 12 fixture docs + one requirement per call) | measured | Tuning: UNMET recall 5/6 (83.3%), false-ready 1 (D3.4 expected UNKNOWN → MET), UNKNOWN correct 0/3, MET 3/5. Held-out: UNMET recall 6/8 (75.0%), false-ready 0, UNKNOWN correct 2/3, MET 2/4. No errors; 1 call used the fallback model. |
| Static checklist baseline (`fixtures/baseline/static-checklist-map.json`) | measured | 20/29 topics addressed (11/14 tuning, 9/15 held-out). Cannot check this household's evidence, dates, conflicts or access → 0 household-specific gaps found. |
| Tuning split engine (D1–D3, 14 requirements) | **PASS** (all fixed criteria) | 14/14 exact (MET 5, UNMET 6, UNKNOWN 3); false-ready 0; UNMET recall 6/6 vs baseline 5/6; UNKNOWN 3/3; all 5 MET citations verified by downloading the Box file and checking SHA-256 + quote substring; runs 177–16,539 ms (median 701 ms; first run 16.5 s cold). |
| Held-out split engine (D4–D6, 15 requirements; run once on `15d940c`) | **PASS** (all fixed criteria) | 14/15 exact; false-ready 0; UNMET recall 8/8 vs baseline 6/8; UNKNOWN 3/3; all 3 MET citations Box-verified; runs 196–367 ms (median 209 ms). **Miss:** D4.2 expected MET → UNKNOWN (Jev satisfies 0.48, contradiction 0.04; top chunk `passport-maya.md` 0.80, health-insurance-card chunk ranked below the 0.95 relevance floor so the Jev state lacked the insurance copy). Not a false-ready; recorded, not tuned. |
| Fix-flip on seeded demo (4 rounds × 6 drills = 24 runs) | **FAIL** (0/3 steps exact) | See below. |

## Fix-flip observed vs TESTPLAN §5

Pre-fix verdicts: 28/29 match ground truth (only the same D4.2 UNKNOWN).

| Step (via real API) | Expected changed set | Actual changed set | Steady-state after fixes |
|---|---|---|---|
| Fix 1 — resolve `pediatrician_phone` conflict to `(555) 010-2233` (`POST /api/facts/25/resolve-conflict {conflictId:3}`) | `D1.4 UNKNOWN→MET` | `D1.4 UNKNOWN→UNMET` (top chunk still `pediatric-record-2026.md` 0.855; conflict record not yet visible; Jev s 0.03 / c 0.98) | D1.4 UNKNOWN — conflict record is now top (0.944) but Jev stably gives s 0.96 / c 0.12–0.14 (> 0.10 gate) |
| Fix 2 — activate sitter (`POST /api/demo/people/activate-sitter`) | `D1.2, D3.2, D6.5 UNMET→MET`; D1.4 stays MET | `D3.2 UNMET→MET` (good); `D1.2` stayed UNMET (access record lag); `D6.5` stayed UNMET; `D1.4 UNMET→UNKNOWN` | D1.2 MET (s 0.98 / c 0.01), D3.2 MET (s 0.97 / c 0.02), **D6.5 UNMET** — same access record is top (0.888) but Jev stably answers s 0.11–0.18 / c 0.78–0.82 (reversed) |
| Fix 3 — verify Henderson contact (`POST /api/facts/29/verify`) | `D3.1, D5.3, D2.4 UNMET→MET` | `D1.2 UNMET→MET` (delayed flip from Fix 2); `D2.4 UNMET→UNKNOWN` (s 0.80 / c 0.11); `D3.1 UNMET→UNKNOWN` (s 0.96 / c 0.12); `D5.3` stayed UNMET (s 0.02 / c 0.85) | Deterministic checks pass for all three (`contactsVerifiedCount:2:pass`, `contactVerifiedWithin:henderson:pass`, `docContains:pass`), but Jev fails because old fixture docs still state `last verified 2024-09-10` |

## Diagnosis (root causes, in order of impact)

1. **Stale source docs compete with updated facts/records in Jev's evidence state.** `Henderson family` fact is updated (verified today) and a verification record is appended, but the original fixture docs (`emergency-contacts.md` 0.894, `neighbor-key-note.md` 0.868 / 0.843) remain top-ranked or within the 0.95 floor next to the new record (0.866 / 0.866 / 0.833). Jev reads the old `last verified 2024-09-10` text and reports contradiction 0.11–0.85. This is an evidence-state / rule design issue (how generated records and active facts override older source text for current-state verdicts), not a threshold margin.
2. **Jev phrasing failures on two requirements (stable across repeated calls).**
   - D1.4: with the conflict-resolution record as the only chunk, satisfies 0.96 (3 tries) but contradiction 0.12–0.14 (gate ≤ 0.10); likely reading "1 other record(s) were superseded / Chosen from" or the "two different phone numbers, or none" question as partial conflict.
   - D6.5: with the positive access record as the only chunk, satisfies 0.11–0.18, contradiction 0.78–0.82 (3 tries) — the same record scores 0.97–0.98 on the D1.2/D3.2 questions. Deterministic `activeRole` passes.
3. **Pinecone freshness lag.** Newly created record chunks were not retrievable in the immediate re-run after Fix 1/2 (conflict record appeared as top only seconds later; access record caused `D1.2` to flip one step late). Needs a poll/wait for record visibility after upsert before re-running drills.
4. **Test-harness bug (not engine).** `makeCitationVerifier` in `scripts/deciding-test.ts` snapshots `documents` rows before the fixes, so MET citations to newly created record docs (ids 37–39) were flagged `box_file_not_linked_to_household_document`. The docs exist in the DB and Box; this only affected fix-flip citation reporting.

## Criteria not yet run (blocked behind this stop)

Role-scope leaks (T12/T15), voice round-trip (T13/T14), zero-provider-key scan (script exists; re-run before submit), Ask latency (T14). Perf for drill runs passed. Canonical suite re-run is due at T23 and T28.

## Decision needed (TESTPLAN §7 / BUILD.md §6)

Any pass criterion failing requires a founder decision before further changes. Options presented:

- **(a) Fix clear rule bugs, then new build + one held-out re-run (recommended).** No threshold changes: fix the harness snapshot bug; poll for record visibility after fix upserts; add a clear rule so generated records / active facts supersede older source-doc statements for current-state verdicts; clarify the D1.4 / D6.5 Jev question and record wording (D6.5 and D5.3 are held-out requirements — wording changes there need explicit approval). New commit → held-out split re-run once on that commit (both runs kept in history), then fix-flip again.
- **(b) Narrow the claim:** only owner-confirmed/deterministic checks + explicit unknowns; require re-uploaded documents for stale-document requirements; update TESTPLAN expectations/claims accordingly.
- **(c) Pivot to the verified Q&A fallback** (requires Gate 1-style approval).
- **(d) Keep engine frozen at `15d940c`** and report deciding test as partial (held-out pass, fix-flip fail) — does not satisfy D17.

No further engine/rule changes or re-runs have been made since the held-out run.
