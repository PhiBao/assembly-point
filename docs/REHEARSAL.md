# Rehearsal log (T30)

Observed run, not a plan. Date: **2026-12-27 03:57–03:59 UTC**. Environment: deployed Sprite
`assembly-point` at https://assembly-point-hl3m.sprites.app, deploy commit **`74a5352`** (T29), real
connectors (Box, Pinecone, TypeSafe Jev, Deepgram, OpenRouter), warm Sprite, demo reset before the run, and a
fresh Chrome profile with fake microphone audio playing the synthetic go-bag question WAV. Raw observations:
`evidence/rehearsal.json` (pass: true).

## 60-second path — observed 5.9 s (well under 60 s)

| Step | Observed | Time |
| --- | --- | --- |
| Logged-out landing | Title “Assembly Point — the fire drill your family never runs”; favicon + meta description present; Maya/Jules demo buttons and Proof link present | 1008 ms |
| Enter as Maya (owner) → Cabinet | Reached `/house`; conflict card grouped into 2 values: `(555) 010-2233` (2 records agree, 2 source chips) and `(555) 010-2299` (1 record); 2 Use buttons; 3 source chips with quotes; D2 card shows “Sample drill” | 2839 ms |
| Open Hospital overnight | 5 requirement rows; D1.1 UNMET, D1.2 UNMET, D1.3 MET, D1.4 UNKNOWN, D1.5 UNKNOWN; D1.4 shows “Open conflict in the book — not evidence” | 1622 ms |
| Test as helper | Panel loaded: Rosa contact, full pickup adults, both epinephrine locations, “What remains gated”, evaluation disclosure; no family/owner leaks | 411 ms |
| **60-second path total** | All checks passed, no fallback/error | **5933 ms** |

Observed note: D1.5 was **UNKNOWN** on the seeded live model run (Jev contradiction > 0.10), consistent with
the T28 recheck disclosure; the helper preview and document data still show both epinephrine locations.

## 5-minute path — observed 61.9 s (well under 5 minutes)

| Step | Observed | Time |
| --- | --- | --- |
| Reset demo before run | `reset-demo` re-seeded household; 12 docs, 12 facts, 1 conflict, 6 runs | (not counted) |
| Re-run Hospital overnight | Summary 1 MET / 2 UNMET / 2 UNKNOWN; notice “Re-run complete — no verdicts changed.” | 1317 ms |
| Voice fix D2.1 (Power cut) | Fake-mic recording 5.2 s → Deepgram transcript: “The go bag is in the hall closet with water, flashlights, and batteries. The go bag.” Panel showed **“Still missing: chargers…”** and Save disabled; edited transcript to include “chargers”; saved; auto re-run notice “1 check changed: D2.1 UNMET → MET”, D2.1 MET; saved fact sourceKind `text` because transcript was edited (voice capture still used for the transcript) | 12 992 ms |
| Resolve conflict | `/house#facts` → **Use (555) 010-2233**; conflict card removed, 0 conflicts left; notice “Chose … the conflict is resolved” | 4846 ms |
| Re-run Hospital after resolve | Summary 2 MET / 2 UNMET / 1 UNKNOWN; exact change `D1.4 UNKNOWN → MET`; D1.4 cites `record-conflict-pediatrician-phone-…txt` from Box | 3626 ms |
| Sitter grounded ask | “Can Milo have cheese?” → answered `Diet: no dairy.` citing `vet-record-milo.md`, quote verified (149 ms service) | 819 ms |
| Sitter unknown ask | “Where are the extra baby gates?” → **NOT IN THE BOOK** refused, logged for Maya | 615 ms |
| Owner answer | Owner inbox → Answer → typed answer saved; question `answered`, fact `answer_q…`; notice “Answer saved to the book” | 2537 ms |
| Sitter re-ask | Same question answered from `record-answer-q11-…txt`, quote verified (148 ms service) | 815 ms |
| `/proof` logged in as sitter | Loaded commit `74a5352`; deciding/scope/zero-key/voice sections present; no secret markers | 1285 ms |
| **5-minute path total** | All checks passed; one expected fallback behavior: voice transcript lacked “chargers”, field-complete gate blocked save until edited | **61 868 ms** |

### Deviations / fallbacks / observations

- No provider or UI failures occurred; no degraded banners, no HTTP retries needed, no console errors
  observed by the script.
- The voice transcript intentionally lacked the T27.5 “chargers” field; the panel requested the missing field
  and blocked saving until the transcript was edited. This is expected product behavior, not a defect.
- The saved fact is `sourceKind: "text"` because the transcript was edited after voice capture; the raw
  voice flow still produced the transcript through Deepgram. A completely voiced answer that includes all
  required fields saves as `voice`.
- D1.5 remained UNKNOWN after the run (model confidence), disclosed in `docs/RECHECK.md`; no false-ready.
- The 5-minute timing excludes the explicit reset step and plan-reading time; a judge following the script
  with narration still fits comfortably within 5 minutes.

## Demo reset after rehearsal

The rehearsal script reset the demo before the run; after the T30 access check the demo was reset again to
the seeded state (12 documents, 12 facts, 1 open conflict, 6 runs, sitter inactive, 0 open questions), then
`scripts/watch.sh` was run to repopulate the watch finding row.
