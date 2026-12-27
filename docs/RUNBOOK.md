# Runbook — Assembly Point

Single Node 24 service + SQLite on one Sprites 2 Sprite, all provider access through the Sprites
connector gateway. Live app: **https://assembly-point-hl3m.sprites.app** (Sprite `assembly-point`,
org `kiter`). Public repo: **https://github.com/PhiBao/assembly-point** (`main`).

Related docs: `docs/SECURITY.md` (threat model, egress, scope, zero-key), `docs/WATCH.md` (readiness
watch), `docs/DECIDING_TEST.md` (evaluation method + results), `docs/FRONTEND_REVIEW.md`,
`evidence/failure-states.md` (degraded behaviour), `evidence/ops.txt` (measured ops).

## 1. Environment and secrets

Allowed local secrets on the Sprite (created randomly, never committed):

| Variable | Purpose |
|---|---|
| `SESSION_SECRET` | Signs demo sessions and seals short-lived OAuth state / CSRF helpers |
| `WORKOS_COOKIE_PASSWORD` | Seals the WorkOS AuthKit session cookie |
| `WATCH_TOKEN` | Loopback token for `scripts/watch.sh` → `POST /api/watch/run` |

Non-secret configuration uses connection IDs and flags (`PORT`, `APP_URL`, `DATA_DIR`, `DEMO_MODE`,
`GATEWAY_BASE`, `BOX_CONNECTION_ID`, `BOX_ROOT_FOLDER_ID`, `PINECONE_CONNECTION_ID`,
`PINECONE_INDEX`, `PINECONE_NS_*`, `DEEPGRAM_CONNECTION_ID`, `DEEPGRAM_*_MODEL`,
`OPENROUTER_CONNECTION_ID`, `OPENROUTER_MODEL`, `OPENROUTER_FALLBACK_MODELS`,
`TYPESAFE_CONNECTION_ID`, `JEV_MODEL`, `AGENTMAIL_CONNECTION_ID`, `WORKOS_CONNECTION_ID`,
`WORKOS_CLIENT_ID`, `WORKOS_ORGANIZATION_ID`, `WORKOS_REDIRECT_URI`, `OWNER_EMAIL`, `WATCH_EMAIL`,
optional `RATE_*` overrides). Names are documented in `.env.example`; real values live only in the
Sprite `.env` (gitignored) or local `.env` (gitignored). The repository contains no real values.

**Never place provider API keys on the Sprite or in the repo.** Boot-time `assertNoProviderKeys`
rejects forbidden names; `scripts/zero-keys.sh` proves zero keys in tracked files, local `.env` names
and Sprite env names. WorkOS uses a placeholder SDK key stripped by the gateway fetch wrapper.

## 2. Connector gateway and policies

Every provider call goes to `http://sprite.internal/v1/gateway/<provider>/<connectionId>/...`.
The gateway attaches credentials. Connectors used: Box (`box`), Pinecone (`pinecone`), Deepgram
(`deepgram`), OpenRouter (`openrouter`), TypeSafeAI Jev (`typesafe`), AgentMail (`agentmail`,
optional digest), WorkOS via Custom API (`workos`). Existing org connectors must allow the Sprite
(`assembly-point` prefix; the `mailkeep*` connectors stay denied by prefix policy).

Provider pins are in `shared/src/constants.ts` / `docs/DECIDING_TEST.md`: Jev `jev-latest`,
Pinecone index `assembly-point` (`docs`/`facts`/`answers`/`drills`), OpenRouter
`nvidia/nemotron-3.5-super-vl:free` fallback `nvidia/nemotron-3.5-lightning:free`,
Deepgram `nova-3` / `aura-2-thalia-en`.

### Egress policy (final)

```
{"rules":[
  {"domain":"api.workos.com","action":"allow"},
  {"domain":"*.box.com","action":"allow"},
  {"domain":"*","action":"deny"}
]}
```

Why these two (verified by deny-all tests, see `docs/SECURITY.md` §8):

- `api.workos.com` — the WorkOS Node SDK's `jose` remote JWKS fetch uses the global fetch instead of
  the gateway-routed fetch; no credential is sent (public JWKS only).
- `*.box.com` — the Box connector's OAuth token refresh needs Box domains outbound; API/upload/download
  calls still go through the gateway. T23 found `api.box.com` sufficient at first, but a later refresh in T28
  failed `oauth_unreachable` with only `api.box.com` allowed while `*.box.com` restored it (still Box-only;
  no credential leaves the gateway).

All other outbound traffic (including DNS and raw IP) is denied. Deploying from inside the Sprite
needs git/pnpm network access; see §4 for the temporary-allow procedure.

## 3. First-time setup (from a clean Sprite)

