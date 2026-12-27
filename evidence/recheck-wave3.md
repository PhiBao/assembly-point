# Wave 3 recheck summary (T28)

Recorded: 2026-12-27 · code commit `3281402` · evidence/docs commit `3ee0fc2` (deployed health `3ee0fc2`) · reviewed-before build `418b0b0` (Wave 2 deciding evidence `0f3da09`).

| Area | Before Wave 3 | After Wave 3 | Read |
|---|---|---|---|
| Tuning split | 14/14 exact (MET 5/UNMET 6/UNKNOWN 3), 0 false-ready, 5/5 citations, median 393 ms | **13/14 exact** (MET 4/UNMET 6/UNKNOWN 4), 0 false-ready, 6/6 UNMET recall, 3/3 UNKNOWN, 4/4 citations, median 381 ms | **PASS criteria**; D1.5 expected MET → UNKNOWN (Jev 0.95 / 0.19 contradiction > 0.10) — regression to flag |
| Held-out split | 14/15 exact (MET 3/UNMET 8/UNKNOWN 4), 0 false-ready, 8/8 UNMET, 3/3 UNKNOWN, 3/3 citations, median 187 ms | **14/15 exact** (MET 3/UNMET 8/UNKNOWN 4), 0 false-ready, 8/8 UNMET, 3/3 UNKNOWN, 3/3 citations, median 199 ms | **PASS criteria**; D4.2 still expected MET → UNKNOWN (Jev 0.46/0.03); evidence now holds both required chunks + 2 verified citations |
| Fix-flip (live routes) | 3/3 exact, 7 expected flips, 0 regressions, citations verified, median 286 ms | **3/3 exact**, 7 expected flips, 0 regressions, 0 unexpected, newly MET citations verified, median 281 ms | **PASS**; pre-fix misses D1.5, D4.2 (recorded, not tuned) |
| Role scope | 114 probes, 0 leaks, 0 failures | **117 probes, 0 leaks, 0 failures** | Added helper-preview live probes (anon 401 / sitter 403 / owner scoped 200); removed stale conflict seed touching card facts |
| Voice round-trip | 5/5 transcripts, 4/4 grounded, unknown loop, TTS, median 149 ms | **5/5 transcripts, 4/4 grounded, unknown loop, TTS, median 129 ms** | PASS |
| Live journeys | Gate 2.5 red cards (conflicting numbers served, blank pickup, unreachable epinephrine, fixture literals, chargers, ordering, isolation, UI labels) | `evidence/recheck-journeys.json` pass: conflict refusals (no number, 0 questions), owner sees both sources, full pickup adults + both epi locations in Ask/card, card omits conflicted contacts, helper preview scoped | Improved |
| Isolation | Real WorkOS org could bind demo household | `evidence/isolation-live.json` pass: live WorkOS login → real non-demo household 27, demo untouched; 17 authz tests incl. two isolated orgs + per-request membership/role | Improved |
| UI clarity | Red cards showed duplicate values separately; unclear empty labels | `evidence/conflict-ui.json` pass at 360px: 2 value groups (2233 w/ 2 sources, 2299), 2 Use buttons, 3 source chips/quotes, D1.4 "Open conflict in the book — not evidence", D1.1 "No matching record", keyboard focus ring, 0 overflow | Improved |
| Helper preview | None | `evidence/helper-preview-live.json` pass: owner "Test as helper" panel, contacts/pickup/epinephrine/sources, gated notes, evaluation disclosure, no leaks | Improved |
| Tests | 169 passing | **196 passing (19 files)** | +27 tests across T27.1–T27.8 |
| Zero provider keys | 0 | **0** | Unchanged |

**Overall:** all deciding-test criteria and scope/zero-key/voice gates pass on `3ee0fc2`, with two honest misses (D1.5 tuning regression to UNKNOWN, D4.2 held-out still UNKNOWN). No unapproved fix round was started; residual gaps and the `*.box.com` egress policy update are documented in `docs/RECHECK.md` and `PRODUCT_REVIEW.md`.
