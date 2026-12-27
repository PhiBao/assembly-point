#!/usr/bin/env bash
# Zero-key scan (D6 / T21): proves no provider credential lives in the repo, local .env or Sprite env.
# Prints counts and file names only — never values. Exit code 0 only when every count is zero.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
export PATH="$HOME/.fly/bin:$PATH"
FLY="${FLY:-$HOME/.fly/bin/fly}"
SPRITE="${SPRITE:-assembly-point}"
ORG="${ORG:-kiter}"

PROVIDER_PREFIX_RE='(BOX|PINECONE|DEEPGRAM|OLLAMA|TYPESAFE|JEV|AGENTMAIL|OPENROUTER|OPENAI|ANTHROPIC|WORKOS)_[A-Z0-9_]*'
FORBIDDEN_SUFFIX_RE='(_API_KEY|_ACCESS_TOKEN|_REFRESH_TOKEN|_PRIVATE_KEY|_CLIENT_SECRET|_SECRET|_TOKEN|_PASSWORD|_KEY)$'
ALLOWED_LOCAL_RE='^(SESSION_SECRET|WORKOS_COOKIE_PASSWORD|WATCH_TOKEN)$'
ASSIGN_RE="(^|[^A-Za-z0-9_])${PROVIDER_PREFIX_RE}${FORBIDDEN_SUFFIX_RE}[[:space:]]*=[[:space:]]*[\"']?[^\"'#[:space:]]"
SECRET_TOKEN_RE='(sk|fm2)_(live|test|proj)_[A-Za-z0-9_-]{12,}|sk-[A-Za-z0-9]{20,}|fm2_[A-Za-z0-9]{12,}|AKIA[0-9A-Z]{16}'

# 1. No tracked .env files (except the value-free .env.example).
TRACKED_ENV="$(git ls-files | grep -E '(^|/)\.env($|\.)' | grep -vE '(^|/)\.env\.example$' || true)"
TRACKED_ENV_COUNT="$(printf '%s' "$TRACKED_ENV" | grep -c . || true)"
if [ "$TRACKED_ENV_COUNT" -gt 0 ]; then
  echo "tracked env files: $TRACKED_ENV_COUNT"
  printf '%s\n' "$TRACKED_ENV"
fi

# 2. Secret-like values or forbidden provider credential assignments in tracked repo files.
#    tests/ holds synthetic placeholders (e.g. fake strings used to test redaction/key guards) and is excluded.
FILES_TMP="$(mktemp)"
trap 'rm -f "$FILES_TMP"' EXIT
git ls-files | grep -vE '^(tests/|docs/screenshots/|fixtures/|evidence/)' > "$FILES_TMP"
FILE_COUNT="$(wc -l < "$FILES_TMP" | tr -d ' ')"
PATTERN_HITS="$(xargs -a "$FILES_TMP" grep -nE "$SECRET_TOKEN_RE" 2>/dev/null || true)"
ASSIGN_HITS="$(xargs -a "$FILES_TMP" grep -nE "$ASSIGN_RE" 2>/dev/null | grep -vE "(SESSION_SECRET|WORKOS_COOKIE_PASSWORD|WATCH_TOKEN)[[:space:]]*=" || true)"
PATTERN_COUNT="$(printf '%s' "$PATTERN_HITS" | grep -c . || true)"
ASSIGN_COUNT="$(printf '%s' "$ASSIGN_HITS" | grep -c . || true)"

# 3. Local gitignored .env: variable names only, never values.
LOCAL_ENV_BAD=0
if [ -f .env ]; then
  LOCAL_ENV_BAD="$(grep -vE '^[[:space:]]*#' .env | sed -E 's/^[[:space:]]*(export[[:space:]]+)?//' | cut -d= -f1 | grep -E "^${PROVIDER_PREFIX_RE}${FORBIDDEN_SUFFIX_RE}" | grep -vE "$ALLOWED_LOCAL_RE" | grep -c . || true)"
fi

