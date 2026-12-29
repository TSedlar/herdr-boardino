import { div, svg } from "gpui-kit";
import { h_flex, v_flex, Input, InputState } from "gpui-base";
import { closeOverlay, exec, hc, home, openOverlay, panes, run, setShared, shared, spaces, terminals } from "herdr";
import { changePane, chatPanes, dashboardPane, setChatPanes } from "./chat-layout.js";

const ICONS = "mods/workspace-chrome";

function terminalActions(target) {
  const term = terminals().find((item) => item.address === target.terminal);
  const inTab = panes().some((pane) => pane.pane === target.pane);
  const dashboard = inTab ? null : dashboardPane(target.terminal);
  const items = [];
  const native = (label, icon, command, args) => ({ label, icon, command, args });
  const custom = (label, icon, action) => ({ label, icon, action, dashboard, target });
  if (inTab) {
    items.push(native("Rename", "square-pen", "pane.rename", { pane: target.pane }),
      native("Split right", "panel-right", "pane.split", { direction: "right", pane: target.pane }),
      native("Split down", "panel-bottom", "pane.split", { direction: "down", pane: target.pane }),
      native("Zoom", "square", "pane.zoom", { pane: target.pane }));
  } else if (dashboard) {
    if (dashboard.slot === "primary") items.push(custom("Rename", "square-pen", "rename"));
    items.push(custom("Split right", "panel-right", "row"), custom("Split down", "panel-bottom", "column"),
      custom(dashboard.panes.zoom ? "Unzoom" : "Zoom", "square", "zoom"));
  }
  if (term) {
    const toProgram = term.labels?.["herdr.right-click"] === "program";
    items.push(native(toProgram ? "Use Herdr right-click menu" : "Send right-clicks to pane", "terminal",
      "terminal.right_click", { terminal: term.address, to: toProgram ? "menu" : "program" }));
  }
  const parent = term?.parent && terminals().find((item) => item.address === term.parent);
  if (parent) items.push(native(`Send back to ${parent.name || parent.address}`, "terminal", "terminal.park", { terminal: term.address }));
  if (inTab) items.push(native("Close pane", "x", "pane.close", { pane: target.pane }));
  else if (dashboard) items.push(custom("Close pane", "x", "close"));
  return items;
}

export function initPaneMenu(view, cx) {
  if (view.p.paneRename) {
    view.renameInput = InputState.new({ value: view.p.paneRename.chatName ?? "" });
    view.renameInput.on("submit", (_event, cx) => renamePane(view, cx));
    view.renameInput.focus();
    return;
  }
  view.menuIndex = 0;
  view.menuFocus = cx.focus_handle();
  view.menuFocus.focus();
}

function closeChatView({ chat, surface }) {
  const surfaceKey = surface === "jira" ? "boardino.jiraChat" : "boardino.nativeChat";
  if (shared(surfaceKey)?.chatId !== chat.chatId) return;
  setShared("boardino.closedChatTabs", { ...shared("boardino.closedChatTabs"), [chat.chatId]: true });
  setShared(surface === "jira" ? "boardino.jiraChatRequest" : "boardino.chatRequest", null);
  setShared(surfaceKey, null);
  if (surface === "dashboard") {
    setShared("boardino.dashboardReturn", { tab: chat.tab, sectionId: "overview", token: Date.now() });
  }
}

async function splitPane({ chat, slot }, target, direction) {
  const space = spaces().find((space) => space.tabs.some((tab) => tab.id === chat.tab));
  const term = terminals().find((item) => item.address === target.terminal);
  const args = ["run", "--json", "--bg", "--keep", "--no-parent", "--label", `boardino.split=${chat.chatId}`];
  if (space?.machine) args.push("--on", space.machine);
  if (term?.cwd) args.push("--cwd", term.cwd);
  const result = await hc(args);
  if (result.code !== 0) throw new Error(result.stderr.trim() || "Could not start a terminal.");
  const data = JSON.parse(result.stdout);
  const address = data.address ?? data.terminal?.address ?? data.terminal;
  if (typeof address !== "string") throw new Error("The new terminal has no address.");
  const prev = chatPanes(chat.chatId);
  let added = false;
  const tree = changePane(prev.tree, slot, (node) => {
    added = true;
    return { direction, children: [node, { slot: address }] };
  });
  if (added) setChatPanes(chat.chatId, { tree, zoom: null });
  else await hc(["kill", address]);
}

