# Assembly Point

**It's the fire drill your family never runs.**

Assembly Point is a household readiness agent that rehearses the bad week before it happens — the hospital
overnight, the power cut, the sitter locked out. It checks the household's real documents, people, roles and
conflicts; reports each requirement as **MET**, **UNMET** or **UNKNOWN** with Box-verified evidence; and fixes
gaps without ever calling something ready without proof.

**Live app:** https://assembly-point-hl3m.sprites.app · **Repo:** https://github.com/PhiBao/assembly-point
· **Built for:** [Fly.io Hack-mas 2026](https://fly.io/hackmas/) (Dec 26, 2026 – Jan 1, 2027) · **License:** MIT

### What works right now (honest summary)

On the deployed Sprite `assembly-point` (code under test `3281402`, recheck evidence commit `3ee0fc2`), the
post-Wave-3 recheck passes every stated gate: **0 false-ready**, held-out **14/15** exact (8/8 UNMET recall vs
6/8 generic-LLM baseline, 3/3 UNKNOWN, 3/3 Box citations verified), tuning **13/14** exact (4/4 citations),
fix-flip **3/3 steps exact** with no regressions, role scope **117 probes / 0 leaks / 0 failures**, voice
round-trip **5/5 transcripts, 4/4 grounded, median 129 ms**, zero provider keys in repo/Sprite env, and **196
automated tests** passing. Two honest misses are disclosed in [`docs/RECHECK.md`](docs/RECHECK.md): held-out
**D4.2 still returns UNKNOWN** despite now carrying both required document chunks and two verified citations
(Jev confidence 0.46 < 0.85), and tuning **D1.5 regressed from MET to UNKNOWN** (Jev contradiction 0.19 > 0.10;
deterministic reachability and the helper preview still show both epinephrine locations).

**Scope and principal limitation:** the demo household is a **synthetic Alvarez House** (fictional names,
555 phone numbers, example.com emails). Only the **Hospital overnight** drill (D1) is profile-portable across
unseen households; **D2–D6 are sample drills** over fixture-shaped book data and are labelled “Sample drill” in
the UI. PDFs/images are stored for safekeeping but **not parsed or OCR'd**. No human usability trials have been
run by the builder, and no external user feedback has been collected. This is not medical, legal or emergency
advice; for an emergency call 911.

### Try it in 60 seconds

1. Open **https://assembly-point-hl3m.sprites.app** and click **Enter as Maya (owner)**.
2. On the Cabinet, look at the open pediatrician phone conflict: two records show `(555) 010-2233` and one shows
   `(555) 010-2299` — both sources and quotes are visible, grouped by value, with one action per value.
3. Open **Hospital overnight** → see **2 MET / 2 UNMET / 1 UNKNOWN** on the seeded house, with D1.4 labelled
   “Open conflict in the book — not evidence”. Click **Test as helper** on the drill to see exactly what an
   active sitter can reach (and what remains gated) from the same role-filtered handoff.
4. Open **Ask the house** and ask *“What is Sam’s pediatrician phone number?”* — it refuses (conflict), gives
   no number, and logs no question. Ask *“Where is the epinephrine auto-injector kept?”* — it answers with both
   locations and a Box-verified quote.
5. Open **Proof** to see live connector status, the deciding-test summary, scope probes, voice check and pins.
   The demo has no signup and never touches real households.

---

## Product

A household's readiness lives in scattered documents (insurance cards, school pickup forms, allergy plans,
vet records, house notes) and in people's roles (owner, family, sitter). Generic checklists say “have a plan”;
they cannot tell you that *this* sitter is not on *this* signed pickup form, or that the card says
`010-2233` while the allergy plan says `010-2299`.

Assembly Point turns the book into six rehearsals, each requirement grounded in a published guidance source:

| Drill | Scenario | Split | Requirements |
|---|---|---|---|
| **D1 · Hospital overnight** | Maya is in the hospital overnight; Dev is out of town. | tuning | 5 — portable |
| **D2 · Power cut for 24 hours** | A winter storm cuts power for 24 hours. | tuning | 5 — sample drill |
| **D3 · Sitter locked out at 9pm** | Jules is locked out at 9pm while you're away. | tuning | 4 — sample drill |
| **D4 · Phone stolen on the way to the airport** | Maya's phone is stolen; return date March 1, 2027. | held-out | 5 — sample drill |
| **D5 · Pipe burst while away** | A pipe bursts while you're away for the weekend. | held-out | 5 — sample drill |
| **D6 · Winter storm evacuation** | A winter storm forces evacuation for 72 hours. | held-out | 5 — sample drill |

