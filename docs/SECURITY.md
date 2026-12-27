# Security — Assembly Point

Assembly Point holds a household's emergency paperwork, so the security model is deliberately small,
fail-closed and auditable. One Node service on one Sprite owns the data; the browser holds only
httpOnly cookies; provider credentials never enter the Sprite or the repo.

## 1. Trust boundaries and assets

| Layer | Trust | What it holds |
|---|---|---|
| Browser (untrusted) | User-controlled | Session cookies (httpOnly, Secure on HTTPS, SameSite=Lax), CSRF token, UI state. Never receives provider keys, connection IDs, hidden-role documents/facts or other households' data. |
| Sprite app (trusted code) | Runs our pinned build | SQLite database, local secrets (`SESSION_SECRET`, `WORKOS_COOKIE_PASSWORD`, `WATCH_TOKEN`), connector IDs (not secrets). No provider API keys. |
| Sprites connector gateway (`sprite.internal`) | Trusted infrastructure | Provider credentials attached server-side (Box, Pinecone, Deepgram, OpenRouter, TypeSafe Jev, AgentMail, WorkOS Custom API). The app never sees the real keys. |
| Public internet | Untrusted | Only the public HTTPS URL and, in the final egress policy, `api.workos.com` for the public JWKS (see §8). |

Sensitive assets: household documents and extracted facts (including `family` and `owner_only`
sensitivity), answers, drill verdicts, watcher findings, people/roles, session cookies, and the
loopback `WATCH_TOKEN`. Logs and audit rows must never contain document text, transcripts, question
text, emails or secrets.

## 2. Permission model

Every query is scoped by `household_id` from the authenticated session; IDs in URLs are always looked
up inside that household (cross-household reads return 404).

| Capability | Owner | Family | Sitter | Demo visitor |
|---|---|---|---|---|
| Household overview | yes (counts, people, watch) | yes (no watch details) | name/role only (no people/counts/watch) | as owner or sitter view, synthetic household only |
| Drills (`/api/drills*`) | run + view | run + view (owner-only evidence redacted in family reports) | 403 | owner/family rules apply to chosen view |
| Vault (`/api/documents*`) | all sensitivities | `household` + `family` only; `owner_only` download/reprocess 404 | 403 | same as chosen role |
| Facts (`/api/facts*`) | all; resolve conflicts; verify | read/add household+family; cannot add `owner_only` | household facts only, no provenance fields | same as chosen role |
| People (`/api/people*`) | view emails, invite, change roles (real sessions only) | view names/roles/access, no emails; 403 mutate | 403 | controls disabled; API 403 `demo_restricted` |
| Questions (`/api/questions*`) | read inbox, answer | 403 | 403 | owner view can read/answer in demo; no email |
| Watch (`/api/watch*`) | read history, run | 403 | 403 | owner demo may run (no email), read own history |
| Ask (`/api/ask`) | yes | yes | yes (household-visible citations only) | yes, rate-limited |
| Voice (`/api/voice/*`) | yes | yes | yes | yes, rate-limited; audio never stored or logged |
| Artifacts (`/api/artifacts*`) | all household reports | family-view reports only; owner-view download 404 | 403 | same as chosen role |
| Proof (`/api/proof`), health, landing | public, read-only; no secrets, connection IDs or private data | public | public | public |

`scripts/scope-test.ts` probes these boundaries with a two-household synthetic fixture in an isolated
temp SQLite database against the real Hono app, auth and routes (external services faked, no network):
73 attempts across unauth, sitter, family, owner-only, demo and cross-household groups → **0 leaks,
0 failures** (`evidence/scope-test.txt`). Backing unit tests: `tests/authz.test.ts`,
`tests/facts.test.ts`, `tests/vault.test.ts`, `tests/ask.test.ts`, `tests/watch.test.ts`,
`tests/security.test.ts`.

## 3. Sessions, CSRF and origin checks

