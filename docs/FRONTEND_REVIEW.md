# Frontend review — Assembly Point (T24)

Reviewed build `1dfc268` (code; screenshots and this document are the following docs commit) against
`DESIGN.md` §1–7 and `AGENTS.md` §4–8. Method: screen-by-screen code review plus headless Chrome
walkthroughs of all 8 screens at **320×568, 390×844, 768×1024 and 1440×900** (logged-out landing at
all widths; logged-in demo owner for the other screens), keyboard-only focus traversal, reduced-motion
emulation, print-media emulation on `/card`, and the controlled local failure-state checks from T22
(`evidence/failure-states.md`). No horizontal overflow, unlabeled controls, missing `alt`, missing
`main`, missing skip link or extra `h1` were found at any width after the fixes below.

## Checklist

### Visual direction and anti-slop (DESIGN §1, §7)

| Item | Result | Evidence |
|---|---|---|
| "Household Readiness Cabinet" — bone paper, ruled cards, stamps, mono metadata, warm surface | Pass | All screens use tokens only (`tokens.css`): paper `#F3EEE2`, card `#FBF8F0`, ink `#1C2521`, signal accent, 2 px rubber-stamp borders; no new colours/fonts outside tokens |
| Typography — Fraunces display, Archivo UI, IBM Plex Mono data | Pass | Local Fontsource bundles; display-xl 56/60 (40/44 mobile), display 40/44, h1 32, h2 24, h3 19, body 16/24, labels 12 uppercase, mono 12/18; no text below 12 px |
| No purple, gradients, glass, glowing/blurred shadows, sparkle icons or emoji | Pass | CSS has only flat washes and `--shadow-1: 0 1px 0`; no `gradient`/`backdrop-filter`; stamps use words, no emoji in UI |
| No generic SaaS dashboard, sidebar, KPI-card row, charts, bento or centered three-card hero | Pass | Landing is editorial hero + ruled demo card + logbook steps + stamp strip; Cabinet is a 2-up (3-up ≥1440) paper drill board with quiet counts; Proof is ruled evidence tables |
| Shape language — 2 px cards/sheets, 4 px buttons/inputs/chips, full round only for mic dot/circle | Pass | Cards `radius-card: 2px`, controls 4px, role chips/chips 4px; only the 64 px hold-to-talk mic circle is round |
| Copy — plain, specific, no marketing adjectives/exclamation marks | Pass | Tagline, demo note, empty states, error text and refusal copy follow the copy bank; no "revolutionary/AI magic/seamless" |
| Real product data, demo labelled synthetic | Pass | Demo banner on all demo screens; landing demo card says synthetic + real connectors; no placeholder lorem/fake KPI values |
| Each screen answers: state, next action, evidence | Pass | Cabinet readiness line + drill cards; drill sheet verdicts/evidence/fixes; Ask stamped answer+citation; Proof metrics+links; Vault source/Box IDs; card print footer |

### Hierarchy, typography, spacing, composition, density

| Item | Result | Evidence |
|---|---|---|
| One `h1` and logical headings per page | Pass | Audit across all 8 routes × 4 widths: exactly one `h1` per page, h2/h3 section order intact |
| Clear hierarchy (display → lede → section rule → card → metadata) | Pass | Display lines at top of Landing/Cabinet/Drill/Ask; section rules separate blocks; mono metadata subordinate |
| Generous landing/cabinet headers, compact ruled rows on drill/proof | Pass | Drill requirements are ruled logbook rows; Proof uses compact tables; Cabinet cards breathe |
| Long-form measure and spacing scale | Pass | Body/lede max-width ~60–68ch; spacing uses 4/8/12/16/24/32/48/64 tokens |
| No double-gap stacking or inherited margin conflicts | Pass | Removed old `.stack > * + *` double margin; flex gap drives stacks; card meta aligned right |

### Colour and contrast (WCAG AA)

Computed ratios from token hex values:

| Pair | Ratio | Use |
|---|---|---|
| ink on paper | 13.58:1 | body text |
| ink on card | 14.81:1 | card text |
| ink-soft on paper | 6.21:1 | secondary text |
| ink-soft on card | 6.77:1 | secondary card text |
| card on signal-deep | 5.93:1 | primary buttons |
| pine on pine-wash | 6.31:1 | MET stamp |
| red on red-wash | 6.57:1 | UNMET stamp |
| amber on amber-wash | 4.71:1 | UNKNOWN stamp |
| blue on paper | 6.87:1 | links / focus ring |

