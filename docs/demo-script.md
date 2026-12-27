# Demo script (60-second and 5-minute judge paths)

Live app: https://assembly-point-hl3m.sprites.app · Repo: https://github.com/PhiBao/assembly-point
Demo household: **The Alvarez House** (synthetic). No signup; enter as Maya (owner) or Jules (sitter).

## 60-second path — “what is this and why does it refuse?”

1. Open the live app logged out. Point out the identity line (**“It's the fire drill your family never runs”**),
   the two labelled demo buttons, and the WorkOS sign-in card.
2. Click **Enter as Maya (owner)**. On the Cabinet, show the **open conflict card**:
   - `(555) 010-2233` — 2 records agree (health-insurance-card + pediatric-record, each with quote);
   - `(555) 010-2299` — 1 record (allergy-action-plan);
   - one **Use** action per distinct value. Explain: conflicting records are withheld, not guessed.
3. Open **Hospital overnight** from the drill card. Show the five ruled requirement rows and the summary
   (seed state: 2 MET / 2 UNMET / 1 UNKNOWN; D1.4 is **UNKNOWN** with “Open conflict in the book — not
   evidence”; D1.5 may be **UNKNOWN** on the live model — disclosed in `docs/RECHECK.md`).
4. Click **Test as helper** on the drill. Show the read-only sitter preview: contacts, signed pickup adults,
   allergies, both epinephrine locations, reachability checks (D1.1/D1.2/D1.5), gated notes (no family/owner
   values) and the evaluation disclosure (“human usability trials have not been run”).
5. Close with the proof link: **Proof** shows connector status, deciding-test results, role-scope probes,
   voice round-trip, zero-key scan and model pins.

## 5-minute path — run, fix, ask, learn, proof

Use a clean demo state (`scripts/reset-demo.ts`) and a fresh browser profile.

1. **Enter owner demo** → Cabinet. Run/re-run **Hospital overnight**; note the summary and that `Why?` shows
   Jev/Pinecone/Box/rule evidence. (Seeded state on deployed build `74a5352`: 1 MET / 2 UNMET / 2 UNKNOWN.)
2. **Voice fix on Power cut (D2.1):** open **Power cut for 24 hours** → `Fix by answer` on D2.1 → press
   **Toggle record** (say: “The go-bag is in the hall closet with water, flashlights, batteries and
   chargers.”) → **Stop** → check the editable transcript. The panel lists any missing required fields
   (“Still missing: chargers…”) and keeps Save disabled until complete. Edit if needed, **Save to the
   house**; the drill auto-reruns and reports `1 check changed: D2.1 UNMET → MET`.
3. **Resolve the conflict:** return to `/house#facts`, click **Use (555) 010-2233**; the card disappears and
   the notice confirms the choice. Re-open **Hospital overnight** and run again: `D1.4 UNKNOWN → MET` with
   the resolution record cited from Box.
4. **Sitter ask + unknown:** use the demo switcher → **Sitter**, open **Ask the house**:
   - “Can Milo have cheese?” → answered `Diet: no dairy.` citing `vet-record-milo.md`, quote verified;
   - “Where are the extra baby gates?” → **NOT IN THE BOOK** refusal (“I won't guess”), logged for Maya.
5. **Owner answers:** switch to **Owner**, open Ask → owner inbox → **Answer** → type “The extra baby gates
   are in the garage behind the bikes.” → **Save to the house**. Switch back to **Sitter** and re-ask the
   same question: it is answered with a citation to the new `record-answer-q…` Box record.
6. **Proof:** open `/proof` and point to connectors configured, deciding test, scope leaks 0, voice
   round-trip, zero keys, thresholds/pins and evidence links.

## What to disclose while presenting

- The demo is synthetic; real WorkOS households are isolated from it (`ISOLATE_HOUSEHOLDS=1`).
- Only D1 (Hospital overnight) is profile-portable; D2–D6 are marked **Sample drill**.
- D4.2 and D1.5 are honest UNKNOWN misses on the latest recheck (`docs/RECHECK.md`); 0 false-ready.
- No human usability trials have been collected; PDFs/images are not OCR'd.
- This is not medical/legal/emergency advice; call 911 in an emergency.