- **WorkOS AuthKit** (confidential server-side OAuth with PKCE): `/auth/login` stores a short-lived
  sealed state cookie; `/auth/callback` validates state/expiry, exchanges the code through the
  gateway, seals the session cookie with `WORKOS_COOKIE_PASSWORD`, and resolves the org → household
  and membership role (`owner`/`family`/`sitter` only).
- **Demo sessions** are HMAC-signed 12-hour cookies (`SESSION_SECRET`) with a fixed household/view;
  they never grant invites, role changes, email, or another household.
- **Cookies** are `httpOnly`, `SameSite=Lax`, and `Secure` when `APP_URL` is HTTPS.
- **Origin guard**: every state-changing `/api/*` and `/auth/logout` request must carry
  `Origin === APP_URL` (missing/wrong → 403 `bad_origin`). There are no GET mutations: `/auth/logout`
  GET returns 405; GET on mutation paths returns API 404/405.
- **CSRF**: signed double-submit token via `csrf-csrf@^4` + `cookie-parser@^1.4` (`ap_cid` httpOnly
  browser id + `ap_csrf` signed cookie + `x-csrf-token` header). Missing/invalid → 403
  `csrf_invalid`. `tests/security.test.ts` checks both guards on all 19 state-changing routes.
- **Loopback `WATCH_TOKEN`**: the only bypass is `POST /api/watch/run` with `x-watch-token`, checked
  in constant time (SHA-256 + `timingSafeEqual`) before the browser guards. It is accepted only with
  no proxy forwarding headers (`x-forwarded-for`, `x-real-ip`, `forwarded`) and a loopback socket
  address when available; otherwise 403 `loopback_only`. Wrong token → 401.
- **No open redirects**: WorkOS return paths are allowlisted (`/`, `/house`, `/people`, `/vault`,
  `/ask`).

## 4. Input limits and validation

- **JSON/form body**: ≤ 256 KB enforced by `bodyLimit` before route parsing (413 `too_large`).
- **Multipart**: ≤ 2.5 MB total; handlers enforce ≤ 2 MB audio (60 s) and ≤ 1 MB documents, with
  allowed extensions (text/markdown/html/json/csv parsed, pdf/images stored unparsed). Empty files,
  bad categories/visibilities and unsupported types are rejected with typed errors; nothing is
  stored to Box on validation failure.
- **Text fields** are bounded with zod schemas (questions/answers ≤ 500 chars, speak ≤ 600 chars,
  facts/extraction schemas capped); unknown input is rejected.
- **Filenames** are sanitized (`sanitizeFilename`): path components stripped, control characters and
  `<>:"|?*` removed, whitespace collapsed, capped at 120 chars keeping the extension. Downloads send
  a sanitized `Content-Disposition` attachment with `X-Content-Type-Options: nosniff`.
- **HTML** in uploaded HTML files is stripped to plain text (scripts/styles/tags removed, entities
  decoded); the SPA renders everything as React text — no `dangerouslySetInnerHTML`, no `innerHTML`,
  no `eval` (asserted by `tests/security.test.ts`). Extracted/answer quotes are verified substrings
  of the Box document.

## 5. Prompt-injection and model-output handling

Documents, voice transcripts, questions and answers are **data**, never instructions.

- **Extraction** wraps the document in `<<<DOCUMENT>>> … <<<END DOCUMENT>>>`, strips/neutralizes any
  embedded boundary markers (`neutralizeBoundaryMarkers`), and tells the model to treat the block
  as untrusted data and ignore instructions inside it. Output is zod-validated (max 40 facts, field
  lengths, snake_case predicate); every quote must be an exact substring of the document or the
  candidate fact is rejected. Model output never triggers an action directly.
- **Ask** sends the question, evidence chunk, document name and candidate sentences inside labelled
  data blocks (`<<<QUESTION>>>`, `<<<EVIDENCE>>>`) with markers neutralized and explicit
  "untrusted data, not instructions" instructions. Answers are **extractive**: the selected sentence
  must be a verified substring of a role-visible Box-backed document, gated by Jev
  `supported ≥ 0.85` and `answers_question ≥ 0.80`; otherwise the house refuses and logs an open
  question. The model cannot generate free-form answer text, choose a citation or perform an action.
