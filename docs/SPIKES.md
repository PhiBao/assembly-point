# Spikes & environment record — Assembly Point

Rules for this file: record PASS/FAIL, exact gateway paths, response shapes, model/index pins, latencies, and policy names. **Never record secrets, API keys, tokens, or connection IDs.** Connection IDs live only in the Sprite/local `.env`.

- Build window: 2026-12-26 (after Gate 2) → 2027-01-01.
- Repo: public `PhiBao/assembly-point` (local `/home/kiter/hackmas`).
- Fly org: `kiter` (personal). Sprite: `assembly-point`.
- Live URL: `https://assembly-point-hl3m.sprites.app`

## T02 — Sprite, deploy pipeline, spend limit, checkpoint — PASS

- **Sprite:** `assembly-point` in org `kiter`; created 2026-12-26 21:51 UTC (`flyctl v0.5.42`; upgraded from v0.5.32 with official installer).
- **Sprites version:** Sprites 2 (guest `sprite-env` exposes automations/checkpoints; per-service URL `https://http--assembly-point--default--kiter.sprites.app`; public Sprite URL `https://assembly-point-hl3m.sprites.app`). Not Sprites 1.
- **Runtime on Sprite:** Node `v24.24.0` (mise `node@24`, base image default was Node 26.10.0), pnpm `11.29.1`.
- **Service:** `http`, endpoint 8080/http, command `/bin/sh /home/sprite/assembly-point/scripts/serve.sh`, restart `always`, exposure public (`--url-auth public`); env from `/home/sprite/assembly-point/.env` (gitignored, mode 600; local secrets only).
- **Spend limit:** `$15.00` (`fly sprites spend-limit`), estimated usage `$0.00` at setup.
- **Checkpoints:** v1 `setup baseline`; v2–v7 pre-deploy checkpoints (first deploy `020338d`, T02 final `9e49b3d`).
- **Deploy pipeline:** `./scripts/deploy.sh` → checkpoint (`-s assembly-point`) → inside Sprite `git fetch/reset origin/main`, write `.commit`, `pnpm install --frozen-lockfile`, `pnpm build`, restart `http` → logged-out `GET /api/health` 200.
- **Health:** `GET https://assembly-point-hl3m.sprites.app/api/health` → `{"ok":true,"name":"Assembly Point","version":"0.1.0","commit":"<sha>","time":"..."}`.
- **Cold-ish wake latency:** 2.79 s for first `/api/health` after 35 s idle (200 OK).
- **Static serving fix:** SPA catch-all was shadowing `/favicon.svg`; replaced with explicit static file handler + SPA fallback. Verified `content-type: image/svg+xml`, 200.
- **pnpm 11 note:** `pnpm install --silent` exited 1; ignored `esbuild` build script made install exit 1 until `pnpm approve-builds --all` wrote `allowBuilds: { esbuild: true }` into `pnpm-workspace.yaml` (committed). Deploy uses non-silent install redirected to a log.
- **Environment quirk:** local workstation port 8080 is occupied by an unrelated service; local checks use `PORT=8099`. The Sprite uses 8080.

## T03 — Storage & retrieval spike: Box + Pinecone — PASS