- Status is never colour alone: every stamp carries a word (`MET`, `UNMET`, `UNKNOWN`, `NOT READY`,
  `READY`, `WATCH`, `URGENT`, `OWNER ONLY`, etc.) plus border and wash.
- `--ink-faint` appears only on the non-essential “—” role-matrix glyph (text alternative “No” is
  read); `--signal` is used only for a border accent / mic recording fill, never small body text.

### Components, states and polish

| Item | Result | Evidence |
|---|---|---|
| Shared primitives consistent | Pass | `TopBar`, `Wordmark`, `Mark`, `RoleChip`, `DrillCard`, `Banner`, `RoleMatrix`, `Button`/`ButtonLink`, `Field`, `Disclosure`, `Stamp`, `EvidenceChip`, `RequirementRow`, `PaperCard`, `MicButton`, `VoiceWave`, `VoiceFixPanel`, `AnswerCard` |
| Hover / active / focus / disabled states | Pass | Primary hover ink, secondary hover paper-deep, active 1 px press (disabled on reduced motion), visible 2 px blue focus ring, disabled opacity + not-allowed; quiet links underline on hover |
| Loading states | Pass | Cabinet paper skeletons + status text; drill/ask/proof/vault/card loading copy; `aria-busy` on drill requirement sheet while running + “Checking each requirement…” live status |
| Empty states | Pass | First-run cabinet copy, empty owner inbox, empty vault, unanswered drill sheet, proof pending values (no fake data), no-contact card copy |
| Error / degraded states | Pass | Error banners with retry (Landing/Proof), typed validation errors, degraded connector banner naming services + what still works, watch failure warning with last successful run, Ask unavailable/refusal cards; T22 local controlled checks + `evidence/failure-states.md` |
| Success / status feedback | Pass | Notices with `role="status"`: fix saved + diff, report filed to Box filenames, answer saved, TTS fallback note, watch count |
| Paper trail / evidence presentation | Pass | Evidence chip shows Box file + mono quote; `Why?` disclosures show Jev/Pinecone/Box/rule hits; proof tables cite evidence files in the public repo |

### Responsive and mobile

| Width | Result | Evidence |
|---|---|---|
| 320×568 | Pass | All 8 screens: `scrollWidth <= clientWidth`, 0 overflowing elements after wrapping long sample stamps; no unlabeled controls; mic 64 px circle fits with wrap |
| 390×844 | Pass | Refreshed screenshots; top bar wraps cleanly; tables stack; drill cards 1-up; proof scope summary concise |
| 768×1024 | Pass | All 8 screens 0 overflow (Vault upload row field min-width fix verified); 2-up drill board; tables retain desktop layout ≥640 |
| 1440×900 | Pass | Refreshed screenshots; cabinet 3-up; page max-width 1200 with 32 px gutters |
| Touch targets ≥44 px | Pass | Measured at 390: demo buttons 44, top-bar Owner/Sitter/Ask/Sign out 44, nav links 50, Ask input 44, chip 44, hold-to-talk mic 64×64 |
| Tables stack into cards under 640 | Pass | Proof and role-matrix tables switch to labelled stacked cards (`data-label`) below 640 |
| Print (`/card`) | Pass | Print media hides topbar and `no-print` actions (`display:none`), flattens card border to 0, white background, page margin set |

### Accessibility and keyboard

