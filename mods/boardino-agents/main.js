import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { checking, openOverlay, panes, props, setShared, shared, spaces, theme } from "herdr";
import { initEditor, renderEditor } from "./editor.js";
import { STATUS_NAMES, agentStatus, call, clock, refresh, runReason, runStatuses, scheduleText, statusColor, store, triggerText } from "./model.js";

const MOD = "boardino-agents";
const CHAT = "boardino.nativeChat";
const CHAT_PANES = "boardino.chatPanes";
const CLOSED_CHATS = "boardino.closedChatTabs";
const VIEW = "boardino.agentsView";
const ICONS = "mods/workspace-chrome";
const AGENT_ICON = "icons/agent.svg";
const REQUEST_POLL_MS = 250;
const CLOCK_MS = 30000;

function paneCount(node) {
  return node?.children?.reduce((total, child) => total + paneCount(child), 0) ?? 1;
}

function activeTab() {
  return spaces().find((space) => space.active)?.tabs.find((tab) => tab.active)?.id ?? null;
}

export default class ProactiveAgents extends View {
  init(_props, cx) {
    this.p = props() ?? {};
    this.error = null;
    this.confirming = null;
    this.busy = new Set();
    if (this.p.editor) {
      initEditor(this);
      return;
    }
    if (this.p.nativeRail || checking()) return;
    this.attempt("refresh", cx, refresh);
    cx.timer.every(CLOCK_MS, (cx) => cx.notify());
    cx.timer.every(REQUEST_POLL_MS, (cx) => {
      const { runId, ...view } = shared(VIEW) ?? {};
      if (!runId || !this.isActive()) return;
      setShared(VIEW, view);
      const run = store().runs.find((item) => item.id === runId);
      if (run) this.openRun(run, cx);
    });
  }

  isActive() {
    const tab = activeTab();
    return panes().some((pane) => pane.tab === tab && pane.mod === MOD);
  }

  openPaneMenu(event, cx) {
    const tab = activeTab();
    const pane = this.p.pane ?? panes().find((item) => item.tab === tab && item.mod === MOD)?.pane;
    if (!pane) return;
    cx.stop_propagation();
    openOverlay({ mod: "boardino-status", kind: "popup", width: 220, at: event.position, props: { tab: "pane", target: { pane } } });
  }