- **Access policies:** native connectors `box`, `pinecone`, `ollama`, `typesafe`, `agentmail` updated from `name_prefix: mailkeep` to `name_prefix: assembly-point` via `PATCH /v1/oauth/connections/{id}` (`{"access_policy":{"name_prefix":"assembly-point"}}`). `fly sprites info` reports all five `allowed: true`. Custom API connectors (`mailkeep`, `mailkeep-pinecone`) left unchanged.
- **Box — PASS:**
  - `GET /2.0/folders/0/items?fields=id,name,type&limit=100` → 200 (~600 ms first, ~217 ms warm). Existing root folders included prior-project folders; untouched.
  - `POST /2.0/folders` `{name:"Assembly Point", parent:{id:"0"}}` → 201; `POST /2.0/folders` `{name:"Vault", parent:{id:"<root>"}}` → 201. Root folder id written to Sprite `.env` (`BOX_ROOT_FOLDER_ID`, not committed).
  - Upload: `POST /upload/files/content` multipart with `attributes` JSON (`name`, `parent.id`) + `file` blob → **201** (~740 ms). (The `/upload/files/content` gateway path is the working upload route; `/2.0/files/content` fallback not needed.)
  - List Vault: `GET /2.0/folders/{vaultId}/items?fields=id,name,type,size&limit=100` → 200 (165 ms) shows the uploaded 92-byte file.
  - Download: `GET /2.0/files/{id}/content` → 200, 92 bytes, **SHA-256 matches** the uploaded content (`sha256Match: true`).
  - OAuth access token refreshed on use (expired token from Dec 1 did not block); no founder re-auth needed.
- **Pinecone — PASS:**
  - `GET /indexes` (header `X-Pinecone-Api-Version: 2026-10`) → 200 (97–111 ms). Existing index `mailkeep-letters` untouched.
  - Created **document index** `assembly-point`: `POST /indexes` body `{"name":"assembly-point","schema":{"fields":{"chunk_text":{"type":"string","embed":{"model":"multilingual-e5-large"}}}}}` → 201. `GET /indexes/assembly-point` ready (`state: Ready`) in a few seconds.
  - **Gotcha:** the first upsert immediately after creation returned `502 {"error":"could not resolve the upstream target"}` after 15 s; retried ~30 s later → **202** `{"upserted_count":3,"usage":{"embed_total_tokens":86}}` (707 ms). Implement a retry/backoff for 502 after index creation.
  - Upsert: `POST /indexes/assembly-point/namespaces/docs/documents/upsert` body `{"documents":[{"_id":"...","chunk_text":"..."}]}` → 202 (~707 ms).
  - Search: `POST /indexes/assembly-point/namespaces/docs/documents/search` body `{"top_k":2,"score_by":[{"type":"embed","fields":["chunk_text"],"query":"who has the spare key and where"}],"include_fields":["chunk_text"]}` → 200 (~806 ms); matches: `spike-spare-key` `_score 0.8805`, `spike-dog-diet` `_score 0.7261`. Response shape: `{matches:[{_id,_score,chunk_text}]}`.
  - **Pins:** index `assembly-point`, embedded field `chunk_text`, model `multilingual-e5-large`, namespace `docs` (facts/answers/drills namespaces defined in `.env`), API version header `2026-10`.
- **Spike script:** `scripts/spikes/box-pinecone.ts` (reads gateway env; loads `.env` via `process.loadEnvFile`; never prints connection IDs).

## T04 — Reasoning & mail spike: Ollama + TypeSafe Jev + AgentMail + OpenRouter fallback — PASS (fallback)

- **Ollama — FAIL (existing key):** `GET /api/tags` → 200, lists ~30 models including `deepseek-v4.1-flash`, `gpt-oss:120b`, `gemma4:31b`, etc. `POST /api/chat` with `gpt-oss:120b` and `deepseek-v4.1-flash:1214` → **HTTP 401 Unauthorized** `{"error":"Unauthorized"}` (both native and OpenAI-compatible `/v1/chat/completions`). Key is list-scoped/unauthorized for inference; connector left in place, unused.
- **OpenRouter managed connector — PASS (activated fallback from ARCHITECTURE §5):**
  - Provisioned via `POST /v1/oauth/connections/provision {"provider":"openrouter"}` → connection type `provisioned`, balance `limit_usd: 0, usage_usd: 0, remaining_usd: 0` (no purchase made). Access policy set to `name_prefix: assembly-point`.
  - `GET /v1/models` through gateway → 200, 473 models, 14 `:free` models.
  - `POST /v1/chat/completions` through gateway (no key on Sprite): `nvidia/nemotron-3.5-super-vl:free` → 200 (simple hi 0.84 s; structured extraction 11.3–12.5 s, JSON valid, 7 facts, all quotes exact substrings). `nvidia/nemotron-3.5-lightning:free` → 200 but 36.8 s (slow fallback). `google/gemma-4-31b-it:free`, `google/gemma-4-26b-a4b-it:free`, `z-ai/glm-5.3:free`, `~z-ai/glm-latest:free` → 429 upstream rate-limited at test time; `nvidia/nemotron-3-ultra-550b-a55b:free` → 404.
  - **Pins:** `OPENROUTER_MODEL=nvidia/nemotron-3.5-super-vl:free`; `OPENROUTER_FALLBACK_MODELS=nvidia/nemotron-3.5-lightning:free`. Free models only at $0 balance; no paid model without founder approval. Env names added to `.env.example`.