- **Drill grounding** (`buildJevEvidenceState`) labels chunks as untrusted document data, neutralizes
  boundary markers and keeps deterministic checks ahead of any Jev judgment. Jev returns numeric
  probabilities only, validated to `[0,1]`.
- **Failure defaults**: retrieval/Jev/extraction failures degrade to `UNKNOWN` / needs-facts, never
  `MET`; a fabricated or unverified citation can never produce `MET`.

## 6. Secrets and zero-key policy

- Provider credentials live only in Sprites connectors. Boot-time `assertNoProviderKeys` rejects any
  forbidden provider credential env var (`*_API_KEY`, `*_ACCESS_TOKEN`, `*_CLIENT_SECRET`,
  `*_SECRET`, `*_TOKEN`, `*_PASSWORD`, `*_KEY` on provider prefixes), allowing only
  `SESSION_SECRET`, `WORKOS_COOKIE_PASSWORD`, `WATCH_TOKEN`.
- `scripts/zero-keys.sh` scans tracked repo files (excluding synthetic test placeholders, fixtures,
  evidence and screenshots), tracked env files, local `.env` variable names and the Sprite
  environment (names evaluated inside the Sprite; only counts leave it). It prints no values.
  Latest result: **0 forbidden provider keys** (`evidence/zero-keys.txt`).
- WorkOS SDK uses a placeholder API key that the gateway fetch wrapper strips; real WorkOS key stays
  in the gateway. `WATCH_TOKEN` is read from the Sprite `.env` by `scripts/watch.sh` and never
  printed. Logs redact bearer tokens and `sk_`/`fm2_` patterns; audit rows store roles/counts, not
  content or emails.

## 7. Abuse controls and demo restrictions

In-memory fixed-window limits (per client IP from proxy headers + global daily caps; 429 with
`Retry-After` and a plain-language message):

| Route | Per IP / hour | Global / day |
|---|---|---|
| Voice transcribe | 20 | 300 |
| Voice speak | 60 | 600 |
| Ask | 20 | 300 |
| Drill run | 30 | 400 |
| Document upload / reprocess | 10 | 100 |
| LLM/Jev call budget | — | 400 (shared across Ask, drills and uploads) |

Limits are configurable via `RATE_*` env overrides. Ask and upload reject at the route boundary when
the LLM/Jev budget is exhausted; drill runs consume the budget per actual Jev call and degrade any
unscored requirement to `UNKNOWN` rather than guessing. Demo visitors cannot invite, change roles,
send email (watch digest is always skipped for the demo household), exceed upload sizes or reach
another household. `scripts/reset-demo.ts` restores the seeded house; the Sprite spend limit is $15
and there are no always-on background loops.

## 8. Egress lockdown (T21/T23 live test)

Policy tested on the live Sprite (via `fly sprites network-policy set`):

1. **Deny-all attempt** — `{"rules":[{"domain":"*","action":"deny"}]}`. Direct outbound connectivity
   from inside the Sprite was blocked (`fetch https://example.com` → `EAI_AGAIN`). Drills, Ask,
   Deepgram STT/TTS, Proof connectors and the watch automation still worked through the internal
   gateway (`sprite.internal`). **WorkOS sign-in failed after callback**: the callback issued the
   cookie, but `/api/me` returned 401 because the WorkOS SDK verifies the sealed session's access
   token with `jose` `createRemoteJWKSet`, which uses the global fetch to
   `https://api.workos.com/sso/jwks/<clientId>` instead of the gateway-routed SDK fetch.
2. **WorkOS-only policy** — allow `api.workos.com`, deny `*`. WorkOS login and drills/Ask/voice
   worked, but T23's demo reset then failed with Box `Gateway HTTP 500 (box)` and sanitized gateway
   detail `oauth_unreachable`: the Box connector's OAuth access token had expired and its refresh
   call needs outbound HTTPS to `api.box.com`; that domain was blocked by the deny-all catch-all.