  attempt(key, cx, task) {
    if (this.busy.has(key)) return;
    this.busy.add(key);
    this.error = null;
    this.confirming = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await task();
      } catch (error) {
        this.error = String(error?.message ?? error);
      }
      this.busy.delete(key);
      cx.notify();
    });
  }

  change(action, id, cx) {
    this.attempt(id, cx, async () => {
      await call(action, ["--id", id]);
      await refresh();
    });
  }

  show(agentId) {
    setShared(CHAT, null);
    setShared(VIEW, { agentId });
  }

  edit(agent) {
    openOverlay({ mod: MOD, kind: "dialog", modal: true, width: 600, height: 720, props: { editor: true, agent } });
  }

  openRun(run, cx) {
    const tab = activeTab();
    const agent = store().agents.find((item) => item.id === run.agentId);
    if (!tab || !agent) return;
    this.attempt(run.id, cx, async () => {
      const { address } = await call("open", ["--id", run.id]);
      if (activeTab() === tab) this.mount(agent, run, address, tab);
    });
  }

  newChat(agent, cx) {
    const tab = activeTab();
    if (!tab) return;
    this.attempt(`chat-${agent.id}`, cx, async () => {
      const run = await call("chat", ["--id", agent.id]);
      await refresh();
      if (activeTab() === tab) this.mount(agent, run, run.address, tab);
    });
  }

  mount(agent, run, address, tab) {
    const closed = { ...shared(CLOSED_CHATS) };
    delete closed[run.id];
    setShared(CLOSED_CHATS, closed);
    setShared(VIEW, { agentId: agent.id });
    setShared(CHAT, { tab, key: agent.id, title: agent.name, chatId: run.id, chatName: run.name, address,
      agentKey: agent.engine, agentId: agent.id, railMod: MOD });
  }

  closeChat(run) {
    setShared(CLOSED_CHATS, { ...shared(CLOSED_CHATS), [run.id]: true });
    if (shared(CHAT)?.chatId === run.id) setShared(CHAT, null);
  }

  dot(t, status) {
    return div().size(7).rounded(4).flex_none().bg(statusColor(t, status));
  }

  button(t, id, label, action, { icon, solid, danger } = {}) {
    return h_flex().id(`boardino-agents-${id}`).h(27).px(10).gap(6).rounded(6).items_center().flex_none().text_size(11.5).cursor_pointer()
      .border_1().border_color(solid ? t.solid : t.border).bg(solid ? t.solid : t.raised)
      .text_color(solid ? t.solid_foreground : danger ? t.blocked : t.foreground)
      .when(!solid, (el) => el.hover((s) => s.bg(t.hover)))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); action(cx); })
      .when(Boolean(icon), (el) => el.child(svg(icon).size(12).flex_none())).child(label);
  }

  deleteButton(t, id, action, label = "Delete") {
    const sure = this.confirming === id;
    return this.button(t, `delete-${id}`, sure ? "Confirm delete" : label, (cx) => {
      if (sure) return this.change(action, id, cx);
      this.confirming = id;
      cx.notify();
    }, { danger: sure });
  }

  tab(t, id, label, active, lead, onClick, onClose) {
    return h_flex().id(`boardino-agents-tab-${id}`).h(31).max_w(260).flex_none().px(10).gap(7).rounded(6).items_center()
      .border_1().border_color(active ? t.input : t.background).bg(active ? t.selected : t.background)
      .text_size(11.5).text_color(active ? t.foreground : t.muted).cursor_pointer().hover((el) => el.bg(t.hover).text_color(t.foreground))
      .on_click(onClick).child(lead).child(div().min_w(0).truncate().child(label))
      .when(Boolean(onClose), (el) => el.child(div().id(`boardino-agents-close-${id}`).px(3).rounded(4).text_color(t.dim)
        .hover((s) => s.bg(t.raised).text_color(t.foreground)).tooltip("Close tab. The chat keeps running")
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); onClose(); }).child("×")));
  }

  tabBar(t, agent, statuses, chatId) {
    const closed = shared(CLOSED_CHATS) ?? {};
    const splits = shared(CHAT_PANES) ?? {};
    const open = store().runs.filter((run) => run.agentId === agent.id && !closed[run.id] && (statuses.has(run.id) || run.id === chatId));
    return h_flex().h(42).px(8).gap(4).items_center().flex_none().border_b(1).border_color(t.border).overflow_x_scrollbar()
      .child(this.tab(t, "all", "All agents", false, svg(`${ICONS}/chevron-left.svg`).size(13).flex_none(), () => this.show(null)))
      .child(this.tab(t, agent.id, agent.name, !chatId, svg(AGENT_ICON).size(13).flex_none().text_color(t.accent), () => this.show(agent.id)))
      .children(open.map((run) => {
        const count = paneCount(splits[run.id]?.tree);
        return this.tab(t, run.id, count > 1 ? `${run.name} (${count})` : run.name, run.id === chatId,
          this.dot(t, statuses.get(run.id) ?? "ended"), (_e, cx) => this.openRun(run, cx), () => this.closeChat(run));
      }))
      .child(div().id("boardino-agents-new-chat").size(27).flex_none().rounded(5).flex().items_center().justify_center().cursor_pointer()
        .text_color(t.muted).hover((el) => el.bg(t.hover).text_color(t.foreground)).tooltip(`New chat with ${agent.name}`)
        .on_click((_e, cx) => this.newChat(agent, cx)).child(svg(`${ICONS}/plus.svg`).size(14)));
  }

  controls(t, agent) {
    return h_flex().gap(6).flex_none()
      .when(Boolean(agent.task), (el) => el.child(this.button(t, `run-${agent.id}`, this.busy.has(agent.id) ? "Working…" : "Run now", (cx) => this.change("run", agent.id, cx))))
      .child(this.button(t, `toggle-${agent.id}`, agent.enabled ? "Pause" : "Resume", (cx) => this.change(agent.enabled ? "pause" : "resume", agent.id, cx)))
      .child(this.button(t, `edit-${agent.id}`, "Edit", () => this.edit(agent)));
  }

  plan(agent) {
    const plan = [scheduleText(agent), triggerText(agent)].filter(Boolean).join(" · ") || "Runs when you ask";
    if (!agent.enabled) return `Paused · ${plan}`;
    return agent.nextRunAt ? `${plan} · next ${clock(agent.nextRunAt)}` : plan;
  }

  agentCard(t, agent, statuses) {
    const status = agentStatus(agent.id, statuses);
    const running = store().runs.filter((run) => run.agentId === agent.id && statuses.has(run.id)).length;
    const state = status === "idle" && !agent.enabled ? "Paused" : STATUS_NAMES[status];
    return v_flex().id(`boardino-agents-card-${agent.id}`).p(12).gap(7).rounded(8).border_1().border_color(t.border).bg(t.raised).flex_none()
      .cursor_pointer().hover((el) => el.bg(t.hover)).on_click(() => this.show(agent.id))
      .child(h_flex().gap(9).items_center().child(this.dot(t, status))
        .child(div().text_size(13).font_semibold().text_color(t.foreground).truncate().child(agent.name))
        .child(div().text_size(11).text_color(status === "idle" ? t.dim : statusColor(t, status)).flex_none().child(state))
        .when(running > 0, (el) => el.child(div().text_size(11).text_color(t.dim).flex_none().child(`${running} open ${running === 1 ? "chat" : "chats"}`)))
        .child(div().flex_1()).child(this.controls(t, agent)))
      .child(div().text_size(11.5).text_color(t.muted).truncate().child(agent.instructions.replace(/\s+/g, " ")))
      .child(div().text_size(11).text_color(t.dim).truncate().child(this.plan(agent)))
      .when(Boolean(agent.error), (el) => el.child(div().text_size(11).text_color(t.blocked).whitespace_normal().child(agent.error)));
  }

  runRow(t, run, statuses) {
    const status = statuses.get(run.id) ?? "ended";
    return h_flex().id(`boardino-agents-run-${run.id}`).h(38).px(11).gap(9).items_center().rounded(6).bg(t.raised).flex_none()
      .cursor_pointer().hover((el) => el.bg(t.hover)).on_click((_e, cx) => this.openRun(run, cx))
      .child(this.dot(t, status))
      .child(div().text_size(12).text_color(t.foreground).flex_none().child(run.name))
      .child(div().text_size(11).text_color(t.muted).flex_none().child(runReason(run)))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(run.events?.join(" · ") ?? ""))
      .child(div().text_size(11).text_color(status === "ended" ? t.dim : statusColor(t, status)).flex_none()
        .child(this.busy.has(run.id) ? "Opening…" : STATUS_NAMES[status] ?? status))
      .child(this.deleteButton(t, run.id, "delete-run", "×"));
  }

  section(t, title, body) {
    return v_flex().gap(8).flex_none().child(div().text_size(11).font_semibold().text_color(t.muted).child(title)).child(body);
  }

  page(t, header, content) {
    return v_flex().id("boardino-agents-page").size_full().min_h(0).bg(t.background)
      .on_mouse_down("right", (event, clickCx) => this.openPaneMenu(event, clickCx))
      .child(header)
      .child(v_flex().flex_1().min_h(0).overflow_y_scrollbar().w_full().max_w(1100).px(24).py(20).gap(18)
        .when(Boolean(this.error), (el) => el.child(div().text_size(12).text_color(t.blocked).whitespace_normal().child(this.error)))
        .children(content));
  }

  agentPage(t, agent, statuses) {
    const runs = store().runs.filter((run) => run.agentId === agent.id);
    const text = (value) => div().text_size(12).text_color(t.foreground).whitespace_normal().child(value);
    return this.page(t, this.tabBar(t, agent, statuses, null), [
      h_flex().gap(8).items_center().flex_none()
        .child(v_flex().flex_1().min_w(0).gap(3)
          .child(div().text_size(15).font_semibold().text_color(t.foreground).truncate().child(agent.name))
          .child(div().text_size(11.5).text_color(t.dim).truncate().child(this.plan(agent))))
        .child(this.controls(t, agent)).child(this.deleteButton(t, agent.id, "delete")),
      ...(agent.error ? [div().text_size(12).text_color(t.blocked).whitespace_normal().child(agent.error)] : []),
      this.section(t, `CHATS · ${runs.length}`, v_flex().gap(6)
        .children(runs.map((run) => this.runRow(t, run, statuses)))
        .when(!runs.length, (el) => el.child(div().text_size(12).text_color(t.dim).child("No chats yet. Run it now, or press + to talk to it.")))),
      this.section(t, "ROLE", text(agent.instructions)),
      ...(agent.task ? [this.section(t, "TASK", text(agent.task))] : []),
    ]);
  }

  overview(t, statuses) {
    const { agents } = store();
    const header = h_flex().h(48).px(18).gap(10).items_center().flex_none().border_b(1).border_color(t.border)
      .child(svg(AGENT_ICON).size(16).text_color(t.accent))
      .child(div().flex_1().text_size(13).font_semibold().text_color(t.foreground).child("Proactive Agents"))
      .child(this.button(t, "new", "New agent", () => this.edit(null), { icon: `${ICONS}/plus.svg`, solid: true }));
    const empty = v_flex().py(40).gap(8).items_center()
      .child(svg(AGENT_ICON).size(28).text_color(t.dim))
      .child(div().text_size(13).text_color(t.foreground).child("No agents yet"))
      .child(div().text_size(12).text_color(t.dim).child("Give an agent a role and a task. It can run on a schedule, or when Jira or GitHub changes."));
    return this.page(t, header, agents.length ? agents.map((agent) => this.agentCard(t, agent, statuses)) : [empty]);
  }

  render() {
    const t = theme();
    if (this.p.editor) return renderEditor(this, t);
    const statuses = runStatuses();
    const agentId = this.p.nativeRail ? this.p.agentId : shared(VIEW)?.agentId;
    const agent = store().agents.find((item) => item.id === agentId);
    if (this.p.nativeRail) return v_flex().size_full().bg(t.background).when(Boolean(agent), (el) => el.child(this.tabBar(t, agent, statuses, this.p.chatId)));
    return agent ? this.agentPage(t, agent, statuses) : this.overview(t, statuses);
  }
}
