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
- **Checkpoints:** v1 `setup baseline`; v2–v6 pre-deploy checkpoints (first deploy `020338d`, final T02 `4334ea5`).
- **Deploy pipeline:** `./scripts/deploy.sh` → checkpoint (`-s assembly-point`) → inside Sprite `git fetch/reset origin/main`, write `.commit`, `pnpm install --frozen-lockfile`, `pnpm build`, restart `http` → logged-out `GET /api/health` 200.
- **Health:** `GET https://assembly-point-hl3m.sprites.app/api/health` → `{"ok":true,"name":"Assembly Point","version":"0.1.0","commit":"<sha>","time":"..."}`.
- **Cold-ish wake latency:** 2.79 s for first `/api/health` after 35 s idle (200 OK).
- **Static serving fix:** SPA catch-all was shadowing `/favicon.svg`; replaced with explicit static file handler + SPA fallback. Verified `content-type: image/svg+xml`, 200.
- **pnpm 11 note:** `pnpm install --silent` exited 1; ignored `esbuild` build script made install exit 1 until `pnpm approve-builds --all` wrote `allowBuilds: { esbuild: true }` into `pnpm-workspace.yaml` (committed). Deploy uses non-silent install redirected to a log.
- **Environment quirk:** local workstation port 8080 is occupied by an unrelated service; local checks use `PORT=8099`. The Sprite uses 8080.

## T03 — Storage & retrieval spike: Box + Pinecone — pending

## T04 — Reasoning & mail spike: Ollama + TypeSafe Jev + AgentMail — pending

## T05 — WorkOS AuthKit via Custom API connector — pending

## T06 — Deepgram connector: STT + TTS — pending
