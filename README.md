# boardino

The local Herdr Jira board package.

It contains the `boardino` layout, the Jira board strip, the native Jira issue
details pane, the rich item dashboard tab, the agent switcher footer, the
authenticated Jira helper, and the board configuration. Windows Herdr loads the mods as
separate runtime modules because that is how Herdr layouts compose panels; this
directory is the single release bundle for them.

Configure boards in the host-local Jira settings.

Use **Create Board** in the board picker for a host-local board with To Do,
In Progress, and Done lanes. Expand a lane and use **+ Card** to add work.
Click a local card to edit its title or drag it to change lanes. Right-click
a local board to delete it after confirmation. Right-clicking a Jira board
can remove it from the local picker without changing Jira.

Boardino caches each board overview locally and keeps stale cards visible while
the next refresh runs. The overview uses one bulk Jira search; parent links for
subtasks are hydrated afterward, and full issue details are fetched only when an
item is opened.

The dashboard tab is opened from an item’s details pane. It is designed to grow
with linked Herdr agent chats and Boardino artifacts. The dashboard owns an
internal Overview / Chats / Artifacts tab row; artifact previews stay inside
that dashboard pane. Artifacts that a linked Claude or Codex chat publishes
(claude.ai, an example artifact service) are listed without being registered. An HTML
artifact opens in its own closable tab: Herdr has no web view, so headless
Chrome or Chromium draws the page and the tab shows it, with working links.
One with no HTML on this machine offers Open in browser instead. Artifacts are intentionally stored locally by Boardino
rather than as Jira attachments:

Chat records retain the native agent session ID when Boardino can find it. Closing
an agent tab therefore leaves a resumable chat entry in the dashboard; clicking
it uses `codex resume <id>` or `claude --resume <id>` instead of starting a new
conversation.

Close a chat tab with **×** and reopen it from **Agent Chats**. Click the agent
count in the footer to search and switch between running agents.

```sh
~/.claude/herdr/bin/boardino artifact create \
  --key DOC-123 --kind document --title "Design notes" \
  --url "https://..."
```

The generic package has no company-specific integrations. A local, unbundled
`~/.claude/herdr/boardino/local.json` may add `artifactActions` commands. The
viewer exports a self-contained zip first and substitutes `{artifactId}`,
`{artifactKey}`, `{artifactTitle}`, and `{artifactZip}` into the configured
command. `config/local.example.json` shows the shape for an MCP bridge.
