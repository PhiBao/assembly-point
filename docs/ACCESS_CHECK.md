# Access check (T30)

Checked: **2026-12-27 ~04:00–04:03 UTC** from the builder environment with fresh logged-out HTTP clients
and a fresh Chrome profile (no cookies/storage). App under test: deployed Sprite `assembly-point` at
https://assembly-point-hl3m.sprites.app, app code commit **`74a5352`** (T29). At check time local `HEAD` and
`/api/health.commit` both equaled `74a5352`. Machine-readable: `evidence/access-check.json` (pass: true) and
`evidence/access-check.txt`.

## Public URLs and links

| Link | Logged-out result | Expected content |
| --- | --- | --- |
| https://github.com/PhiBao/assembly-point | **PUBLIC**, MIT license, description present (`gh repo view`) | Public repo, README/architecture diagrams, license |
| https://assembly-point-hl3m.sprites.app/ | HTTP 200; title `Assembly Point — the fire drill your family never runs`; favicon/OG/meta description present; `Enter as Maya (owner)` + `Enter as Jules (sitter)` buttons + Proof link | Landing with demo entry |
| `/proof` | HTTP 200; logged-out browser loads Proof with Deciding test, connectors, scope, zero keys, voice; no secret markers | Public proof sheet |
| `/card` | HTTP 200; logged-out browser shows “Enter the house first”; `/api/card` returns 401 logged out | Role-scoped ICE card gate |
| `/card` as demo Maya (owner) | Renders Emergency card with **School pickup** full list (Maya/Dev/Rosa), both epinephrine locations, family medication, Print button | Owner-scoped card |
| `/card` as demo Jules (sitter) | Renders Emergency card with **Sitter view** note, full pickup list + both epinephrine locations; **no** family medication or owner-only values | Sitter-scoped card |
| Demo entry via browser | Owner click → `/house` works; Sign out → landing → Sitter click → `/house`, `/api/me` `{role:"sitter", name:"Jules", isDemo:true}` | Demo owner + sitter entry |
| Demo entry via API (fresh jars) | Owner login 200 / role owner / demo true; Sitter login 200 / role sitter / demo true; cards 200 and scoped | Public demo modes |
| Assets | `/favicon.svg` 200 image/svg+xml (719 B); `/favicon.ico` 200 (6159 B); `/favicon-32.png` 200 (2032 B); `/apple-touch-icon.png` 200 (6583 B); `/og.png` 200 (76632 B) | Identity assets served |
| `/api/proof` | 200: 7 connectors all configured; deciding overall pass=true; scope leaks=0/pass=true; zero-keys pass=true; voice pass=true; no `conn_`, `sk_live` or test email markers | No stale proof checks |
| **Box sharing link** | **None created** (optional founder action) | Not applicable |
| **Social post** | **Founder has not posted yet** (draft/placeholder belongs in submission package) | Not applicable as of this check |

## Hygiene checks

- **Deployed commit == HEAD:** both `74a5352` at access-check time (`/api/health` vs `git rev-parse --short HEAD`).
  T30 only adds docs/evidence/scripts (no app code); the T30 documentation commit is deployed afterward and
  final `/api/health` verified equal to final `HEAD`.
- **Demo reset works:** `scripts/reset-demo.ts` succeeded inside the Sprite before the rehearsal/access checks
  (12 documents, 12 facts, 1 open conflict, 6 initial drill runs, sitter inactive, 0 open questions), and the
  smoke script performed another reset + clean-state verification.
- **Repo public:** `gh repo view PhiBao/assembly-point` → `visibility: PUBLIC`, `isPrivate: false`,
  `licenseInfo: MIT`, URL matches.
- **License:** `LICENSE` present (`MIT License`, Copyright 2026 Kiter); GitHub reports MIT.
- **`.env.example` complete:** all 44 env names read by `server/src/config.ts` are documented (11 optional
  `RATE_*` overrides added; only extra names are legacy optional `OLLAMA_*`); no values/secrets in the file.
- **No secrets in git history:** `./scripts/zero-keys.sh` now scans full history in addition to tracked files,
  local `.env` names and Sprite env: **0** tracked `.env` history files (only `.env.example`), **0**
  historical secret-pattern hits and **0** forbidden env assignments outside synthetic tests/docs/evidence/
  fixtures (`evidence/zero-keys.txt`).
- **Favicon/meta verified:** `/favicon.svg`, `.ico`, 32px PNG, 180px apple-touch-icon and OG image all 200
  with correct content types; landing HTML has title, description, favicon and OG/Twitter tags.
- **Rehearsal observed:** see `docs/REHEARSAL.md` + `evidence/rehearsal.json` (60-second path 5.9 s; 5-minute
  path 61.9 s; no provider failures or fallbacks beyond the expected field-complete voice prompt).
- **Smoke script (T26) passed with `--logged-out`:** `pnpm tsx scripts/smoke.ts --url
  https://assembly-point-hl3m.sprites.app --logged-out` on `74a5352` — health/landing/proof, demo owner+sitter
  scope, drill run 16 641 ms (first run after deploy/restart; warm drill runs 1.3–3.6 s in rehearsal), Ask grounded citation 922 ms, unknown refusal, 429 after 21 asks
  with Retry-After 3380 s, reset script re-seeded household 37 clean, post-reset state verified
  (`evidence/smoke-t30.json`, `passed: true`). A `scripts/watch.sh` loopback run after reset repopulated the
  watch findings row.
