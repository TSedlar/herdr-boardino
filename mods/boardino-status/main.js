import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex, Input, InputState } from "gpui-base";
import { agents, closeOverlay, focused, keys, openOverlay, props, run, setShared, shared, spaces, terminals, theme } from "herdr";

const CHAT_SURFACES = ["boardino.nativeChat", "boardino.jiraChat"];

function choices() {
  const rows = new Map(agents().map((agent) => [agent.address, {
    ...agent,
    name: agent.pane_name || agent.tab_name || agent.title || agent.program?.name || "Agent",
  }]));
  const live = terminals();
  const tabs = new Set(spaces().flatMap((space) => space.tabs.map((tab) => tab.id)));
  for (const surface of CHAT_SURFACES) {
    const chat = shared(surface);
    if (!chat || rows.has(chat.address) || !tabs.has(chat.tab)) continue;
    const terminal = live.find((item) => item.address === chat.address && item.state === "live" && item.status);
    if (!terminal) continue;
    rows.set(chat.address, { ...terminal, name: chat.chatName || terminal.title || "Agent", chat, surface });
  }
  return [...rows.values()];
}

export default class BoardinoStatus extends View {
  init(_props, cx) {
    this.p = props() ?? {};
    if (!this.p.switcher) return;
    this.query = "";
    this.input = InputState.new({ placeholder: "Find an agent…" });
    this.input.on("change", (_e, cx) => { this.query = this.input.value(); cx.notify(); });
    this.input.on("submit", () => this.go(this.filtered()[0]));
    this.input.focus();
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

  switcher(t) {
    const rows = this.filtered();
    const current = focused()?.terminal;
    return v_flex().size_full().min_h(0).p(8).gap(6).bg(t.popover).text_color(t.foreground)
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
  }

  render() {
    const t = theme();
    if (this.p.switcher) return this.switcher(t);
    const space = spaces().find((item) => item.active);
    const list = choices();
    const needs = list.filter((row) => row.status === "blocked").length;
    const shortcut = keys().find((key) => key.section === "global" && key.action === "app.palette")?.keys;
    const label = (icon, text) => h_flex().gap(6).items_center()
      .child(svg(`mods/workspace-chrome/${icon}.svg`).size(13)).child(text);
    return h_flex().size_full().px(14).gap(16).items_center().bg(t.chrome).border_t(1).border_color(t.border).text_size(11.8).text_color(t.muted)
      .child(label(space?.machine ? "server" : "monitor", space?.machine ?? "This computer"))
      .when(Boolean(space?.branch), (el) => el.child(label("branch", space.branch)))
      .child(h_flex().id("boardino-agent-switcher").gap(6).items_center().px(4).rounded(4)
        .when(Boolean(list.length), (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).tooltip("Switch agent")
          .on_click(() => openOverlay({ mod: "boardino-status", kind: "popup", width: 340, height: 332, props: { switcher: true } })))
        .child(div().size(6).rounded(3).bg(t.dim)).child(`${list.length} ${list.length === 1 ? "agent" : "agents"}`)
        .when(needs > 0, (el) => el.child(div().text_color(t.blocked).child(`· ${needs} ${needs === 1 ? "needs" : "need"} you`))))
      .child(div().flex_1())
      .child(div().id("palette").text_color(t.dim).on_click(() => run("app.palette")).child(shortcut ? `${shortcut}  commands` : "commands"));
  }
}