# 4. Sprite environment: evaluate names inside the Sprite; only the count comes back, never values.
SPRITE_SCRIPT='const allow=new Set(["SESSION_SECRET","WORKOS_COOKIE_PASSWORD","WATCH_TOKEN"]);const pre=["BOX_","PINECONE_","DEEPGRAM_","OLLAMA_","TYPESAFE_","JEV_","AGENTMAIL_","OPENROUTER_","OPENAI_","ANTHROPIC_","WORKOS_"];const suf=/(_API_KEY|_ACCESS_TOKEN|_REFRESH_TOKEN|_PRIVATE_KEY|_CLIENT_SECRET|_SECRET|_TOKEN|_PASSWORD|_KEY)$/i;const bad=Object.keys(process.env).filter(k=>!allow.has(k)&&pre.some(p=>k.startsWith(p))&&suf.test(k));console.log(JSON.stringify({count:bad.length}));'
SPRITE_OUT="$("$FLY" sprites exec -o "$ORG" -s "$SPRITE" --timeout 60s -- sh -lc "node -e '$SPRITE_SCRIPT'" < /dev/null 2>/dev/null)" || {
  echo "zero-keys.sh: could not read Sprite environment (fly sprites exec failed)" >&2
  exit 2
}
SPRITE_BAD="$(printf '%s' "$SPRITE_OUT" | sed -n 's/.*"count":\([0-9][0-9]*\).*/\1/p')"
if [ -z "$SPRITE_BAD" ]; then
  echo "zero-keys.sh: unexpected Sprite environment response" >&2
  exit 2
fi

# 5. Git history scan (T30): no tracked .env history except .env.example, and no real provider-secret
#    token/assignment patterns in historical diffs (synthetic tests/docs/evidence/fixtures excluded).
HISTORY_ENV_COUNT="$(git log --all --name-only --pretty=format: | sort -u | grep -E '(^|/)\.env($|\.)' | grep -vE '(^|/)\.env\.example$' | grep -c . || true)"
HISTORY_PATTERN_COUNT="$(git log --all -p -- . ':(exclude)tests/**' ':(exclude)docs/**' ':(exclude)evidence/**' ':(exclude)fixtures/**' 2>/dev/null | grep -cE "$SECRET_TOKEN_RE" || true)"
HISTORY_ASSIGN_COUNT="$(git log --all -p -- . ':(exclude)tests/**' ':(exclude)docs/**' ':(exclude)evidence/**' ':(exclude)fixtures/**' 2>/dev/null | grep -E "$ASSIGN_RE" | grep -vE "(SESSION_SECRET|WORKOS_COOKIE_PASSWORD|WATCH_TOKEN)[[:space:]]*=" | grep -c . || true)"

REPO_BAD=$((TRACKED_ENV_COUNT + PATTERN_COUNT + ASSIGN_COUNT))
HISTORY_BAD=$((HISTORY_ENV_COUNT + HISTORY_PATTERN_COUNT + HISTORY_ASSIGN_COUNT))
TOTAL=$((REPO_BAD + LOCAL_ENV_BAD + SPRITE_BAD + HISTORY_BAD))

echo "zero-key scan (D6 / T21 + T30 history scan)"
echo "root: $ROOT"
echo "tracked files scanned (excluding tests/ synthetic placeholders, fixtures, evidence, screenshots): $FILE_COUNT"
echo "tracked env files: $TRACKED_ENV_COUNT"
echo "repo secret-pattern hits: $PATTERN_COUNT"
echo "repo forbidden env assignments: $ASSIGN_COUNT"
echo "history tracked env files (excluding .env.example): $HISTORY_ENV_COUNT"
echo "history secret-pattern hits (excluding tests/docs/evidence/fixtures): $HISTORY_PATTERN_COUNT"
echo "history forbidden env assignments: $HISTORY_ASSIGN_COUNT"
echo "local .env forbidden provider vars: $LOCAL_ENV_BAD"
echo "sprite forbidden provider vars: $SPRITE_BAD"
echo "forbidden provider keys: $TOTAL"
if [ "$TOTAL" -eq 0 ]; then
  echo "PASS"
  exit 0
fi
echo "FAIL"
echo "note: tests/ synthetic placeholders are excluded; inspect hits above without printing values."
exit 1