1. Fly CLI authenticated with org `kiter`; Sprites 2 plugin/CLI (`fly sprites ...`).
2. Create/create-or-use Sprite `assembly-point` (Sprites 2, URL `https://assembly-point-hl3m.sprites.app`).
3. Run `scripts/setup-sprite.sh` (idempotent runbook: installs Node 24/pnpm, service `http` on 8080,
   `.env` template with random local secrets, spend limit $15). Never commit `.env`.
4. Set the connector IDs and WorkOS client config on the Sprite `.env`; set `BOX_ROOT_FOLDER_ID` to
   the `Assembly Point` folder. Set `ISOLATE_HOUSEHOLDS=1` on the live Sprite so WorkOS sign-ins
   never bind to the synthetic demo household. Set `WATCH_EMAIL=0` unless the optional digest is approved.
5. WorkOS claim (founder-only F3, see BUILD.md §8): open the claim URL saved at
   `/home/kiter/.config/assembly-point/workos-claim.json` (never in repo), create the AuthKit
   environment, and register the redirect URI `https://assembly-point-hl3m.sprites.app/auth/callback`
   (API call is made by the SDK; sign-out / initiate-login URIs are WorkOS Dashboard-only optional
   polish). The app expects role slugs `owner`, `family`, `sitter`.
6. Push `main`, deploy (§4), seed the demo (§5).
7. Create the watch automation (§7) and apply the egress policy (§2).
8. Verify: `curl -s https://assembly-point-hl3m.sprites.app/api/health`,
   `pnpm tsx scripts/smoke.ts --url https://assembly-point-hl3m.sprites.app` (when present),
   `pnpm tsx scripts/scope-test.ts --api --base-url=https://assembly-point-hl3m.sprites.app`,
   `./scripts/zero-keys.sh`.

## 4. Deploy

`scripts/deploy.sh` does: pre-deploy checkpoint → in-Sprite `git fetch/reset origin/main`, write
`.commit`, `pnpm install --frozen-lockfile`, `pnpm build` → restart `http` service → health check.
Commit and push first; deployed commit must equal `git rev-parse --short HEAD`.

**Under the final egress policy** the Sprite cannot reach `github.com`, so deploy temporarily
allows it, then restores the minimal policy:

```sh
export PATH="$HOME/.fly/bin:$PATH"
# 1. temporarily allow GitHub for fetch/install
printf '{"rules":[{"domain":"api.workos.com","action":"allow"},{"domain":"*.box.com","action":"allow"},{"domain":"github.com","action":"allow"},{"domain":"*","action":"deny"}]}' \
  | fly sprites network-policy set -o kiter -s assembly-point --file - --yes
# 2. checkpoint + pull + build + restart + health
./scripts/deploy.sh
# 3. restore final minimum policy
printf '{"rules":[{"domain":"api.workos.com","action":"allow"},{"domain":"*.box.com","action":"allow"},{"domain":"*","action":"deny"}]}' \
  | fly sprites network-policy set -o kiter -s assembly-point --file - --yes
curl -fsS https://assembly-point-hl3m.sprites.app/api/health
```

Notes:

- The first time rules are added, changing policy can restart the Sprite from its files; the `http`
  service auto-starts and SQLite persists. Changing between rule sets applies in place.
- Deploy does **not** reset the demo database. Run `scripts/reset-demo.ts` (§5) when seeding content
  changed or before evidence runs.
- Rollback: `fly sprites checkpoint list -o kiter -s assembly-point` and
  `fly sprites checkpoint restore -o kiter -s assembly-point <id>` (restores filesystem + SQLite;
  restart service afterwards); or `git revert` + deploy.

## 5. Seed and reset the demo

Run inside the Sprite (uses its `.env` and connectors through the gateway):

```sh
fly sprites exec -o kiter -s assembly-point --timeout 400s -- sh -lc \
  'cd /home/sprite/assembly-point && export PATH="$HOME/.local/share/mise/shims:$PATH" && node --env-file-if-exists=.env --import tsx scripts/reset-demo.ts' < /dev/null
```

- `seed-demo.ts` is idempotent (use `--force` to wipe+reseed); `reset-demo.ts` wipes household data
  (people/docs/facts/conflicts/drills/questions/artifacts/audit/watch) and WorkOS org bindings, then
  re-uploads/caches the 12 fixture docs in Box, seeds 12 facts, 1 explicit conflict, Pinecone chunks
  and 6 initial drill runs. Box files are reused by name; Box has no delete via the connector, so
  orphaned synthetic files remain in Box folders after resets/uploads.
- Demo expectations after reset: 12 documents, 12 facts, 1 open conflict (pediatrician phone),
  sitter inactive, Henderson contact stale, 0 generated records, 6 drill runs (2/2/1, 2/2/1, 1/2/1,
  0/3/2, 2/2/1, 1/3/1 MET/UNMET/UNKNOWN).
