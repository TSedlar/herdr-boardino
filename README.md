# boardino

The local Herdr Jira board package.

<table>
  <tr>
    <td colspan="2" align="center">
      <a href="docs/boardino.png"><img src="docs/boardino.png" alt="Boardino in Herdr with an agent chat, Jira details, and the board strip" width="840"></a>
      <br><strong>Boardino workspace</strong>
    </td>
  </tr>
  <tr>
    <td align="center" valign="top">
      <a href="docs/boardino-agent-picker.png"><img src="docs/boardino-agent-picker.png" alt="Agent picker above the agent count, with live session names and statuses" width="410"></a>
      <br><strong>Agent picker</strong>
    </td>
    <td align="center" valign="top">
      <a href="docs/boardino-search.png"><img src="docs/boardino-search.png" alt="Global search results with an arrow from the popup to the magnifying glass" width="410"></a>
      <br><strong>Global search</strong>
    </td>
  </tr>
</table>

## Requirements

Install these on the host that runs Herdr commands. For Windows Herdr with WSL
terminals, use your WSL distro.

- **Herdr desktop and Python 3** run the layout and its helper.
- **GitHub CLI (`gh`)** downloads the private package and searches for pull
  requests. On Ubuntu or Debian, run `sudo apt update && sudo apt install gh`.
  Sign in with `gh auth login --hostname github.com --web`. [GitHub CLI installation options](https://github.com/cli/cli#installation)
- **Atlassian CLI (`acli`)** reads Jira boards and issues and posts comments.
  Install it with the commands below, then sign in with `acli jira auth login --web`.
  [Atlassian CLI installation options](https://developer.atlassian.com/cloud/acli/guides/install-acli/)

For ACLI on Ubuntu or Debian, this downloads the official binary for x86-64
or ARM64 and installs it on the system PATH.

```bash
(
  set -e
  arch="$(dpkg --print-architecture)"
  case "$arch" in
    amd64|arm64) ;;
    *) echo "See the Atlassian install guide for $arch." >&2; exit 1 ;;
  esac
  acli_download="$(mktemp)"
  trap 'rm -f -- "$acli_download"' EXIT
  curl -fsSL "https://acli.atlassian.com/linux/latest/acli_linux_${arch}/acli" -o "$acli_download"
  sudo install -m 0755 "$acli_download" /usr/local/bin/acli
)
acli jira auth login --web
```

## Install

Run this on the machine that runs Herdr commands. For Windows Herdr with WSL
terminals, run it from WSL. Use a GitHub CLI login with access to this private repo.

```bash
(set -o pipefail; gh api --hostname github.com -H 'Accept: application/vnd.github.raw+json' 'repos/TSedlar/herdr-boardino/contents/install.sh?ref=main' | bash)
```

If you have multiple Herdr installs, set `HERDR_APP_CONFIG_DIR` before running it.
Select the **boardino** layout in Herdr after installation. For GitHub PR search, set
`"org"` to your GitHub organization in `~/.config/boardino/config.json`.

Re-running the installer updates the package, backs up a changed layout, and
preserves existing board settings, chats, and artifacts. See [AGENTS.md](AGENTS.md)
for host setup and verification.

## Configure Jira boards

A fresh install starts with an empty Jira board list. Local boards work immediately.
To show a Jira board, edit `~/.config/boardino/jira-boards.json` and replace the
example project, board ID, site, and JQL with yours.

```json
{
  "default": "team",
  "boards": [{
    "id": "team",
    "name": "Team board",
    "project": "TEAM",
    "boardId": "123",
    "url": "https://example.atlassian.net/jira/software/projects/TEAM/boards/123",
    "jql": "project = TEAM ORDER BY Rank ASC",
    "columns": [
      { "id": "todo", "name": "To Do", "categories": ["new"], "transitionStatus": "To Do" },
      { "id": "doing", "name": "In Progress", "categories": ["indeterminate"], "transitionStatus": "In Progress" },
      { "id": "done", "name": "Done", "categories": ["done"], "transitionStatus": "Done" }
    ]
  }]
}
```

## Features

It contains the `boardino` layout, the Jira board strip, the native Jira issue
details pane, the rich item dashboard tab, the agent switcher footer, the
authenticated Jira helper, and the board configuration. Windows Herdr loads the mods as
separate runtime modules because that is how Herdr layouts compose panels; this
directory is the single release bundle for them.

Use **Create Board** in the board picker for a host-local board with To Do,
In Progress, and Done lanes. Give it a name and a ticket ID such as `DOC`, and its
items are numbered `DOC-1`, `DOC-2`, and so on. Leave the ticket ID empty to use
letters from the board name. Use **+ Card** in a lane to add an item.

Local items open in the same details pane as Jira items, with a status, type,
priority, assignee, due date, description, comments, chats, and a dashboard.
**Edit** changes the details or deletes the item. Drag a card, or pick a status in
the pane, to move it. Right-click a local board to change its name or ticket ID, or
to delete it. Changing the ticket ID renumbers its items and keeps their chats and
artifacts. Right-clicking a Jira board can remove it from the local picker without
changing Jira.

Local boards are stored in `~/.config/boardino/data/local-boards.json`. Agents and
scripts can use the same commands for local and Jira items:

```bash
boardino view --key DOC-1 --json
boardino comment --key DOC-1 --body "Outline is ready"
boardino transition --key DOC-1 --status "In Progress"
```

`boardino item create --board DOC --title "..."` adds a local item, and
`boardino item update --key DOC-1 --priority High` changes one.

Boardino caches each board overview locally and keeps stale cards visible while
the next refresh runs. The overview uses one bulk Jira search; parent links for
subtasks are hydrated afterward, and full issue details are fetched only when an
item is opened.

Open the dashboard from an item’s details pane to see linked agent chats and
Boardino artifacts. Select an artifact from the dashboard’s **Boardino Artifacts**
section to open it in its own closable tab. Artifacts that a linked Claude or Codex chat publishes
(Claude artifacts and configured artifact services) are listed without being
registered. Headless Chrome or Chromium draws HTML artifacts for the preview,
including working links.
One with no HTML on this machine offers Open in browser instead. Artifacts are intentionally stored locally by Boardino
rather than as Jira attachments:

Chat records retain the native agent session ID when Boardino can find it. Closing
an agent tab therefore leaves a resumable chat entry in the dashboard; clicking
it uses `codex resume <id>` or `claude --resume <id>` instead of starting a new
conversation.

New agent chats start with the item's context as an unsent draft, followed by a
blank line, `---`, and another blank line. Type your message there and press Enter to send both.
If the agent asks a startup question first, the draft appears once you answer.

Close a chat tab with **×** and reopen it from **Agent Chats**. Click the agent
count in the footer to search and switch between running agents.
Use **+** at the end of the dashboard tab row to start a terminal or agent
session in that dashboard. Right-click an embedded agent terminal for pane controls.
Right-click a dashboard or the Proactive Agents page to split it right or down.
A split session shows its pane count in the tab, such as **(2)**.
Use **Toggle Board** beside the agent count to hide or show the board strip.

### Proactive Agents

**Proactive Agents** in the footer opens a dashboard of agents you define. Each
has a role (its standing instructions), an optional task, and either Claude Code
or Codex to run it. An agent can run its task:

- when you click **Run now**
- on a schedule: every few minutes or hours, daily, or on weekdays
- when a Jira item is added to a board or changes status, or a pull request asks for your review

Runs start in background terminals and never take over your screen. The footer
shows how many are working, finished, or need you, and a notification opens the
chat. Select an agent to see its chats; each opens as a tab, and **+** starts a new one.

Schedules and checks run only while Herdr is open. A schedule missed while it was
closed runs once when it opens. Jira and GitHub are checked at most every five
minutes, without using a model, and the first check only records what is already there.
GitHub checks need the `gh` CLI. An agent whose last automatic run is still going, or needs
you, waits. Its next automatic run closes the previous finished terminal unless you
replied to it or have it open; the chat stays in the list and can be resumed.

An agent works in its own folder under `~/.config/boardino/agents` unless you choose
one. Claude Code or Codex may ask you to trust a folder on the first run, and your
usual permission settings apply. Deleting an agent ends its chats but keeps its folder.

The magnifying glass next to the Proactive Agents item searches recent saved Claude Code
and Codex conversations, Jira issues, and local items. Enter a query and
press Enter or click **Search**. Toggle **Regex** to use a case-insensitive pattern.
Use **All**, **Chats**, **Epics**, **Tickets**, and **Tasks** to filter results.
Text queries use Jira's search index. Jira regex checks keys, titles, and
descriptions on up to 100 recently updated issues.

```sh
~/.config/boardino/bin/boardino artifact create \
  --key DOC-123 --kind document --title "Design notes" \
  --url "https://..."
```

The generic package has no company-specific integrations. A local, unbundled
`~/.config/boardino/data/local.json` may add `artifactActions` commands. The
viewer exports a self-contained zip first and substitutes `{artifactId}`,
`{artifactKey}`, `{artifactTitle}`, and `{artifactZip}` into the configured
command. Add your service's URL prefix to `artifactUrlPrefixes` to discover
published artifacts automatically. `config/local.example.json` shows both settings.

## License

Boardino is licensed under the [Apache License, Version 2.0](LICENSE).
The bundled Herdr tab bar and icon notices are in [mods/boardino-tabs](mods/boardino-tabs).
