# Readiness watch

The house checks its own paperwork once a day at 13:00 UTC. No browser, no session and no provider
key is involved: a Sprites automation wakes the Sprite, runs `scripts/watch.sh`, and the script calls
the local API with the loopback watch token.

## Schedule (Sprites automation)

Name: `readiness-watch` on Sprite `assembly-point` (org `kiter`).

- Cron: `0 13 * * *` (UTC)
- Action: exec `/bin/sh /home/sprite/assembly-point/scripts/watch.sh`
- After: `sleep_if_woken` (the Sprite goes back to sleep)
- Timeout: 300 s

Created/updated with:

```sh
export PATH="$HOME/.fly/bin:$PATH"
fly sprites automations create -o kiter -s assembly-point readiness-watch \
  --cron '0 13 * * *' --exec --timeout 300s --after sleep_if_woken \
  -- /bin/sh /home/sprite/assembly-point/scripts/watch.sh
```

Check:

```sh
fly sprites automations get -o kiter assembly-point readiness-watch
```

## What it checks

Findings are derived from the household's current book (`server/src/services/watch.ts`); they are
never stored as facts and never change a verdict by themselves.

| Kind | Rule | Severity |
|---|---|---|
| `document_expiring` | Any document with `expires_on` within 60 days, including already-expired documents (`THRESHOLDS.docExpiryWarnDays = 60`) | `urgent` when ≤ 7 days or expired, else `warning` |
| `passport_expiry` | Active `passport_expiry` fact with a date within 6 months (`THRESHOLDS.passportMonthsAfterReturn = 6`); falls back to identity passport documents with the same expiry, deduped | `urgent` when ≤ 30 days or expired, else `warning` |
| `contact_stale` | Active `emergency_contact` fact verified more than 365 days ago, or never verified (`THRESHOLDS.contactVerifiedDays = 365`) | `warning` |
| `open_conflict` | A conflict with `status = 'open'` | `warning` |
| `open_question` | An unanswered (`status = 'open'`) question older than 24 hours | `warning` |

Findings carry IDs, titles, dates and counts only — no document text, phone numbers, answer text or
question text. The full finding list is visible to the household owner (Cabinet watch strip,
`GET /api/watch`); the public Proof page shows only the last run time and finding count.

## API

- `POST /api/watch/run`
  - **Owner session** (Origin + CSRF like every state-changing browser call): runs the watch for the
    owner's household and returns `{ ok, ranAt, trigger: "owner", schedule, run }`.
  - **Loopback watch token** (`x-watch-token: $WATCH_TOKEN`, no Origin/CSRF/cookie needed): accepted
    only from inside the Sprite (`loopback_only` otherwise) with a constant-time token check. Runs
    every household and returns `{ ok, ranAt, trigger: "loopback", schedule, results }`.
  - A wrong token returns `401 invalid_watch_token`; a valid token with proxy forwarding headers
    (`x-forwarded-for`, `x-real-ip`, `forwarded`) returns `403 loopback_only`.
  - Sitter and family sessions get `403 forbidden`; no session gets `401`.
- `GET /api/watch` (owner session only): `{ householdId, schedule, latest, runs }`, newest 20 runs.
  `latest` is the last successful run plus a warning if the most recent attempt failed.

Every run inserts a `watch_runs` row (`household_id`, `started_at`, `findings_json`, `emailed`,
`error`) and an audit event `watch.run` with counts only (`trigger`, `findings`, `kinds`, `emailed`,
`digest`). A failed attempt stores `error = "watch_failed:<ErrorName>"` and an audit `watch.failed`;
the UI keeps showing the last successful run plus the warning.

## Optional AgentMail digest

Off by default. It sends only when **all** of these hold:

1. `WATCH_EMAIL=1` in the Sprite environment.
2. `OWNER_EMAIL` is set to a valid address (the only recipient ever used).
3. The household is **not** the demo household (`is_demo = 0`), and the run was not triggered by a
   demo session.
4. AgentMail is reachable through the Sprites connector gateway.

The digest lists finding titles/details and a link to `${APP_URL}/house`; it never contains document
text, answers or question text. When AgentMail is down or has no inbox, the watch run still succeeds
(`emailed = 0`), an audit event `watch.digest_skipped` and a structured log line record the reason,
and the run is not marked failed. Demo households and demo sessions never send email, even with
`WATCH_EMAIL=1`. The configured address is never written to logs, audit rows, or watch rows.

## Manual run and evidence

Inside the Sprite:

```sh
/bin/sh /home/sprite/assembly-point/scripts/watch.sh
# or through the public URL with the token:
curl -s -X POST https://assembly-point-hl3m.sprites.app/api/watch/run \
  -H "x-watch-token: $WATCH_TOKEN" | head -c 400
```

The script writes the JSON response to `evidence/watch-run.json` (override with `WATCH_OUT`). The
committed `evidence/watch-run.json` is one real manual run against the synthetic Alvarez House.