- Reset clears `watch_runs`; run `scripts/watch.sh` once if a fresh watch row is wanted on `/proof`
  or the Cabinet strip.

## 6. WorkOS (sign-in, roles, invitations)

- Hosted AuthKit with PKCE: `GET /auth/login` sets a sealed 10-minute OAuth state cookie and
  redirects; `/auth/callback` validates state, exchanges the code via the SDK/gateway, seals the
  session cookie with `WORKOS_COOKIE_PASSWORD`, and maps the WorkOS organization to a household.
- **Isolation mode (`ISOLATE_HOUSEHOLDS=1`, live Sprite):** WorkOS sign-ins never bind to the
  synthetic demo household. An unbound org gets its own non-demo household (named after the org,
  suffixed on name collision) and the signing-in user gets an isolated `people` row in that
  household. A legacy org→demo binding is detached on first sign-in and migrated to a fresh
  non-demo household; the demo household's people/docs/facts are untouched. Every WorkOS request
  re-checks the active membership in the exact session organization through WorkOS
  (`listOrganizationMemberships`) and refreshes the role from that membership, so removed/inactive
  membership, a different org, or a disallowed role rejects on the next request without waiting
  for cookie expiry. Demo sessions stay explicit synthetic-only and are unaffected.
- **Legacy default (`ISOLATE_HOUSEHOLDS=0`, local tests):** org equal to `WORKOS_ORGANIZATION_ID`
  binds to the demo household on first sign-in; other orgs bind by matching household name
  (`workos.org_household.*` / `household.workos_org.*` settings). Roles accepted: `owner`,
  `family`, `sitter`.
- Invite/role management: `POST /api/people/invite` and `PATCH /api/people/:id/role` are owner-only
  and **never** allowed for demo sessions (`403 demo_restricted`). Real invites call WorkOS
  `sendInvitation` via the gateway. Last-owner protection is enforced.
- The WorkOS test user (`kiter0211+assembly-owner@gmail.com`, owner in its org) is used for live
  sign-in checks; in isolation mode its sign-in lands in the org's own non-demo household, never the
  synthetic Alvarez demo. Its password lives outside the repo (never commit or log it).
- Rollback: set `ISOLATE_HOUSEHOLDS=0` in the Sprite `.env` and redeploy only if reverting the
  isolation feature; do not move real records into the demo household. `reset-demo.ts` wipes only
  the demo household and never touches isolated real households.
- Optional dashboard-only URIs: set sign-out URI `/` and initiate-login URI `/auth/login` in WorkOS
  Dashboard during F3; flows work without them (`revokeSession` + `/auth/login`).
- Local sign-out uses `POST /auth/logout` with CSRF; GET returns 405.

## 7. Readiness watch automation

Details in `docs/WATCH.md`. Automation `readiness-watch` on `assembly-point`:

- cron `0 13 * * *` UTC; exec `/bin/sh /home/sprite/assembly-point/scripts/watch.sh`;
  `after: sleep_if_woken`; timeout 300 s.

```sh
fly sprites automations get -o kiter -s assembly-point readiness-watch
fly sprites automations run -o kiter -s assembly-point readiness-watch   # then get for exit code
fly sprites automations pause|resume -o kiter -s assembly-point readiness-watch
```

The script reads `WATCH_TOKEN` from the Sprite `.env`, POSTs to local `127.0.0.1:8080/api/watch/run`,
and writes `evidence/watch-run.json` inside the Sprite. `WATCH_EMAIL=1` + `OWNER_EMAIL` sends an
AgentMail digest only for non-demo households and never in demo; `WATCH_EMAIL=0` is the default.
If digest sending fails, the run still succeeds (`emailed: false`) and `watch.digest_skipped` is
audited.

## 8. Backups, checkpoints, state

- SQLite database lives in `DATA_DIR` (default `./data`) on the Sprite filesystem; checkpoints capture
  the writable filesystem including SQLite. Deploy creates a `pre-deploy <commit>` checkpoint every
  time; the final Wave 2 checkpoint is `v44` (`wave2-final 1dfc268`, 2026-12-27 02:24:20 UTC).
- Restore with `fly sprites checkpoint restore -o kiter -s assembly-point <id>`, then restart the
  service if needed (`fly sprites services restart -o kiter assembly-point http`).
- There are no automatic off-Sprite backups; use checkpoints before risky changes. Restoring an old
  checkpoint restores the old SQLite state too.
- Watch runs persist in `watch_runs`; audit events in `audit_events` (metadata/IDs only).
- Active health `GET /api/health`; public evidence sheet `/proof` reads committed evidence files and
  live watch summary; no secret values are exposed.

## 9. Cost, budgets and limits