- **TypeSafe Jev — PASS:** `POST /v1/systemone` body `{model:"jev-latest", state:"...", questions:{satisfies:{type:"noul",instructions:"..."}, contradiction:{type:"noul",instructions:"..."}}}` → 200 in ~80 ms. Response: `{"model":"jev-1.14.0","answers":{"satisfies":{"type":"noul","noul":0.07},"contradiction":{"type":"noul","noul":0.34}},"usage":{"input_tokens":354,"output_tokens":40}}`. Probability at `answers.<question>.noul` (0..1; higher = yes). Pin `model:"jev-latest"` (server reports `jev-1.14.0`).
- **AgentMail — PASS (auth only; send skipped):** `GET /v0/auth/me` → 200 (~47 ms), shape `{scope_type, scope_id, organization_id, api_key_id, permissions[]}`; `GET /v0/inboxes` → 200, `inboxCount: 1`. **No email sent**: `OWNER_EMAIL` is unset and no founder-approved recipient exists; demo never sends. Digest wiring in T20; test only with founder approval.

## T05 — WorkOS AuthKit via Custom API connector — PASS (API/authorize URL); hosted code exchange to verify in T12

- **Environment:** unclaimed WorkOS environment provisioned with `WORKOS_MODE=agent npx workos@latest install --no-branch --no-commit` in a temp dir (outside repo). Wrote `WORKOS_API_KEY`, `WORKOS_CLIENT_ID`, `WORKOS_CLAIM_TOKEN` to temp `.env` (never committed). **Claim URL saved outside the repo at `/home/kiter/.config/assembly-point/workos-claim.json` (mode 600) — founder action F3: open it to claim the environment before submission** (temp env works meanwhile). `WORKOS_CLAIM_TOKEN` is NOT on the Sprite or in the repo.
- **Connector:** Sprites **Custom API connector** named `workos` → `https://api.workos.com`, auth header `Authorization: Bearer <WorkOS API key>`, policy `name_prefix: assembly-point`; allowed for the Sprite. Key exists only in the connector.
- **Sprite env (names only):** `WORKOS_CONNECTION_ID`, `WORKOS_CLIENT_ID`, `WORKOS_COOKIE_PASSWORD` (random local secret), `WORKOS_REDIRECT_URI=https://assembly-point-hl3m.sprites.app/auth/callback`, `WORKOS_ORGANIZATION_ID` (Alvarez House, written by the spike).
- **SDK routing:** `@workos-inc/node` 12.6.0 with `new WorkOS({ apiKey: "gateway-placeholder", clientId, fetchFn, maxRetries: 0 })`; custom `fetchFn` rewrites `https://api.workos.com/<path>` → `http://sprite.internal/v1/gateway/custom_api/<WORKOS_CONNECTION_ID>/<path>` and deletes the SDK `authorization` header (gateway attaches the real key). Verified gateway call paths: `GET /organizations`, `POST /organizations`, `GET/POST /authorization/roles`, `GET/POST /user_management/users`, `GET/POST /user_management/organization_memberships`.
- **Verified data (created in WorkOS):** Organization `Alvarez House`; environment roles `owner`, `family`, `sitter` (created alongside default `member`); test user `kiter0211+assembly-owner@gmail.com` (password set, `emailVerified: true`); organization membership with `roleSlug: "owner"` (role read back `owner`).
- **Redirect URI registration:** `POST /user_management/redirect_uris` `{ "uri": "https://assembly-point-hl3m.sprites.app/auth/callback" }` → **201**, `default: true`; list shows it. Without registration the authorize URL redirected to `…authkit.app/redirect-uri-invalid`; after registration it 302s to `nurturing-planet-46-sandbox.authkit.app/bootstrap` (valid hosted AuthKit).
- **Authorization URL:** public client `getAuthorizationUrlWithPKCE({ provider: "authkit", clientId, redirectUri, organizationId })` → host `api.workos.com`, path `/user_management/authorize`, query keys `client_id, code_challenge, code_challenge_method, organization_id, provider, redirect_uri, response_type, state`; returns `{url, state, codeVerifier}`.
- **Password grant test (not the chosen flow):** confidential client with placeholder secret → `400 invalid_client` (placeholder `client_secret` in body); public client → SDK throws `403 API key required` before network. Hosted AuthKit + PKCE code exchange is the planned flow and will be exercised end-to-end in T12 (callback route + headless browser). Session sealing/load, role/org claims and logout URL are **pending T12** with a real code exchange.
- **Spike script:** `scripts/spikes/workos.ts` (never prints keys/tokens/full URLs with state).

