// Boardino's Jira-backed kanban strip. The board picker is intentionally in the left lane;
// the remaining lanes are the selected Jira board's configured columns.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, focused, home, layout, shared, setShared, run, theme } from "herdr";

const BIN = () => `${home()}/.claude/herdr/bin/boardino`;
const POLL_MS = 5 * 60 * 1000;
const CACHE_VERSION = 2;
const LEFT_W = 190;
const CARD_H = 66;
const LANE_W = 320;
const LANE_GAP = 8;
const CHAT_STACK = "boardino-native-chat";

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const match = findNode(child, id);
    if (match) return match;
  }
  return null;
}

function nativeChatLayout(tree, chat) {
  const main = findNode(tree, "work-main");
  const wrapper = findNode(main, "main-wrap");
  if (!wrapper || !main.children.includes(wrapper)) return false;

  // Recover layouts written by the earlier nested implementation.
  const nested = wrapper.children.findIndex((node) => node.id === CHAT_STACK);
  if (nested !== -1) {
    const original = findNode(wrapper.children[nested], "main");
    if (original) wrapper.children[nested] = original;
  }

  const rail = main.children.find((node) => node.id === "boardino-chat-tabs");
  const terminal = main.children.find((node) => node.id === "boardino-chat-terminal");
  const oldProps = rail?.content.props;
  if (!chat && !rail && !terminal) return nested !== -1;
  if (chat && wrapper.hidden && oldProps?.ownerTab === chat.tab && oldProps.chatId === chat.chatId
      && oldProps.chatName === (chat.chatName ?? "") && terminal?.content.terminal === chat.address) return false;

  main.children = main.children.filter((node) => node !== rail && node !== terminal);
  const originalHidden = rail ? oldProps.originalHidden : wrapper.hidden;
  if (!chat) {
    if (originalHidden == null) delete wrapper.hidden;
    else wrapper.hidden = originalHidden;
    return true;
  }

  wrapper.hidden = true;
  const index = main.children.indexOf(wrapper);
  main.children.splice(index + 1, 0,
    {
      id: "boardino-chat-tabs", type: "block", size: { px: 42 },
      content: { mod: "boardino-dashboard", props: {
        key: chat.key, title: chat.title ?? chat.key, nativeRail: true,
        ownerTab: chat.tab, chatId: chat.chatId, chatName: chat.chatName ?? "", agentKey: chat.agentKey ?? "",
        originalHidden: originalHidden ?? null,
      } },
    },
    { id: "boardino-chat-terminal", type: "block", content: { terminal: chat.address } },
  );
  return true;
}

function ago(iso) {
  const at = Date.parse(iso ?? "");
  if (!Number.isFinite(at)) return "not checked";
  const minutes = Math.max(0, Math.floor((Date.now() - at) / 60000));
  return minutes < 1 ? "just now" : minutes < 60 ? `${minutes}m ago` : `${Math.floor(minutes / 60)}h ago`;
}

function colorFor(t, category) {
  return category === "done" ? t.ansi2 : category === "indeterminate" ? t.ansi3 : t.dim;
}

export default class JiraBoardStrip extends View {
  init(_props, cx) {
    this.boards = [];
    this.defaultId = null;
    this.selectedId = shared("jira.board") ?? null;
    this.data = null;
    try {
      const saved = JSON.parse(localStorage.getItem("jira.boardCache") ?? "{}");
      this.boardCache = new Map(Object.entries(saved).filter(([, entry]) => entry?.version === CACHE_VERSION && entry?.data));
    } catch { this.boardCache = new Map(); }
    this.hydrating = new Set();
    this.refreshingBoards = new Set();
    this.loading = false;
    this.lanesWidth = 0;
    this.error = null;
    this.drag = null;
    this.dragOver = null;
    this.suppressClick = false;
    this.transitioning = null;
    try { this.collapsed = JSON.parse(localStorage.getItem("jira.collapsed") ?? "{}"); } catch { this.collapsed = {}; }
    this.boardsCollapsed = localStorage.getItem("jira.boardsCollapsed") === "true";
    this.refresh(cx);
    if (shared("boardino.debugMount")) setShared("boardino.debugMount", null);
    cx.timer.every(250, () => this.syncNativeChat());
    cx.timer.every(POLL_MS, (cx) => this.refresh(cx));
    cx.timer.every(1000, (cx) => {
      const selected = shared("jira.board") ?? this.defaultId;
      if (selected && selected !== this.selectedId) {
        this.selectedId = selected;
        this.refresh(cx);
      }
    });
  }

