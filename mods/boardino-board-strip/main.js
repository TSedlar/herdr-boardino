// Boardino's Jira-backed kanban strip. The board picker is intentionally in the left lane;
// the remaining lanes are the selected Jira board's configured columns.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Input, InputState } from "gpui-base";
import { closeOverlay, exec, focused, home, layout, openOverlay, panes, props, settings, shared, setShared, run, spaces, theme } from "herdr";

const BIN = () => `${home()}/.config/boardino/bin/boardino`;
const POLL_MS = 5 * 60 * 1000;
const CACHE_VERSION = 2;
const LEFT_W = 190;
const CARD_H = 66;
const LANE_W = 320;
const LANE_GAP = 8;
const BOARD_HEADER_H = 20;
const LABEL_COLORS = {
  dark: ["#8AC7F5", "#91D6A0", "#C4A7F5", "#69D1C7", "#A4B0FA", "#86C995", "#D1A1DF", "#7DD6ED"],
  light: ["#145F8E", "#287340", "#6842A1", "#126F66", "#414DA3", "#346D5D", "#783B85", "#086787"],
};
const CHAT_STACK = "boardino-native-chat";
const LOCAL_BOARDS = "boardino.localBoards";
const LOCAL_LANES = [
  { id: "todo", name: "To Do", category: "new" },
  { id: "doing", name: "In Progress", category: "indeterminate" },
  { id: "done", name: "Done", category: "done" },
];

function localState() {
  return shared(LOCAL_BOARDS) ?? { revision: 0, boards: [], hiddenJira: [] };
}

function saveLocalState(state) {
  setShared(LOCAL_BOARDS, { ...state, revision: state.revision + 1 });
}

function localBoardData(board) {
  return {
    board,
    parentHydrated: true,
    columns: LOCAL_LANES.map((lane) => ({
      ...lane,
      id: `${board.id}:${lane.id}`,
      issues: board.cards.filter((card) => card.lane === lane.id)
        .map((card) => ({ ...card, status: lane.name, category: lane.category, localBoardId: board.id })),
    })),
  };
}

function localId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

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

