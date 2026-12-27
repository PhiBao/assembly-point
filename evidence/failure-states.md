# Failure states — verification record (T22)

No failure was faked on the live public Sprite. Controlled failures were exercised locally against
the built app (`127.0.0.1:8099`, fresh temp SQLite seeded from `fixtures/household-manifest.json`)
with service stubs that throw for the selected connector and missing connector IDs so the Cabinet
degraded banner renders. Browser checks used headless Chrome at 1440×900. Unit/route tests cover the
same failure modes in `tests/{failure,verdicts,fixflip}.test.ts`.

## D23 failure matrix

| Failure | API behaviour | UI state seen (local controlled failure) | Test coverage |
|---|---|---|---|
| **Box down** | Uploads fail 502 `box_unavailable`; facts, question answers and drill reports are not saved and no success is claimed | Vault upload error banner: “The document could not be stored in Box. Nothing was saved.” Drill report error: “The drill report could not be saved to Box. Nothing was claimed as filed.” Cabinet degraded banner names Box and says drills still run against facts in the book | `tests/failure.test.ts` (fact add, question answer, document upload, drill report fail 502, state unchanged); `tests/security.test.ts` upload 413; screenshots `t22-vault-box-error.png`, `t22-degraded-cabinet.png` |
| **Pinecone down** | Drill requirements needing retrieval return `UNKNOWN` (“The book's search is unavailable right now — I can't call this ready.”), never `MET`; Ask returns degraded refusal without logging a question | Drill sheet shows `0 MET · 2 UNMET · 3 UNKNOWN` and “search is unavailable” rationale; Ask card shows `UNAVAILABLE — The house's search is unavailable right now — I won't guess. Try again in a moment.` | `tests/failure.test.ts` (Pinecone down drill run 0 MET, unknown rationale); `tests/verdicts.test.ts`; screenshots `t22-drill-pinecone-degraded.png`, `t22-ask-pinecone-degraded.png` |
| **OpenRouter / extraction model down or bad JSON** | Document is stored in Box for safekeeping with `extraction.status: "failed"`, `accepted: 0`, status `needs_facts`; no facts inserted; requirements depending on them stay non-MET | Vault info note: “go-bag.md: Stored in Box, but facts could not be extracted right now. Use Reprocess to try again.” | `tests/failure.test.ts` (bad JSON upload → extraction failed, no facts, D2.1 not MET); `tests/verdicts.test.ts` (invalid JSON/schema rejected, fabricated quotes dropped); screenshot `t22-vault-extraction-failed.png` |
| **Jev down / invalid noul** | Requirements passing deterministic checks but lacking a usable Jev score return `UNKNOWN` (“The decision check failed — I won't call this ready without it.”); Ask returns degraded refusal “The house's fact-check is unavailable right now — I won't guess.” | Drill sheet shows `0 MET · 2 UNMET · 3 UNKNOWN` with “decision check failed”; Ask card shows UNAVAILABLE fact-check degraded refusal | `tests/failure.test.ts` (Jev down drill run; unknown loop); `tests/verdicts.test.ts` (Jev throws / NaN / missing / threshold edges never MET); screenshots `t22-drill-jev-degraded.png`, `t22-ask-jev-degraded.png` |
| **Deepgram down** | Transcribe/speak return 502 typed messages; voice input falls back to typed text, spoken playback falls back to browser `SpeechSynthesis` with visible note | Verified in T16 live fake-mic run (`evidence/voice-fix.json` → `degradedFallback`): transcribe 502 shows error banner + typed fallback usable; speak 502 shows browser-voice fallback note | `tests/voice.test.ts` (transcribe/speak failure messages); `evidence/voice-fix.json` |
| **WorkOS down** | `/auth/login` redirects to `/?auth_error=workos_unavailable`; Landing shows “WorkOS sign-in is not configured on this deployment. Use the live demo below.”; demo remains usable; no role downgrade | Landing auth-error mapping (code path in `web/src/pages/Landing.tsx`, verified during T12/T18 walkthroughs) | `tests/authz.test.ts`; `docs/SPIKES.md` T12 |
| **AgentMail down** | Watch run still succeeds (`emailed: 0`, `error: null`); audit `watch.digest_skipped` and structured log record the reason with no address; no user-facing failure | Cabinet watch strip still shows findings and last successful run | `tests/watch.test.ts` (AgentMail down skip path) |
| **Watch run fails** | Latest failed attempt stored in `watch_runs` with `error = watch_failed:<ErrorName>` and audit `watch.failed`; UI keeps last successful run and shows the warning | Cabinet watch strip shows “The last watch run failed; showing the last successful run. Last failed attempt 2026-12-27 01:00 UTC.” above the last successful finding | `tests/watch.test.ts` (failed attempt keeps last successful summary); `t22-degraded-cabinet.png` |
| **Rate limit hit** | 429 JSON `rate_limited` with plain message and `Retry-After` (Ask/voice/drill/upload/LLM budget); demo stays readable | Ask/Voice/Drill error banners surface the API message; UI never silently retries | `tests/failure.test.ts` (Ask 429 + Retry-After + other IP unaffected); `tests/security.test.ts` (drill/upload/ask/LLM budget 429); `tests/voice.test.ts` |
| **Invalid / unsupported upload** | 400 with reason; Box not touched; filename sanitized | Vault upload error banner (same error banner as Box) | `tests/vault.test.ts`, `tests/security.test.ts` (body limits), `tests/security.test.ts` filename sanitization |
| **Model returns bad JSON / uncited quote** | Candidates dropped or requirement `UNKNOWN`; never `MET`; citations substring-verified | Vault extraction-failed note; drill/Ask rationales explain unavailability | `tests/verdicts.test.ts`, `tests/failure.test.ts` |
| **Box citation missing / unverified** | Requirement `UNKNOWN` with “couldn't verify a Box citation — not calling this ready” | Drill row rationale + `Why?` disclosure | `tests/verdicts.test.ts`; `tests/engine.test.ts` |
| **Sprite cold / waking** | App serves after wake; durable SQLite state | Landing shows “Waking the house…” after 1.6 s and “The house is waking up — this can take a few seconds.”; Cabinet shows paper skeletons while loading | T18 browser check (`evidence/ux-browser.json`), `web/src/pages/{Landing,Cabinet}.tsx` |
| **Unknown question** | Refused (“Not in the house's book — I've asked Maya. I won't guess.”), open question logged and deduped; owner answer files a Box record + fact; re-ask answered with verified citation | Ask refusal card; owner inbox; answered card with citation | `tests/failure.test.ts` (full route loop including dedupe), `tests/ask.test.ts` |

## Fix-flip verification (T22)

`tests/fixflip.test.ts` replays the three deciding fixes on the seeded golden household in order:

1. Resolve pediatrician conflict → only `D1.4 UNKNOWN→MET`.
2. Activate sitter + Box access record → only `D1.2`, `D3.2`, `D6.5 UNMET→MET` (`D5.3` and `D2.4` do not move).
3. Verify Henderson contact → only `D2.4`, `D3.1`, `D5.3 UNMET→MET`.

No MET regressions, no unlisted flips, every MET has a Box file id + verified quote; re-running is
stable; baseline counts 9 MET / 14 UNMET / 6 UNKNOWN → final 16 / 8 / 5. Route-level fix flow is
also covered by `tests/drills.test.ts`.

## Test commands

```
pnpm vitest run tests/failure.test.ts tests/verdicts.test.ts tests/fixflip.test.ts
pnpm vitest run tests/security.test.ts
pnpm typecheck
```

All pass: 169 tests across 18 files (T22 adds 18 tests: failure 7, verdicts 8, fixflip 3).
