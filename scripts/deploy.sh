#!/usr/bin/env bash
# Deploy the current pushed main branch to the Assembly Point Sprite.
# Steps: checkpoint -> pull in Sprite -> install/build -> restart service -> health check.
# Usage: ./scripts/deploy.sh   (commit + push first)
set -euo pipefail

export PATH="$HOME/.fly/bin:$PATH"
FLY="${FLY:-$HOME/.fly/bin/fly}"
ORG="${ORG:-kiter}"
SPRITE="${SPRITE:-assembly-point}"
APP_DIR="/home/sprite/assembly-point"

APP_URL="$("$FLY" sprites info -o "$ORG" "$SPRITE" --json | python3 -c 'import json,sys; print(json.load(sys.stdin)["url"])')"
LOCAL_HEAD="$(git rev-parse --short HEAD)"
echo "local HEAD: $LOCAL_HEAD"

echo "[1/4] checkpoint before deploy"
"$FLY" sprites checkpoint create -o "$ORG" -s "$SPRITE" --comment "pre-deploy $LOCAL_HEAD" --json | python3 -c 'import json,sys; d=json.load(sys.stdin); v=d.get("id") or d.get("checkpoint"); v=v.get("id") if isinstance(v,dict) else v; print("checkpoint:", v)'

echo "[2/4] fetch, install, build inside sprite"
"$FLY" sprites exec -o "$ORG" -s "$SPRITE" --timeout 10m -- sh -lc "
  set -e
  export PATH=\"\$HOME/.local/share/mise/shims:\$PATH\"
  cd '$APP_DIR'
  git fetch -q origin main
  git reset -q --hard origin/main
  git rev-parse --short HEAD > .commit
  pnpm install --frozen-lockfile >/tmp/ap-install.log 2>&1 || { tail -30 /tmp/ap-install.log; exit 1; }
  pnpm build >/tmp/ap-build.log 2>&1 || { tail -30 /tmp/ap-build.log; exit 1; }
  tail -2 /tmp/ap-build.log
"

echo "[3/4] restart http service"
"$FLY" sprites services restart -o "$ORG" "$SPRITE" http >/dev/null || "$FLY" sprites services start -o "$ORG" "$SPRITE" http >/dev/null

echo "[4/4] health check $APP_URL"
for i in $(seq 1 30); do
  BODY="$(curl -fsS --max-time 5 "$APP_URL/api/health" 2>/dev/null || true)"
  if [ -n "$BODY" ]; then
    echo "$BODY"
    echo "deployed $APP_URL"
    if [ "${SEED:-0}" = "1" ]; then
      echo "[seed] resetting the demo house inside the sprite"
      "$FLY" sprites exec -o "$ORG" -s "$SPRITE" --timeout 10m -- sh -lc "cd '$APP_DIR' && export PATH=\"\$HOME/.local/share/mise/shims:\$PATH\" && node --env-file-if-exists=.env --import tsx scripts/reset-demo.ts" | tail -2
    fi
    exit 0
  fi
  sleep 1
done
echo "health check failed after 30s" >&2
"$FLY" sprites services logs -o "$ORG" "$SPRITE" http --lines 40 2>&1 | tail -20 || true
exit 1