- Sprite monthly spend limit **$15**; org guardrail **$50**; expected cash ≤ $25. Check:
  `fly sprites spend-limit -o kiter assembly-point`, `fly billing show -o kiter`,
  `fly sprites usage -o kiter assembly-point --start 24h`.
- No always-on mode: Sprite sleeps when idle (cold health request measured ~3.5 s); the watch
  automation wakes it once daily and lets it sleep (`sleep_if_woken`).
- Rate limits (in-memory, configured by `RATE_*`): voice transcribe 20/h/IP + 300/day global; speak
  60/h/IP + 600/day; Ask 20/h/IP + 300/day; drill runs 30/h/IP + 400/day; uploads/reprocess
  10/h/IP + 100/day; global LLM/Jev budget 400/day. Body limits: JSON/form 256 KB; multipart 2.5 MB
  (audio 2 MB/60 s; document 1 MB). 429 responses include `Retry-After` and a plain message.
- Optional watch digest is off by default (`WATCH_EMAIL=0`); WorkOS free tier; Deepgram $200 credit.

## 10. Troubleshooting

| Symptom | Check / fix |
|---|---|
| `/api/health` times out on first request | Cold wake from sleep (~1–4 s); retry after a few seconds. If spend limit reached, raise limit (do not without founder) or wait for UTC month rollover. |
| Deploy fails `Could not resolve host: github.com` | Expected under final egress policy; add temporary `github.com` allow, deploy, restore final policy (§4). |
| Box call fails `Gateway HTTP 500 (box)` with `oauth_unreachable` | Box OAuth refresh needs Box domains allowed in Sprite network policy (`*.box.com` currently); confirm final policy (§2). |
| WorkOS callback works but `/api/me` is 401 | SDK JWKS fetch needs `api.workos.com` allowed in egress policy; check policy. Also confirm `WORKOS_COOKIE_PASSWORD` unchanged since cookie was sealed. |
| Sign-in redirects `/?auth_error=state_mismatch` or `exchange_failed` | OAuth state cookie expired (>10 min) or callback URL mismatch; restart from `/auth/login`; verify `WORKOS_REDIRECT_URI` matches registered redirect URI and `api.workos.com` egress. |
| `git fetch`/`pnpm install` fails inside Sprite | Same temporary `github.com` egress allow as deploy; pnpm store is cached for lockfile. |
| Reset fails `not_seeded` / missing Box folder | Verify Box connector allowed and `BOX_ROOT_FOLDER_ID`; ensure egress allows `*.box.com` (Box OAuth refresh); rerun reset. |
| `GET /api/proof` shows pending scope/zero-key | Run `pnpm tsx scripts/scope-test.ts --api --base-url=<url>` and `./scripts/zero-keys.sh` (writes `evidence/`), commit; or check evidence files exist in repo. |
| Watch automation non-zero | `fly sprites automations get -o kiter -s assembly-point readiness-watch` → `last_error`; run `/bin/sh /home/sprite/assembly-point/scripts/watch.sh` via exec; check `WATCH_TOKEN` in Sprite `.env` and `watch_runs.error`. |
| 429 from Ask/Voice/Drill/Upload | In-memory budget exhausted for this IP/day; wait for `Retry-After` (UTC day boundary for global budgets). Restarting the service clears in-memory counters. |
| Wrong/missing data after experiments | Run `scripts/reset-demo.ts` (§5); watch runs are cleared too (rerun watch if needed). |
| Old build still served after deploy | Check `GET /api/health` commit; `fly sprites services restart -o kiter assembly-point http`; logs: `fly sprites services logs -o kiter -s assembly-point http --no-tail`. |
| `web/dist missing` fallback page | Run `pnpm build` on Sprite (deploy does this) and restart service. |
| Logs / secrets hygiene | Logs are structured JSON events with IDs/counts only (all listen lines in current log; no content). Audit rows store roles/counts/IDs, never question/document text, emails or tokens. |

## 11. Teardown notes (end of event / reset)

- Stop automation first: `fly sprites automations pause -o kiter -s assembly-point readiness-watch`
  (or delete it).
- Reset demo state if handing off or leaving public: `scripts/reset-demo.ts`; optionally run
  `scripts/watch.sh` after reset.
- Remove network policy only if you intentionally need unrestricted egress:
  `fly sprites network-policy reset -o kiter -s assembly-point` (confirmation required).
- Destroy the Sprite when done: `fly sprites stop -o kiter assembly-point` or
  `fly sprites destroy -o kiter assembly-point` (check org/sprite name carefully; this deletes the
  Sprite filesystem and SQLite). Box synthetic files (fixtures, records, reports) remain in the Box
  `Assembly Point` folder because the connector has no delete; remove manually in Box if needed.
- Do not commit `.env`, WorkOS claim file, test-user credentials or provider keys at any point.