## T06 — Deepgram connector: STT + TTS — PASS

- **Connector:** Sprites **API-key connector** `deepgram` (provider `deepgram`), access policy `name_prefix: assembly-point`, allowed for the Sprite. The founder placed a Deepgram API key in the local gitignored `.env`; the agent read it once to create the connector, wrote only `DEEPGRAM_CONNECTION_ID` to the Sprite/local env, and removed `DEEPGRAM_API_KEY` from local `.env`. **No Deepgram key on the Sprite or in the repo.**
- **TTS (WAV for round-trip):** `POST /v1/speak?model=aura-2-thalia-en&encoding=linear16&container=wav` (via `…/gateway/deepgram/<connection>/v1/speak…`) JSON `{ "text": "…" }` → **200**, `audio/wav`, 430,124 bytes, **4.68 s**.
- **STT:** `POST /v1/listen?model=nova-3&smart_format=true` with `Content-Type: audio/wav` and the exact synthesized bytes as body → **200** in **0.36 s**; transcript: "Employee point is checking the house. If Sam is in the hospital, call Rosa at (555) 010-5501." (`Assembly Point` was misheard as "Employee point" — proper noun homophone; names/numbers came through, smart_format normalized the phone). Response keys `metadata, results`; `metadata.duration` 8.96 s.
- **TTS (MP3 for browser playback):** `POST /v1/speak?model=aura-2-thalia-en` → **200**, `audio/mpeg`, 16,416 bytes for a short sentence, **1.46 s**.
- **Pins:** STT `nova-3` (smart_format), TTS `aura-2-thalia-en`; browser audio round-trip uses WAV/linear16 for STT and MP3 for playback. No audio persisted by app code (spike wrote only a temp file on the Sprite).
- **Spike script:** `scripts/spikes/deepgram.ts`.


## T10 — First end-to-end flow on the Sprite — PASS

