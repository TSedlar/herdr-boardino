#!/usr/bin/env bash
set -euo pipefail

# When run from stdin, download the rest of the private package first.
if [[ -z "${BASH_SOURCE[0]:-}" ]]; then
    package_tmp="$(mktemp -d)"
    trap 'rm -rf -- "$package_tmp"' EXIT
    gh api --hostname github.com repos/TSedlar/herdr-boardino/tarball/main > "$package_tmp/boardino.tar.gz"
    tar -xzf "$package_tmp/boardino.tar.gz" --strip-components=1 -C "$package_tmp"
    bash "$package_tmp/install.sh"
    exit
fi

PACKAGE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BOARDINO_CONFIG="$HOME/.config/boardino"
LEGACY_CONFIG="$HOME/.claude/herdr"

APP_CONFIG="${HERDR_APP_CONFIG_DIR:-}"
if [[ -z "$APP_CONFIG" ]]; then
    candidates=()
    for candidate in "$HOME/.config/herdr-app" /mnt/c/Users/*/.config/herdr-app; do
        [[ ! -d "$candidate" ]] || candidates+=("$candidate")
    done
    if (( ${#candidates[@]} != 1 )); then
        echo "Set HERDR_APP_CONFIG_DIR to the config directory of the Herdr desktop you want to update." >&2
        exit 1
    fi
    APP_CONFIG="${candidates[0]}"
fi

mkdir -p "$APP_CONFIG/layouts" "$APP_CONFIG/mods" "$BOARDINO_CONFIG/bin"
cp "$PACKAGE_DIR"/bin/boardino "$PACKAGE_DIR"/bin/boardino_*.py "$BOARDINO_CONFIG/bin/"

# Existing chats and artifacts can contain absolute paths. Keep them in place.
if [[ ! -e "$BOARDINO_CONFIG/jira-boards.json" && ! -L "$BOARDINO_CONFIG/jira-boards.json" ]]; then
    if [[ -f "$LEGACY_CONFIG/jira-boards.json" ]]; then
        ln -s "$LEGACY_CONFIG/jira-boards.json" "$BOARDINO_CONFIG/jira-boards.json"
    else
        cp "$PACKAGE_DIR/config/jira-boards.json" "$BOARDINO_CONFIG/jira-boards.json"
    fi
fi
if [[ -d "$LEGACY_CONFIG/boardino" && ! -e "$BOARDINO_CONFIG/data" && ! -L "$BOARDINO_CONFIG/data" ]]; then
    ln -s "$LEGACY_CONFIG/boardino" "$BOARDINO_CONFIG/data"
fi

installed_layout="$APP_CONFIG/layouts/boardino.json"
if [[ -f "$installed_layout" ]] && ! cmp -s "$PACKAGE_DIR/layouts/boardino.json" "$installed_layout"; then
    backup="$(mktemp "$installed_layout.backup.XXXXXX")"
    cp "$installed_layout" "$backup"
    echo "Saved existing layout to $backup"
fi
cp "$PACKAGE_DIR/layouts/boardino.json" "$APP_CONFIG/layouts/boardino.json"
cp -R "$PACKAGE_DIR/mods/boardino-board-strip" "$APP_CONFIG/mods/"
cp -R "$PACKAGE_DIR/mods/boardino-issue-pane" "$APP_CONFIG/mods/"
cp -R "$PACKAGE_DIR/mods/boardino-dashboard" "$APP_CONFIG/mods/"
cp -R "$PACKAGE_DIR/mods/boardino-tabs" "$APP_CONFIG/mods/"
# Herdr watches for new mod scripts, so install the no-auto-placement manifest first.
mkdir -p "$APP_CONFIG/mods/boardino-status"
cp "$PACKAGE_DIR/mods/boardino-status/mod.json" "$APP_CONFIG/mods/boardino-status/mod.json"
cp "$PACKAGE_DIR/mods/boardino-status/main.js" "$APP_CONFIG/mods/boardino-status/main.js"
echo "Installed boardino into $APP_CONFIG"
