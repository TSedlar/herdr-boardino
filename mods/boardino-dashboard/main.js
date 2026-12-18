// Rich Herdr tab for the work around one Jira item: agent chats and Jira artifacts.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, home, knownAgents, panes, props, run, spaces, theme } from "herdr";

const BIN = () => `${home()}/.claude/herdr/bin/boardino`;
const REFRESH_MS = 1000;

function when(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

export default class JiraDashboard extends View {
  init(_props, cx) {
    this.p = props() ?? {};
    this.key = this.p.key;
    this.data = null;
    this.artifacts = [];
    this.error = null;
    this.artifactError = null;
    this.sectionId = "overview";
    this.selectedArtifactId = null;
    this.localActions = [];
    this.notice = null;
    this.chatRecords = [];
    this.chatLoading = false;
    this.resumeDiscovering = new Set();
    this.agents = [];
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const space = spaces().find((item) => item.active);
        this.agents = (await knownAgents({ on: space?.machine })).filter((agent) => agent.installed);
      } catch (e) {
        this.error = String(e?.message ?? e);
      }
      cx.notify();
    });
    this.load(cx);
    this.loadArtifacts(cx);
    this.loadLocalActions(cx);
    this.loadChats(cx);
    cx.timer.every(REFRESH_MS, (cx) => {
      this.loadArtifacts(cx);
      this.loadChats(cx);
      cx.notify();
    });
  }

  load(cx) {
    if (!this.key) return;
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const result = await exec(BIN(), ["view", "--key", this.key, "--json"], { timeout: 120000 });
        if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim());
        this.data = JSON.parse(result.stdout);
        this.error = null;
      } catch (e) {
        this.error = String(e?.message ?? e) || "Jira lookup failed";
      } finally {
        this.loading = false;
        cx.notify();
      }
    });
  }

  loadArtifacts(cx) {
    if (!this.key) return;
    cx.spawn(async (cx) => {
      try {
        const result = await exec(BIN(), ["artifact", "list", "--key", this.key, "--json"], { timeout: 30000 });
        if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim());
        this.artifacts = JSON.parse(result.stdout).artifacts ?? [];
        this.artifactError = null;
      } catch (e) {
        this.artifactError = String(e?.message ?? e) || "Boardino artifact lookup failed";
      }
      cx.notify();
    });
  }

  loadLocalActions(cx) {
    cx.spawn(async (cx) => {
      try {
        const result = await exec(BIN(), ["local", "--json"], { timeout: 30000 });
        if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim());
        this.localActions = JSON.parse(result.stdout).artifactActions ?? [];
      } catch {
        this.localActions = [];
      }
      cx.notify();
    });
  }

  loadChats(cx) {
    if (!this.key || this.chatLoading) return;
    this.chatLoading = true;
    cx.spawn(async (cx) => {
      try {
        const result = await exec(BIN(), ["chat", "list", "--key", this.key, "--json"], { timeout: 30000 });
        if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim());
        this.chatRecords = JSON.parse(result.stdout).chats ?? [];
        this.chatRecords.forEach((record) => this.discoverChatSession(record, this.chatStartMs(record), cx));
      } catch (e) {
        this.chatRecords = [];
      } finally {
        this.chatLoading = false;
        cx.notify();
      }
    });
  }

  button(t, id, label, onClick) {
    return div().id(id).h(28).px(9).rounded(6).border_1().border_color(t.border).bg(t.raised)
      .text_size(11.5).text_color(t.foreground).flex().items_center().cursor_pointer()
      .hover((s) => s.bg(t.hover)).on_click(onClick).child(label);
  }

  subtab(t, id, label, active, onClick) {
    return div().id(`boardino-dashboard-tab-${id}`).h(28).px(10).rounded(6).flex().items_center()
      .text_size(11.5).text_color(active ? t.foreground : t.muted).cursor_pointer()
      .when(active, (el) => el.bg(t.selected))
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(onClick).child(label);
  }

  agentButton(t, agent, onClick) {
    return h_flex().id(`jira-new-${agent.key}`).h(28).px(8).gap(6).rounded(6).border_1().border_color(t.border).bg(t.raised)
      .text_size(11.5).text_color(t.foreground).flex().items_center().cursor_pointer()
      .hover((s) => s.bg(t.hover)).on_click(onClick)
      .child(this.programIcon(agent, 14, t.foreground))
      .child(`+ ${agent.name}`);
  }

  iconButton(t, id, icon, label, onClick) {
    return div().id(id).size(22).flex_none().rounded(5).flex().items_center().justify_center()
      .text_color(t.dim).cursor_pointer().tooltip(label)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click(onClick).child(svg(icon).size(13));
  }

  programIcon(program, size, color) {
    if (!program?.icon) return svg("mods/workspace-chrome/terminal.svg").size(size).flex_none().text_color(color);
    return program.tint ? svg(program.icon).size(size).flex_none().text_color(color) : image(program.icon).w(size).h(size).flex_none();
  }

  section(t, title, body) {
    return v_flex().gap(8).pb(16).border_b(1).border_color(t.border)
      .child(div().text_size(11).font_semibold().text_color(t.muted).child(title))
      .child(body);
  }

  chats() {
    const space = spaces().find((item) => item.active);
    const dashboardName = `${this.key} Dashboard`;
    const tabs = (space?.tabs ?? []).filter((tab) => tab.name.includes(this.key) && tab.name !== dashboardName);
    const liveByName = new Map(tabs.map((tab) => [tab.name, tab]));
    const records = this.chatRecords.map((record) => ({
      record,
      tab: liveByName.get(record.name) ?? null,
      space,
      name: record.name,
      agentKey: record.agentKey,
      agent: record.agent,
      archived: record.state === "archived" || Boolean(liveByName.get(record.name)?.settled),
    }));
    const knownNames = new Set(records.map((chat) => chat.name));
    const legacy = tabs.filter((tab) => !knownNames.has(tab.name)).map((tab) => ({
      record: null,
      tab,
      space,
      name: tab.name,
      agentKey: null,
      agent: null,
      archived: Boolean(tab.settled),
    }));
    const all = [...records, ...legacy];
    return {
      space,
      activeChats: all.filter((chat) => !chat.archived),
      archivedChats: all.filter((chat) => chat.archived),
    };
  }

  programFor(tab) {
    if (!tab) return null;
    const tabPanes = panes().filter((pane) => pane.tab === tab.id && pane.terminal);
    return tabPanes.find((pane) => pane.program?.agent)?.program ?? tabPanes[0]?.program ?? null;
  }

  selectChat(space, tab) {
    if (!space || !tab) return;
    run("space.select", { id: space.id });
    run("tab.select", { id: tab.id });
  }

  newChat(agent, cx) {
    const { space } = this.chats();
    if (!space) return;
    const existing = this.chatRecords.filter((chat) => chat.name.startsWith(`${this.key} · ${agent.name}`)).length;
    const suffix = existing ? ` ${existing + 1}` : "";
    const name = `${this.key} · ${agent.name}${suffix}`;
    const title = this.data?.fields?.summary ?? this.p.title ?? this.key;
    const task = `We are working on Jira ${this.key}: ${title}. Keep this chat focused on this item and its implementation, decisions, and artifacts. If you create a whiteboard, document, slideshow, spreadsheet, or HTML page, register it with Boardino using: ~/.claude/herdr/bin/boardino artifact create --key ${this.key} --kind <whiteboard|document|slideshow|spreadsheet|html> --title "..."`;
    cx.spawn(async (cx) => {
      try {
        const result = await exec(BIN(), ["chat", "create", "--key", this.key, "--name", name, "--agent-key", agent.key, "--agent", agent.name, "--body", task, "--json"], { timeout: 30000 });
        if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim());
        const record = JSON.parse(result.stdout);
        this.chatRecords = [...this.chatRecords.filter((chat) => chat.id !== record.id), record];
        run("tab.new", {
          space: space.id,
          name,
          argv: agent.run,
          task,
          focus: false,
        });
        this.discoverChatSession(record, Date.now(), cx);
      } catch (e) {
        this.notice = String(e?.message ?? e) || "Could not create chat record";
      }
      cx.notify();
    });
  }

  updateChatRecord(chat, state, cx) {
    if (!chat?.record) return;
    cx.spawn(async (cx) => {
      try {
        const result = await exec(BIN(), ["chat", "update", "--id", chat.record.id, "--state", state, "--json"], { timeout: 30000 });
        if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim());
        const record = JSON.parse(result.stdout);
        this.chatRecords = this.chatRecords.map((item) => item.id === record.id ? record : item);
      } catch (e) {
        this.notice = String(e?.message ?? e) || "Chat update failed";
      }
      cx.notify();
    });
  }

  reopenChat(chat, cx) {
    if (!chat) return;
    if (chat.tab) return this.selectChat(chat.space, chat.tab);
    const agent = this.agents.find((entry) => entry.key === chat.agentKey);
    if (!agent || !chat.space) {
      this.notice = `Agent ${chat.agentKey ?? "unknown"} is not available`;
      cx.notify();
      return;
    }
    const resumeArgv = this.resumeArgv(agent, chat.record?.resumeId);
    run("tab.new", {
      space: chat.space.id,
      name: chat.name,
      argv: resumeArgv ?? agent.run,
      ...(resumeArgv ? {} : { task: chat.record?.task ?? `Resume work on Jira ${this.key}.` }),
      focus: false,
    });
    this.notice = resumeArgv ? `Resuming ${chat.name}` : `Started a new ${agent.name} session; its previous session was not found.`;
    this.updateChatRecord(chat, "open", cx);
  }

  archiveChat(chat, cx) {
    if (chat.tab) run("tab.settle", { id: chat.tab.id });
    this.updateChatRecord(chat, "archived", cx);
    cx.stop_propagation();
    cx.notify();
  }

  restoreChat(chat, cx) {
    if (chat.tab) run("tab.unsettle", { id: chat.tab.id });
    if (chat.record) this.updateChatRecord(chat, "open", cx);
    else this.reopenChat(chat, cx);
    cx.stop_propagation();
    cx.notify();
  }

  deleteChat(chat, cx) {
    if (chat.tab) run("tab.close", { id: chat.tab.id });
    if (chat.record) {
      cx.spawn(async (cx) => {
        await exec(BIN(), ["chat", "delete", "--id", chat.record.id, "--json"], { timeout: 30000 }).catch((e) => { this.notice = String(e?.message ?? e); });
        this.chatRecords = this.chatRecords.filter((record) => record.id !== chat.record.id);
        cx.notify();
      });
    }
    cx.stop_propagation();
    cx.notify();
  }

  showSection(sectionId, cx) {
    this.sectionId = sectionId;
    cx?.notify();
  }

  selectArtifact(artifact, cx) {
    this.selectedArtifactId = artifact?.id ?? null;
    this.sectionId = "artifacts";
    cx?.stop_propagation();
    cx?.notify();
  }

  exportArtifact(artifact, cx) {
    if (!artifact) return;
    cx.spawn(async (cx) => {
      try {
        const result = await exec(BIN(), ["artifact", "export", "--id", artifact.id, "--json"], { timeout: 30000 });
        if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim());
        this.notice = `Exported ${JSON.parse(result.stdout).path}`;
      } catch (e) {
        this.notice = String(e?.message ?? e) || "Artifact export failed";
      }
      cx.notify();
    });
  }

  addWhiteboardNode(artifact, type, cx) {
    if (!artifact) return;
    const content = artifact.content && typeof artifact.content === "object" ? artifact.content : { version: 1, nodes: [] };
    const nodes = [...(content.nodes ?? [])];
    const offset = nodes.length * 24;
    nodes.push({
      id: `node-${Date.now()}`,
      type,
      x: 80 + (offset % 520),
      y: 70 + (offset % 300),
      w: type === "frame" ? 360 : 260,
      h: type === "frame" ? 220 : 132,
      title: type === "text" ? "New text" : type === "frame" ? "New play" : "New mockup",
      body: type === "text" ? "Add context here" : type === "frame" ? "A space for a flow, UI kit, or play" : "UI mockup",
    });
    const next = { ...artifact, content: { ...content, nodes } };
    cx.spawn(async (cx) => {
      try {
        const result = await exec(BIN(), ["artifact", "update", "--id", artifact.id, "--content", JSON.stringify(next.content), "--json"], { timeout: 30000 });
        if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim());
        const saved = JSON.parse(result.stdout);
        this.artifacts = this.artifacts.map((item) => item.id === saved.id ? saved : item);
        this.notice = `Added ${type === "frame" ? "play" : type}`;
      } catch (e) {
        this.notice = String(e?.message ?? e) || "Whiteboard update failed";
      }
      cx.notify();
    });
  }

  runLocalAction(action, artifact, cx) {
    if (!action?.command || !artifact) return;
    cx.spawn(async (cx) => {
      try {
        const zip = await exec(BIN(), ["artifact", "export", "--id", artifact.id, "--json"], { timeout: 30000 });
        if (zip.code !== 0) throw new Error((zip.stderr || zip.stdout).trim());
        const zipPath = JSON.parse(zip.stdout).path;
        const replacements = {
          "{artifactId}": artifact.id,
          "{artifactKey}": artifact.key,
          "{artifactTitle}": artifact.title,
          "{artifactZip}": zipPath,
        };
        const replace = (value) => Object.entries(replacements).reduce((out, [from, to]) => String(out).split(from).join(to), value);
        if (action.agent) {
          const agent = this.agents.find((entry) => entry.key === action.agent);
          const space = spaces().find((entry) => entry.active);
          if (!agent || !space) throw new Error(`Agent ${action.agent} is not available`);
          run("tab.new", {
            space: space.id,
            name: `${artifact.key} · ${action.label}`,
            argv: agent.run,
            task: replace(action.task ?? `Use the configured MCP integration to process Boardino artifact {artifactId}. The self-contained export is at {artifactZip}.`),
            focus: false,
          });
          this.notice = `Started ${action.label}`;
          cx.notify();
          return;
        }
        const command = Array.isArray(action.command) ? action.command[0] : action.command;
        const args = [...(Array.isArray(action.command) ? action.command.slice(1) : []), ...(action.args ?? [])].map(replace);
        const result = await exec(command, args, { timeout: action.timeout ?? 120000 });
        if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim());
        this.notice = action.success ?? `${action.label} completed`;
      } catch (e) {
        this.notice = String(e?.message ?? e) || `${action.label} failed`;
      }
      cx.notify();
    });
  }

  artifactPreview(t, artifact) {
    if (!artifact) return null;
    const content = artifact.content && typeof artifact.content === "object" ? artifact.content : {};
    if (artifact.kind === "whiteboard") {
      const nodes = content.nodes ?? [];
      return v_flex().relative().h(430).min_h(430).overflow_scrollbar().mode("always").rounded(8).border_1().border_color(t.border).bg(t.background)
        .child(div().relative().w(1500).h(900).children(nodes.map((node, index) => v_flex().id(`boardino-preview-node-${node.id ?? index}`).absolute().left(node.x ?? 80).top(node.y ?? 80).w(node.w ?? 260).h(node.h ?? 132).p(12).gap(7).rounded(8).border_1().border_color(t.border).bg(t.raised)
          .child(div().text_size(10).font_semibold().text_color(t.muted).child((node.type ?? "mockup").toUpperCase()))
          .child(div().truncate().text_size(12.5).text_color(t.foreground).child(node.title ?? "Untitled"))
          .child(div().text_size(11).text_color(t.dim).child(node.body ?? "")))))
        .when(!nodes.length, (el) => el.child(div().absolute().left(32).top(32).text_size(12).text_color(t.dim).child("Empty unlimited canvas")));
    }
    if (artifact.kind === "slideshow") {
      return v_flex().gap(8).children((content.slides ?? []).map((slide, index) => v_flex().h(190).p(18).gap(8).rounded(8).border_1().border_color(t.border).bg(t.raised)
        .child(div().text_size(16).text_color(t.foreground).child(slide.title ?? `Slide ${index + 1}`))
        .child(div().text_size(12).text_color(t.dim).child(slide.body ?? ""))));
    }
    if (artifact.kind === "spreadsheet") {
      const columns = content.columns ?? ["A", "B", "C"];
      const rows = content.rows ?? [];
      const row = cells => h_flex().h(28).flex_none().children(cells.map((cell, index) => div().w(150).flex_none().h_full().px(8).flex().items_center().border_1().border_color(t.border).bg(t.raised).text_size(11.5).text_color(t.foreground).child(cell || columns[index] || "")));
      return v_flex().overflow_x_scrollbar().mode("always").children([row(columns), ...rows.map(row)]);
    }
    const text = artifact.kind === "html" ? content.html : content.markdown;
    return v_flex().max_h(430).overflow_y_scrollbar().mode("always").p(16).rounded(8).border_1().border_color(t.border).bg(t.raised)
      .child(div().text_size(12.5).text_color(t.foreground).child(text || "This artifact is ready for content from any agent."));
  }

  artifactDetail(t, artifact, cx) {
    if (!artifact) return div().text_size(12).text_color(t.dim).child("Select an artifact to preview it here.");
    const href = artifact.url ?? artifact.path;
    const whiteboardTools = artifact.kind === "whiteboard"
      ? h_flex().gap(6)
        .child(this.button(t, "boardino-whiteboard-text", "Add text", (_e, clickCx) => this.addWhiteboardNode(artifact, "text", clickCx)))
        .child(this.button(t, "boardino-whiteboard-mockup", "Add mockup", (_e, clickCx) => this.addWhiteboardNode(artifact, "mockup", clickCx)))
        .child(this.button(t, "boardino-whiteboard-play", "Add play", (_e, clickCx) => this.addWhiteboardNode(artifact, "frame", clickCx)))
      : null;
    return v_flex().gap(8).pt(8)
      .child(h_flex().items_center().gap(8)
        .child(div().flex_1().text_size(12).font_semibold().text_color(t.foreground).child(artifact.title))
        .child(this.button(t, "boardino-artifact-export", "Export .zip", () => this.exportArtifact(artifact, cx)))
        .children(this.localActions.map((action) => this.button(t, `boardino-artifact-action-${action.id}`, action.label, (_e, clickCx) => this.runLocalAction(action, artifact, clickCx))))
        .when(Boolean(href), (el) => el.child(this.button(t, "boardino-artifact-source", "Open source", () => exec("open", [href])))))
      .when(Boolean(whiteboardTools), (el) => el.child(whiteboardTools))
      .when(Boolean(this.notice), (el) => el.child(div().text_size(11).text_color(t.accent).child(this.notice)))
      .child(this.artifactPreview(t, artifact));
  }

  chatRow(t, chat, cx) {
    const tab = chat.tab;
    const program = this.programFor(tab) ?? this.agents.find((agent) => agent.key === chat.agentKey);
    const archived = Boolean(chat.archived);
    const closed = !tab && !archived;
    const id = chat.record?.id ?? tab?.id ?? chat.name.replace(/[^a-z0-9]+/gi, "-");
    return h_flex().id(`boardino-chat-${id}`).h(42).px(8).gap(8).rounded(6).bg(t.raised)
      .hover((s) => s.bg(t.hover)).cursor_pointer().on_click(() => closed ? this.reopenChat(chat, cx) : this.selectChat(chat.space, tab))
      .child(this.programIcon(program, 16, t.foreground))
      .child(v_flex().flex_1().min_w(0)
        .child(div().truncate().text_size(12).text_color(t.foreground).child(chat.name))
        .child(div().text_size(10.5).text_color(tab?.status === "blocked" ? t.blocked : t.dim).child(tab?.status ?? (closed ? (chat.record?.resumeId ? "closed · click to resume" : "closed · click to reopen") : "idle"))))
      .child(this.iconButton(t, `boardino-chat-${archived ? "restore" : "archive"}-${id}`, "mods/workspace-chrome/archive.svg", archived ? "Restore chat" : "Archive chat", (_e, clickCx) => archived ? this.restoreChat(chat, clickCx) : this.archiveChat(chat, clickCx)))
      .child(this.iconButton(t, `boardino-chat-delete-${id}`, "mods/board-strip/icons/trash-2.svg", "Delete chat", (_e, clickCx) => this.deleteChat(chat, clickCx)));
  }

  artifactRow(t, artifact, index, cx) {
    const name = artifact.title ?? `Artifact ${index + 1}`;
    const href = artifact.url ?? artifact.path;
    const icons = {
      whiteboard: "mods/workspace-chrome/square-pen.svg",
      document: "mods/workspace-chrome/file-text.svg",
      slideshow: "mods/workspace-chrome/panel-bottom.svg",
      spreadsheet: "mods/workspace-chrome/layers.svg",
      html: "mods/workspace-chrome/file-text.svg",
    };
    const kind = artifact.kind ?? "artifact";
    return h_flex().id(`boardino-artifact-${index}`).h(34).px(9).gap(8).rounded(6).bg(t.raised)
      .cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, clickCx) => this.selectArtifact(artifact, clickCx))
      .child(svg(icons[kind] ?? "mods/workspace-chrome/file-text.svg").size(14).flex_none().text_color(t.accent))
      .child(v_flex().flex_1().min_w(0)
        .child(div().truncate().text_size(11.5).text_color(t.foreground).child(name))
        .child(div().text_size(10).text_color(t.dim).child(`${kind}${artifact.createdAt ? ` · ${when(artifact.createdAt)}` : ""}`)));
  }

  resumeSupported(agentKey) {
    const key = String(agentKey ?? "").toLowerCase();
    return key.includes("codex") || key.includes("claude");
  }

  chatStartMs(record) {
    const value = Date.parse(record?.createdAt ?? "");
    return Number.isFinite(value) ? value : 0;
  }

  resumeArgv(agent, resumeId) {
    if (!agent?.run || !resumeId) return null;
    const base = Array.isArray(agent.run) ? agent.run : [agent.run];
    const key = String(agent.key ?? "").toLowerCase();
    if (key.includes("codex")) return [...base, "resume", resumeId];
    if (key.includes("claude")) return [...base, "--resume", resumeId];
    return null;
  }

  discoverChatSession(record, afterMs, cx, attempt = 0) {
    if (!record?.id || record.resumeId || !this.resumeSupported(record.agentKey)) return;
    if (this.resumeDiscovering.has(record.id)) return;
    if (attempt === 0) this.resumeDiscovering.add(record.id);
    const delay = attempt === 0 ? 700 : 2200;
    cx.timer.after(delay, () => {
      cx.spawn(async (cx) => {
        try {
          const result = await exec(BIN(), [
            "chat", "discover", "--agent-key", record.agentKey,
            "--body", record.task ?? "", "--after-ms", String(afterMs ?? 0), "--json",
          ], { timeout: 30000 });
          if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim());
          const found = JSON.parse(result.stdout);
          if (found.sessionId) {
            const saved = await exec(BIN(), [
              "chat", "update", "--id", record.id, "--resume-id", found.sessionId, "--json",
            ], { timeout: 30000 });
            if (saved.code !== 0) throw new Error((saved.stderr || saved.stdout).trim());
            const updated = JSON.parse(saved.stdout);
            this.chatRecords = this.chatRecords.map((item) => item.id === updated.id ? updated : item);
            this.resumeDiscovering.delete(record.id);
            cx.notify();
            return;
          }
        } catch (e) {
          if (attempt >= 2) this.notice = String(e?.message ?? e) || "Could not save the agent session";
        }
        if (attempt < 2) {
          this.discoverChatSession(record, afterMs, cx, attempt + 1);
        } else {
          this.resumeDiscovering.delete(record.id);
        }
        cx.notify();
      });
    });
  }

  render(cx) {
    const t = theme();
    const d = this.data;
    const fields = d?.fields ?? {};
    const title = fields.summary ?? this.p.title ?? this.key ?? "Jira item";
    const statusName = fields.status?.name ?? "Unknown";
    const assigneeName = fields.assignee?.displayName ?? "Unassigned";
    const { space, activeChats, archivedChats } = this.chats();
    if (!d) {
      return v_flex().size_full().bg(t.background).items_center().justify_center().text_size(13)
        .text_color(this.error ? t.blocked : t.dim).child(this.error ?? (this.loading ? "Loading dashboard…" : "No Jira data"));
    }
    const header = h_flex().h(48).px(18).gap(10).items_center().flex_none().border_b(1).border_color(t.border)
      .child(svg("mods/strip-tabs/square-kanban.svg").size(15).text_color(t.accent))
      .child(v_flex().flex_1().min_w(0)
        .child(div().text_size(10).font_semibold().text_color(t.muted).child("BOARDINO DASHBOARD"))
        .child(div().truncate().text_size(12.5).text_color(t.foreground).child(`${this.key} · ${title}`)))
      .child(this.button(t, "boardino-dashboard-open", "Open in Jira", () => exec("open", [`https://example.atlassian.net/browse/${this.key}`])));

    const newChatButtons = h_flex().gap(7).flex_wrap()
      .children(this.agents.map((agent) => this.agentButton(t, agent, (_e, clickCx) => this.newChat(agent, clickCx))));
    const chatList = v_flex().gap(7)
      .children(activeChats.map((chat) => this.chatRow(t, chat, cx)))
      .when(!activeChats.length, (el) => el.child(div().text_size(12).text_color(t.dim).child("No active chats linked to this item yet.")))
      .when(Boolean(archivedChats.length), (el) => el
        .child(div().pt(4).text_size(10.5).font_semibold().text_color(t.muted).child(`ARCHIVED · ${archivedChats.length}`))
        .children(archivedChats.map((chat) => this.chatRow(t, chat, cx))))
      .child(newChatButtons);
    const chatSection = this.section(t, "AGENT CHATS", chatList);
    const artifactList = this.artifacts.length
      ? v_flex().gap(6).children(this.artifacts.map((artifact, i) => this.artifactRow(t, artifact, i, cx)))
      : div().text_size(12).text_color(this.artifactError ? t.blocked : t.dim).child(this.artifactError ?? "No Boardino artifacts linked to this item yet.");
    const artifactSection = this.section(t, `BOARDINO ARTIFACTS · ${this.artifacts.length}`, artifactList);
    const selectedArtifact = this.artifacts.find((artifact) => artifact.id === this.selectedArtifactId);
    const context = v_flex().gap(6)
      .child(div().text_size(11).font_semibold().text_color(t.muted).child("ITEM CONTEXT"))
      .child(div().text_size(12.5).text_color(t.foreground).child(title))
      .child(div().text_size(11.5).text_color(t.dim).child(`${statusName} · ${assigneeName}`));
    const dashboardTabs = h_flex().h(38).px(18).gap(4).items_center().flex_none().border_b(1).border_color(t.border)
      .child(this.subtab(t, "overview", "Overview", this.sectionId === "overview", () => this.showSection("overview", cx)))
      .child(this.subtab(t, "chats", `Chats · ${activeChats.length + archivedChats.length}`, this.sectionId === "chats", () => this.showSection("chats", cx)))
      .child(this.subtab(t, "artifacts", `Artifacts · ${this.artifacts.length}`, this.sectionId === "artifacts", () => this.showSection("artifacts", cx)));
    const sectionBody = this.sectionId === "chats"
      ? v_flex().gap(18).child(chatSection).child(context)
      : this.sectionId === "artifacts"
        ? v_flex().gap(18).child(artifactSection).child(this.artifactDetail(t, selectedArtifact, cx)).child(context)
        : v_flex().gap(18).child(chatSection).child(artifactSection).child(context);
    const body = v_flex().flex_1().min_h(0).overflow_y_scrollbar().mode("always").w_full().max_w(1100).px(24).py(22).gap(18)
      .child(sectionBody);
    return v_flex().id("boardino-dashboard").size_full().min_h(0).bg(t.background)
      .child(header)
      .child(dashboardTabs)
      .child(body);
  }
}
