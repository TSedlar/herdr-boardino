// Rich Herdr tab for the work around one Jira item: agent chats and Jira artifacts.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea } from "gpui-base";
import { exec, hc, home, knownAgents, panes, props, run, spaces, theme } from "herdr";

const BIN = () => `${home()}/.claude/herdr/bin/boardino`;
const REFRESH_MS = 5000;
const DASHBOARD_CACHE_KEY = "boardino.dashboardCache";
const MAX_DASHBOARD_CACHE = 40;
const CHAT_READ_MS = 600;
const FALLBACK_AGENT_RUNS = {
  claude: ["claude"],
  codex: ["codex", "--no-daemon"],
  pi: ["pi"],
  opencode: ["opencode"],
  cursor: ["agent"],
  copilot: ["copilot"],
  gemini: ["gemini"],
  grok: ["grok"],
  antigravity: ["agy"],
};

function normalizedAgentKey(value) {
  return String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function parseJson(stdout) {
  const text = String(stdout ?? "").trim();
  if (!text) return null;
  try { return JSON.parse(text); } catch {}
  for (const line of text.split(/\r?\n/).reverse()) {
    try { return JSON.parse(line); } catch {}
  }
  return null;
}

function terminalAddress(value) {
  if (!value) return null;
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    for (const item of value) {
      const address = terminalAddress(item);
      if (address) return address;
    }
    return null;
  }
  if (typeof value !== "object") return null;
  for (const key of ["address", "terminal", "id"]) {
    const address = terminalAddress(value[key]);
    if (address) return address;
  }
  for (const key of ["result", "terminal", "terminals", "items", "data"]) {
    const address = terminalAddress(value[key]);
    if (address) return address;
  }
  return null;
}

function terminalList(value) {
  if (Array.isArray(value)) return value;
  if (!value || typeof value !== "object") return [];
  for (const key of ["terminals", "items", "data", "result"]) {
    if (Array.isArray(value[key])) return value[key];
  }
  return [];
}

function terminalText(value, fallback = "") {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map((item) => terminalText(item, String(item ?? ""))).join("\n");
  if (!value || typeof value !== "object") return fallback;
  for (const key of ["text", "output", "screen", "content"]) {
    if (typeof value[key] === "string") return value[key];
  }
  if (Array.isArray(value.lines)) return value.lines.join("\n");
  if (Array.isArray(value.rows)) {
    return value.rows.map((row) => Array.isArray(row.cells) ? row.cells.map((cell) => cell?.text ?? "").join("") : String(row ?? "")).join("\n");
  }
  return fallback;
}

function readDashboardCache() {
  try {
    const raw = JSON.parse(localStorage.getItem(DASHBOARD_CACHE_KEY) ?? "{}");
    return new Map(Object.entries(raw).filter(([, entry]) => entry && typeof entry === "object"));
  } catch {
    return new Map();
  }
}

