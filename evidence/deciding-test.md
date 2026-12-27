# Deciding test — evidence summary

Generated from `evidence/deciding-test.json` and `evidence/runs/*.json` by `scripts/deciding-test.ts`. Do not hand-edit.

## Overall

- **Deciding test pass:** YES (as of 2026-12-27T03:41:52.196Z)
- Tuning split pass: yes · Held-out split pass: yes · Fix-flip exactness pass: yes · No false-ready anywhere: yes
- Other TESTPLAN criteria tracked separately: role-scope-leaks-zero, voice-round-trip, zero-provider-keys.

## Tuning split — PASS

Run: 2026-12-27T03:41:14.317Z · commit `3ee0fc2` · base URL http://127.0.0.1:8080 · rerun reason: T28 post-Wave-3 recheck on Wave 3 build

Pins: Jev `jev-latest` · Pinecone index `assembly-point` (namespaces docs/facts/answers/drills) · OpenRouter baseline model requested `nvidia/nemotron-3.5-super-vl:free` · thresholds satisfies≥0.85, contradiction≤0.1, unmet≤0.2.

Counts: expected MET 5 / UNMET 6 / UNKNOWN 3; actual MET 4 / UNMET 6 / UNKNOWN 4; matched 13/14 (92.9%).

| Criterion | Result | Detail |
|---|---|---|
| false-ready-zero | PASS | falseReady=0 |
| unmet-recall | PASS | engine=6/6 (100.0%), baseline=5/6 (83.3%) |
| unknown-correct | PASS | engine=3/3 (100.0%) |
| citation-accuracy | PASS | verified=4/4 |
| drill-performance | PASS | median=381 ms, max=386 ms |

Perf: median drill run 381 ms, slowest 386 ms (per-drill: hospital-overnight 386 ms, power-cut 381 ms, sitter-locked-out 252 ms).

| Key | Expected | Actual | Match | Why / evidence | MET citation (Box download) | Baseline LLM |
|---|---|---|---|---|---|---|
| D1.1 | unmet | unmet | yes | The signed pickup authorization does not name Jules. An owner note alone is not authorization. | — | unmet (cited) |
| D1.2 | unmet | unmet | yes | No active sitter has access. | — | unmet |
| D1.3 | met | met | yes | Evidence: “# Pinewood Health — Member Card (copy) Plan: Pinewood Health PPO Group: AP-44019 Member: Maya Alvarez (primary) Dependent: Sam Alvarez (c…” — health-insurance-card.md. Jev satisfies 0.98, contradiction 0.02. _(doc health-insurance-card.md; score 0.83; jev s=0.98 c=0.02)_ | verified | unknown |
| D1.4 | unknown | unknown | yes | Two records conflict for pediatrician_phone and need an owner decision. | — | unmet (cited) |
| D1.5 | met | unknown | **NO** | Not enough evidence to call this ready (satisfies 0.95, contradiction 0.19). _(doc pediatric-record-2026.md; score 0.85; jev s=0.95 c=0.19)_ | — | met (cited) |
| D2.1 | unmet | unmet | yes | Missing from the book: go-bag, flashlight, batter, charger. | — | unmet |
| D2.2 | met | met | yes | Evidence: “# Lakeshore Power & Light — Bill summary Account: AP-33019 Service address: 42 Juniper Street Amount due: $86.40 Outage line: (555) 010-3…” — utility-bill.md. Jev satisfies 0.97, contradiction 0.01. _(doc utility-bill.md; score 0.92; jev s=0.97 c=0.01)_ | verified | met |
| D2.3 | unknown | unknown | yes | Missing from the book: carrier, blanket. | — | unmet (cited) |
| D2.4 | unmet | unmet | yes | Only 1 contact(s) verified within 365 days (need 2). | — | unmet (cited) |
| D2.5 | met | met | yes | Evidence: “# Medication list — Dev Alvarez (kept on the fridge) Levothyroxine 50 mcg — one tablet every morning. Refrigeration: no refrigeration nee…” — medication-list.md. Jev satisfies 0.94, contradiction 0.04. _(doc medication-list.md; score 0.92; jev s=0.94 c=0.04)_ | verified | met (cited) |
| D3.1 | unmet | unmet | yes | The henderson contact has not been verified within 365 days. | — | unmet (cited) |
| D3.2 | unmet | unmet | yes | No active sitter has access. | — | unknown |
| D3.3 | met | met | yes | Evidence: “# House notes (fridge and kitchen drawer) - Wi-Fi: network "Juniper-3"; guest password "cocoa-42" (placeholder) - Alarm: keypad code "042…” — house-notes.md. Jev satisfies 0.94, contradiction 0.03. _(doc house-notes.md; score 0.90; jev s=0.94 c=0.03)_ | verified | unmet (cited) |
| D3.4 | unknown | unknown | yes | Missing from the book: backup. | — | met (cited) |