  syncNativeChat() {
    if (shared("layout") !== "boardino") return;
    const request = shared("boardino.nativeChat");
    if (!request && this.nativeChatMounted === false) return;
    const activeTab = focused()?.tab;
    const chat = activeTab && request?.tab === activeTab ? request : null;
    const tree = layout();
    if (nativeChatLayout(tree, chat)) run("layout.set", { layout: tree });
    this.nativeChatMounted = Boolean(chat);
  }

  refresh(cx, force = false) {
    if (this.loading) return;
    this.loading = true;
    let requestedId = this.selectedId;
    cx.spawn(async (cx) => {
      try {
        const listed = await exec(BIN(), ["boards", "--json"], { timeout: 30000 });
        if (listed.code !== 0) throw new Error((listed.stderr || listed.stdout).trim());
        const config = JSON.parse(listed.stdout);
        this.boards = config.boards ?? [];
        this.defaultId = config.default ?? this.boards[0]?.id ?? null;
        const next = shared("jira.board") ?? this.defaultId;
        if (next !== this.selectedId) this.selectedId = next;
        if (!this.selectedId) throw new Error("No Jira board is configured");
        const boardId = this.selectedId;
        requestedId = boardId;
        const cached = this.boardCache.get(boardId);
        if (!force && cached && Date.now() - cached.fetchedAt < POLL_MS) {
          this.applyData(cached.data, boardId);
          this.error = null;
          this.loading = false;
          this.hydrateParents(boardId, cached.data, cx);
          cx.notify();
          return;
        }
        const result = await exec(BIN(), ["sync", "--board", boardId, "--json"], { timeout: 120000 });
        if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim());
        const data = JSON.parse(result.stdout);
        this.boardCache.set(boardId, { version: CACHE_VERSION, data, fetchedAt: Date.now() });
        this.saveBoardCache();
        if (this.selectedId === boardId) {
          this.applyData(data, boardId);
          this.error = null;
        }
        this.hydrateParents(boardId, data, cx);
      } catch (e) {
        this.error = String(e?.message ?? e) || "Jira sync failed";
      } finally {
        this.loading = false;
        if (this.selectedId !== requestedId && this.selectedId) this.refresh(cx);
        cx.notify();
      }
    });
  }

  saveBoardCache() {
    try { localStorage.setItem("jira.boardCache", JSON.stringify(Object.fromEntries(this.boardCache))); } catch {}
  }

  syncBoard(board, cx) {
    if (!board?.id || this.refreshingBoards.has(board.id)) return;
    this.refreshingBoards.add(board.id);
    if (this.selectedId === board.id) this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const result = await exec(BIN(), ["sync", "--board", board.id, "--json"], { timeout: 120000 });
        if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim());
        const data = JSON.parse(result.stdout);
        this.boardCache.set(board.id, { version: CACHE_VERSION, data, fetchedAt: Date.now() });
        this.saveBoardCache();
        if (this.selectedId === board.id) {
          this.applyData(data, board.id);
          this.error = null;
        }
        this.hydrateParents(board.id, data, cx);
      } catch (e) {
        if (this.selectedId === board.id) this.error = `Jira sync failed: ${String(e?.message ?? e)}`;
      } finally {
        this.refreshingBoards.delete(board.id);
        cx.notify();
      }
    });
  }

  applyData(data, boardId) {
    if (this.selectedId !== boardId) return;
    const selected = this.boards.find((b) => b.id === boardId);
    // Cached payloads can outlive a local board rename. Keep the visible label
    // authoritative from the current config while Jira data is revalidated.
    const viewData = selected && data?.board?.name !== selected.name
      ? { ...data, board: { ...data.board, name: selected.name } }
      : data;
    this.data = viewData;
    if (viewData !== data) {
      const entry = this.boardCache.get(boardId);
      this.boardCache.set(boardId, { version: CACHE_VERSION, data: viewData, fetchedAt: entry?.fetchedAt ?? Date.now() });
      this.saveBoardCache();
    }
    const collapsed = { ...this.collapsed };
    for (const column of viewData.columns ?? []) {
      if (!(column.id in collapsed)) collapsed[column.id] = !(column.issues ?? []).length;
    }
    this.collapsed = collapsed;
    localStorage.setItem("jira.collapsed", JSON.stringify(collapsed));
    if (selected) setShared("jira.board.name", selected.name);
  }

  hydrateParents(boardId, data, cx) {
    if (data.parentHydrated || this.hydrating.has(boardId)) return;
    const keys = [...new Set((data.columns ?? []).flatMap((column) => (column.issues ?? [])
      .filter((issue) => issue.type?.toLowerCase() === "sub-task" && !issue.parent?.key)
      .map((issue) => issue.key)))];
    if (!keys.length) {
      data.parentHydrated = true;
      this.saveBoardCache();
      return;
    }
    this.hydrating.add(boardId);
    cx.spawn(async (cx) => {
      try {
        const result = await exec(BIN(), ["hydrate", "--board", boardId, "--keys", keys.join(","), "--json"], { timeout: 120000 });
        if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim());
        const hydrated = JSON.parse(result.stdout);
        const parents = hydrated.parents ?? {};
        const entry = this.boardCache.get(boardId);
        const base = entry?.data ?? data;
        const next = {
          ...base,
          parentHydrated: Boolean(hydrated.complete),
          columns: (base.columns ?? []).map((column) => ({
            ...column,
            issues: (column.issues ?? []).map((issue) => Object.prototype.hasOwnProperty.call(parents, issue.key)
              ? { ...issue, parent: parents[issue.key] }
              : issue),
          })),
        };
        this.boardCache.set(boardId, { version: CACHE_VERSION, data: next, fetchedAt: entry?.fetchedAt ?? Date.now() });
        this.saveBoardCache();
        if (this.selectedId === boardId) this.data = next;
      } catch (e) {
        if (this.selectedId === boardId) this.error = `Parent links unavailable: ${String(e?.message ?? e)}`;
      } finally {
        this.hydrating.delete(boardId);
        cx.notify();
      }
    });
  }

  select(board, cx) {
    this.selectedId = board.id;
    setShared("jira.board", board.id);
    setShared("jira.board.name", board.name);
    this.data = this.boardCache.get(board.id)?.data ?? null;
    this.error = null;
    cx.notify();
    this.refresh(cx);
  }

  selectIssue(issue) {
    setShared("jira.issue", { key: issue.key, title: issue.title, url: issue.url });
    run("layout.select", { stack: "panel-body", child: "boardino-issue" });
    run("layout.show", { id: "panel" });
  }

  beginDrag(issue, columnId, event, cx) {
    this.drag = { issue, from: columnId, start: event.position };
    this.dragOver = columnId;
    this.suppressClick = false;
    cx.notify();
  }

  updateDrag(columnId, event, cx) {
    if (!this.drag || event.pressed_button !== "left") return;
    const dx = event.position.x - this.drag.start.x;
    const dy = event.position.y - this.drag.start.y;
    if (!this.drag.moved && Math.hypot(dx, dy) < 5) return;
    this.drag.moved = true;
    if (this.dragOver !== columnId) {
      this.dragOver = columnId;
      cx.notify();
    }
  }

  finishDrag(cx) {
    if (!this.drag) return;
    const drag = this.drag;
    this.drag = null;
    this.suppressClick = Boolean(drag.moved);
    if (!drag.moved) {
      this.dragOver = null;
      cx.notify();
      return;
    }
    const target = this.data?.columns?.find((column) => column.id === this.dragOver);
    this.dragOver = null;
    if (!target || target.id === drag.from || !target.transitionStatus) {
      cx.notify();
      return;
    }
    this.transitioning = drag.issue.key;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const result = await exec(BIN(), ["transition", "--key", drag.issue.key, "--status", target.transitionStatus, "--json"], { timeout: 120000 });
        if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim());
        this.boardCache.delete(this.selectedId);
        this.saveBoardCache();
        this.refresh(cx, true);
      } catch (e) {
        this.error = `Move failed: ${String(e?.message ?? e)}`;
      } finally {
        this.transitioning = null;
        cx.notify();
      }
    });
  }

  toggleColumn(id, cx) {
    this.collapsed = { ...this.collapsed, [id]: !this.collapsed[id] };
    localStorage.setItem("jira.collapsed", JSON.stringify(this.collapsed));
    cx?.notify();
  }

  toggleBoards(cx) {
    this.boardsCollapsed = !this.boardsCollapsed;
    localStorage.setItem("jira.boardsCollapsed", String(this.boardsCollapsed));
    cx?.notify();
  }

  boardCode(board) {
    const value = board.code || board.project || board.name || "?";
    return value.replace(/[^a-z0-9]/gi, "").slice(0, 2).toUpperCase() || "?";
  }

  boardButton(t, board, cx) {
    const active = board.id === this.selectedId;
    const syncing = this.refreshingBoards.has(board.id);
    if (this.boardsCollapsed) {
      return h_flex().id(`jira-board-${board.id}`).size(30).flex_none().items_center().justify_center().rounded(6)
        .bg(active ? t.selected : t.chrome).text_color(active ? t.foreground : t.muted)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .cursor_pointer().tooltip(`${board.name} · ${board.project ?? ""}`)
        .on_click(() => this.select(board, cx))
        .child(div().font_family("JetBrains Mono").font_semibold().text_size(10).child(this.boardCode(board)));
    }
    return h_flex().id(`jira-board-${board.id}`).h(32).px(8).gap(7).items_center().rounded(6)
      .bg(active ? t.selected : t.chrome).text_color(active ? t.foreground : t.muted)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .cursor_pointer().on_click(() => this.select(board, cx))
      .child(svg("mods/strip-tabs/square-kanban.svg").size(13))
      .child(div().flex_1().min_w(0).truncate().text_size(10.5).child(board.name))
      .child(div().text_size(9).text_color(t.dim).child(board.project ?? ""))
      .child(h_flex().id(`jira-board-sync-${board.id}`).size(20).flex_none().items_center().justify_center().rounded(4)
        .hover((s) => s.bg(t.hover)).cursor_pointer().tooltip(syncing ? `Syncing ${board.name}…` : `Sync ${board.name}`)
        .on_click((_e, clickCx) => { clickCx.stop_propagation(); this.syncBoard(board, clickCx); })
        .child(div().font_family("JetBrains Mono").text_size(12).text_color(syncing ? t.accent : t.dim).child(syncing ? "…" : "↻")));
  }

  boardsView(t, status, cx) {
    if (this.boardsCollapsed) {
      return v_flex().id("jira-boards").w(34).flex_none().min_h(0).gap(5).items_center().overflow_y_scrollbar()
        .child(h_flex().id("jira-boards-expand").size(30).items_center().justify_center().rounded(6).bg(t.chrome)
          .hover((s) => s.bg(t.hover)).cursor_pointer().tooltip("Expand boards")
          .on_click((_e, clickCx) => { clickCx.stop_propagation(); this.toggleBoards(clickCx); })
          .child(svg("mods/workspace-chrome/chevron-right.svg").size(11)))
        .children(this.boards.map((board) => this.boardButton(t, board, cx)))
        .when(!this.boards.length, (el) => el.child(div().size(30).text_size(10).text_color(t.dim).child("—")));
    }
    return v_flex().id("jira-boards").w(LEFT_W).flex_none().min_h(0).gap(5).overflow_y_scrollbar()
      .child(h_flex().h(20).px(3).items_center().gap(5)
        .child(div().text_size(10.5).font_medium().text_color(t.muted).child("BOARDS"))
        .child(div().flex_1())
        .child(div().text_size(10).text_color(this.error ? t.blocked : t.dim).child(status))
        .child(h_flex().id("jira-boards-collapse").size(20).items_center().justify_center().cursor_pointer()
          .hover((s) => s.bg(t.hover)).tooltip("Collapse boards")
          .on_click((_e, clickCx) => { clickCx.stop_propagation(); this.toggleBoards(clickCx); })
          .child(svg("mods/workspace-chrome/chevron-left.svg").size(11))))
      .children(this.boards.map((board) => this.boardButton(t, board, cx)))
      .when(!this.boards.length, (el) => el.child(div().px(4).text_size(11).text_color(t.dim).child("No boards configured")))
      .child(div().px(4).pt(4).text_size(10).text_color(this.error ? t.blocked : t.dim).child(this.error ?? "Click a lane header to collapse it · drag cards to move them"));
  }

  groupedIssues(column) {
    const groups = new Map();
    for (const issue of column.issues ?? []) {
      const parent = issue.parent?.key ? issue.parent : { key: issue.key, title: issue.title };
      let group = groups.get(parent.key);
      if (!group) {
        group = { key: parent.key, parentInfo: parent, parent: null, children: [] };
        groups.set(parent.key, group);
      }
      if (issue.key === parent.key || !issue.parent?.key) group.parent = issue;
      else group.children.push(issue);
    }
    return [...groups.values()];
  }

  issueCard(t, issue, columnId, compact = false) {
    return v_flex().id(`boardino-issue-${issue.key}`).min_h(compact ? 66 : CARD_H).flex_none().px(8).py(5).rounded(7)
      .border_1().border_color(t.border).bg(t.raised).cursor_pointer()
      .hover((s) => s.bg(t.hover)).tooltip(`${issue.key} · ${issue.status}\n${issue.title}`)
      .when(this.drag?.issue.key === issue.key, (el) => el.opacity(0.55))
      .on_mouse_down("left", (event, cx) => { cx.stop_propagation(); this.beginDrag(issue, columnId, event, cx); })
      .on_click((_e, cx) => {
        cx.stop_propagation();
        if (this.suppressClick) { this.suppressClick = false; return; }
        this.selectIssue(issue);
      })
      .child(h_flex().min_h(15).gap(6).items_center()
        .child(div().text_size(10.5).font_medium().text_color(t.muted).child(issue.key))
        .child(div().flex_1())
        .when(!compact && Boolean(issue.parent?.key), (el) => el
          .child(div().max_w(150).tooltip(`${issue.parent.key} · ${issue.parent.title}`)
            .text_size(9.5).text_color(t.accent).child(`${issue.parent.key} · ${issue.parent.title}`)))
        .child(div().size(7).rounded(4).bg(colorFor(t, issue.category))))
      .child(div().min_w(0).text_size(11.5).text_color(t.foreground).child(issue.title))
      .child(h_flex().min_h(13).gap(5).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(9.5).text_color(t.dim).child(issue.status))
        .child(div().text_size(9.5).text_color(t.dim).child(issue.assignee)));
  }

  groupCard(t, group, columnId) {
    if (!group.children.length) return this.issueCard(t, group.parent, columnId);
    const parent = group.parent ?? group.parentInfo;
    const count = group.children.length + (group.parent ? 1 : 0);
    return v_flex().id(`jira-group-${columnId}-${group.key}`).gap(4).p(4).rounded(7).border_1().border_color(t.border).bg(t.chrome)
      .child(h_flex().min_h(18).gap(6).items_center()
        .child(div().text_size(10).font_medium().text_color(t.accent).child(parent.key))
        .child(div().flex_1().min_w(0).text_size(10).text_color(t.muted).child(parent.title))
        .child(div().text_size(9.5).text_color(t.dim).child(`${count} items`)))
      .when(Boolean(group.parent), (el) => el.child(this.issueCard(t, group.parent, columnId, true)))
      .children(group.children.map((issue) => this.issueCard(t, issue, columnId, true)));
  }

  columnView(t, column, cx, laneWidth) {
    const issues = column.issues ?? [];
    const groups = this.groupedIssues(column);
    if (this.collapsed[column.id]) {
      const label = column.name.toUpperCase().split("").join("\n");
      return v_flex().id(`jira-column-${column.id}`).w(30).flex_none().h_full().rounded(6).bg(t.chrome)
        .cursor_pointer().hover((s) => s.bg(t.hover)).tooltip(`Expand ${column.name}`)
        .on_click((_e, clickCx) => { clickCx.stop_propagation(); this.toggleColumn(column.id, clickCx); })
        .on_mouse_move((event, moveCx) => this.updateDrag(column.id, event, moveCx))
        .when(this.drag?.moved && this.dragOver === column.id, (el) => el.border_1().border_color(t.accent))
        .child(h_flex().w_full().h(20).items_center().justify_center()
          .child(svg("mods/workspace-chrome/chevron-right.svg").size(11).flex_none()))
        .child(v_flex().flex_1().items_center().justify_center()
          .child(div().font_family("JetBrains Mono").text_size(11.5).line_height("11px").text_color(t.muted).child(label)))
        .child(h_flex().w_full().h(20).items_center().justify_center()
          .child(div().text_size(10).text_color(t.dim).child(String(issues.length))));
    }
    return v_flex().id(`jira-column-${column.id}`).w(laneWidth).flex_none().h_full().min_w(0).min_h(0).gap(5)
      .on_mouse_move((event, moveCx) => this.updateDrag(column.id, event, moveCx))
      .when(this.drag?.moved && this.dragOver === column.id, (el) => el.border_1().border_color(t.accent))
      .child(h_flex().id(`jira-column-header-${column.id}`).w_full().h(20).px(3).items_center().gap(5).cursor_pointer()
        .tooltip(`Collapse ${column.name}`)
        .on_click((_e, clickCx) => { clickCx.stop_propagation(); this.toggleColumn(column.id, clickCx); })
        .child(svg("mods/workspace-chrome/chevron-left.svg").size(11).flex_none())
        .child(div().text_size(10.5).font_medium().text_color(t.muted).child(column.name))
        .child(div().text_size(10).text_color(t.dim).child(String(issues.length))))
      .child(v_flex().flex_1().min_h(0).gap(5).overflow_y_scrollbar()
        .when(!issues.length, (el) => el.child(div().px(3).text_size(11).text_color(t.border).child("—")))
        .children(groups.map((group) => this.groupCard(t, group, column.id))));
  }

  render(cx) {
    const t = theme();
    const boardName = this.data?.board?.name ?? shared("jira.board.name") ?? "Standup";
    const columns = this.data?.columns ?? [];
    const collapsedCount = columns.filter((column) => this.collapsed[column.id]).length;
    const expandedCount = columns.length - collapsedCount;
    const availableLaneWidth = this.lanesWidth - Math.max(0, columns.length - 1) * LANE_GAP - collapsedCount * 30;
    const laneWidth = expandedCount && this.lanesWidth > 0
      ? Math.max(LANE_W, Math.floor(availableLaneWidth / expandedCount))
      : LANE_W;
    const contentWidth = columns.length
      ? expandedCount * laneWidth + collapsedCount * 30 + Math.max(0, columns.length - 1) * LANE_GAP
      : 0;
    const overflowing = this.lanesWidth > 0 && contentWidth > this.lanesWidth + 1;
    const status = this.transitioning ? `Moving ${this.transitioning}…` : this.loading ? (this.data ? "Refreshing Jira…" : "Checking Jira…") : this.refreshingBoards.has(this.selectedId) ? "Syncing Jira…" : this.hydrating.has(this.selectedId) ? "Linking subtasks…" : this.error ? "Jira check failed" : `Jira checked ${ago(this.data?.checked)}`;
    return h_flex().id("boardino-board-strip").size_full().h_full().min_w(0).min_h(0).gap(8).px(8).py(6)
      .bg(t.canvas).text_color(t.foreground)
      .on_window_mouse_move((event, moveCx) => {
        if (!this.drag) return;
        if (event.pressed_button !== "left") {
          this.drag = null;
          this.dragOver = null;
          this.suppressClick = false;
          moveCx.notify();
          return;
        }
        const dx = event.position.x - this.drag.start.x;
        const dy = event.position.y - this.drag.start.y;
        if (!this.drag.moved && Math.hypot(dx, dy) >= 5) { this.drag.moved = true; moveCx.notify(); }
      })
      .on_window_mouse_up("left", (_event, upCx) => this.finishDrag(upCx))
      .child(this.boardsView(t, status, cx))
      .child(h_flex().id("jira-lanes").h_full().flex_1().min_w(0).min_h(0).gap(LANE_GAP).overflow_x_scrollbar()
        .scroll_size(Math.max(1, contentWidth), 1)
        .when(overflowing, (el) => el.mode("always"))
        .on_size_change((size, sizeCx) => {
          if (this.lanesWidth !== size.width) {
            this.lanesWidth = size.width;
            sizeCx.notify();
          }
        })
        .when(!columns.length, (el) => el.child(v_flex().flex_1().items_center().justify_center().text_size(11).text_color(t.dim).child(this.loading ? "Loading Jira…" : this.error ?? "No issues")))
        .children(columns.map((column) => this.columnView(t, column, cx, laneWidth))));
  }
}
