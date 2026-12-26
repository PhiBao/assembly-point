#!/usr/bin/env bash
# Service entrypoint for the Assembly Point Sprite (and local production runs).
# Loads the gitignored .env if present; never prints values.
set -euo pipefail
APP_DIR="${APP_DIR:-$(cd "$(dirname "$0")/.." && pwd)}"
cd "$APP_DIR"
mkdir -p "${DATA_DIR:-$APP_DIR/data}"
exec node --env-file-if-exists="$APP_DIR/.env" --import tsx server/src/index.ts