Every fix is recorded: conflict resolution, sitter activation, contact verification and voice/text answers
create a Box-backed **evidence record**, wait for search freshness, and re-run the drill with an exact diff
of which requirements changed (`D1.4 UNKNOWN → MET`, etc.). Unknown questions are not guessed — they are
logged for the owner, answered into a Box record, and the re-ask cites that record.

What it is **not**: not a document scanner/OCR, not an emergency-response service, not medical/legal advice,
not a generic chatbot, and not a guarantee that a household is safe.

## User experience

The design is **“The Household Readiness Cabinet”**: analog civil-defense logbook meets kitchen bulletin
board — bone paper, ink, signal orange, pine green, amber, red; Fraunces/Archivo/IBM Plex Mono; paper index
cards, rubber stamps (`MET`, `UNMET`, `UNKNOWN`, `STALE`), ruled evidence lines and tactile buttons
([`web/src/styles/tokens.css`](web/src/styles/tokens.css), [frontend review](docs/FRONTEND_REVIEW.md)).

- **Landing / demo** ([`web/src/pages/Landing.tsx:29`](web/src/pages/Landing.tsx#L29)): explicit synthetic
  demo entry as Maya (owner) or Jules (sitter), WorkOS sign-in card, three-step explanation, sample stamps.
- **Cabinet** ([`web/src/pages/Cabinet.tsx:38`](web/src/pages/Cabinet.tsx#L38)): readiness header, six drill
  cards with stamps/counts/last run, owner inbox, watch strip, people summary, open **conflict cards grouped
  by distinct value** with per-source evidence chips and quotes plus one **Use** action per value, and the
  facts book with provenance disclosures.
- **Drill Run** ([`web/src/pages/DrillRun.tsx:27`](web/src/pages/DrillRun.tsx#L27)): summary stamps, ruled
  requirement rows, Box evidence chips (multiple verified sources for D4.2), rationale, `Why?` disclosure
  (Jev/Pinecone/Box file/rule hits), inline fixes (resolve conflict, activate sitter, verify contact, answer
  by voice/text, upload), diff notice after re-run, report to Box, and an owner-only **Test as helper** panel.
- **Ask the house** ([`web/src/pages/Ask.tsx:77`](web/src/pages/Ask.tsx#L77)): typed or press-and-hold voice
  questions; grounded answers with Box citation and Play (Deepgram TTS with browser fallback); conflict,
  safety, unknown and degraded refusals; owner inbox to answer open questions.
- **Vault** ([`web/src/pages/Vault.tsx:26`](web/src/pages/Vault.tsx#L26)): upload to Box, extracted facts with
  quote verification, visibility/expiry stamps, download proxy, reprocess for uploaded docs.
- **People** ([`web/src/pages/People.tsx:13`](web/src/pages/People.tsx#L13)): role matrix, role changes and
  WorkOS invitations (owner only, never demo).
- **ICE emergency card** ([`web/src/pages/CardPrint.tsx:9`](web/src/pages/CardPrint.tsx#L9)): one printable,
  role-scoped card built from the same handoff: full signed pickup list, both epinephrine locations,
  allergies/medications the role may see, verified contacts with stale warnings, never-truncated sections.
- **Proof** ([`web/src/pages/Proof.tsx:14`](web/src/pages/Proof.tsx#L14)): live connector table, deciding test,
  scope zero-leak check, voice round-trip, zero-key scan, model pins, watch log, spend/checkpoints and links
  to evidence files.

Accessibility is checked at 320/390/768/1440 px and 360 px/keyboard-only for the conflict flows: skip link,
2 px focus-visible rings, 44 px+ touch targets, reduced-motion handling, labelled controls, single `h1` per
screen, no horizontal overflow ([`docs/FRONTEND_REVIEW.md`](docs/FRONTEND_REVIEW.md),
[`evidence/conflict-ui.json`](evidence/conflict-ui.json), screenshots in
[`docs/screenshots/`](docs/screenshots/)).

## Innovation

1. **A role-filtered handoff, not just a document search.** One service derives contacts, the signed pickup
   list, allergies, epinephrine locations, medications, pets, insurance and shutoff from structured facts and
   documents, then scopes it by role. Ask, the ICE card, helper reachability and the owner's “Test as helper”
   preview all read the same handoff ([`server/src/services/handoff.ts:378`](server/src/services/handoff.ts#L378),
   [`server/src/services/handoff.ts:517`](server/src/services/handoff.ts#L517),
   [`server/src/routes/card.ts:27`](server/src/routes/card.ts#L27)). A signed pickup form naming the helper is
   required for D1.1; an owner voice claim stays pending and never authorizes.
2. **AI proposes, code decides.** Deterministic checks run first; only if they pass does role-scoped retrieval
   feed Jev's calibrated yes/no gate; MET requires a quote verified against the downloaded Box document, and
   a positive model score without a verified citation becomes UNKNOWN
   ([`server/src/services/drills.ts:404`](server/src/services/drills.ts#L404),
   [`shared/src/constants.ts:15`](shared/src/constants.ts#L15)). Multi-source requirements keep every required
   document chunk in the decision state and attach one verified citation per document.
3. **Conflicts are first-class.** Open conflicts withhold affected values from Ask, card and drills for every
   role; the owner sees both sourced options, and a resolved conflict is served only from the record that
   states the chosen value ([`server/src/services/ask.ts:443`](server/src/services/ask.ts#L443),
   [`server/src/services/facts.ts:273`](server/src/services/facts.ts#L273)).
4. **Portable hospital rehearsal.** D1 checks are derived from profile tokens (child name from documents,
   helper from the sitter role, insurer/member ID/dependent parsed from any member card) rather than fixture
   literals; two unseen synthetic households uploaded through the normal route pass planted-gap tests
   ([`server/src/services/handoff.ts:158`](server/src/services/handoff.ts#L158),
   [`server/src/services/drills.ts:151`](server/src/services/drills.ts#L151)).
5. **Transactional evidence.** Box-backed records are filed before conflict or activation state changes;
   retries reuse an identical record; searchability/index status is surfaced
   ([`server/src/services/records.ts:111`](server/src/services/records.ts#L111),
   [`server/src/routes/facts.ts:237`](server/src/routes/facts.ts#L237),
   [`server/src/routes/fixes.ts:14`](server/src/routes/fixes.ts#L14)).
6. **Real tenant isolation.** With `ISOLATE_HOUSEHOLDS=1` on the live Sprite, WorkOS organizations never bind
   the synthetic demo household: unbound orgs get a non-demo household, every WorkOS request revalidates
   active membership in its exact org and refreshes the role, and demo sessions stay synthetic-only
   ([`server/src/auth/service.ts:132`](server/src/auth/service.ts#L132),
   [`server/src/auth/workos.ts:182`](server/src/auth/workos.ts#L182),
   [`evidence/isolation-live.json`](evidence/isolation-live.json)).

## Hackathon relevance

Assembly Point is built for Fly.io Hack-mas 2026: a holiday-season household preparedness tool on **Fly.io
Sprites**, using **Sprites connectors** for every model and storage provider, with no provider API keys in
the repository or Sprite environment.

### Sponsor map — what each partner made possible

| Sponsor / service | What it does in Assembly Point (exact code) | Evidence / criteria | Honest limit |
|---|---|---|---|
| **Fly.io Sprites** (Grand) | One Sprite runs the Hono API + static SPA on port 8080; `sprite.internal` gateway routes every provider call; scheduled `readiness-watch` automation; egress locked to `api.workos.com` + `*.box.com`, deny `*`. [`server/src/gateway.ts:76`](server/src/gateway.ts#L76) · [`server/src/config.ts:41`](server/src/config.ts#L41) · [`server/src/services/watch.ts:341`](server/src/services/watch.ts#L341) · [`scripts/watch.sh`](scripts/watch.sh) · [`docs/RUNBOOK.md`](docs/RUNBOOK.md) | Cold wake measured **3.47 s** ([`evidence/ops.txt`](evidence/ops.txt)); zero provider keys (`./scripts/zero-keys.sh`); egress probes ([`evidence/egress.txt`](evidence/egress.txt)); spend limit $15. | Only one Sprite, single SQLite file; watch automation verified by loopback run, not independently witnessed at its 13:00 UTC schedule. |
| **Box** | Source-of-truth vault (`Vault/<category>/`), uploaded drill reports/JSON and ICE cards (`Drills/`, `Cards/`), and **Box-backed evidence records** filed before state changes; deciding-test verifier downloads every cited Box file and checks SHA-256 + quote substring. [`server/src/services/box.ts:20`](server/src/services/box.ts#L20) · [`server/src/services/records.ts:111`](server/src/services/records.ts#L111) · [`server/src/services/artifacts.ts:161`](server/src/services/artifacts.ts#L161) · [`server/src/services/vault.ts:231`](server/src/services/vault.ts#L231) · [`scripts/deciding-test.ts:485`](scripts/deciding-test.ts#L485) | MET citations verified by Box download (4/4 tuning, 3/3 held-out; fixes newly MET verified); ordered/idempotent record tests; multi-source D4.2 citations ([`docs/RECHECK.md`](docs/RECHECK.md)). | Box connector has no delete: demo resets leave synthetic orphan files by design; Box OAuth refresh needed `*.box.com` egress (documented in [`docs/SECURITY.md`](docs/SECURITY.md)). |
| **WorkOS** | AuthKit hosted sign-in with PKCE and sealed session cookie; organization → household mapping; roles `owner`/`family`/`sitter`; owner-only WorkOS invitations and membership role updates; `ISOLATE_HOUSEHOLDS=1` per-request active membership + exact-org check. [`server/src/auth/workos.ts:66`](server/src/auth/workos.ts#L66) · [`server/src/auth/workos.ts:112`](server/src/auth/workos.ts#L112) · [`server/src/auth/workos.ts:182`](server/src/auth/workos.ts#L182) · [`server/src/auth/service.ts:132`](server/src/auth/service.ts#L132) · [`server/src/routes/auth.ts:29`](server/src/routes/auth.ts#L29) · [`server/src/routes/people.ts:15`](server/src/routes/people.ts#L15) | Live hosted AuthKit sign-in (owner) into an isolated non-demo household (`evidence/isolation-live.json`); 17 authz tests including two isolated orgs, role change/revocation on next request, demo separation; scope probes cover sitter/family/owner boundaries. | Live verification used one test organization and one test user; invitations/role writes are unit/mock tested (no unsolicited live email); session revocation is membership recheck, not token introspection. |
| **Pinecone** | One integrated index `assembly-point` (`multilingual-e5-large`) with `docs` and `facts` namespaces; every chunk carries `household_id`, `generation`, `sensitivity`, `doc_id`, `kind`; retrieval filters by household + generation + role sensitivity; record freshness polled by `doc_id`; multi-source evidence keeps every required doc chunk. [`server/src/services/pinecone.ts:28`](server/src/services/pinecone.ts#L28) · [`server/src/services/retrieval.ts:44`](server/src/services/retrieval.ts#L44) · [`server/src/services/retrieval.ts:63`](server/src/services/retrieval.ts#L63) · [`server/src/services/retrieval.ts:160`](server/src/services/retrieval.ts#L160) | Generation filter isolates resets; role/generation filter tested in `tests/security.test.ts` and `scripts/scope-test.ts`; retrieval-unavailable degrades to UNKNOWN, never MET. | Live D4.2 retrieval passes both source chunks but Jev still returns UNKNOWN (0.46); single small index, no reranking ablation. |
| **Deepgram** | `nova-3` prerecorded STT for Ask/drill voice fixes and `aura-2-thalia-en` HTTP TTS with browser `speechSynthesis` fallback; visible transcript confirmation, editable text, degraded notices. [`server/src/services/deepgram.ts:26`](server/src/services/deepgram.ts#L26) · [`server/src/routes/voice.ts:20`](server/src/routes/voice.ts#L20) · [`web/src/components/VoiceFixPanel.tsx:12`](web/src/components/VoiceFixPanel.tsx#L12) · [`web/src/components/MicButton.tsx:9`](web/src/components/MicButton.tsx#L9) · [`scripts/voice-roundtrip.ts`](scripts/voice-roundtrip.ts) | Live voice round-trip 5/5 intelligible transcripts, 4/4 grounded Box-cited answers, unknown refused→owner answered→re-ask cited, TTS playable, median 129 ms ([`evidence/voice-roundtrip.json`](evidence/voice-roundtrip.json)). | No realtime WebSocket streaming (connector does not support it); round-trip uses synthetic TTS audio, not human speakers; no raw audio stored. |
| **TypeSafeAI Jev** | Calibrated `jev-latest` noul questions (`satisfies`, `contradiction`) gate every non-deterministic MET; fixed thresholds, fail-closed on errors/invalid output. [`server/src/services/jev.ts:20`](server/src/services/jev.ts#L20) · [`server/src/services/drills.ts:404`](server/src/services/drills.ts#L404) · [`shared/src/constants.ts:15`](shared/src/constants.ts#L15) | Threshold boundaries tested in `tests/verdicts.test.ts`; deciding test holds 0 false-ready; failures → UNKNOWN. | Model confidence blocks D4.2 and regressed D1.5 to UNKNOWN; thresholds fixed, no tuning on held-out. |
| **OpenRouter** | Structured document fact extraction with strict JSON schema, fallback models and quote-substring verification; extraction feeds the book, never free-form answers. [`server/src/services/openrouter.ts:44`](server/src/services/openrouter.ts#L44) · [`server/src/services/facts.ts:406`](server/src/services/facts.ts#L406) · [`server/src/services/facts.ts:437`](server/src/services/facts.ts#L437) | Quote-rejection and bad-JSON fallback tests (`tests/verdicts.test.ts`, `tests/failure.test.ts`); live extraction spike recorded in [`docs/SPIKES.md`](docs/SPIKES.md). | Free pinned model, slow first extraction (~24 s in spike); not used to write verdict prose or answers. |
| **AgentMail** (optional) | Optional owner-only watch digest; disabled by default (`WATCH_EMAIL=0`), never in demo, skipped on failure. [`server/src/services/agentmail.ts:9`](server/src/services/agentmail.ts#L9) · [`server/src/services/watch.ts:341`](server/src/services/watch.ts#L341) | Demo no-email test (`tests/failure.test.ts`), watch tests cover failure skipping. | No live email sent during build (avoids unsolicited mail); no inbound email capture. |

## Provenance

- **Built here, during the event:** all application code, tests, fixtures, evidence scripts and docs in this
  repository were written December 26–27, 2026 (the Hack-mas 2026 build window; final submission edits Jan 1)
  for this single entry. No pre-existing application code was imported. Fixture people/places/numbers are
  synthetic (`The Alvarez House`; 555 numbers; `example.com` emails; fictional clinics/insurers).
- **Libraries:** Node 24, Hono 5, `node:sqlite`, React 19, Vite 8, `react-router-dom` 7, zod 4, TypeScript 7,
  `@workos-inc/node`, `csrf-csrf`/`cookie-parser`, Fontsource Fraunces/Archivo/IBM Plex Mono; exact dependency
  versions are in [`package.json`](package.json) and [`pnpm-lock.yaml`](pnpm-lock.yaml). MIT license.
- **AI tools:** built with an AI coding agent (OpenCode; DeepSeek V4.1 Flash 1214) under the founder's staged
  product decisions and reviews. Provider models used at runtime are pinned in
  [`shared/src/constants.ts`](shared/src/constants.ts) and shown on `/proof` / [`docs/SPIKES.md`](docs/SPIKES.md).
- **Planning files:** founder discovery/product/decision notes live outside this public repo and are not
  required to run or evaluate the app; all evidence needed to verify claims is in [`evidence/`](evidence/) and
  [`docs/`](docs/).
- **Rules and rules refresh:** event rules/prizes were refreshed during Gate 3 preparation (see
  `submission/CHECKLIST.md` in the founder build package; not part of the app runtime).

## Architecture

Two designed diagrams (source HTML/SVG and PNG in [`docs/diagrams/`](docs/diagrams/)):

![Assembly Point architecture: browser SPA to Hono API/evidence engine/SQLite book on one Fly Sprite, with Box, WorkOS, Pinecone, TypeSafe Jev, Deepgram and OpenRouter through the connector gateway](docs/diagrams/architecture.png)

*Source: [`architecture.html`](docs/diagrams/architecture.html) · [`architecture.svg`](docs/diagrams/architecture.svg) · [`architecture.png`](docs/diagrams/architecture.png). AgentMail digest is optional and off by default.*

![Verdict pipeline: deterministic rules first, Jev gate second, Box-verified citations before MET; failures degrade to UNKNOWN](docs/diagrams/verdict-pipeline.png)

*Source: [`verdict-pipeline.html`](docs/diagrams/verdict-pipeline.html) · [`verdict-pipeline.svg`](docs/diagrams/verdict-pipeline.svg) · [`verdict-pipeline.png`](docs/diagrams/verdict-pipeline.png).*

Runtime shape:

- **Web:** React SPA served by Hono from `web/dist` (`web/src/App.tsx`), shared type contracts in
  `shared/src/`.
- **API:** Hono on port 8080 ([`server/src/app.ts:109`](server/src/app.ts#L109)) with security headers/body
  limits ([`server/src/middleware/security.ts:25`](server/src/middleware/security.ts#L25)), per-IP/global rate
  limits and daily LLM budget ([`server/src/middleware/ratelimit.ts:23`](server/src/middleware/ratelimit.ts#L23)),
  CSRF/Origin checks, and the config key guard ([`server/src/config.ts:52`](server/src/config.ts#L52)).
- **Data:** one SQLite database (`DATA_DIR`) holds households, people, documents metadata, facts, conflicts,
  drill runs/verdicts, fixes/questions, watch runs, artifacts and audit events; Box holds source files and
  evidence records; Pinecone holds searchable doc/fact chunks; Box is always the citation source of truth.
- **Drill engine:** deterministic checks → role-scoped retrieval → Jev gate → Box quote verification, with
  record-authoritative fixes, multi-source citations, role redaction and profile-resolved requirement wording
  ([`server/src/services/drills.ts:404`](server/src/services/drills.ts#L404),
  [`server/src/services/drills.ts:721`](server/src/services/drills.ts#L721)).
- **Auth and roles:** demo session (synthetic only) or WorkOS AuthKit (owner/family/sitter), isolation mode
  for real households, exact-org active membership per request ([`server/src/auth/service.ts:132`](server/src/auth/service.ts#L132)).
- **Watch:** scheduled automation or loopback script checks expiring docs, stale contacts, open conflicts and
  old open questions; optional owner digest only when explicitly enabled.

## Running it

Prerequisites: Node 24+, pnpm 11+, and (for live providers) a Sprite with connectors. **No provider API keys
are stored in the repo or Sprite.** Allowed local secrets on the Sprite are `SESSION_SECRET`,
`WORKOS_COOKIE_PASSWORD`, `WATCH_TOKEN`. All configuration names are documented in
[`.env.example`](.env.example); never commit `.env`.

```sh
pnpm install
cp .env.example .env    # fill names only; never commit real values
pnpm typecheck
pnpm test               # 196 tests, 19 files
pnpm build
pnpm dev                # http://localhost:8080 (set APP_URL accordingly)
```

On a Sprite:

```sh
# first time: docs/RUNBOOK.md §3 (installs runtime, service http on 8080, .env template)
./scripts/deploy.sh     # checkpoint -> fetch -> install -> build -> restart -> health
# under locked egress, temporarily allow github.com then restore final policy (docs/RUNBOOK.md §4)
node --env-file-if-exists=.env --import tsx scripts/reset-demo.ts
```

Verification and evidence scripts (run inside the Sprite when they need the gateway/Box):

```sh
pnpm tsx scripts/deciding-test.ts --api --split=tuning   --rerun-reason="..."
pnpm tsx scripts/deciding-test.ts --api --split=heldout  --rerun-reason="..."
pnpm tsx scripts/deciding-test.ts --api --fixflip         --rerun-reason="..."
pnpm tsx scripts/scope-test.ts --api --base-url=https://assembly-point-hl3m.sprites.app
pnpm tsx scripts/voice-roundtrip.ts --base-url=http://127.0.0.1:8080
pnpm tsx scripts/smoke.ts --url https://assembly-point-hl3m.sprites.app --logged-out
./scripts/zero-keys.sh
```

Deployment, egress policy (`api.workos.com` + `*.box.com`, deny `*`), checkpoints, resets, troubleshooting and
teardown are in [`docs/RUNBOOK.md`](docs/RUNBOOK.md). Security threat model and limits are in
[`docs/SECURITY.md`](docs/SECURITY.md).

## Demo

- **URL:** https://assembly-point-hl3m.sprites.app
- **Demo household:** synthetic **The Alvarez House** — Maya Alvarez (owner), Dev Alvarez (family), Jules
  (sitter, inactive in seeded state), child Sam, dog Milo, grandmother Rosa nearby; 12 text documents in Box,
  12 seeded facts, 1 open pediatrician-phone conflict, 6 initial drill runs.
- **Demo modes:** explicit owner (Maya) and sitter (Jules) sessions; built-in labels state it is synthetic;
  demo cannot invite/change roles/send email; reset restores the seeded state and never touches isolated real
  households.
- **Real accounts:** WorkOS AuthKit sign-in for a real household; isolated from the demo by default on the
  live Sprite (`ISOLATE_HOUSEHOLDS=1`). Invitations are owner-only; no unsolicited email is sent.
- **Operator:** `scripts/reset-demo.ts` resets the demo; `scripts/watch.sh` records a readiness watch run.

## Verification — what is live, synthetic, or not built

| Claim | How to verify | Kind | Limit / honesty |
|---|---|---|---|
| Deployed at public URL | `GET https://assembly-point-hl3m.sprites.app/api/health`; `evidence/ops.txt` | Live | Single Sprite, cold wake; SQLite file; spend limit $15. |
| Latest deciding test | [`docs/RECHECK.md`](docs/RECHECK.md), [`evidence/recheck-wave3.json`](evidence/recheck-wave3.json), runs under `evidence/runs/` | Live through deployed API + Box downloads | Tuning 13/14 (D1.5 MISS→UNKNOWN), held-out 14/15 (D4.2 MISS→UNKNOWN), 0 false-ready, fix-flip 3/3 exact; single held-out run per build, synthetic household. |
| Box citations verified | [`scripts/deciding-test.ts:485`](scripts/deciding-test.ts#L485) downloads each cited Box file, checks SHA-256 + normalized quote substring | Live | MET citations 4/4 tuning, 3/3 held-out; D4.2's two citations are attached to an UNKNOWN verdict and not counted in the MET citation metric. |
| Role scope | [`evidence/scope-test.txt`](evidence/scope-test.txt) | Live + isolated Hono test | 117 probes, 0 leaks, 0 failures; probes are scripted, not a penetration test. |
| Voice round-trip | [`evidence/voice-roundtrip.json`](evidence/voice-roundtrip.json) | Live synthetic TTS audio through Deepgram | 5/5 transcripts, 4/4 grounded, unknown→answer→re-ask cited, median 129 ms; no human voices. |
| Isolation | [`evidence/isolation-live.json`](evidence/isolation-live.json), `tests/authz.test.ts` | Live WorkOS sign-in + tests | One test organization/user, not a fleet of tenants; membership recheck per request. |
| Helper preview & journeys | [`evidence/helper-preview-live.json`](evidence/helper-preview-live.json), [`evidence/recheck-journeys.json`](evidence/recheck-journeys.json) | Live API/browser | Automated checks, not human usability trials. |
| UI/accessibility | [`evidence/conflict-ui.json`](evidence/conflict-ui.json), [`docs/FRONTEND_REVIEW.md`](docs/FRONTEND_REVIEW.md) | Browser audit | 360px conflict audit + earlier 320–1440 sweeps; no screen-reader lab test. |
| Automated tests | `pnpm test` | Unit/integration with fakes | 196 tests / 19 files; provider failures simulated locally, not live outages. |
| Zero provider keys | `./scripts/zero-keys.sh` | Repo + env scan | 0 forbidden names/values in tracked files, local env names, Sprite env; excludes git history scan (run at T30). |
| Deciding/scope/voice evidence history | `evidence/runs/`, `docs/DECIDING_TEST.md` (Wave 2 history), [`docs/RECHECK.md`](docs/RECHECK.md) (Wave 3) | Mixed | History is append-only; thresholds never changed (`shared/src/constants.ts`). |
| **Not built** | — | — | OCR/PDF extraction, mobile app, payments, multi-household self-serve onboarding, streaming STT, hold-out fixture expansion, human trials, formal rules-only ablation. |

## Security and reliability

- **Zero provider keys in the repo/Sprite:** all providers are called through the internal Sprites connector
  gateway; `assertNoProviderKeys` rejects forbidden env names at startup
  ([`server/src/config.ts:52`](server/src/config.ts#L52)); Box/Pinecone/Deepgram/Jev/WorkOS/OpenRouter
  credentials stay in connectors. `./scripts/zero-keys.sh` scans tracked files, local env names and Sprite env.
- **Egress locked:** Sprite policy allows only `api.workos.com` (public JWKS) and `*.box.com` (Box OAuth/API
  through the gateway), denies `*`. Direct external fetches fail (`evidence/egress.txt`). The `*.box.com`
  widening was forced by Box OAuth refresh `oauth_unreachable` under `api.box.com`-only and is documented.
- **Request hardening:** strict CSP/security headers, JSON 256 KB / multipart 2.5 MB body limits, per-IP and
  global rate limits, daily LLM/Jev budget, Origin + CSRF checks on state changes, no-store API responses
  ([`server/src/middleware/security.ts:25`](server/src/middleware/security.ts#L25),
  [`server/src/middleware/ratelimit.ts:23`](server/src/middleware/ratelimit.ts#L23)).
- **Prompt-injection defense:** untrusted document/question text is boundary-neutralized and framed as data;
  extraction quotes must be exact substrings; answers are extractive with verified quotes; model outputs
  cannot directly write verdicts or skip deterministic checks.
- **Role scoping and redaction:** every read filters by household and sensitivity; owner-only citations are
  redacted for non-owner roles including POST run responses and reports
  ([`server/src/services/drills.ts:721`](server/src/services/drills.ts#L721)); real households isolated from
  demo; demo is synthetic-only and cannot invite/email.
- **Fail-closed reliability:** connector failure on retrieval/Jev produces UNKNOWN, never MET; Box upload
  failure returns 502 and leaves state unchanged; fixes file records before mutating; retries reuse identical
  records; search index status is surfaced; watch failures keep last successful summary and show a warning
  ([`tests/failure.test.ts`](tests/failure.test.ts), [`tests/verdicts.test.ts`](tests/verdicts.test.ts),
  [`tests/records.test.ts`](tests/records.test.ts)).
- **Audit/log hygiene:** structured audit events for auth, runs, fixes, uploads, questions, watch; logs never
  include document text, transcripts, raw audio, secrets or emails; demo data is fictional.

## Limitations and roadmap

- **D4.2 confidence gap:** multi-source evidence now includes both required chunks and verified citations, but
  live Jev still scores 0.46 (< 0.85), so D4.2 remains UNKNOWN. The engine path is proven with tests; a better
  model/calibration would be a future, threshold-changing decision.
- **D1.5 regression:** live tuning run returned UNKNOWN (contradiction 0.19 > 0.10) after profile-resolved
  wording/query changes; deterministic reachability and helper preview are correct. Founder review needed
  before any fix; no unapproved tuning in T28.
- **Fixture-shaped drills:** only D1 is portable to new households; D2–D6 are marked “Sample drill” in UI and
  API (`portable:false`). Generalizing them is the next product step, not done here.
- **No OCR/PDF parsing:** PDFs/images are stored in Box for safekeeping as `needs_facts`; text-like files only
  are extracted.
- **No human usability trials / external feedback:** no external user feedback has been collected. The
  builder did not contact anyone. If the founder collects validation quotes with permission, they belong in
  `docs/VALIDATION.md`; none exists today. Automated checks are not a substitute for human testing.
- **No formal rules-only ablation:** the deciding test includes a generic-LLM baseline and deterministic unit
  tests, but not a full human-factors or equal-metadata ablation study; claims are limited to measured results
  ([`docs/EVALUATION.md`](docs/EVALUATION.md)).
- **Operational limits:** single Sprite/SQLite (no HA), Box connector cannot delete (reset leaves synthetic
  orphan files), workOS test org used for live checks, AgentMail digest off by default, cold start ~3.5 s,
  and watch automation verified by loopback/browser evidence rather than independent scheduler observation.
- **Roadmap:** generalize D2–D6 profile fields, add opt-in PDF text extraction with page citations, run a
  blind human usability study and rules-only ablation, add per-household retention/export controls, and
  decide whether to lower/retune the Jev gate using fresh held-out data.

## Why us

- **Working end to end, not a mock:** live deployed Fly Sprite, real Box/Pinecone/Jev/Deepgram/WorkOS/OpenRouter
  connectors, real Box-download citation verification, real WorkOS hosted sign-in and tenant isolation.
- **Honest verdicts:** 0 false-ready across every run; conflicts refused for all roles; unknown questions
  become owner answers; failures degrade to UNKNOWN; two real misses are disclosed instead of hidden.
- **Evidence a judge can rerun:** every number points to a script and a file in `evidence/`, with append-only
  run history, threshold pins, scope probes, voice round-trip and a full recheck report.
- **Designed for a household, not a dashboard:** the Cabinet, emergency card, helper preview and voice loop are
  built around the moment a sitter asks “where is the epinephrine?” — not around a model leaderboard.
- **Built within one entry, with clear provenance and limits:** no invented traction, no uncollected user
  quotes, no hidden provider keys, and no claim that the synthetic household is proof of family safety.

### Validation

**No external user feedback has been collected.** No interviews, waitlist, user test sessions or external
quotes exist at the time of writing; the builder did not contact anyone. If the founder collects validation
later, record only real, permitted counts and quotes in `docs/VALIDATION.md` and update this section — do not
cite that file until it exists. Our evaluation to date is automated and documented in
[`docs/RECHECK.md`](docs/RECHECK.md) and [`docs/EVALUATION.md`](docs/EVALUATION.md).

## License

MIT — see [`LICENSE`](LICENSE).