function choose(view, row, cx) {
  if (!row || view.menuBusy) return;
  const { dashboard, action, target } = row;
  if (row.command) {
    closeOverlay(view.p.overlay);
    run(row.command, row.args);
    return;
  }
  if (action === "rename") {
    closeOverlay(view.p.overlay);
    openOverlay({ mod: "boardino-status", kind: "dialog", width: 360, height: 110,
      props: { paneRename: dashboard.chat } });
  } else if (action === "zoom") {
    const current = chatPanes(dashboard.chat.chatId);
    setChatPanes(dashboard.chat.chatId, { ...current, zoom: current.zoom === dashboard.slot ? null : dashboard.slot });
    closeOverlay(view.p.overlay);
  } else if (action === "close" && dashboard.slot === "primary") {
    closeChatView(dashboard);
    closeOverlay(view.p.overlay);
  } else {
    withMenuTask(view, cx, async () => {
      if (action === "close") {
        if (terminals().some((item) => item.address === target.terminal && item.state === "live")) {
          const result = await hc(["kill", target.terminal]);
          if (result.code !== 0) throw new Error(result.stderr.trim() || "Could not close the terminal.");
        }
        const current = chatPanes(dashboard.chat.chatId);
        setChatPanes(dashboard.chat.chatId, { tree: changePane(current.tree, dashboard.slot, () => null),
          zoom: current.zoom === dashboard.slot ? null : current.zoom });
      } else {
        await splitPane(dashboard, target, action);
      }
    });
  }
}

function withMenuTask(view, cx, task) {
  if (view.menuBusy) return;
  view.menuBusy = true;
  view.menuError = null;
  cx.notify();
  cx.spawn(async (cx) => {
    try {
      await task();
      closeOverlay(view.p.overlay);
    } catch (error) {
      view.menuError = String(error?.message ?? error);
    } finally {
      view.menuBusy = false;
      cx.notify();
    }
  });
}

function renamePane(view, cx) {
  const name = view.renameInput.value().trim();
  if (!name) return;
  const chat = view.p.paneRename;
  withMenuTask(view, cx, async () => {
    const result = await exec(`${home()}/.config/boardino/bin/boardino`,
      [...(chat.agentId ? ["agents", "rename-run"] : ["chat", "update"]), "--id", chat.chatId, `--name=${name}`, "--json"], { timeout: 15000 });
    if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim() || "Could not rename the chat.");
    const agents = chat.agentId && shared("boardino.agents");
    if (agents) {
      setShared("boardino.agents", { ...agents, runs: agents.runs.map((item) => item.id === chat.chatId ? { ...item, name } : item) });
    }
    for (const key of ["boardino.nativeChat", "boardino.jiraChat"]) {
      const current = shared(key);
      if (current?.chatId === chat.chatId && current.key === chat.key) setShared(key, { ...current, chatName: name });
    }
  });
}

export function renderPaneMenu(view, t) {
  if (view.p.paneRename) {
    return v_flex().size_full().p(10).gap(7).bg(t.popover)
      .child(div().text_size(12).text_color(t.foreground).child("Rename dashboard session"))
      .child(Input.new(view.renameInput).h(30).px(7).rounded(5).bg(t.background).text_size(12))
      .child(div().text_size(11).text_color(view.menuError ? t.blocked : t.muted)
        .child(view.menuError ?? (view.menuBusy ? "Saving…" : "Press Enter to save")));
  }
  const rows = terminalActions(view.p.target ?? {});
  return v_flex().w_full().min_h(0).p(5).bg(t.popover).text_size(12.8).track_focus(view.menuFocus)
    .on_key_down((event, cx) => {
      if (event.key === "enter") choose(view, rows[view.menuIndex], cx);
      else if (rows.length && (event.key === "up" || event.key === "down")) {
        view.menuIndex = (view.menuIndex + rows.length + (event.key === "up" ? -1 : 1)) % rows.length;
        cx.notify();
      }
    })
    .children(rows.map((row, index) =>
      h_flex().id(`boardino-pane-action-${index}`).h(30).px(8).gap(9).rounded(6).items_center().cursor_pointer()
        .text_color(t.foreground).when(index === view.menuIndex, (el) => el.bg(t.selected))
        .hover((el) => el.bg(t.hover)).on_click((_e, cx) => choose(view, row, cx))
        .child(svg(`${ICONS}/${row.icon}.svg`).size(14).flex_none().text_color(t.muted)).child(row.label)))
    .when(Boolean(view.menuBusy || view.menuError), (el) => el.child(div().px(8).py(3).text_size(10)
      .text_color(view.menuError ? t.blocked : t.muted).child(view.menuError ?? "Working…")));
}
