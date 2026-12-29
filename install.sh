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

staged_mods="$(mktemp -d "$APP_CONFIG/.boardino-mods.XXXXXX")"
trap 'rm -rf -- "$staged_mods"' EXIT
for source in "$PACKAGE_DIR"/mods/boardino-*; do
    name="${source##*/}"
    target="$APP_CONFIG/mods/$name"
    if [[ -d "$target" ]]; then
        cp "$source/mod.json" "$target/mod.json"
        cp -R "$source/." "$target/"
    else
        # Publish a complete directory so the watcher never sees a mod without its manifest.
        cp -R "$source" "$staged_mods/$name"
        mv "$staged_mods/$name" "$target"
    fi
done

installed_layout="$APP_CONFIG/layouts/boardino.json"
if [[ -f "$installed_layout" ]] && ! cmp -s "$PACKAGE_DIR/layouts/boardino.json" "$installed_layout"; then
    backup="$(mktemp "$installed_layout.backup.XXXXXX")"
    cp "$installed_layout" "$backup"
    echo "Saved existing layout to $backup"
fi
cp "$PACKAGE_DIR/layouts/boardino.json" "$APP_CONFIG/layouts/boardino.json"
echo "Installed boardino into $APP_CONFIG"