Generic LLM baseline on this split: MET 4 / UNMET 8 / UNKNOWN 2; matched 8/14; UNMET recall 5/6 (83.3%); false-ready 1; UNKNOWN correct 0/3; model(s) seen: nvidia/nemotron-3.5-super-vl:free.

## Held-out split — PASS

Run: 2026-12-27T03:41:21.729Z · commit `3ee0fc2` · base URL http://127.0.0.1:8080 · rerun reason: T28 post-Wave-3 recheck on Wave 3 build

Pins: Jev `jev-latest` · Pinecone index `assembly-point` (namespaces docs/facts/answers/drills) · OpenRouter baseline model requested `nvidia/nemotron-3.5-super-vl:free` · thresholds satisfies≥0.85, contradiction≤0.1, unmet≤0.2.

Counts: expected MET 4 / UNMET 8 / UNKNOWN 3; actual MET 3 / UNMET 8 / UNKNOWN 4; matched 14/15 (93.3%).

| Criterion | Result | Detail |
|---|---|---|
| false-ready-zero | PASS | falseReady=0 |
| unmet-recall | PASS | engine=8/8 (100.0%), baseline=6/8 (75.0%) |
| unknown-correct | PASS | engine=3/3 (100.0%) |
| citation-accuracy | PASS | verified=3/3 |
| drill-performance | PASS | median=199 ms, max=338 ms |

Perf: median drill run 199 ms, slowest 338 ms (per-drill: phone-stolen 199 ms, pipe-burst 338 ms, storm-evacuation 196 ms).

| Key | Expected | Actual | Match | Why / evidence | MET citation (Box download) | Baseline LLM |
|---|---|---|---|---|---|---|
| D4.1 | unmet | unmet | yes | The document matching “passport-maya” is missing, has no expiry date, or expires before the required 6-month window after 2027-03-01. | — | unmet (cited) |
| D4.2 | met | unknown | **NO** | Not enough evidence to call this ready (satisfies 0.46, contradiction 0.03). _(doc passport-maya.md; score 0.80; jev s=0.46 c=0.03)_ | — | unknown |
| D4.3 | unmet | unmet | yes | Missing from the book: phone provider, bank. | — | unmet |
| D4.4 | unmet | unmet | yes | Missing from the book: itinerary, booking. | — | unknown |
| D4.5 | unknown | unknown | yes | Missing from the book: secondary. | — | unmet (cited) |
| D5.1 | met | met | yes | Evidence: “# House notes (fridge and kitchen drawer) - Wi-Fi: network "Juniper-3"; guest password "cocoa-42" (placeholder) - Alarm: keypad code "042…” — house-notes.md. Jev satisfies 0.96, contradiction 0.02. _(doc house-notes.md; score 0.82; jev s=0.96 c=0.02)_ | verified | met (cited) |
| D5.2 | met | met | yes | Evidence: “# Pinewood Renters — Declarations Summary Policy number: PR-2299-1 Insured: Maya and Dev Alvarez Property: 42 Juniper Street, Apt 3 (synt…” — renters-insurance.md. Jev satisfies 0.98, contradiction 0.02. _(doc renters-insurance.md; score 0.92; jev s=0.98 c=0.02)_ | verified | unknown |
| D5.3 | unmet | unmet | yes | The henderson contact has not been verified within 365 days. | — | unmet (cited) |
| D5.4 | unmet | unmet | yes | Missing from the book: plumber. | — | unmet |
| D5.5 | unknown | unknown | yes | Missing from the book: inventory. | — | unknown |
| D6.1 | unmet | unmet | yes | Missing from the book: meeting place, out-of-area. | — | unmet (cited) |
| D6.2 | met | met | yes | Evidence: “# Cedar Grove Animal Hospital — Patient Record Patient: Milo Alvarez (dog) Rabies vaccination: given 2025-08-14; valid 3 years; expires 2…” — vet-record-milo.md. Jev satisfies 0.96, contradiction 0.03. _(doc vet-record-milo.md; score 0.88; jev s=0.96 c=0.03)_ | verified | met (cited) |
| D6.3 | unmet | unmet | yes | Missing from the book: go-bag, carrier. | — | unmet |
| D6.4 | unknown | unknown | yes | Missing from the book: birth certificate. | — | unknown |
| D6.5 | unmet | unmet | yes | No active sitter has access. | — | unknown |

Generic LLM baseline on this split: MET 2 / UNMET 7 / UNKNOWN 6; matched 10/15; UNMET recall 6/8 (75.0%); false-ready 0; UNKNOWN correct 2/3; model(s) seen: nvidia/nemotron-3.5-super-vl:free, nvidia/nemotron-3.5-lightning:free.

