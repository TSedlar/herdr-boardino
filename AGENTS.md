# Install Boardino on a Herdr host

When asked to put `TSedlar/herdr-boardino` into someone's Herdr files, install this package on the machine running the Herdr desktop app. A request sent from a phone can target the existing desktop host if the agent has access to it. The package does not need to be installed in the phone's files.

## Find the host and its configuration

1. Use an authenticated checkout of the private `TSedlar/herdr-boardino` repository. Confirm which Herdr desktop instance the user wants to change.
2. Find the active desktop app's config directory. For Windows Herdr running WSL terminals, run the installer from WSL and pass the Windows config directory as a mounted path (for example, `/mnt/c/Users/<WindowsUser>/.config/herdr-app`). Respect a custom app config directory. For a native Linux install, the default app directory is `$HOME/.config/herdr-app`. The installer's built-in Windows path is specific to the original setup, so pass `HERDR_APP_CONFIG_DIR` explicitly.
3. Keep the helper on the machine and under the user that Herdr uses to run commands. The mods call `~/.claude/herdr/bin/boardino` using Herdr's runtime home, so on the Windows/WSL setup use the WSL user's home. Confirm Python 3 and Atlassian CLI (`acli`) are available in that environment. The CLI needs its own Jira login and access to the configured boards. Use `ACLI` in the helper's runtime environment if the binary isn't on its PATH.
4. Check the target app's layout dependencies before switching. This repository bundles the `boardino-*` mods listed in `manifest.json`. The layout and mods also reference existing Herdr modules and assets, including `strip-tabs`, `stage`, `workspace-chrome`, and `board-strip` icons. Check the target app's `mods/` directory against `layouts/boardino.json` and the Boardino mod imports and asset paths. Report any missing dependency instead of silently replacing the user's other layouts.

## Install and verify

Inspect existing Boardino files before running the installer. It copies the packaged layout, mods, helper, and default board config over their installed paths. Save and reconcile any local edits to those files, especially `~/.claude/herdr/jira-boards.json`.

From the checkout on the host:

```sh
HERDR_APP_CONFIG_DIR="$boardino_app_dir" \
HERDR_CONFIG_DIR="$HOME/.claude/herdr" \
bash ./install.sh

"$HOME/.claude/herdr/bin/boardino" boards --json
"$HOME/.claude/herdr/bin/boardino" sync --board standup --json
```

Set `boardino_app_dir` to the verified app config directory first. The packaged configuration is an example. Use a board the user can access for the read-only sync check.

Select the `boardino` layout in the target app. If using the command line, call the executable for that same desktop instance (the Windows `herdr-app.exe` when the desktop is on Windows):

```sh
herdr-app do layout.switch '{"name":"boardino"}'
herdr-app status
```

Verify that the app loads the layout, the board shows Jira cards, and a card opens its issue details and dashboard. If there is an existing chat, open it from the dashboard and verify that its native terminal appears below the dashboard's tab row. Report which checks were possible on the host.

## Preserve machine-local state

Keep existing `~/.claude/herdr/boardino/chats.json`, `artifacts.json`, `discovered.json`, `pages/`, `exports/`, and `local.json` intact. They are intentionally outside Git. Existing agent conversations also depend on the agent's own saved sessions and any live Herdr Core terminals. A fresh install does not migrate those records, sessions, Jira credentials, or the company-specific artifact export action. If the user asks to migrate them, handle that separately and keep credentials and company-specific settings out of the repository.

Local boards, local cards, and Jira boards removed from the picker are stored in Herdr's shared state on the host under `boardino.localBoards`. Preserve that key when updating an installation.