function jiraChatLayout(tree, jira, chat) {
  const panel = findNode(tree, "panel-frame") ?? findNode(tree, "panel");
  const body = panel?.children.find((node) => node.id === "panel-body");
  if (!body) return false;
  const rail = panel.children.find((node) => node.id === "boardino-jira-tabs");
  const terminal = panel.children.find((node) => node.id === "boardino-jira-terminal");
  const github = panel.children.find((node) => node.id === "boardino-jira-github");
  if (!jira && !rail && !terminal && !github) return false;
  const showGitHub = Boolean(jira?.github);

  const props = jira && {
    key: jira.key, title: jira.title ?? jira.key, nativeRail: true, jiraRail: true,
    ownerTab: jira.tab ?? "", chatId: chat?.chatId ?? "", chatName: chat?.chatName ?? "", agentKey: chat?.agentKey ?? "",
    githubActive: showGitHub,
  };
  if (jira && rail && Object.entries(props).every(([key, value]) => rail.content.props?.[key] === value)
      && (terminal?.content.terminal ?? null) === (chat?.address ?? null)
      && (github?.content.props?.key ?? null) === (showGitHub ? jira.key : null)
      && Boolean(body.hidden) === Boolean(chat || showGitHub)) return false;

  panel.children = panel.children.filter((node) => node !== rail && node !== terminal && node !== github);
  if (chat || showGitHub) body.hidden = true;
  else if (terminal || github) delete body.hidden;
  if (jira) {
    panel.children.unshift({ id: "boardino-jira-tabs", type: "block", size: { px: 42 },
      content: { mod: "boardino-dashboard", props } });
    if (chat) panel.children.push({ id: "boardino-jira-terminal", type: "block", content: { terminal: chat.address } });
    if (showGitHub) panel.children.push({ id: "boardino-jira-github", type: "block",
      content: { mod: "boardino-dashboard", props: { key: jira.key, githubPane: true } } });
  }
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
    this.overlay = props()?.boardinoAction;
    if (this.overlay) {
      this.initOverlay(cx);
      return;
    }
    this.jiraBoards = [];
    this.boards = [];
    this.defaultId = null;
    this.selectedId = shared("jira.board") ?? null;
    this.data = null;
    try {
      const saved = JSON.parse(localStorage.getItem("jira.boardCache") ?? "{}");
      this.boardCache = new Map(Object.entries(saved).filter(([, entry]) => entry?.version === CACHE_VERSION && entry?.data));
    } catch { this.boardCache = new Map(); }
    this.hydrating = new Set();
    this.refreshingBoards = new Map();
    this.boardSyncBatch = null;
    this.loading = false;
    this.lanesWidth = 0;
    this.error = null;
    this.drag = null;
    this.dragOver = null;
    this.suppressClick = false;
    this.transitioning = null;
    try { this.collapsed = JSON.parse(localStorage.getItem("jira.collapsed") ?? "{}"); } catch { this.collapsed = {}; }
    this.boardsCollapsed = localStorage.getItem("jira.boardsCollapsed") === "true";
    this.updateBoardPicker(localState());
    const selectedLocal = this.boards.find((board) => board.id === this.selectedId && board.kind === "local");
    if (selectedLocal) this.applyData(localBoardData(selectedLocal), selectedLocal.id);
    this.refresh(cx);
    if (shared("boardino.debugMount")) setShared("boardino.debugMount", null);
    cx.timer.every(250, (cx) => {
      this.syncNativeChat();
      const state = localState();
      if (state.revision !== this.localRevision) this.updateLocalBoards(state, cx);
    });
    cx.timer.every(POLL_MS, (cx) => this.refresh(cx));
    cx.timer.every(1000, (cx) => {
      const selected = shared("jira.board") ?? this.defaultId;
      const board = this.boards.find((item) => item.id === selected);
      if (board && selected !== this.selectedId) this.select(board, cx, false);
    });
  }

  updateBoardPicker(state) {
    this.localRevision = state.revision;
    this.boards = [...this.jiraBoards.filter((board) => !state.hiddenJira.includes(board.id)), ...state.boards];
    this.defaultId = this.boards.find((board) => board.id === this.jiraDefaultId)?.id ?? this.boards[0]?.id ?? null;
  }

  updateLocalBoards(state, cx) {
    this.updateBoardPicker(state);
    const board = this.boards.find((item) => item.id === shared("jira.board"))
      ?? this.boards.find((item) => item.id === this.defaultId);
    if (board && (board.id !== this.selectedId || board.kind === "local")) {
      this.select(board, cx);
    } else if (!board) {
      this.selectedId = null;
      this.data = null;
      this.error = null;
      setShared("jira.board", null);
      setShared("jira.board.name", null);
    }
    cx.notify();
  }

  openBoardAction(action, details = {}) {
    const menu = action === "board-menu";
    openOverlay({
      mod: "boardino-board-strip",
      kind: menu ? "popup" : "dialog",
      width: menu ? 170 : 360,
      props: { boardinoAction: action, ...details },
    });
  }

  initOverlay(cx) {
    const p = props();
    if (!["create-board", "create-card", "edit-card"].includes(this.overlay)) return;
    this.input = InputState.new({ value: p.title ?? "" });
    this.input.on("submit", (_event, cx) => this.submitBoardAction(cx));
    this.input.focus();
  }

  submitBoardAction(cx) {
    const p = props();
    const state = localState();
    const board = state.boards.find((item) => item.id === p.boardId);
    const title = this.input?.value().trim();
    if (this.input && !title) {
      this.formError = "Enter a name.";
      cx.notify();
      return;
    }
    if (this.overlay === "create-board") {
      const id = `local-${localId()}`;
      state.boards = [...state.boards, { id, name: title, kind: "local", cards: [] }];
      setShared("jira.board", id);
      setShared("jira.board.name", title);
    } else if (this.overlay === "delete-board") {
      if (p.kind === "local") state.boards = state.boards.filter((item) => item.id !== p.boardId);
      else state.hiddenJira = [...new Set([...state.hiddenJira, p.boardId])];
    } else if (board && this.overlay === "create-card") {
      const lane = LOCAL_LANES.find((item) => item.id === p.lane);
      if (lane) board.cards.push({ key: `local-card-${localId()}`, title, lane: lane.id });
    } else if (board && this.overlay === "edit-card") {
      const card = board.cards.find((item) => item.key === p.cardKey);
      if (card) card.title = title;
    }
    saveLocalState(state);
    closeOverlay(p.overlay);
  }

  renderBoardAction(t) {
    const p = props();
    const button = (id, label, primary, action) => h_flex().id(id).h(30).px(10).items_center().rounded(6)
      .bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground)
      .cursor_pointer().hover((el) => el.opacity(0.85)).on_click(action).child(label);
    if (this.overlay === "board-menu") {
      return v_flex().w_full().p(5).bg(t.popover).text_size(12)
        .child(button("boardino-delete-menu", p.kind === "local" ? "Delete Board…" : "Remove Board…", false, () => {
          closeOverlay(p.overlay);
          this.openBoardAction("delete-board", { boardId: p.boardId, boardName: p.boardName, kind: p.kind });
        }));
    }
    const deleting = this.overlay === "delete-board";
    const removing = deleting && p.kind !== "local";
    const label = removing ? "Remove Board" : deleting ? "Delete Board"
      : this.overlay === "create-board" ? "Create Board" : this.overlay === "create-card" ? "Add Card" : "Edit Card";
    const detail = removing ? `Remove “${p.boardName}” from this Boardino picker? The Jira board will remain.`
      : deleting ? `Delete “${p.boardName}” and all its local cards? This cannot be undone.`
        : this.overlay === "create-board" ? "This board and its cards are stored on this Herdr host." : "";
    return v_flex().w_full().p(16).gap(10).bg(t.popover).text_color(t.foreground).text_size(12)
      .child(div().text_size(15).font_semibold().child(label))
      .when(Boolean(detail), (el) => el.child(div().text_color(t.muted).child(detail)))
      .when(Boolean(this.input), (el) => el
        .child(div().text_color(t.muted).child(this.overlay === "create-board" ? "Board name" : "Card title"))
        .child(Input.new(this.input).h(34).px(8).rounded(6).border_1().border_color(t.input).bg(t.background)))
      .when(Boolean(this.formError), (el) => el.child(div().text_color(t.blocked).child(this.formError)))
      .child(h_flex().gap(8).justify_end()
        .child(button("boardino-board-cancel", "Cancel", false, () => closeOverlay(p.overlay)))
        .child(button("boardino-board-submit", this.overlay === "edit-card" ? "Save" : label, true,
          (_event, cx) => this.submitBoardAction(cx))));
  }

  syncNativeChat() {
    if (shared("layout") !== "boardino") return;
    const request = shared("boardino.nativeChat");
    const side = shared("boardino.jiraChat");
    const issue = shared("jira.issue");
    if (!request && !side && !issue && this.nativeChatMounted === false) return;
    const activeTab = focused()?.tab;
    const chat = activeTab && request?.tab === activeTab ? request : null;
    const tree = layout();
    const panel = findNode(tree, "panel");
    const body = findNode(panel, "panel-body");
    const key = typeof issue === "string" ? issue : issue?.key;
    const jiraVisible = panel && !panel.hidden && body?.active === "boardino-issue" && key;
    const sideOwner = jiraVisible && activeTab && side?.tab === activeTab && side.key === key;
    const showGitHub = jiraVisible && shared("boardino.githubIssue") === key;
    const sideChat = sideOwner && side.visible !== false && !showGitHub ? side : null;
    const dashboard = spaces().find((space) => space.active)?.tabs.find((tab) => tab.id === activeTab);
    const owner = sideOwner || chat?.key === key || dashboard?.name === `${key} Dashboard` ? activeTab : null;
    const jira = jiraVisible ? { key, title: issue?.title, tab: owner, github: showGitHub } : null;
    const centerChanged = nativeChatLayout(tree, chat);
    const sideChanged = jiraChatLayout(tree, jira, sideChat);
    if (centerChanged || sideChanged) run("layout.set", { layout: tree });
    this.nativeChatMounted = Boolean(chat || jira);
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
        this.jiraBoards = config.boards ?? [];
        this.jiraDefaultId = config.default;
        this.updateBoardPicker(localState());
        const board = this.boards.find((item) => item.id === shared("jira.board"))
          ?? this.boards.find((item) => item.id === this.defaultId);
        const next = board?.id ?? null;
        if (next !== this.selectedId) this.selectedId = next;
        if (!board) {
          this.data = null;
          this.error = null;
          return;
        }
        const boardId = this.selectedId;
        requestedId = boardId;
        if (board.kind === "local") {
          this.applyData(localBoardData(board), boardId);
          this.error = null;
          return;
        }
        const cached = this.boardCache.get(boardId);
        if (!force && cached && Date.now() - cached.fetchedAt < POLL_MS) {
          this.applyData(cached.data, boardId);
          this.error = null;
          this.loading = false;
          this.hydrateParents(boardId, cached.data, cx);
          cx.notify();
          return;
        }
        await this.pullBoard(board, cx);
      } catch (e) {
        if (this.selectedId === requestedId && this.data?.board?.kind !== "local") {
          this.error = String(e?.message ?? e) || "Jira sync failed";
        }
      } finally {
        this.loading = false;
        if (this.selectedId !== requestedId && this.selectedId && this.data?.board?.kind !== "local") this.refresh(cx);
        cx.notify();
      }
    });
  }

  saveBoardCache() {
    try { localStorage.setItem("jira.boardCache", JSON.stringify(Object.fromEntries(this.boardCache))); } catch {}
  }

  pullBoard(board, cx) {
    const pending = this.refreshingBoards.get(board.id);
    if (pending) return pending;
    if (this.selectedId === board.id) this.error = null;
    const pull = (async () => {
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
        throw e;
      } finally {
        this.refreshingBoards.delete(board.id);
        cx.notify();
      }
    })();
    this.refreshingBoards.set(board.id, pull);
    cx.notify();
    return pull;
  }

  syncBoard(board, cx) {
    if (!board?.id || board.kind === "local") return;
    cx.spawn(async (cx) => {
      try { await this.pullBoard(board, cx); } catch { /* The selected board shows its error. */ }
    });
  }

  syncBoards(cx) {
    if (this.boardSyncBatch?.running) return;
    const boards = this.boards.filter((board) => board.kind !== "local");
    if (!boards.length) return;
    this.boardSyncBatch = { running: true, total: boards.length, completed: 0, failed: 0, failures: [] };
    const batch = this.boardSyncBatch;
    cx.notify();
    cx.spawn(async (cx) => {
      await Promise.all(boards.map(async (board) => {
        try {
          await this.pullBoard(board, cx);
        } catch (e) {
          batch.failed++;
          batch.failures.push(`${board.name}: ${String(e?.message ?? e)}`);
        } finally {
          batch.completed++;
          cx.notify();
        }
      }));
      batch.running = false;
      cx.notify();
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

  select(board, cx, publish = true) {
    this.selectedId = board.id;
    if (publish) {
      setShared("jira.board", board.id);
      setShared("jira.board.name", board.name);
    }
    this.error = null;
    if (board.kind === "local") {
      this.applyData(localBoardData(board), board.id);
      cx.notify();
      return;
    }
    this.data = this.boardCache.get(board.id)?.data ?? null;
    cx.notify();
    this.refresh(cx);
  }

  selectIssue(issue) {
    setShared("jira.issue", { key: issue.key, title: issue.title, url: issue.url });
    const dashboardPanes = new Set(panes().filter((pane) => pane.mod === "boardino-dashboard").map((pane) => pane.tab));
    const dashboardName = `${issue.key} Dashboard`;
    const allSpaces = spaces();
    const findDashboard = (space) => space?.tabs.find((tab) => tab.name === dashboardName && dashboardPanes.has(tab.id));
    const dashboard = findDashboard(allSpaces.find((space) => space.active))
      ?? allSpaces.map(findDashboard).find(Boolean);
    if (dashboard) {
      run("tab.select", { id: dashboard.id });
      return;
    }
    run("layout.select", { stack: "panel-body", child: "boardino-issue" });
    run("layout.show", { id: "panel" });
  }

  beginDrag(issue, columnId, event, cx) {
    this.drag = { issue, from: columnId, start: event.position, boardId: this.selectedId };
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
    if (!target || target.id === drag.from || this.selectedId !== drag.boardId) {
      cx.notify();
      return;
    }
    if (drag.issue.localBoardId) {
      const state = localState();
      const board = state.boards.find((item) => item.id === drag.boardId);
      const lane = LOCAL_LANES.find((item) => target.id === `${board?.id}:${item.id}`);
      const card = board?.cards.find((item) => item.key === drag.issue.key);
      if (lane && card) {
        card.lane = lane.id;
        saveLocalState(state);
        this.updateLocalBoards(localState(), cx);
      } else cx.notify();
      return;
    }
    if (!target.transitionStatus) {
      cx.notify();
      return;
    }
    this.transitioning = drag.issue.key;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const result = await exec(BIN(), ["transition", "--key", drag.issue.key, "--status", target.transitionStatus, "--json"], { timeout: 120000 });
        if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim());
        this.boardCache.delete(drag.boardId);
        this.saveBoardCache();
        if (this.selectedId === drag.boardId) this.refresh(cx, true);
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

  boardButton(t, board, cx, labelColor) {
    const active = board.id === this.selectedId;
    const syncing = this.refreshingBoards.has(board.id);
    const menu = (_event, cx) => {
      cx.stop_propagation();
      this.openBoardAction("board-menu", { boardId: board.id, boardName: board.name, kind: board.kind ?? "jira" });
    };
    if (this.boardsCollapsed) {
      return h_flex().id(`jira-board-${board.id}`).size(30).flex_none().items_center().justify_center().rounded(6)
        .bg(active ? t.selected : t.chrome).text_color(active ? t.foreground : t.muted)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .cursor_pointer().tooltip(`${board.name} · ${board.project ?? ""}`)
        .on_mouse_down("right", menu)
        .on_click(() => this.select(board, cx))
        .child(div().font_family("JetBrains Mono").font_semibold().text_size(10).text_color(labelColor).child(this.boardCode(board)));
    }
    return h_flex().id(`jira-board-${board.id}`).h(32).px(8).gap(7).items_center().rounded(6)
      .bg(active ? t.selected : t.chrome).text_color(active ? t.foreground : t.muted)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("right", menu)
      .cursor_pointer().on_click(() => this.select(board, cx))
      .child(svg("mods/boardino-tabs/square-kanban.svg").size(13))
      .child(div().flex_1().min_w(0).truncate().text_size(10.5).text_color(labelColor).child(board.name))
      .child(div().text_size(9).text_color(t.dim).child(board.kind === "local" ? "LOCAL" : board.project ?? ""))
      .when(board.kind !== "local", (el) => el.child(h_flex().id(`jira-board-sync-${board.id}`).size(20).flex_none().items_center().justify_center().rounded(4)
        .hover((s) => s.bg(t.hover)).cursor_pointer().tooltip(syncing ? `Syncing ${board.name}…` : `Sync ${board.name}`)
        .on_click((_e, clickCx) => { clickCx.stop_propagation(); this.syncBoard(board, clickCx); })
        .child(div().font_family("JetBrains Mono").text_size(12).text_color(syncing ? t.accent : t.dim).child(syncing ? "…" : "↻"))));
  }

  createBoardButton(t, compact) {
    return h_flex().id("boardino-create-board").h(compact ? BOARD_HEADER_H : 30).w(compact ? 30 : LEFT_W).flex_none()
      .when(compact, (el) => el.justify_center()).when(!compact, (el) => el.px(8))
      .items_center().rounded(6).bg(t.chrome).text_color(t.muted).text_size(11).cursor_pointer()
      .hover((el) => el.bg(t.hover).text_color(t.foreground)).tooltip("Create Board")
      .on_click(() => this.openBoardAction("create-board")).child(compact ? "+" : "+ Create Board");
  }

  syncBoardsButton(t, compact) {
    const batch = this.boardSyncBatch;
    const enabled = !batch?.running && this.boards.some((board) => board.kind !== "local");
    const label = batch?.running ? `Syncing ${batch.completed}/${batch.total}…` : "Sync Boards";
    const summary = batch && !batch.running
      ? batch.failed ? `${batch.total - batch.failed}/${batch.total} boards synced` : `${batch.total} boards synced`
      : null;
    const tooltip = [label, "Pull the latest data for all Jira boards in this picker.", summary, ...(batch?.failures ?? [])]
      .filter(Boolean).join("\n");
    return v_flex().w(compact ? 30 : LEFT_W).flex_none().gap(3)
      .when(!compact && Boolean(summary), (el) => el.child(div().px(4).text_size(10)
        .text_color(batch.failed ? t.blocked : t.dim).tooltip(tooltip).child(summary)))
      .child(h_flex().id("boardino-sync-boards").h(compact ? BOARD_HEADER_H : 30).w_full().px(compact ? 0 : 8).gap(6)
        .items_center().when(compact, (el) => el.justify_center()).rounded(6).bg(t.chrome)
        .text_color(enabled ? t.foreground : t.dim).text_size(11).tooltip(tooltip)
        .when(enabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)))
        .on_click((_event, cx) => this.syncBoards(cx))
        .child(div().font_family("JetBrains Mono").text_size(13).child(batch?.running ? "…" : "↻"))
        .when(!compact, (el) => el.child(label)));
  }

  boardsView(t, status, cx, labelColors) {
    const buttons = this.boards.map((board, index) => this.boardButton(t, board, cx, labelColors[index % labelColors.length]));
    if (this.boardsCollapsed) {
      return v_flex().id("jira-boards").w(34).h_full().flex_none().min_h(0).gap(5)
        .items_center().justify_start().overflow_y_scrollbar()
        .child(h_flex().id("jira-boards-expand").w(30).h(BOARD_HEADER_H).flex_none().items_center().justify_center().rounded(6).bg(t.chrome)
          .hover((s) => s.bg(t.hover)).cursor_pointer().tooltip("Expand boards")
          .on_click((_e, clickCx) => { clickCx.stop_propagation(); this.toggleBoards(clickCx); })
          .child(svg("mods/workspace-chrome/chevron-right.svg").size(11)))
        .children(buttons)
        .child(this.createBoardButton(t, true))
        .child(this.syncBoardsButton(t, true));
    }
    return v_flex().id("jira-boards").w(LEFT_W).h_full().flex_none().min_h(0).gap(5).justify_start()
      .child(h_flex().h(BOARD_HEADER_H).flex_none().px(3).items_center().gap(5).text_size(10.5).line_height("14px")
        .child(div().font_bold().text_color(t.foreground).child("BOARDS"))
        .child(div().flex_1())
        .child(div().text_color(this.error ? t.blocked : t.dim).child(status))
        .child(h_flex().id("jira-boards-collapse").size(BOARD_HEADER_H).items_center().justify_center().cursor_pointer()
          .hover((s) => s.bg(t.hover)).tooltip("Collapse boards")
          .on_click((_e, clickCx) => { clickCx.stop_propagation(); this.toggleBoards(clickCx); })
          .child(svg("mods/workspace-chrome/chevron-left.svg").size(11))))
      .child(v_flex().w_full().min_h(0).flex_1().gap(5).overflow_y_scrollbar()
        .children(buttons)
        .child(this.createBoardButton(t, false))
        .child(div().px(4).pt(4).text_size(10).text_color(this.error ? t.blocked : t.dim).child(this.error ?? "Click a lane header to collapse it · drag cards to move them")))
      .child(this.syncBoardsButton(t, false));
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
    return v_flex().id(`boardino-issue-${issue.key}`).min_h(issue.localBoardId ? 42 : compact ? 66 : CARD_H).flex_none().px(8).py(5).rounded(7)
      .border_1().border_color(t.border).bg(t.raised).cursor_pointer()
      .hover((s) => s.bg(t.hover)).tooltip(issue.localBoardId ? issue.title : `${issue.key} · ${issue.status}\n${issue.title}`)
      .when(this.drag?.issue.key === issue.key, (el) => el.opacity(0.55))
      .on_mouse_down("left", (event, cx) => { cx.stop_propagation(); this.beginDrag(issue, columnId, event, cx); })
      .on_click((_e, cx) => {
        cx.stop_propagation();
        if (this.suppressClick) { this.suppressClick = false; return; }
        if (issue.localBoardId) this.openBoardAction("edit-card", { boardId: issue.localBoardId, cardKey: issue.key, title: issue.title });
        else this.selectIssue(issue);
      })
      .when(!issue.localBoardId, (el) => el.child(h_flex().min_h(15).gap(6).items_center()
        .child(div().text_size(10.5).font_medium().text_color(t.muted).child(issue.key))
        .child(div().flex_1())
        .when(!compact && Boolean(issue.parent?.key), (el) => el
          .child(div().max_w(150).tooltip(`${issue.parent.key} · ${issue.parent.title}`)
            .text_size(9.5).text_color(t.accent).child(`${issue.parent.key} · ${issue.parent.title}`)))
        .child(div().size(7).rounded(4).bg(colorFor(t, issue.category)))))
      .child(div().min_w(0).text_size(11.5).text_color(t.foreground).child(issue.title))
      .when(!issue.localBoardId, (el) => el.child(h_flex().min_h(13).gap(5).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(9.5).text_color(t.dim).child(issue.status))
        .child(div().text_size(9.5).text_color(t.dim).child(issue.assignee))));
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

  columnView(t, column, cx, laneWidth, labelColor) {
    const issues = column.issues ?? [];
    const groups = this.groupedIssues(column);
    if (this.collapsed[column.id]) {
      const label = column.name.toUpperCase().split("").join("\n");
      return v_flex().id(`jira-column-${column.id}`).w(30).flex_none().h_full().rounded(6).bg(t.chrome)
        .cursor_pointer().hover((s) => s.bg(t.hover)).tooltip(`Expand ${column.name}`)
        .on_click((_e, clickCx) => { clickCx.stop_propagation(); this.toggleColumn(column.id, clickCx); })
        .on_mouse_move((event, moveCx) => this.updateDrag(column.id, event, moveCx))
        .when(this.drag?.moved && this.dragOver === column.id, (el) => el.border_1().border_color(t.accent))
        .child(h_flex().w_full().h(BOARD_HEADER_H).flex_none().items_center().justify_center()
          .child(svg("mods/workspace-chrome/chevron-right.svg").size(11).flex_none()))
        .child(h_flex().w_full().h(12).flex_none().items_center().justify_center()
          .child(div().text_size(10).line_height("12px").text_color(t.dim).child(String(issues.length))))
        .child(v_flex().flex_1().min_h(0).pt(8).items_center().justify_start().overflow_hidden()
          .child(div().font_family("JetBrains Mono").text_size(11.5).line_height("11px").text_color(labelColor).child(label)));
    }
    return v_flex().id(`jira-column-${column.id}`).w(laneWidth).flex_none().h_full().min_w(0).min_h(0).gap(5)
      .on_mouse_move((event, moveCx) => this.updateDrag(column.id, event, moveCx))
      .when(this.drag?.moved && this.dragOver === column.id, (el) => el.border_1().border_color(t.accent))
      .child(h_flex().id(`jira-column-header-${column.id}`).w_full().h(BOARD_HEADER_H).flex_none().px(3).items_center().gap(5).cursor_pointer()
        .tooltip(`Collapse ${column.name}`)
        .on_click((_e, clickCx) => { clickCx.stop_propagation(); this.toggleColumn(column.id, clickCx); })
        .child(svg("mods/workspace-chrome/chevron-left.svg").size(11).flex_none())
        .child(div().text_size(10.5).font_medium().text_color(labelColor).child(column.name))
        .child(div().text_size(10).text_color(t.dim).child(String(issues.length)))
        .when(this.data?.board?.kind === "local", (el) => el.child(div().flex_1()).child(
          h_flex().id(`boardino-add-card-${column.id}`).h(20).px(6).rounded(4).items_center().text_size(10)
            .text_color(t.muted).hover((el) => el.bg(t.hover)).cursor_pointer().child("+ Card")
            .on_click((_e, cx) => {
              cx.stop_propagation();
              const boardId = this.data.board.id;
              this.openBoardAction("create-card", { boardId, lane: column.id.slice(boardId.length + 1) });
            }))))
      .child(v_flex().flex_1().min_h(0).gap(5).overflow_y_scrollbar()
        .when(!issues.length, (el) => el.child(div().px(3).text_size(11).text_color(t.border).child("—")))
        .children(groups.map((group) => this.groupCard(t, group, column.id))));
  }

  render(cx) {
    const t = theme();
    if (this.overlay) return this.renderBoardAction(t);
    const labelColors = settings().dark === false ? LABEL_COLORS.light : LABEL_COLORS.dark;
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
    const status = this.data?.board?.kind === "local" ? "Local board" : this.transitioning ? `Moving ${this.transitioning}…` : this.loading ? (this.data ? "Refreshing Jira…" : "Checking Jira…") : this.refreshingBoards.has(this.selectedId) ? "Syncing Jira…" : this.hydrating.has(this.selectedId) ? "Linking subtasks…" : this.error ? "Jira check failed" : `Jira checked ${ago(this.data?.checked)}`;
    return h_flex().id("boardino-board-strip").size_full().h_full().min_w(0).min_h(0).gap(8).px(8).py(6)
      .border_t(1).border_color(t.border).bg(t.canvas).text_color(t.foreground)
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
      .child(this.boardsView(t, status, cx, labelColors))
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
        .children(columns.map((column, index) => this.columnView(t, column, cx, laneWidth, labelColors[index % labelColors.length]))));
  }
}