## Fix-flip on the seeded demo — PASS

Run: 2026-12-27T03:41:52.188Z · commit `3ee0fc2` · base URL http://127.0.0.1:8080 · rerun reason: T28 post-Wave-3 recheck on Wave 3 build

Pre-fix verdicts match ground truth: no (missed D1.5, D4.2).

| Step | Fix | Changed verdicts | Expected | Exact | Regressions | Missing | Unexpected |
|---|---|---|---|---|---|---|---|
| fix1 | Resolve pediatrician conflict in favor of (555) 010-2233 | D1.4 unknown→met | D1.4 unknown→met | yes | none | none | none |
| fix2 | Activate/invite sitter role (Jules) | D1.2 unmet→met, D3.2 unmet→met, D6.5 unmet→met | D1.2 unmet→met, D3.2 unmet→met, D6.5 unmet→met | yes | none | none | none |
| fix3 | Verify Henderson family contact | D2.4 unmet→met, D3.1 unmet→met, D5.3 unmet→met | D3.1 unmet→met, D5.3 unmet→met, D2.4 unmet→met | yes | none | none | none |

Newly MET citations verified against Box downloads: yes. Total fix-flip drill runs: 18 (+ pre-fix 6).

## History (append-only run files)

| When | Kind | Commit | Pass | File |
|---|---|---|---|---|
| 2026-12-26T23:03:20.346Z | tuning | 15d940c | yes | `evidence/runs/deciding-2026-12-26T23-03-20-346Z-tuning.json` |
| 2026-12-26T23:03:27.831Z | heldout | 15d940c | yes | `evidence/runs/deciding-2026-12-26T23-03-27-831Z-heldout.json` |
| 2026-12-26T23:04:00.282Z | fixflip | 15d940c | no | `evidence/runs/deciding-2026-12-26T23-04-00-282Z-fixflip.json` |
| 2026-12-27T00:01:01.035Z | tuning | 67e4918 | yes | `evidence/runs/deciding-2026-12-27T00-01-01-034Z-tuning.json` |
| 2026-12-27T00:01:07.823Z | heldout | 67e4918 | yes | `evidence/runs/deciding-2026-12-27T00-01-07-823Z-heldout.json` |
| 2026-12-27T00:01:26.249Z | fixflip | 67e4918 | no | `evidence/runs/deciding-2026-12-27T00-01-26-248Z-fixflip.json` |
| 2026-12-27T00:02:49.862Z | tuning | a7d2560 | yes | `evidence/runs/deciding-2026-12-27T00-02-49-862Z-tuning.json` |
| 2026-12-27T00:06:02.616Z | tuning | 7e7a917 | yes | `evidence/runs/deciding-2026-12-27T00-06-02-615Z-tuning.json` |
| 2026-12-27T00:06:10.034Z | heldout | 7e7a917 | yes | `evidence/runs/deciding-2026-12-27T00-06-10-034Z-heldout.json` |
| 2026-12-27T00:06:28.797Z | fixflip | 7e7a917 | no | `evidence/runs/deciding-2026-12-27T00-06-28-797Z-fixflip.json` |
| 2026-12-27T00:09:23.603Z | tuning | c431676 | yes | `evidence/runs/deciding-2026-12-27T00-09-23-602Z-tuning.json` |
| 2026-12-27T00:09:27.762Z | heldout | c431676 | yes | `evidence/runs/deciding-2026-12-27T00-09-27-762Z-heldout.json` |
| 2026-12-27T00:09:46.694Z | fixflip | c431676 | yes | `evidence/runs/deciding-2026-12-27T00-09-46-694Z-fixflip.json` |
| 2026-12-27T02:06:53.337Z | tuning | 0f3da09 | yes | `evidence/runs/deciding-2026-12-27T02-06-53-337Z-tuning.json` |
| 2026-12-27T02:07:01.102Z | heldout | 0f3da09 | yes | `evidence/runs/deciding-2026-12-27T02-07-01-102Z-heldout.json` |
| 2026-12-27T02:07:20.774Z | fixflip | 0f3da09 | yes | `evidence/runs/deciding-2026-12-27T02-07-20-773Z-fixflip.json` |
| 2026-12-27T03:41:14.317Z | tuning | 3ee0fc2 | yes | `evidence/runs/deciding-2026-12-27T03-41-14-317Z-tuning.json` |
| 2026-12-27T03:41:21.729Z | heldout | 3ee0fc2 | yes | `evidence/runs/deciding-2026-12-27T03-41-21-729Z-heldout.json` |
| 2026-12-27T03:41:52.188Z | fixflip | 3ee0fc2 | yes | `evidence/runs/deciding-2026-12-27T03-41-52-188Z-fixflip.json` |