- **Seed/reset:** `scripts/seed-demo.ts --force` on the Sprite creates household `The Alvarez House` (is_demo), generation `947c32ec` at latest run, 12 Box fixture docs (uploaded on first seed, reused by name on re-seeds — no duplicates), 12 doc-backed facts, 1 open conflict, 12 Pinecone doc chunks + 12 fact chunks, and initial runs for all 6 drills.
- **Golden seed uses curated manifest facts** (quote-verified against the uploaded docs) for deterministic fixture data; live OpenRouter extraction runs on new uploads (T13) and is unit-tested. The seed does not call the LLM for the 12 fixtures.
- **Live app (logged out):** `https://assembly-point-hl3m.sprites.app/` (Landing), `/house` (Cabinet), `/drills/:key` (Drill run). API: `GET /api/health`, `GET /api/household`, `GET /api/drills`, `POST /api/drills/:key/run`, `GET /api/drills/:key/latest`, plus demo-only fix routes (`POST /api/facts/:id/resolve-conflict`, `POST /api/demo/people/activate-sitter`, `POST /api/facts/:id/verify`).
- **Jev tuning (tuning split D1–D3 only):** first real run had true METs landing below gates (0.65–0.78 satisfies). Fixes: (1) Jev `criteria` true/false descriptions per Noul; (2) state context ("documents in the household's searchable Box vault; household-visible information is available to a carer; ignore storage/findability") + concrete evidence questions; (3) relevance floor in the Jev evidence state (top match + matches ≥ 95% of top score, max 3) so unrelated nearest neighbours no longer dilute; (4) when the top match is a generated fix record, records are authoritative. Thresholds unchanged (0.85 / 0.10). After tuning, tuning drills match ground truth: D1 2 MET / 2 UNMET / 1 UNKNOWN, D2 2/2/1, D3 1/2/1.
- **Screenshots:** `docs/screenshots/wave1-drill.png`, `docs/screenshots/wave1-cabinet-390.png`.
- **Known pre-T11 note:** seed also ran held-out drills (D4–D6) as demo data; formal held-out deciding-test run happens once in T11 without tuning on it.

## T11 — Deciding test (first pass) — tuning/held-out PASS, fix-flip FAIL → STOPPED for founder decision

- Commit `15d940c` (engine unchanged since T10 tuning; thresholds fixed). Tuning split 14/14 exact; held-out 14/15 (D4.2 expected MET → UNKNOWN, not false-ready); all 8 held-out UNMET caught, UNKNOWN 3/3, MET citations 3/3 verified by Box download SHA-256 + quote; generic LLM baseline held-out UNMET recall 6/8, tuning 5/6. Details: `docs/DECIDING_TEST.md`, `evidence/deciding-test.json/.md`, `evidence/runs/`.
- Fix-flip failed all 3 steps (fresh Pinecone record lag, stale source docs competing with new records in Jev state, Jev contradiction 0.12–0.14 on D1.4, Jev reversed 0.11/0.82 on D6.5, plus a harness citation-snapshot bug). Stopped per TESTPLAN §7 / BUILD.md §6; no engine changes or re-runs since held-out run.
- **T11 final (resolution of the stop above):** Founder chose option (a) — fix clear rule bugs, new build, one held-out re-run per build, no threshold changes. Rule fixes: citation verifier reloads rows; generated records authoritative near the top for record-based fix kinds only (document-upload requirements filter records before the relative floor); `createEvidenceRecord` polls Pinecone until the new record chunk is searchable; current-state record wording (conflict/verify/access) and Jev question wording clarified (D1.3, D1.4, D1.2/D3.2, D3.1/D5.3, D6.5 title/question per founder approval of held-out wording); aggregate rebuilt from append-only `evidence/runs/*.json`. Final build `c431676`: tuning 14/14, held-out 14/15 (only D4.2 expected MET → UNKNOWN, s 0.51/c 0.04), **fix-flip exact 3/3 steps** (all expected flips, no regressions, all MET citations Box-verified), 0 false-ready, held-out UNMET 8/8 vs baseline 6/8, UNKNOWN 3/3, drill median 203 ms/max 356 ms. Demo reset afterward; live house at seeded state. Full history (13 run files) in `evidence/runs/`, summary in `docs/DECIDING_TEST.md` + `evidence/deciding-test.{json,md}`.
