# Install Boardino on a Herdr host

When asked to put `TSedlar/herdr-boardino` into someone's Herdr files, install this package on the machine running the Herdr desktop app. A request sent from a phone can target the existing desktop host if the agent has access to it. The package does not need to be installed in the phone's files.

## Rules for repository changes

- Never hardcode machine-specific paths, home directories, usernames, drive
  letters, or install locations. Resolve paths from the runtime home, app
  configuration, relative package paths, or explicit environment overrides.
- Never commit sensitive data. Keep company-specific configuration, private
  hostnames and repository names, internal identifiers (including Jira account,
  board, project, queue, and issue IDs), credentials, and private work content in
  local configuration or data outside Git. Use fictional values in examples,
  fixtures, screenshots, captions, and commit messages.

## Find the host and its configuration

1. Use an authenticated checkout of the private `TSedlar/herdr-boardino` repository. Confirm which Herdr desktop instance the user wants to change.
2. Find the active desktop app's config directory. For Windows Herdr running WSL terminals, run the installer from WSL and pass the Windows config directory as a mounted path (for example, `/mnt/c/Users/<WindowsUser>/.config/herdr-app`). Respect a custom app config directory. For a native Linux install, the default app directory is `$HOME/.config/herdr-app`. The installer detects a single existing config directory. Set `HERDR_APP_CONFIG_DIR` to target a specific install.
3. Keep the helper on the machine and under the user that Herdr uses to run commands. The mods call `~/.config/boardino/bin/boardino` using Herdr's runtime home, so on the Windows/WSL setup use the WSL user's home. Confirm Python 3 and Atlassian CLI (`acli`) are available in that environment. The CLI needs its own Jira login and access to the configured boards. Use `ACLI` in the helper's runtime environment if the binary isn't on its PATH or in `~/bin`. GitHub PR search needs an authenticated `gh` and an `org` setting in `~/.config/boardino/config.json`.
4. Check the target app's layout dependencies before switching. This repository bundles the `boardino-*` mods listed in `manifest.json`, including the top tab bar. The layout and mods also reference existing Herdr modules and assets, including `stage`, `workspace-chrome`, and `board-strip` icons. Check the target app's `mods/` directory against `layouts/boardino.json` and the Boardino mod imports and asset paths. Report any missing dependency instead of silently replacing the user's other layouts.

## Install and verify

Inspect existing Boardino files before running the installer. It updates the layout, mods, and helper, backs up a changed layout, and preserves existing Jira board configuration. Save and reconcile any custom changes to the installed mods or helper. The [README](README.md#install) has a one-line install for hosts with authenticated GitHub CLI access.

For an existing `layout:boardino` keymap, update any `strip-tabs.panel-next`
and `strip-tabs.stage-toggle` actions to use the `boardino-tabs.` prefix.

From the checkout on the host:

```sh
HERDR_APP_CONFIG_DIR="$boardino_app_dir" bash ./install.sh

"$HOME/.config/boardino/bin/boardino" boards --json
```

Set `boardino_app_dir` to the verified app config directory first. Fresh installs start without Jira boards. Add a board the user can access using the example in the README, then run `"$HOME/.config/boardino/bin/boardino" sync --board <board-id> --json` for a read-only check.

Select the `boardino` layout in the target app. If using the command line, call the executable for that same desktop instance (the Windows `herdr-app.exe` when the desktop is on Windows):

```sh
herdr-app do layout.switch '{"name":"boardino"}'
herdr-app status
```

Verify that the app loads the layout, the board shows Jira cards, and a card opens its issue details and dashboard. If there is an existing chat, open it from the dashboard and verify that its native terminal appears below the dashboard's tab row. Report which checks were possible on the host.

## Preserve machine-local state

Keep the contents of `~/.config/boardino/data/` intact, including chats, artifacts, and local export settings. These files are outside Git. For installs previously stored in `~/.claude/herdr`, the installer links the existing board configuration and data into the new directory so absolute artifact paths still work. The PR lookup also reads the old org setting if the new config file is absent. Agent conversations depend on the agent's own saved sessions and any live Herdr Core terminals. Moving to a different host requires transferring state and signing into Jira and GitHub separately.

Local boards, local cards, and Jira boards removed from the picker are stored in Herdr's shared state on the host under `boardino.localBoards`. Preserve that key when updating an installation.