| Item | Result | Evidence |
|---|---|---|
| Document language, viewport, landmarks | Pass | `<html lang="en">`, viewport meta, `header`/`nav`/`main#main-content`/`footer`; one `main` and one `h1` per screen |
| Skip link | Pass | First Tab stop is “Skip to content” (2 px blue outline); Enter navigates to `#main-content` |
| Focus visibility | Pass | Keyboard Tab to primary button shows `outline-style: solid`, `2px`, rgb(38,84,124); inputs/selects/textareas/summaries share the ring |
| Labelled controls | Pass | Audit found 0 unlabeled interactive controls at all widths; form fields wrapped by labels or `aria-label` (question input, category/visibility, role selects, file input, answer textarea, role selects) |
| Answer / transcript / status announcements | Pass | `AnswerCard` articles `aria-live="polite"`; `VoiceFixPanel` has a polite status announcing transcript ready (plus transcription status/error `role=status/alert`); Ask status `role="status"`; banners `role=status` or `role=alert`; drill running notice live |
| Mic accessibility | Pass | 64 px circular button with mic glyph, `aria-label` (“Hold to record your answer” / “Recording — release to stop”), `aria-pressed`, pointer hold + Space/Enter hold, separate visible “Toggle record” button for toggle/screen-reader mode, visible state label, live “Hold to talk, or type your question.” and error fallback to typing |
| Screen-reader text alternatives | Pass | Role matrix marks include sr-only Yes/Partly/No text; `Mark` SVG `aria-hidden`; `VoiceWave` aria-hidden; card sheet has `aria-label`; tables have captions/headers |
| Decorative mark | Pass | Inline `Mark` SVG is `aria-hidden="true"` with `focusable="false"`; favicon/OG alt text present in meta |
| No raw HTML injection | Pass | React text rendering only; no `dangerouslySetInnerHTML`/`innerHTML`/`eval` in `web/src` (asserted in `tests/security.test.ts`) |

### Motion and reduced motion

| Item | Result | Evidence |
|---|---|---|
| Functional motion only (stamp-in 180 ms, answer settle 180 ms, waveform only while recording) | Pass | No looping decorative animation, no confetti/glow; durations use 120/180/260 tokens |
| `prefers-reduced-motion: reduce` | Pass | Computed: `.stamp-tilt` transform `none`, `html { scroll-behavior: auto }`, `.stamp-verdict` animation-name `none` / duration `0s`, transitions/animations disabled globally; waveform stops animating |
| No autoplay audio | Pass | TTS only on explicit Play / Read aloud click; browser voice fallback note shown on failure |

### Polish changes made in T24

1. `AnswerCard`: `aria-live="polite"` on answered and refused cards so answers are announced.
2. `VoiceFixPanel`: visually hidden polite status announces a ready transcript; `role="group"` on panel.
3. `Ask`: chip row is a labelled `role="group"`; mic is now the designed **64 px circle** (ink field,
   hand-drawn 1.7 px mic glyph, signal fill while recording) with a visible “Hold to talk” /
   “Release to stop” label; keyboard/pointer/toggle behaviours unchanged; visible toggle remains.
4. `DrillRun`: live “Checking each requirement against the book…” status while running and
   `aria-busy={running}` on the requirement sheet.
5. `Proof`: scope summary server-side condensed to `0 leaks / 114 attempts · 0 failures` (no more raw
   probe lines in the card); `0 leaks` metric row preserved.
6. Landing: long sample stamps wrap inside their border at 320 px (no horizontal overflow).
7. Touch targets: top-bar buttons/nav links, demo switcher buttons, selects and inputs now ≥44 px on
   mobile (previously some 36–40 px); verified at 390 with no overflow.
8. Group semantics on Cabinet counts/drill board and Ask chip row.

### Verification

- `pnpm build` and `pnpm typecheck` pass; full test suite 169 passing at review time.
- Headless Chrome audit on `1dfc268`: all 8 screens at 320/390/768/1440 passed overflow, single-h1,
  `main`, skip link, labelled-control and alt checks; 0 console errors (the expected logged-out
  `/api/me` 401 network log is excluded as it is the auth probe, not a script error).
- Refreshed screenshots (390 / 1440): `docs/screenshots/{landing,cabinet,drill,ask,people,vault,proof,card}-{390,1440}.png`.
- T22 controlled failure screenshots remain under `docs/screenshots/t22-*.png`; identity sheet
  `docs/screenshots/identity.png`.

### Known notes / deliberate choices

- No dark theme: DESIGN specifies one warm paper direction; tokens are centralised if one is ever added.
- Loading states use paper skeletons on Cabinet and plain status text elsewhere to avoid layout noise.
- The hold-to-talk mic is a circle per DESIGN; the visible label and separate Toggle record button are
  kept for keyboard/screen-reader users rather than relying on press-and-hold alone.
- Tables intentionally become cards below 640 px rather than shrinking text below 12 px.
