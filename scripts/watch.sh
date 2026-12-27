#!/bin/sh
# Readiness watch runner — called by the Sprites automation `readiness-watch` (cron 0 13 * * * UTC)
# or manually inside the Sprite: `/bin/sh /home/sprite/assembly-point/scripts/watch.sh`.
# Reads WATCH_TOKEN from the environment or from the Sprite's .env, POSTs to the local
# loopback API, and writes the JSON result to evidence/watch-run.json. Never prints the token.
set -eu

APP_DIR="${APP_DIR:-$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)}"
WATCH_URL="${WATCH_URL:-http://127.0.0.1:${PORT:-8080}/api/watch/run}"
OUT="${WATCH_OUT:-$APP_DIR/evidence/watch-run.json}"

if [ -z "${WATCH_TOKEN:-}" ] && [ -f "$APP_DIR/.env" ]; then
  WATCH_TOKEN="$(sed -n 's/^WATCH_TOKEN=//p' "$APP_DIR/.env" | tail -n 1 | tr -d '\r' | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//")"
fi
if [ -z "${WATCH_TOKEN:-}" ]; then
  echo "watch.sh: WATCH_TOKEN is not configured" >&2
  exit 1
fi

mkdir -p "$(dirname -- "$OUT")"
TMP="$(mktemp "${TMPDIR:-/tmp}/ap-watch.XXXXXX")"
cleanup() { rm -f "$TMP"; }
trap cleanup EXIT INT TERM

HTTP="$(curl -sS --max-time 240 -o "$TMP" -w '%{http_code}' -X POST "$WATCH_URL" \
  -H "x-watch-token: $WATCH_TOKEN" -H 'content-type: application/json' --data '{}')" || {
  echo "watch.sh: request to the local watch API failed" >&2
  exit 1
}
if [ "$HTTP" != "200" ]; then
  echo "watch.sh: watch API returned HTTP $HTTP" >&2
  head -c 400 "$TMP" >&2 || true
  echo >&2
  exit 1
fi

mv "$TMP" "$OUT"
trap - EXIT INT TERM
echo "watch run saved to $OUT"