function writeDashboardCache(cache) {
  try {
    const entries = [...cache.entries()]
      .sort(([, a], [, b]) => (b.fetchedAt ?? 0) - (a.fetchedAt ?? 0))
      .slice(0, MAX_DASHBOARD_CACHE);
    localStorage.setItem(DASHBOARD_CACHE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {}
}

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
    this.dashboardSpaceId = spaces().find((item) => item.active)?.id ?? null;
    const dashboardPane = this.findDashboardPane();
    this.dashboardPaneId = dashboardPane?.pane ?? this.p.pane ?? null;
    this.dashboardTabId = dashboardPane?.tab ?? null;
    this.chatSessions = new Map();
    this.orphanTerminalAddress = null;
    this.visibleChatId = null;
    this.chatTerminalReading = false;
    this.chatTerminalSending = false;
    this.chatTerminalError = null;
    this.chatOutput = "";
    this.chatInput = TextareaState.new({ placeholder: "Send to agent…", rows: 1 });
    this.chatInput.on("submit", (_event, submitCx) => this.sendChatMessage(submitCx));
    this.dashboardCache = readDashboardCache();
    const cached = this.dashboardCache.get(this.key) ?? {};
    this.data = cached.data ?? null;
    this.artifacts = cached.artifacts ?? [];
    this.error = null;
    this.artifactError = null;
    this.sectionId = "overview";
    this.selectedChatId = null;
    this.selectedArtifactId = null;
    this.localActions = cached.localActions ?? [];
    this.notice = null;
    this.chatRecords = cached.chats ?? [];
    this.chatLoading = false;
    this.artifactLoading = false;
    this.actionLoading = false;
    this.resumeDiscovering = new Set();
    this.agents = [];
    this.loading = !this.data;
    cx.spawn(async (cx) => {
      try {
        const space = spaces().find((item) => item.active);
        this.agents = (await knownAgents({ on: space?.machine })).filter((agent) => agent.installed);
      } catch (e) {
        this.error = String(e?.message ?? e);
      }
      cx.notify();
    });
    cx.timer.after(0, () => this.parkNativeTerminal());
    this.load(cx);
    this.loadArtifacts(cx);
    this.loadLocalActions(cx);
    this.loadChats(cx);
    cx.timer.every(REFRESH_MS, (cx) => {
      this.loadArtifacts(cx);
      this.loadChats(cx);
      cx.notify();
    });
    cx.timer.every(CHAT_READ_MS, (cx) => this.refreshChatTerminal(cx));
  }

  findDashboardPane() {
    const direct = this.p?.pane ? panes().find((pane) => pane.pane === this.p.pane) : null;
    if (direct) return direct;
    const allSpaces = spaces();
    const preferredSpaces = [
      allSpaces.find((space) => space.id === this.dashboardSpaceId),
      allSpaces.find((space) => space.active),
      ...allSpaces,
    ].filter(Boolean).filter((space, index, list) => list.findIndex((item) => item.id === space.id) === index);
    const dashboardName = `${this.key} Dashboard`;
    const dashboardTab = preferredSpaces
      .flatMap((space) => (space.tabs ?? []).map((tab) => ({ tab, space })))
      .find(({ tab }) => tab.name === dashboardName && tab.active)
      ?? preferredSpaces.flatMap((space) => (space.tabs ?? []).map((tab) => ({ tab, space })))
        .find(({ tab }) => tab.name === dashboardName);
    if (!dashboardTab) return null;
    return panes().find((pane) => pane.mod === "boardino-dashboard" && pane.tab === dashboardTab.tab.id) ?? null;
  }

  load(cx) {
    if (!this.key) return;
    const key = this.key;
    if (!this.data) this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const result = await exec(BIN(), ["view", "--key", key, "--json"], { timeout: 120000 });
        if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim());
        this.data = JSON.parse(result.stdout);
        this.saveCache();
        this.error = null;
      } catch (e) {
        this.error = String(e?.message ?? e) || "Jira lookup failed";
      } finally {
        this.loading = false;
        cx.notify();
      }
    });
  }

  saveCache() {
    if (!this.key) return;
    this.dashboardCache.set(this.key, {
      data: this.data,
      artifacts: this.artifacts,
      chats: this.chatRecords,
      localActions: this.localActions,
      fetchedAt: Date.now(),
    });
    writeDashboardCache(this.dashboardCache);
  }

  loadArtifacts(cx) {
    if (!this.key || this.artifactLoading) return;
    const key = this.key;
    this.artifactLoading = true;
    cx.spawn(async (cx) => {
      try {
        const result = await exec(BIN(), ["artifact", "list", "--key", key, "--json"], { timeout: 30000 });
        if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim());
        this.artifacts = JSON.parse(result.stdout).artifacts ?? [];
        this.saveCache();
        this.artifactError = null;
      } catch (e) {
        this.artifactError = String(e?.message ?? e) || "Boardino artifact lookup failed";
      } finally {
        this.artifactLoading = false;
      }
      cx.notify();
    });
  }

  loadLocalActions(cx) {
    if (this.actionLoading) return;
    this.actionLoading = true;
    cx.spawn(async (cx) => {
      try {
        const result = await exec(BIN(), ["local", "--json"], { timeout: 30000 });
        if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim());
        this.localActions = JSON.parse(result.stdout).artifactActions ?? [];
      } catch {
        // Keep the cached actions available if the local config is temporarily unavailable.
      } finally {
        this.actionLoading = false;
        this.saveCache();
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
        this.saveCache();
        this.chatRecords.forEach((record) => this.discoverChatSession(record, this.chatStartMs(record), cx));
      } catch (e) {
        // Keep cached chats visible while the helper or network is unavailable.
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

  workspaceTab(t, id, label, active, icon, onClick) {
    return h_flex().id(`boardino-workspace-tab-${id}`).h(31).min_w(0).max_w(280).flex_none().px(10).gap(7).rounded(6)
      .items_center().border_1().border_color(active ? t.input : t.background)
      .bg(active ? t.selected : t.background).text_size(11.5).text_color(active ? t.foreground : t.muted)
      .cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(onClick)
      .child(icon)
      .child(div().min_w(0).truncate().child(label));
  }

  workspaceTabBar(t, chats, cx) {
    const tabs = [this.workspaceTab(t, "overview", `${this.key} Dashboard`, this.sectionId === "overview", svg("mods/strip-tabs/square-kanban.svg").size(13).flex_none().text_color(t.accent), () => this.showSection("overview", cx))];
    tabs.push(...chats.map((chat) => {
      const id = this.chatId(chat);
      const program = this.programFor(chat.tab) ?? this.agents.find((agent) => agent.key === chat.agentKey);
      return this.workspaceTab(t, `chat-${id}`, chat.name, this.sectionId === "chats" && this.selectedChatId === id, this.programIcon(program, 13, t.foreground), (_e, clickCx) => this.selectChat(chat, clickCx));
    }));
    tabs.push(this.workspaceTab(t, "artifacts", `${this.key} Artifacts`, this.sectionId === "artifacts", svg("mods/workspace-chrome/file-text.svg").size(13).flex_none().text_color(t.accent), () => this.showSection("artifacts", cx)));
    return h_flex().h(42).px(8).gap(4).items_center().flex_none().border_b(1).border_color(t.border)
      .overflow_x_scrollbar().mode("always").children(tabs);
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
    const allSpaces = spaces();
    const space = allSpaces.find((item) => item.id === this.dashboardSpaceId) ?? allSpaces.find((item) => item.active);
    const dashboardName = `${this.key} Dashboard`;
    const tabEntries = allSpaces.flatMap((item) => (item.tabs ?? [])
      .filter((tab) => String(tab.name ?? "").includes(this.key) && tab.name !== dashboardName)
      .map((tab) => ({ tab, space: item })));
    const liveByName = new Map(tabEntries.map((entry) => [entry.tab.name, entry]));
    const records = this.chatRecords.map((record) => ({
      record,
      tab: liveByName.get(record.name)?.tab ?? null,
      space: liveByName.get(record.name)?.space ?? space,
      name: record.name,
      agentKey: record.agentKey,
      agent: record.agent,
      archived: record.state === "archived" || Boolean(liveByName.get(record.name)?.settled),
    }));
    const knownNames = new Set(records.map((chat) => chat.name));
    const legacy = tabEntries.filter(({ tab }) => !knownNames.has(tab.name)).map(({ tab, space: tabSpace }) => ({
      record: null,
      tab,
      space: tabSpace,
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

  chatId(chat) {
    return String(chat?.record?.id ?? chat?.tab?.id ?? chat?.name ?? "chat").replace(/[^a-z0-9_-]+/gi, "-");
  }

  selectChat(chat, cx) {
    if (!chat) return;
    this.selectedChatId = this.chatId(chat);
    this.sectionId = "chats";
    if (cx) this.showChatTerminal(chat, cx);
    cx?.stop_propagation();
    cx?.notify();
  }

  focusChat(chat) {
    if (!chat?.space || !chat?.tab) return;
    run("space.select", { id: chat.space.id });
    run("tab.select", { id: chat.tab.id });
  }

  dashboardTerminalPane() {
    if (!this.dashboardTabId) {
      const dashboardPane = this.findDashboardPane();
      if (dashboardPane) {
        this.dashboardPaneId = dashboardPane.pane;
        this.dashboardTabId = dashboardPane.tab;
      }
    }
    if (!this.dashboardTabId) return null;
    const pane = panes().find((item) => item.tab === this.dashboardTabId && item.terminal);
    return pane;
  }

  parkNativeTerminal() {
    const pane = this.dashboardTerminalPane();
    if (pane?.terminal) {
      this.orphanTerminalAddress ??= pane.terminal;
      run("terminal.park", { terminal: pane.terminal });
    }
  }

  chatLabel(chat) {
    return this.chatId(chat).replace(/[^a-z0-9._:-]/gi, "-").slice(0, 64);
  }

  chatSession(chat) {
    const id = this.chatId(chat);
    if (!this.chatSessions.has(id)) this.chatSessions.set(id, { address: null, output: "", starting: false, reading: false, sending: false, error: null });
    return this.chatSessions.get(id);
  }

  agentFor(chat) {
    const wanted = normalizedAgentKey(chat?.agentKey ?? chat?.agent);
    const found = this.agents.find((agent) => normalizedAgentKey(agent.key) === wanted || normalizedAgentKey(agent.name) === wanted);
    if (found) return found;
    const run = FALLBACK_AGENT_RUNS[wanted] ?? (wanted ? [wanted] : null);
    return run ? { key: wanted, name: chat?.agent ?? chat?.agentKey ?? wanted, run, installed: true } : null;
  }

  embeddedCommand(chat) {
    const agent = this.agentFor(chat);
    if (!agent) return null;
    const base = this.resumeArgv(agent, chat.record?.resumeId) ?? (Array.isArray(agent.run) ? agent.run : [agent.run]);
    const commandParts = chat.record?.resumeId ? base : [...base, chat.record?.task ?? `Work on Jira ${this.key}.`];
    const space = spaces().find((item) => item.id === this.dashboardSpaceId);
    const machineName = String(space?.machine ?? "");
    if (machineName) return { machine: machineName, argv: commandParts };
    const shellQuote = (value) => `'${String(value).replaceAll("'", "'\\''")}'`;
    const shellCommand = `export NVM_DIR="$HOME/.config/.nvm"; [ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"; export PATH="$NVM_DIR/versions/node/$(basename "$(ls -td "$NVM_DIR/versions/node"/* 2>/dev/null | head -1)")/bin:$HOME/.local/bin:$PATH"; exec ${commandParts.map(shellQuote).join(" ")}`;
    return { machine: null, argv: ["wsl.exe", "-d", "Ubuntu", "-e", "bash", "-lc", shellCommand] };
  }

  async findEmbeddedTerminal(chat) {
    const label = this.chatLabel(chat);
    try {
      const result = await hc(["ls", "--json", "--label", `boardino.chat=${label}`]);
      if (result.code !== 0) return null;
      const payload = parseJson(result.stdout);
      const terminal = terminalList(payload).find((item) => item?.state === "live") ?? terminalList(payload)[0];
      return terminalAddress(terminal);
    } catch {
      return null;
    }
  }

  async startEmbeddedTerminal(chat) {
    const command = this.embeddedCommand(chat);
    if (!command) throw new Error(`Agent ${chat?.agentKey ?? "unknown"} is not available`);
    const label = this.chatLabel(chat);
    const args = ["run", "--json", "--bg", "--keep", "--no-parent", "--label", `boardino.key=${this.key}`, "--label", `boardino.chat=${label}`];
    if (command.machine) args.push("--on", command.machine);
    args.push("--", ...command.argv);
    const result = await hc(args);
    if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim() || "Could not start the agent session");
    const address = terminalAddress(parseJson(result.stdout)) ?? await this.findEmbeddedTerminal(chat);
    if (!address) throw new Error("Agent session started without a terminal address");
    return address;
  }

  ensureEmbeddedTerminal(chat, cx) {
    const fresh = [...this.chats().activeChats, ...this.chats().archivedChats]
      .find((item) => this.chatId(item) === this.chatId(chat)) ?? chat;
    const id = this.chatId(fresh);
    const session = this.chatSession(fresh);
    if (session.address || session.starting) return;
    session.starting = true;
    session.error = null;
    cx.spawn(async (cx) => {
      try {
        session.address = await this.findEmbeddedTerminal(fresh) ?? await this.startEmbeddedTerminal(fresh);
        session.output = "";
        this.chatTerminalError = null;
      } catch (e) {
        session.error = String(e?.message ?? e) || "Could not start the agent session";
        this.chatTerminalError = session.error;
      } finally {
        session.starting = false;
        if (this.visibleChatId === id) cx.notify();
      }
    });
  }

  showChatTerminal(chat, cx) {
    const fresh = [...this.chats().activeChats, ...this.chats().archivedChats]
      .find((item) => this.chatId(item) === this.chatId(chat)) ?? chat;
    const id = this.chatId(fresh);
    const session = this.chatSession(fresh);
    const native = this.dashboardTerminalPane();
    if (!session.address) session.address = native?.terminal ?? this.orphanTerminalAddress;
    this.parkNativeTerminal();
    this.orphanTerminalAddress = null;
    this.visibleChatId = id;
    this.sectionId = "chats";
    this.chatTerminalError = null;
    this.chatOutput = session.output ?? "";
    this.chatInput.set_value("");
    this.ensureEmbeddedTerminal(fresh, cx);
  }

  hideChatTerminal() {
    this.parkNativeTerminal();
    this.visibleChatId = null;
    this.chatTerminalError = null;
  }

  refreshChatTerminal(cx) {
    if (!this.visibleChatId || this.chatTerminalReading) return;
    const chat = [...this.chats().activeChats, ...this.chats().archivedChats]
      .find((item) => this.chatId(item) === this.visibleChatId);
    if (!chat) return;
    const session = this.chatSession(chat);
    if (!session.address || session.reading) return;
    session.reading = true;
    const id = this.visibleChatId;
    this.chatTerminalReading = true;
    cx.spawn(async (cx) => {
      try {
        const result = await hc(["read", "--json", "--lines", "200", session.address]);
        if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim());
        const text = terminalText(parseJson(result.stdout), result.stdout);
        session.output = text;
        if (this.visibleChatId === id) {
          this.chatOutput = text;
          this.chatTerminalError = null;
        }
      } catch (e) {
        if (this.visibleChatId === id) this.chatTerminalError = String(e?.message ?? e) || "Could not read the agent session";
      } finally {
        session.reading = false;
        this.chatTerminalReading = false;
        if (this.visibleChatId === id) cx.notify();
      }
    });
  }

  sendChatMessage(cx) {
    const id = this.visibleChatId;
    const chat = [...this.chats().activeChats, ...this.chats().archivedChats]
      .find((item) => this.chatId(item) === id);
    const session = chat ? this.chatSession(chat) : null;
    const body = this.chatInput.value().trim();
    if (!session?.address || !body || this.chatTerminalSending) return;
    this.chatInput.set_value("");
    session.sending = true;
    this.chatTerminalSending = true;
    cx.spawn(async (cx) => {
      try {
        const result = await hc(["send", session.address, body]);
        if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim());
      } catch (e) {
        this.chatTerminalError = String(e?.message ?? e) || "Could not send to the agent session";
      } finally {
        session.sending = false;
        this.chatTerminalSending = false;
        cx.notify();
      }
    });
  }

  chatWorkspace(t, chat, cx) {
    if (!chat) return div().text_size(11).text_color(t.dim).child("Select a chat tab.");
    const session = this.chatSession(chat);
    const output = this.chatOutput || session.output || (session.starting ? "Starting session…" : "");
    const lines = output ? output.split(/\r?\n/) : [session.error ?? this.chatTerminalError ?? "Waiting for terminal output…"];
    const terminal = v_flex().id("boardino-embedded-terminal").flex_1().min_h(0).w_full().overflow_y_scrollbar().mode("always")
      .overflow_x_scrollbar().bg(t.background).border_1().border_color(t.border).rounded(6).p(10)
      .children(lines.map((line, index) => div().id(`boardino-terminal-line-${index}`).font_family("JetBrains Mono").text_size(11).line_height("14px")
        .text_color(t.foreground).child(line || " ")));
    const composer = h_flex().w_full().gap(7).items_center()
      .child(div().h(32).flex_1().min_w(0).rounded(6).border_1().border_color(t.input).bg(t.background).px(8).py(5)
        .on_mouse_down("left", (_e, inputCx) => inputCx.stop_propagation()).child(Textarea.new(this.chatInput).size_full()))
      .child(this.button(t, "boardino-chat-send", this.chatTerminalSending ? "Sending…" : "Send", (_e, sendCx) => this.sendChatMessage(sendCx)));
    return v_flex().gap(8).flex_1().min_h(0).w_full()
      .child(terminal)
      .child(composer);
  }

  newChat(agent, cx) {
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
        this.selectedChatId = this.chatId({ record, name });
        this.sectionId = "chats";
        this.saveCache();
        this.showChatTerminal({ record, name, agentKey: agent.key }, cx);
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
        this.saveCache();
      } catch (e) {
        this.notice = String(e?.message ?? e) || "Chat update failed";
      }
      cx.notify();
    });
  }

  reopenChat(chat, cx) {
    if (!chat) return;
    this.selectChat(chat, cx);
    if (chat.tab) {
      this.notice = `${chat.name} is already running in the background.`;
      return;
    }
    const agent = this.agents.find((entry) => entry.key === chat.agentKey);
    if (!agent) {
      this.notice = `Agent ${chat.agentKey ?? "unknown"} is not available`;
      cx.notify();
      return;
    }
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
        this.saveCache();
        cx.notify();
      });
    }
    if (this.selectedChatId === this.chatId(chat)) this.selectedChatId = null;
    cx.stop_propagation();
    cx.notify();
  }

  showSection(sectionId, cx) {
    this.sectionId = sectionId;
    if (sectionId !== "chats") this.selectedChatId = null;
    if (sectionId !== "chats") this.hideChatTerminal();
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
    const id = this.chatId(chat);
    return h_flex().id(`boardino-chat-${id}`).h(42).px(8).gap(8).rounded(6).bg(this.selectedChatId === id ? t.selected : t.raised)
      .hover((s) => s.bg(t.hover)).cursor_pointer().on_click((_e, clickCx) => this.selectChat(chat, clickCx))
      .child(this.programIcon(program, 16, t.foreground))
      .child(v_flex().flex_1().min_w(0)
        .child(div().truncate().text_size(12).text_color(t.foreground).child(chat.name))
        .child(div().text_size(10.5).text_color(tab?.status === "blocked" ? t.blocked : t.dim).child(tab?.status ?? (archived ? "archived" : chat.record?.state === "open" ? "starting…" : chat.record?.resumeId ? "closed · ready to resume" : "ready to start"))))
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
    const allChats = [...activeChats, ...archivedChats];
    const selectedChat = allChats.find((chat) => this.chatId(chat) === this.selectedChatId) ?? null;
    const chatSection = this.section(t, "AGENT CHATS", chatList);
    const artifactList = this.artifacts.length
      ? v_flex().gap(6).children(this.artifacts.map((artifact, i) => this.artifactRow(t, artifact, i, cx)))
      : div().text_size(12).text_color(this.artifactError ? t.blocked : t.dim).child(this.artifactError ?? "No Boardino artifacts linked to this item yet.");
    const artifactSection = this.section(t, `BOARDINO ARTIFACTS · ${this.artifacts.length}`, artifactList);
    const selectedArtifact = this.artifacts.find((artifact) => artifact.id === this.selectedArtifactId);
    const context = v_flex().gap(6)
      .child(div().text_size(11).font_semibold().text_color(t.muted).child("ITEM CONTEXT"))
      .child(div().text_size(12.5).text_color(t.foreground).child(title))
      .child(div().text_size(11.5).text_color(t.dim).child(d ? `${statusName} · ${assigneeName}` : (this.error ?? (this.loading ? "Loading Jira details…" : "Jira details unavailable"))));
    const sectionBody = this.sectionId === "chats"
      ? v_flex().flex_1().min_h(0).child(this.chatWorkspace(t, selectedChat, cx))
      : this.sectionId === "artifacts"
        ? v_flex().gap(18).child(artifactSection).child(this.artifactDetail(t, selectedArtifact, cx)).child(context)
        : v_flex().gap(18).child(chatSection).child(artifactSection).child(context);
    const body = v_flex().flex_1().min_h(0).overflow_y_scrollbar().mode("always").w_full().max_w(1100).px(24).py(22).gap(18)
      .child(sectionBody);
    return v_flex().id("boardino-dashboard").size_full().min_h(0).bg(t.background)
      .child(this.workspaceTabBar(t, [...activeChats, ...archivedChats], cx))
      .child(header)
      .child(body);
  }
}
