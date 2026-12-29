import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex, Input, InputState } from "gpui-base";
import { agents, closeOverlay, exec, focused, home, keys, layout, openOverlay, panes, props, run, setShared, settings, shared, spaces, terminals, theme } from "herdr";
import { findNode, syncNativeChat } from "./chat-layout.js";
import { initPaneMenu, renderPaneMenu } from "./pane-menu.js";
import { initProactive, proactiveItem } from "./proactive.js";

const CHAT_SURFACES = ["boardino.nativeChat", "boardino.jiraChat"];
const SEARCH_TYPES = [["Chat", "Chats"], ["Epic", "Epics"], ["Ticket", "Tickets"], ["Task", "Tasks"]];
const BIN = () => `${home()}/.config/boardino/bin/boardino`;

function choices() {
  const tabs = new Map(spaces().flatMap((space) => space.tabs.map((tab) => [tab.id, tab])));
  const titles = new Map(panes().filter((pane) => pane.terminal).map((pane) => [pane.terminal, pane.title]));
  const rows = new Map(agents().map((agent) => {
    const tab = tabs.get(agent.tab);
    const title = String(titles.get(agent.address) || agent.title || "").replace(/^[^\p{L}\p{N}#~]+/u, "").trim();
    const name = agent.pane_name || (tab?.named ? tab.name : null)
      || (title !== agent.address ? title : "") || agent.program?.name || "Agent";
    return [agent.address, { ...agent, name }];
  }));
  const live = terminals();
  for (const surface of CHAT_SURFACES) {
    const chat = shared(surface);
    if (!chat || chat.agentId || !tabs.has(chat.tab)) continue;
    const terminal = rows.get(chat.address)
      ?? live.find((item) => item.address === chat.address && item.state === "live" && item.status);
    if (!terminal) continue;
    rows.set(chat.address, { ...terminal, name: chat.chatName || terminal.name || terminal.title || "Agent", chat, surface });
  }
  return [...rows.values()];
}

export default class BoardinoStatus extends View {
  init(_props, cx) {
    this.p = props() ?? {};
    if (this.p.tab === "pane" || this.p.paneRename) {
      initPaneMenu(this, cx);
      return;
    }
    if (this.p.search) {
      this.input = InputState.new({ placeholder: "Search chats and work items…" });
      this.input.on("submit", (_e, cx) => this.search(cx));
      this.input.focus();
      this.searchTypes = new Set(SEARCH_TYPES.map(([kind]) => kind));
      this.regex = false;
      this.searchRun = 0;
      this.searchRows = [];
      this.searchErrors = [];
      this.searchPending = 0;
      return;
    }
    if (!this.p.switcher) {
      cx.timer.every(250, () => { this.nativeChatMounted = syncNativeChat(this.nativeChatMounted); });
      initProactive(this, cx);
      return;
    }
    this.query = "";
    this.input = InputState.new({ placeholder: "Find an agent…" });
    this.input.on("change", (_e, cx) => { this.query = this.input.value(); cx.notify(); });
    this.input.on("submit", () => this.go(this.filtered()[0]));
    this.input.focus();
  }

  search(cx) {
    const query = this.input.value().trim();
    const generation = ++this.searchRun;
    this.searchRows = [];
    this.searchErrors = [];
    this.searchPending = 0;
    this.searched = Boolean(query);
    if (!query || query.length > 256) {
      if (query) this.searchErrors.push("Searches can contain up to 256 characters.");
      cx.notify();
      return;
    }
    const regex = this.regex;
    const options = ["search", `--body=${query}`, ...(regex ? ["--regex"] : [])];
    const tasks = [];
    let taskBytes = 0;
    for (const board of shared("boardino.localBoards")?.boards ?? []) {
      for (const card of board.cards ?? []) {
        const task = { id: card.key, title: card.title, boardId: board.id, boardName: board.name };
        taskBytes += JSON.stringify(task).length;
        if (taskBytes > 6000) break;
        tasks.push(task);
      }
      if (taskBytes > 6000) break;
    }
    this.searchPending = 2;
    this.lastRegex = regex;
    cx.notify();
    for (const [source, label] of [["chats", "Local search"], ["jira", "Jira search"]]) {
      cx.spawn(async (cx) => {
        try {
          const args = [...options, "--search-source", source];
          if (source === "chats") args.push("--local-tasks", JSON.stringify(tasks));
          const result = await exec(BIN(), args, { timeout: 26000 });
          if (generation !== this.searchRun) return;
          if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim());
          this.searchRows.push(...JSON.parse(result.stdout));
        } catch (error) {
          if (generation === this.searchRun) this.searchErrors.push(`${label}: ${error.message ?? error}`);
        } finally {
          if (generation === this.searchRun) {
            this.searchPending -= 1;
            cx.notify();
          }
        }
      });
    }
  }

  openSearchResult(row) {
    const active = spaces().find((space) => space.active);
    if (row.kind === "Chat" && !active) return;
    closeOverlay(this.p.overlay);
    if (row.boardId) {
      setShared("jira.board", row.boardId);
      openOverlay({ mod: "boardino-board-strip", kind: "dialog", width: 360,
        props: { boardinoAction: "edit-card", boardId: row.boardId, cardKey: row.id, title: row.title } });
      return;
    }
    if (row.kind !== "Chat") {
      setShared("boardino.githubIssue", null);
      const side = shared("boardino.jiraChat");
      if (side?.key === row.key) setShared("boardino.jiraChat", { ...side, visible: false });
      setShared("jira.issue", { key: row.key, title: row.title, url: row.url });
      run("layout.select", { stack: "panel-body", child: "boardino-issue" });
      run("layout.show", { id: "panel" });
      return;
    }
    if (row.record) {
      const record = row.record;
      const name = `${record.key} Dashboard`;
      const dashboardTabs = new Set(panes().filter((pane) => pane.mod === "boardino-dashboard").map((pane) => pane.tab));
      const tab = active.tabs.find((tab) => tab.name === name && dashboardTabs.has(tab.id))
        ?? spaces().flatMap((space) => space.tabs).find((tab) => tab.name === name && dashboardTabs.has(tab.id));
      setShared("boardino.quickChat", { key: record.key, tab: tab?.id ?? "", surface: "dashboard",
        expires: Date.now() + 15000, chat: { record, name: record.name, agentKey: record.agentKey } });
      if (tab) run("tab.select", { id: tab.id });
      else run("tab.new", { space: active.id, name, mod: "boardino-dashboard", props: { key: record.key } });
      return;
    }
    const argv = row.agent === "Codex" ? ["codex", "resume", row.id] : ["claude", "--resume", row.id];
    run("tab.new", { name: row.title, argv });
  }

  searchDialog(t) {
    const rows = this.searchRows.filter((row) => this.searchTypes.has(row.kind));
    const all = this.searchTypes.size === SEARCH_TYPES.length;
    const toggle = (id, label, selected, action) =>
      h_flex().id(id).h(25).px(8).rounded(5).items_center().cursor_pointer()
        .bg(selected ? t.selected : t.background).text_color(selected ? t.foreground : t.muted)
        .hover((el) => el.bg(t.hover)).on_click(action).child(label);
    return v_flex().size_full().min_h(0).p(12).gap(8).bg(t.popover).text_color(t.foreground).text_size(12)
      .child(h_flex().gap(6).items_center()
        .child(Input.new(this.input).flex_1().min_w(0).h(32).px(8).rounded(6).border_1().border_color(t.input).bg(t.background))
        .child(toggle("boardino-search-regex", ".* Regex", this.regex, (_e, cx) => {
          this.regex = !this.regex;
          if (this.searched) this.search(cx);
          else cx.notify();
        }))
        .child(toggle("boardino-search-submit", "Search", false, (_e, cx) => this.search(cx))))
      .child(h_flex().gap(5).items_center()
        .child(toggle("boardino-search-all", all ? "✓ All" : "All", all, (_e, cx) => {
          this.searchTypes = new Set(all ? [] : SEARCH_TYPES.map(([kind]) => kind));
          cx.notify();
        }))
        .children(SEARCH_TYPES.map(([kind, label]) => {
          const selected = this.searchTypes.has(kind);
          return toggle(`boardino-search-filter-${kind}`, selected ? `✓ ${label}` : label, selected, (_e, cx) => {
            if (selected) this.searchTypes.delete(kind);
            else this.searchTypes.add(kind);
            cx.notify();
          });
        })))
      .when(this.lastRegex && this.searched, (el) => el.child(div().text_size(10).text_color(t.dim)
        .child("Jira regex searches titles and descriptions on the 100 most recently updated issues.")))
      .children(this.searchErrors.map((error) => div().text_size(11).text_color(t.blocked).whitespace_normal().child(error)))
      .child(v_flex().flex_1().min_h(0).gap(3).overflow_y_scrollbar()
        .when(!rows.length, (el) => el.child(div().p(8).text_size(11).text_color(t.dim)
          .child(this.searchPending ? "Searching…" : !this.searched ? "Enter a word, phrase, or regex." : "No matching results")))
        .children(rows.map((row) => v_flex().id(`boardino-search-result-${row.kind}-${row.id}`).p(8).gap(3)
          .flex_none().rounded(6).hover((el) => el.bg(t.hover)).cursor_pointer().on_click(() => this.openSearchResult(row))
          .child(h_flex().gap(7).items_center()
            .child(div().px(5).rounded(3).bg(t.raised).text_size(10).text_color(t.accent).child(row.kind))
            .child(div().flex_1().min_w(0).truncate().child(row.key ? `${row.key} · ${row.title}` : row.title))
            .when(Boolean(row.agent || row.boardName), (el) => el.child(div().text_size(10).text_color(t.dim).child(row.agent || row.boardName))))
          .child(div().text_size(11).text_color(t.muted).truncate().child(row.snippet))))
        .when(rows.length > 0 && this.searchPending > 0, (el) => el.child(div().p(8).text_size(11).text_color(t.dim).child("Searching…"))));
  }

  filtered() {
    const query = this.query.trim().toLowerCase();
    return choices().filter((row) => [row.name, row.space_name, row.program?.name].some((text) => text?.toLowerCase().includes(query)));
  }

  go(row) {
    if (!row) return;
    closeOverlay(this.p.overlay);
    if (!row.chat) {
      run("pane.focus", { terminal: row.address });
      return;
    }
    run("tab.select", { id: row.chat.tab });
    if (row.surface === "boardino.jiraChat") {
      setShared(row.surface, { ...row.chat, visible: true });
      setShared("jira.issue", { key: row.chat.key, title: row.chat.title });
      run("layout.select", { stack: "panel-body", child: "boardino-issue" });
      run("layout.show", { id: "panel" });
    }
  }

  openSwitcher(event, count) {
    const zoom = settings().zoom || 1;
    const { bounds, position } = event;
    const anchorX = bounds ? bounds.x + bounds.width / 2 : position.x;
    const anchorY = bounds?.y ?? position.y;
    const width = Math.min(340, Math.max(1, (this.footerWidth ?? 356 * zoom) / zoom - 16));
    const height = Math.min(59 + 32 * Math.min(count, 8), Math.max(1, anchorY / zoom - 12));
    const x = Math.max(8 * zoom, Math.min(anchorX - 48 * zoom, (this.footerWidth ?? Infinity) - (width + 8) * zoom));
    openOverlay({
      mod: "boardino-status", kind: "popup", frame: "none", width, height,
      at: { x, y: anchorY - (height + 4) * zoom },
      props: { switcher: true, pointerX: Math.max(12, Math.min(width - 12, (anchorX - x) / zoom)) },
    });
  }

  switcher(t) {
    const rows = this.filtered();
    const current = focused()?.terminal;
    const body = v_flex().flex_1().min_h(0).p(8).gap(6).rounded(8).border_1().border_color(t.border)
      .bg(t.popover).text_color(t.foreground)
      .child(Input.new(this.input).h(32).px(8).rounded(6).border_1().border_color(t.input).bg(t.background).text_size(12))
      .child(v_flex().flex_1().min_h(0).overflow_y_scrollbar()
        .when(!rows.length, (el) => el.child(div().p(8).text_size(11).text_color(t.dim).child("No matching agents")))
        .children(rows.map((row) => {
          const program = row.program;
          return h_flex().id(`switch-agent-${row.address}`).h(32).flex_none().px(8).gap(8).items_center().rounded(6)
            .bg(row.address === current ? t.selected : t.popover).hover((el) => el.bg(t.hover))
            .cursor_pointer().on_click(() => this.go(row))
            .child(program?.icon && !program.tint ? image(program.icon).size(14).flex_none()
              : svg(program?.icon ?? "mods/workspace-chrome/terminal.svg").size(14).flex_none())
            .child(div().flex_1().min_w(0).truncate().text_size(12).child(row.name))
            .child(div().text_size(10).text_color(t[row.status] ?? t.dim).child(row.status ?? ""));
        })));
    return v_flex().size_full().relative().pb(8).child(body)
      .child(svg("mods/boardino-status/pointer.svg").absolute().left(this.p.pointerX - 9).bottom(0)
        .w(18).h(9).text_color(t.popover));
  }

  render() {
    const t = theme();
    if (this.p.tab === "pane" || this.p.paneRename) return renderPaneMenu(this, t);
    if (this.p.search) return this.searchDialog(t);
    if (this.p.switcher) return this.switcher(t);
    const strip = findNode(layout(), "strip");
    const boardVisible = strip && !strip.hidden;
    const space = spaces().find((item) => item.active);
    const list = choices();
    const needs = list.filter((row) => row.status === "blocked").length;
    const shortcut = keys().find((key) => key.section === "global" && key.action === "app.palette")?.keys;
    const label = (icon, text) => h_flex().gap(6).items_center()
      .child(svg(`mods/workspace-chrome/${icon}.svg`).size(13)).child(text);
    return h_flex().id("boardino-footer").size_full().px(14).gap(16).items_center().bg(t.chrome).border_t(1).border_color(t.border).text_size(11.8).text_color(t.muted)
      .on_size_change((size) => { this.footerWidth = size.width; })
      .child(label(space?.machine ? "server" : "monitor", space?.machine ?? "This computer"))
      .when(Boolean(strip), (el) => el.child(
        h_flex().id("boardino-toggle-board").flex_none().h(22).px(6).gap(5).items_center().rounded(4)
          .cursor_pointer().bg(boardVisible ? t.raised : t.chrome)
          .text_color(boardVisible ? t.foreground : t.muted).hover((button) => button.bg(t.hover))
          .tooltip(boardVisible ? "Hide board" : "Show board")
          .on_click(() => run("layout.toggle", { id: "strip" }))
          .child(svg("mods/boardino-tabs/square-kanban.svg").size(13))
          .child("Toggle Board")))
      .when(Boolean(space?.branch), (el) => el.child(label("branch", space.branch)))
      .child(h_flex().id("boardino-agent-switcher").gap(6).items_center().px(4).rounded(4)
        .when(Boolean(list.length), (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).tooltip("Switch agent")
          .on_mouse_down("left", (event, cx) => { cx.stop_propagation(); this.openSwitcher(event, list.length); }))
        .child(div().size(6).rounded(3).bg(t.dim)).child(`${list.length} ${list.length === 1 ? "agent" : "agents"}`)
        .when(needs > 0, (el) => el.child(div().text_color(t.blocked).child(`· ${needs} ${needs === 1 ? "needs" : "need"} you`))))
      .child(proactiveItem(this, t))
      .child(div().id("boardino-global-search").size(22).flex().items_center().justify_center().rounded(4)
        .cursor_pointer().hover((el) => el.bg(t.hover)).tooltip("Global search")
        .on_click(() => openOverlay({ mod: "boardino-status", kind: "dialog", width: 640, height: 460, props: { search: true } }))
        .child(svg("mods/workspace-chrome/search.svg").size(13)))
      .child(div().flex_1())
      .child(div().id("palette").text_color(t.dim).on_click(() => run("app.palette")).child(shortcut ? `${shortcut}  commands` : "commands"));
  }
}
