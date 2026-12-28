#!/usr/bin/env bash
set -euo pipefail

PACKAGE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_CONFIG="${HERDR_APP_CONFIG_DIR:-$HOME/.config/herdr-app}"
HERDR_CONFIG="${HERDR_CONFIG_DIR:-$HOME/.claude/herdr}"

mkdir -p "$APP_CONFIG/layouts" "$APP_CONFIG/mods" "$HERDR_CONFIG/bin"
cp "$PACKAGE_DIR/layouts/boardino.json" "$APP_CONFIG/layouts/boardino.json"
cp -R "$PACKAGE_DIR/mods/boardino-board-strip" "$APP_CONFIG/mods/"
cp -R "$PACKAGE_DIR/mods/boardino-issue-pane" "$APP_CONFIG/mods/"
cp -R "$PACKAGE_DIR/mods/boardino-dashboard" "$APP_CONFIG/mods/"
# Herdr watches for new mod scripts, so install the no-auto-placement manifest first.
mkdir -p "$APP_CONFIG/mods/boardino-status"
cp "$PACKAGE_DIR/mods/boardino-status/mod.json" "$APP_CONFIG/mods/boardino-status/mod.json"
cp "$PACKAGE_DIR/mods/boardino-status/main.js" "$APP_CONFIG/mods/boardino-status/main.js"
cp "$PACKAGE_DIR"/bin/boardino "$PACKAGE_DIR"/bin/boardino_*.py "$HERDR_CONFIG/bin/"
cp "$PACKAGE_DIR/config/jira-boards.json" "$HERDR_CONFIG/jira-boards.json"

echo "Installed boardino into $APP_CONFIG"