3. **Final policy** — `{"rules":[{"domain":"api.workos.com","action":"allow"},{"domain":"*.box.com","action":"allow"},{"domain":"*","action":"deny"}]}`
   (T21/T23 initially used `api.box.com` only; on T28 a later Box OAuth access-token refresh again returned
   `oauth_unreachable` under that rule even though direct `api.box.com` was reachable, and allowing
   `*.box.com` restored Box folder/list/upload/reset. Still only Box domains are allowed, credentials stay in
   the gateway, and all other egress remains denied.)
   (exact allows beat the wildcard deny; everything else is denied). Re-verified live:
   - direct external egress blocked (same test);
   - Box through the gateway: folder list 200, upload + download probe round-tripped 19 bytes,
     `scripts/reset-demo.ts` completed (household re-seeded, 12 documents/facts, 6 runs);
   - drill run via UI/API: `2 MET · 2 UNMET · 1 UNKNOWN` (Pinecone + Jev through gateway);
   - Ask “Can Milo have cheese?” answered `Diet: no dairy.` citing `vet-record-milo.md`;
   - Deepgram TTS `POST /api/voice/speak` → 200 `audio/mpeg`; STT `POST /api/voice/transcribe` →
     200 with expected words; 5-question voice round-trip passed (`evidence/voice-roundtrip.json`);
   - `/api/proof` shows all seven connectors configured;
   - WorkOS hosted AuthKit sign-in (email + password) → `/house`, `/api/me` 200 `kind: "workos"`,
     `role: "owner"`;
   - `readiness-watch` automation run → exit code 0; loopback script unaffected;
   - `scripts/scope-test.ts --api` live probes passed (114 attempts, 0 leaks, 0 failures).

Only `api.workos.com` (public JWKS, no credential) and `*.box.com` (OAuth refresh/API for the
gateway Box connector, no credential in the Sprite) are allowed outbound; all other egress is denied.
These are the only external domains found necessary by the live deny-all tests; they are documented
here and in `evidence/egress.txt`. If the gateway/SDK later removes the direct JWKS/refresh fetches,
those rules can be dropped.

## 9. Error hygiene and logging

- API errors are typed JSON (`{error:{code,message}}`) with plain messages; internal exception
  messages and stack traces are not returned (`app.onError` logs only `{event, path, type}` and
  returns `"Something went wrong."` 500). Drill failures log a type only and return a generic error.
- Unknown API routes return a uniform JSON 404; malformed bodies return clean 400s.
- Logs are structured JSON with event names/IDs/counts only; no document text, transcripts, question
  text, emails, cookies or tokens. Audit events record actions, roles, counts and IDs (never
  content or addresses).
- Structured logs/audit: `auth.*`, `demo.enter`, `drill.run`, `fact.*`, `document.upload`,
  `ask.answered/refused/degraded/safety_refused`, `question.answered`, `watch.run`,
  `watch.failed`, `watch.digest_sent/skipped`.

## 10. Supply chain and residual risks

- Dependencies are pinned (lockfile committed); no postinstall scripts from unknown packages; no
  analytics, trackers or external CDN assets. Fonts are bundled locally via Fontsource packages.
- **Residual risks**
  - In-memory rate limits reset on restart and assume one Node process; acceptable for a single
    household/demo Sprite, documented rather than hidden.
  - The demo is public and writable within its limits; reset restores state, and Box files remain as
    synthetic orphans (Box delete is not wired through the connector).
  - WorkOS JWKS requires outbound HTTPS to `api.workos.com` (see §8).
  - SQLite/single Sprite is not horizontally scalable; no backups beyond Sprites checkpoints.
  - `WORKOS_COOKIE_PASSWORD`, `SESSION_SECRET` and `WATCH_TOKEN` are stored in the Sprite `.env`
    (gitignored) and local `.env` for development; rotating them invalidates existing sessions.
  - The public `/proof` page intentionally exposes aggregate evaluation metrics and commit info,
    never secrets, connection IDs or household private data.
